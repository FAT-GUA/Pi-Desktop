import { describe, expect, it } from 'vitest'
import { searchCatalog, type DiscoveryCatalog } from '@earendil-works/pi-codemode/discovery'
import { BROWSER_DEFERRED_TOOLS, BROWSER_NAMESPACE, BROWSER_TOOL_DEFS, leanSchema } from '@shared/browser-tools'

// What tool_search ranks in pi 1.11+: the deferred browser tools, as the worker registers them.
const catalog: DiscoveryCatalog = {
  tools: BROWSER_TOOL_DEFS.filter((d) => BROWSER_DEFERRED_TOOLS.includes(d.name)).map((d) => ({
    name: d.name,
    description: d.description,
    inputSchema: leanSchema(d.parameters),
    namespace: BROWSER_NAMESPACE.name,
  })),
  namespaces: [{ name: BROWSER_NAMESPACE.name, description: BROWSER_NAMESPACE.description }],
}
const search = (query: string, limit = 8) => searchCatalog(catalog, query, limit).map((m) => m.name)

describe('browser tools through tool_search', () => {
  it('loads exactly the tools named, when limit matches the count', () => {
    expect(search('browser_fill_form browser_evaluate', 2).sort()).toEqual(['browser_evaluate', 'browser_fill_form'])
    expect(search('browser_file_upload', 1)).toEqual(['browser_file_upload'])
    for (const name of BROWSER_DEFERRED_TOOLS) expect(search(name, 1)).toEqual([name])
  })

  it('finds the right tool from plain wording', () => {
    expect(search('upload a file')[0]).toBe('browser_file_upload')
    expect(search('fill several form fields')[0]).toBe('browser_fill_form')
    expect(search('accept the confirm dialog')[0]).toBe('browser_handle_dialog')
    expect(search('save the page as pdf')[0]).toBe('browser_pdf_save')
    expect(search('debug console errors')[0]).toBe('browser_devtools')
    expect(search('run javascript function in page')[0]).toBe('browser_evaluate')
  })

  it('reaches every deferred tool from a broad query with a large limit', () => {
    expect(search('browser', 30).sort()).toEqual([...BROWSER_DEFERRED_TOOLS].sort())
  })
})
