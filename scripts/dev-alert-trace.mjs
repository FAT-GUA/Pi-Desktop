#!/usr/bin/env node
/** Cross-platform launcher for `electron-vite dev` with alert/audio tracing enabled. */
import { spawn } from 'node:child_process'

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const child = spawn(npx, ['electron-vite', 'dev'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, PI_ALERT_TRACE: '1', PI_AUDIO_TRACE: '1' },
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
