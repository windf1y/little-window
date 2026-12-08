/**
 * Minimal Chrome DevTools Protocol client.
 *
 * The connection is browser-level: one WebSocket to the target named by
 * `GET /json/version` on the debugging endpoint (`http://127.0.0.1:9222` by
 * default). Page-scoped commands go through a flat session attached with
 * `Target.attachToTarget`, so a caller can keep several sessions alive and
 * still share one socket.
 *
 * No dependencies: `node:http` discovers the WebSocket URL, and the runtime's
 * global `WebSocket` carries the protocol.
 *
 * @module @local/browser-stack/lib/cdp/client
 */

import { EventEmitter } from 'node:events'
import { request } from 'node:http'
import { request as requestHttps } from 'node:https'

const WS_OPEN = 1

/** Error raised by every failure this client owns. */
export class CdpError extends Error {
  /**
   * @param {string} message - human-readable failure text.
   * @param {{ code?: number, data?: unknown, method?: string, cause?: unknown }} [options] - protocol detail.
   */
  constructor(message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'CdpError'
    this.code = options.code
    this.data = options.data
    this.method = options.method
  }
}

/**
 * Read one JSON document over HTTP.
 * @param {string} url - absolute URL.
 * @param {{ timeoutMs?: number }} [options] - per-request deadline.
 * @returns {Promise<any>} parsed body.
 */
export function fetchJson(url, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const transport = new URL(url).protocol === 'https:' ? requestHttps : request
    const req = transport(url, { method: 'GET', timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('error', (err) => reject(new CdpError(`cannot read ${url}: ${err.message}`, { cause: err })))
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new CdpError(`HTTP ${res.statusCode} from ${url}`))
          return
        }
        try {
          resolve(JSON.parse(body))
        } catch (err) {
          reject(new CdpError(`invalid JSON from ${url}: ${err.message}`, { cause: err }))
        }
      })
    })
    req.on('timeout', () => req.destroy(new CdpError(`timeout after ${timeoutMs}ms: ${url}`)))
    req.on('error', (err) => reject(err instanceof CdpError ? err : new CdpError(`cannot reach ${url}: ${err.message}`, { cause: err })))
    req.end()
  })
}

/** Decode one WebSocket frame payload to text. */
function frameText(data) {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data)
  return String(data)
}

/** The protocol facade every tool in this package builds on. */
export class CdpClient extends EventEmitter {
  #endpoint
  #connectTimeoutMs
  #commandTimeoutMs
  #ws = null
  #opening = null
  #nextId = 1
  #pending = new Map()
  #version = null
  #generation = 0
  #connectingWs = null

  /**
   * @param {{ endpoint?: string, connectTimeoutMs?: number, commandTimeoutMs?: number }} [options] - endpoint and deadlines.
   */
  constructor({ endpoint = 'http://127.0.0.1:9222', connectTimeoutMs = 8000, commandTimeoutMs = 30000 } = {}) {
    super()
    this.#endpoint = String(endpoint).replace(/\/+$/, '')
    this.#connectTimeoutMs = connectTimeoutMs
    this.#commandTimeoutMs = commandTimeoutMs
  }

  /** Debugging endpoint, without a trailing slash. */
  get endpoint() {
    return this.#endpoint
  }

  /** Whether the socket is currently open. */
  get connected() {
    return this.#ws !== null && this.#ws.readyState === WS_OPEN
  }

  /** Browser identity reported by `GET /json/version`, once connected. */
  get version() {
    return this.#version
  }

  /**
   * Open the socket if it is not open yet. Concurrent callers share one attempt.
   * @returns {Promise<CdpClient>} this client.
   */
  async connect() {
    if (this.connected) return this
    if (this.#opening !== null) return this.#opening
    const opening = this.#open(this.#generation).finally(() => {
      if (this.#opening === opening) this.#opening = null
    })
    this.#opening = opening
    return this.#opening
  }

