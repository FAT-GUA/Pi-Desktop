import { createHash } from 'node:crypto'
import {
  ATTACHMENT_MAX_BYTES,
  TRANSFER_CHUNK_MAX_BYTES,
  type MethodParams,
  type MethodResult,
} from '@shared/remote'
import { RpcFail } from './errors'
import type { RemoteHostPort } from './host-port'
import type { SessionHub } from './session-hub'

const MAX_INFLIGHT_UPLOADS = 16
const UPLOAD_TTL_MS = 120_000
const DOWNLOAD_CACHE_MAX = 4
const DOWNLOAD_CACHE_TTL_MS = 30_000

type UploadEntry = {
  deviceId: string
  target: 'attachment'
  name: string
  mime: string
  totalBytes: number
  receivedBytes: number
  buf: Uint8Array
  updatedAt: number
}

type DownloadCacheEntry = {
  bytes: Uint8Array
  mime: string
  expiresAt: number
}

/**
 * Resumable chunked binary transfer coordinator (`transfer.uploadChunk` / `transfer.downloadChunk`).
 * Allows 32 KB..256 KB slices to interleave cleanly with P0 heartbeats and P1 prompts, and survives
 * transient TCP reconnects by resuming from `receivedBytes`.
 */
export class RemoteTransferStore {
  private readonly uploads = new Map<string, UploadEntry>()
  private readonly downloadCache = new Map<string, DownloadCacheEntry>()

  constructor(
    private readonly port: RemoteHostPort,
    private readonly hub: SessionHub,
    private readonly now: () => number = Date.now,
  ) {}

  dispose(): void {
    this.uploads.clear()
    this.downloadCache.clear()
  }

  private prune(): void {
    const t = this.now()
    for (const [k, v] of this.uploads) {
      if (t - v.updatedAt > UPLOAD_TTL_MS) this.uploads.delete(k)
    }
    while (this.uploads.size > MAX_INFLIGHT_UPLOADS) {
      const oldest = this.uploads.keys().next().value
      if (!oldest) break
      this.uploads.delete(oldest)
    }
    for (const [k, v] of this.downloadCache) {
      if (t > v.expiresAt) this.downloadCache.delete(k)
    }
    while (this.downloadCache.size > DOWNLOAD_CACHE_MAX) {
      const oldest = this.downloadCache.keys().next().value
      if (!oldest) break
      this.downloadCache.delete(oldest)
    }
  }

  async uploadChunk(
    deviceId: string,
    p: MethodParams<'transfer.uploadChunk'>,
  ): Promise<MethodResult<'transfer.uploadChunk'>> {
    this.prune()
    if (p.target !== 'attachment') throw new RpcFail('not_supported', 'canvas_removed')
    if (p.totalBytes > ATTACHMENT_MAX_BYTES) throw new RpcFail('bad_request', 'transfer exceeds size limit')

    const key = `${deviceId}:${p.transferId}`
    let entry = this.uploads.get(key)
    if (!entry) {
      if (p.offset > 0) {
        return { receivedBytes: 0, done: false }
      }
      entry = {
        deviceId,
        target: p.target,
        name: p.name,
        mime: p.mime,
        totalBytes: p.totalBytes,
        receivedBytes: 0,
        buf: new Uint8Array(p.totalBytes),
        updatedAt: this.now(),
      }
      this.uploads.set(key, entry)
    } else if (entry.totalBytes !== p.totalBytes || entry.target !== p.target) {
      this.uploads.delete(key)
      throw new RpcFail('conflict', 'transfer metadata mismatch')
    }

    const chunk = p.data ? Buffer.from(p.data, 'base64') : Buffer.alloc(0)
    if (chunk.byteLength > TRANSFER_CHUNK_MAX_BYTES) {
      throw new RpcFail('bad_request', 'chunk exceeds 512 KB limit')
    }

    if (p.offset > entry.receivedBytes) {
      entry.updatedAt = this.now()
      return { receivedBytes: entry.receivedBytes, done: false }
    }

    const endOffset = p.offset + chunk.byteLength
    if (endOffset > entry.totalBytes) {
      this.uploads.delete(key)
      throw new RpcFail('bad_request', 'chunk overflows totalBytes')
    }

    if (endOffset > entry.receivedBytes) {
      const skip = entry.receivedBytes - p.offset
      entry.buf.set(chunk.subarray(skip), entry.receivedBytes)
      entry.receivedBytes = endOffset
    }
    entry.updatedAt = this.now()

    if (!p.final || entry.receivedBytes < entry.totalBytes) {
      return { receivedBytes: entry.receivedBytes, done: false }
    }

    this.uploads.delete(key)
    const sha256 = createHash('sha256').update(entry.buf).digest('hex')
    if (p.sha256 && p.sha256.toLowerCase() !== sha256) {
      throw new RpcFail('bad_request', 'sha256 checksum mismatch', true)
    }

    const savedPath = await this.port.saveAttachment(entry.buf, entry.name, entry.mime)
    return {
      receivedBytes: entry.totalBytes,
      done: true,
      path: savedPath,
      sha256,
      mime: entry.mime,
    }
  }

  async downloadChunk(
    deviceId: string,
    p: MethodParams<'transfer.downloadChunk'>,
  ): Promise<MethodResult<'transfer.downloadChunk'>> {
    this.prune()
    if (p.target !== 'attachment') throw new RpcFail('not_supported', 'canvas_removed')
    const cacheKey = JSON.stringify([deviceId, p.target, p.path])
    let cached = this.downloadCache.get(cacheKey)
    if (!cached) {
      const file = await this.port.readAttachment(p.path)
      if (!file) throw new RpcFail('not_found', 'attachment not found')
      if (file.bytes.byteLength > ATTACHMENT_MAX_BYTES) throw new RpcFail('bad_request', 'attachment too large')
      cached = { bytes: file.bytes, mime: file.mime, expiresAt: this.now() + DOWNLOAD_CACHE_TTL_MS }
      this.downloadCache.set(cacheKey, cached)
    } else {
      cached.expiresAt = this.now() + DOWNLOAD_CACHE_TTL_MS
    }

    const total = cached.bytes.byteLength
    const start = Math.min(p.offset, total)
    const end = Math.min(start + p.maxBytes, total)
    const slice = cached.bytes.subarray(start, end)
    const eof = end >= total
    if (eof) this.downloadCache.delete(cacheKey)

    return {
      totalBytes: total,
      offset: start,
      data: Buffer.from(slice).toString('base64'),
      mime: cached.mime,
      eof,
    }
  }
}
