/**
 * Chrome lifecycle for the CDP toolkit: probe the debugging endpoint, launch a
 * Chrome that exposes it, and report what happened.
 *
 * Browser launch settings are owned by this package. Existing browsers can
 * also be reused without changing their process or profile.
 *
 * @module @local/browser-stack/lib/cdp/chrome
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fetchJson } from './client.js'

/** Pause helper. */
function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * Read the endpoint's identity, or null when nothing is listening.
 * @param {string} endpoint - debugging endpoint base URL.
 * @param {number} [timeoutMs] - probe deadline.
 * @returns {Promise<Record<string, any> | null>} `/json/version` payload.
 */
export async function probeChrome(endpoint, timeoutMs = 1500) {
  try {
    return await fetchJson(`${endpoint.replace(/\/+$/, '')}/json/version`, { timeoutMs })
  } catch {
    return null
  }
}

/**
 * Extract the debugging port from an endpoint URL.
 * @param {string} endpoint - endpoint base URL.
 * @returns {string} port text.
 */
export function portOf(endpoint) {
  const url = new URL(endpoint)
  return url.port || (url.protocol === 'https:' ? '443' : '80')
}

/**
 * Compose the Chrome command line for one configuration.
 * @param {Record<string, any>} config - normalized toolkit configuration.
 * @returns {string[]} arguments, excluding the executable.
 */
export function buildArgs(config) {
  const args = [
    `--remote-debugging-port=${portOf(config.endpoint)}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${config.userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    // Compatibility flag; this does not guarantee undetectable automation.
    '--disable-blink-features=AutomationControlled',
  ]
  if (config.headless) args.push('--headless=new')
  if (typeof config.windowSize === 'string' && config.windowSize.length > 0) {
    args.push(`--window-size=${config.windowSize}`)
  }
  for (const extra of config.extraArgs) args.push(extra)
  args.push('about:blank')
  return args
}

/**
 * Ensure a debuggable Chrome is running.
 *
 * Reuses whatever already listens on the endpoint; otherwise launches the
 * configured executable detached, so it outlives this plugin, and waits for the
 * endpoint to answer.
 *
 * @param {Record<string, any>} config - normalized toolkit configuration.
 * @param {(message: string) => void} [log] - progress sink.
 * @returns {Promise<{ launched: boolean, pid?: number, version?: string }>} what happened.
 */
export async function ensureChrome(config, log = () => {}) {
  const existing = await probeChrome(config.endpoint, config.probeTimeoutMs)
  if (existing !== null) {
    log(`reusing Chrome on ${config.endpoint} (${existing.Browser ?? 'unknown version'})`)
    return { launched: false, version: existing.Browser }
  }
  if (!config.autoLaunch) {
    throw new Error(`Chrome is not listening on ${config.endpoint} and autoLaunch is false`)
  }
  const endpoint = new URL(config.endpoint)
  if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname)
      || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.username || endpoint.password) {
    throw new Error('autoLaunch needs a local http://127.0.0.1:<port> or http://localhost:<port> endpoint')
  }
  if (!existsSync(config.chromePath)) {
    throw new Error(`Chrome executable not found: ${config.chromePath}`)
  }
  const args = buildArgs(config)
  log(`launching ${config.chromePath} with ${args.filter((a) => a.startsWith('--remote-debugging-port')).join(' ')}`)
  const child = spawn(config.chromePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  let launchError = null
  child.on('error', (err) => { launchError = err })
  child.unref()
  const deadline = Date.now() + config.launchTimeoutMs
  while (Date.now() < deadline) {
    await sleep(250)
    if (launchError !== null) throw new Error(`Chrome launch failed: ${launchError.message}`, { cause: launchError })
    const info = await probeChrome(config.endpoint, 1000)
    if (info !== null) {
      log(`Chrome ready on ${config.endpoint} (pid ${child.pid})`)
      return { launched: true, pid: child.pid, version: info.Browser }
    }
    if (child.exitCode !== null && child.exitCode !== 0) {
      throw new Error(
        `Chrome exited with code ${child.exitCode} without opening ${config.endpoint}; `
        + `another Chrome probably owns ${config.userDataDir}`,
      )
    }
  }
  throw new Error(
    `Chrome was started (pid ${child.pid}) but ${config.endpoint} did not answer within `
    + `${config.launchTimeoutMs}ms; another Chrome probably owns ${config.userDataDir}`,
  )
}