  /** Establish the socket and install frame handlers. */
  async #open(generation) {
    if (typeof WebSocket !== 'function') {
      throw new CdpError('this runtime has no global WebSocket; CDP needs one')
    }
    const info = await fetchJson(`${this.#endpoint}/json/version`, { timeoutMs: this.#connectTimeoutMs })
    if (generation !== this.#generation) throw new CdpError('CDP connection cancelled')
    const url = info.webSocketDebuggerUrl
    if (typeof url !== 'string' || url.length === 0) {
      throw new CdpError(`${this.#endpoint}/json/version returned no webSocketDebuggerUrl`)
    }
    const version = {
      browser: info.Browser,
      protocolVersion: info['Protocol-Version'],
      userAgent: info['User-Agent'],
      webSocketDebuggerUrl: url,
    }
    const ws = new WebSocket(url)
    this.#connectingWs = ws
    try {
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer)
          ws.removeEventListener('open', onOpen)
          ws.removeEventListener('error', onError)
          ws.removeEventListener('close', onClose)
        }
        const onOpen = () => { cleanup(); resolve() }
        const onError = (event) => {
          cleanup()
          reject(new CdpError(`WebSocket error while connecting to ${url}: ${event?.message ?? 'unknown'}`))
        }
        const onClose = () => { cleanup(); reject(new CdpError('CDP socket closed while connecting')) }
        const timer = setTimeout(() => {
          cleanup()
          try { ws.close() } catch { /* already closing */ }
          reject(new CdpError(`WebSocket open timed out after ${this.#connectTimeoutMs}ms`))
        }, this.#connectTimeoutMs)
        ws.addEventListener('open', onOpen)
        ws.addEventListener('error', onError)
        ws.addEventListener('close', onClose)
      })
    } catch (err) {
      try { ws.close() } catch { /* already closing */ }
      throw err
    } finally {
      if (this.#connectingWs === ws) this.#connectingWs = null
    }
    if (generation !== this.#generation || ws.readyState !== WS_OPEN) {
      try { ws.close() } catch { /* already closing */ }
      throw new CdpError('CDP connection cancelled')
    }
    ws.addEventListener('message', (event) => {
      if (this.#ws === ws) this.#onFrame(event.data)
    })
    ws.addEventListener('close', () => {
      if (this.#ws !== ws) return
      this.#ws = null
      this.#version = null
      this.#failPending(new CdpError('CDP socket closed'))
      this.emit('disconnect')
    })
    this.#ws = ws
    this.#version = version
    this.emit('connect', this.#version)
    return this
  }

  /** Route one protocol frame to a pending command or to event listeners. */
  #onFrame(data) {
    let message
    try {
      message = JSON.parse(frameText(data))
    } catch {
      return
    }
    if (message === null || typeof message !== 'object') return
    if (message.id !== undefined && message.id !== null) {
      const entry = this.#pending.get(message.id)
      if (entry === undefined) return
      this.#pending.delete(message.id)
      clearTimeout(entry.timer)
      if (message.error) {
        entry.reject(new CdpError(`${entry.method} failed: ${message.error.message}`, {
          code: message.error.code,
          data: message.error.data,
          method: entry.method,
        }))
      } else {
        entry.resolve(message.result ?? {})
      }
      return
    }
    if (typeof message.method === 'string') {
      const event = { method: message.method, params: message.params ?? {}, sessionId: message.sessionId }
      this.emit('event', event)
      this.emit(message.method, event.params, event.sessionId)
    }
  }

  /** Reject every in-flight command with one error. */
  #failPending(error) {
    for (const [id, entry] of this.#pending) {
      clearTimeout(entry.timer)
      this.#pending.delete(id)
      entry.reject(error)
    }
  }

  /**
   * Send one protocol command.
   * @param {string} method - protocol method such as `Network.getAllCookies`.
   * @param {Record<string, unknown>} [params] - command parameters.
   * @param {{ sessionId?: string, timeoutMs?: number }} [options] - target session and deadline.
   * @returns {Promise<any>} the command result.
   */
  async send(method, params = {}, options = {}) {
    if (typeof method !== 'string' || method.length === 0) {
      throw new CdpError('send(method) needs a protocol method name')
    }
    const { sessionId, timeoutMs = this.#commandTimeoutMs } = options
    await this.connect()
    const ws = this.#ws
    if (ws === null) throw new CdpError(`not connected to ${this.#endpoint}`)
    const id = this.#nextId++
    const payload = { id, method, params }
    if (sessionId !== undefined) payload.sessionId = sessionId
    const text = JSON.stringify(payload)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new CdpError(`${method} timed out after ${timeoutMs}ms`, { method }))
      }, timeoutMs)
      this.#pending.set(id, { resolve, reject, method, timer })
      try {
        ws.send(text)
      } catch (err) {
        clearTimeout(timer)
        this.#pending.delete(id)
        reject(new CdpError(`cannot send ${method}: ${err.message}`, { method, cause: err }))
      }
    })
  }

  /**
   * Attach to a target and return its flat session id.
   * @param {string} targetId - target id from {@link CdpClient.targets}.
   * @returns {Promise<string>} session id for page-scoped commands.
   */
  async attach(targetId) {
    const result = await this.send('Target.attachToTarget', { targetId, flatten: true })
    return result.sessionId
  }

  /**
   * Detach one flat session.
   * @param {string} sessionId - session id returned by {@link CdpClient.attach}.
   * @returns {Promise<void>} settles when the detach is acknowledged.
   */
  async detach(sessionId) {
    try {
      await this.send('Target.detachFromTarget', { sessionId })
    } catch {
      // A target that already closed has nothing left to detach.
    }
  }

  /**
   * List every target the browser knows.
   * @returns {Promise<Array<Record<string, any>>>} target infos.
   */
  async targets() {
    const result = await this.send('Target.getTargets')
    return result.targetInfos ?? []
  }

  /**
   * List page targets only.
   * @returns {Promise<Array<Record<string, any>>>} page target infos.
   */
  async pages() {
    const targets = await this.targets()
    return targets.filter((target) => target.type === 'page')
  }

  /**
   * Run a command inside a page session, attaching on demand.
   * @param {string} pageIdOrTargetId - numeric page id or target id.
   * @param {string} method - protocol method.
   * @param {Record<string, unknown>} [params] - command parameters.
   * @param {{ timeoutMs?: number }} [options] - command deadline.
   * @returns {Promise<any>} the command result.
   */
  async sendToPage(pageIdOrTargetId, method, params = {}, options = {}) {
    const target = await this.#resolveTarget(pageIdOrTargetId)
    const sessionId = await this.attach(target.targetId)
    try {
      return await this.send(method, params, { ...options, sessionId })
    } finally {
      await this.detach(sessionId)
    }
  }

  /**
   * Resolve a page index or a raw target id.
   * @param {string|number} pageIdOrTargetId - identifier to resolve.
   * @returns {Promise<Record<string, any>>} the matching page target.
   */
  async #resolveTarget(pageIdOrTargetId) {
    const pages = await this.pages()
    if (pages.length === 0) throw new CdpError('the browser has no page target to attach to')
    const asText = String(pageIdOrTargetId)
    const byTarget = pages.find((page) => page.targetId === asText)
    if (byTarget !== undefined) return byTarget
    const index = Number(asText)
    if (Number.isInteger(index) && index >= 0 && index < pages.length) return pages[index]
    throw new CdpError(`no page matches ${asText}; pages: ${pages.map((page, i) => `${i}:${page.targetId}`).join(', ')}`)
  }

  /**
   * Close the socket and reject in-flight commands.
   * @returns {Promise<void>} settles after the socket is closed.
   */
  async close() {
    this.#generation += 1
    this.#opening = null
    const connecting = this.#connectingWs
    this.#connectingWs = null
    if (connecting !== null) {
      try { connecting.close() } catch { /* already closing */ }
    }
    const ws = this.#ws
    this.#ws = null
    this.#version = null
    this.#failPending(new CdpError('CDP client closed'))
    if (ws === null) return
    this.emit('disconnect')
    try {
      ws.close()
    } catch {
      // Already closed.
    }
  }
}
