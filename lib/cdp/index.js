/**
 * Public entry point of the CDP layer.
 *
 * Tool modules import from here, never from `client.js` directly, so the
 * singleton configuration stays in one place. Any future plugin may do the same
 * with `import { getCdp } from '@local/browser-stack/lib/cdp/index.js'`.
 *
 * @module @local/browser-stack/lib/cdp
 */

import { CdpClient } from './client.js'

export { CdpClient, CdpError, fetchJson } from './client.js'
export { buildArgs, ensureChrome, portOf, probeChrome } from './chrome.js'

/** @type {CdpClient | null} */
let singleton = null
/** @type {Record<string, any> | null} */
let settings = null

/**
 * Record the connection settings the singleton should use.
 * @param {{ endpoint: string, connectTimeoutMs?: number, commandTimeoutMs?: number }} config - connection settings.
 * @returns {void}
 */
export function configureCdp(config) {
  settings = {
    endpoint: config.endpoint,
    connectTimeoutMs: config.connectTimeoutMs,
    commandTimeoutMs: config.commandTimeoutMs,
  }
  if (singleton !== null) {
    // A changed endpoint invalidates the open socket; the next call reconnects.
    void singleton.close()
    singleton = null
  }
}

/**
 * The process-wide CDP client.
 * @returns {CdpClient} shared client, connected lazily.
 */
export function getCdp() {
  if (singleton === null) {
    if (settings === null) throw new Error('browser-stack is not configured yet')
    singleton = new CdpClient(settings)
  }
  return singleton
}

/**
 * The settings most recently passed to {@link configureCdp}.
 * @returns {Record<string, any> | null} current settings.
 */
export function cdpSettings() {
  return settings
}
