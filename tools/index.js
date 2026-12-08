/**
 * Tool module registry.
 *
 * Every `*.js` file beside this one is imported at activation and registers the
 * definitions its `tools(browser)` returns, where `browser` is
 * `{ cdp, pages, config }`. Adding a capability means adding a file here.
 *
 * @module @local/browser-stack/tools
 */

import { readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const HERE = new URL('.', import.meta.url)

/**
 * Import every sibling tool module and register its definitions.
 * @param {Record<string, any>} ctx - plugin context carrying `ctx.tools`.
 * @param {Record<string, any>} browser - shared CDP facade.
 * @param {(message: string) => void} [log] - progress sink.
 * @returns {Promise<() => void>} disposer for every registration.
 */
export async function registerTools(ctx, browser, log = () => {}) {
  const entries = await readdir(fileURLToPath(HERE))
  const files = entries
    .filter((name) => name.endsWith('.js') && name !== 'index.js' && !name.startsWith('_'))
    .sort()
  const disposers = []
  for (const file of files) {
    try {
      const module = await import(new URL(file, HERE))
      if (typeof module.tools !== 'function') {
        log(`tools/${file} exports no tools(browser); skipped`)
        continue
      }
      const definitions = await module.tools(browser)
      for (const definition of definitions) {
        const dispose = ctx.tools.register(definition)
        if (typeof dispose === 'function') disposers.push(dispose)
      }
      log(`tools/${file}: registered ${definitions.length} tool(s)`)
    } catch (err) {
      log(`tools/${file} failed to load: ${err?.message ?? err}`)
    }
  }
  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // Already disposed.
      }
    }
  }
}
