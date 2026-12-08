/**
 * Browser stack — one local DeepSeek Harness plugin that owns a Chrome instance
 * and exposes browser tools natively over the Chrome DevTools Protocol.
 *
 * It replaces the earlier split (a CDP toolkit plus a chrome-devtools-mcp
 * bridge) with a single package: no MCP server, no npx download, no second
 * process. Activation does three things:
 *
 * 1. Reuse or launch Chrome with a debugging endpoint (127.0.0.1:9222 by default).
 * 2. Create one shared {@link CdpClient} plus the page-session/network manager.
 * 3. Import every module under `tools/` and register the definitions it exports.
 *
 * Only Node built-ins are imported, so the package loads from the profile.
 *
 * @module @local/browser-stack
 */

import { join } from 'node:path'
import { homedir } from 'node:os'

import { configureCdp, ensureChrome, getCdp } from './lib/cdp/index.js'
import { BrowserPages } from './lib/page.js'
import { registerTools } from './tools/index.js'

export const name = 'browser-stack'
export const inject = ['tools']

/** Defaults for every configuration field. */
const DEFAULTS = {
  endpoint: 'http://127.0.0.1:9222',
  autoLaunch: true,
  chromePath: process.platform === 'win32'
    ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
    : process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : '/usr/bin/google-chrome',
  userDataDir: '',
  headless: false,
  windowSize: '1440,900',
  extraArgs: [],
  launchTimeoutMs: 20000,
  probeTimeoutMs: 1500,
  connectTimeoutMs: 8000,
  commandTimeoutMs: 30000,
  shotDir: '',
  maxRequests: 400,
}

/**
 * Merge a loader config with the defaults and coerce each field.
 * @param {Record<string, any>} [raw] - loader row config.
 * @returns {Record<string, any>} normalized configuration.
 */
export function normalizeConfig(raw = {}) {
  const config = { ...DEFAULTS, ...(raw ?? {}) }
  config.endpoint = String(config.endpoint).replace(/\/+$/, '')
  const endpoint = new URL(config.endpoint)
  if (!['http:', 'https:'].includes(endpoint.protocol)) {
    throw new Error('endpoint must use http:// or https://')
  }
  config.autoLaunch = config.autoLaunch !== false
  config.headless = config.headless === true
  config.chromePath = String(config.chromePath ?? DEFAULTS.chromePath)
  config.userDataDir = String(config.userDataDir ?? '').length > 0
    ? String(config.userDataDir)
    : join(homedir(), '.cache', 'dsh-cdp', 'chrome-profile')
  config.shotDir = String(config.shotDir ?? '').length > 0
    ? String(config.shotDir)
    : join(homedir(), '.cache', 'dsh-cdp', 'shots')
  config.windowSize = String(config.windowSize ?? '')
  config.extraArgs = Array.isArray(config.extraArgs) ? config.extraArgs.map(String) : []
  for (const field of ['launchTimeoutMs', 'probeTimeoutMs', 'connectTimeoutMs', 'commandTimeoutMs', 'maxRequests']) {
    const value = Number(config[field])
    config[field] = Number.isFinite(value) && value >= 1 ? Math.trunc(value) : DEFAULTS[field]
  }
  return config
}

/**
 * Mount the stack: configure the client, bring Chrome up, register tools.
 * @param {Record<string, any>} ctx - plugin context; must carry `ctx.tools`.
 * @param {Record<string, any>} [config] - loader row config.
 * @returns {Promise<void>} resolves once the tools are registered.
 */
export async function apply(ctx, config) {
  const settings = normalizeConfig(config)
  const logger = typeof ctx.logger === 'object' && ctx.logger !== null ? ctx.logger : null
  const log = (message) => {
    const line = `[browser-stack] ${message}`
    if (logger !== null && typeof logger.info === 'function') {
      try {
        logger.info(line)
        return
      } catch {
        // Fall through to the console.
      }
    }
    console.log(line)
  }

  configureCdp(settings)
  const cdp = getCdp()
  const pages = new BrowserPages(cdp, { maxRequests: settings.maxRequests })
  let disposed = false
  let recoveryTimer = null
  let recovering = false
  let unregisterTools = () => {}

  const onDisconnect = () => {
    if (disposed || recovering || recoveryTimer !== null) return
    recoveryTimer = setTimeout(async () => {
      recoveryTimer = null
      if (disposed) return
      recovering = true
      try {
        await ensureChrome(settings, log)
        if (disposed) return
        await cdp.connect()
        if (!disposed) log('reconnected after the browser disappeared')
      } catch (err) {
        if (!disposed) log(`reconnect failed: ${err?.message ?? err}`)
      } finally {
        recovering = false
      }
    }, 1500)
    recoveryTimer.unref?.()
  }

  if (typeof ctx.on === 'function') {
    ctx.on('dispose', async () => {
      disposed = true
      clearTimeout(recoveryTimer)
      cdp.off('disconnect', onDisconnect)
      unregisterTools()
      await pages.close()
      await cdp.close()
    })
  }

  try {
    const launched = await ensureChrome(settings, log)
    log(launched.launched ? `Chrome launched (pid ${launched.pid})` : 'Chrome already running')
  } catch (err) {
    // Tools still register: each call then fails with a clear CDP error instead
    // of the whole row disappearing from the model's tool list.
    log(`Chrome unavailable: ${err?.message ?? err}`)
  }
  if (disposed) return

  try {
    await cdp.connect()
    log(`CDP connected: ${cdp.version?.browser ?? 'unknown'} on ${settings.endpoint}`)
  } catch (err) {
    log(`CDP connection deferred: ${err?.message ?? err}`)
  }
  if (disposed) return

  if (settings.autoLaunch) {
    cdp.on('disconnect', onDisconnect)
  }

  unregisterTools = await registerTools(ctx, { cdp, pages, config: settings }, log)
  if (disposed) unregisterTools()
}
