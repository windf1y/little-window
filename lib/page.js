/**
 * Page sessions and the network log.
 *
 * A page-scoped CDP command needs a flat session, and enabling `Page`,
 * `Network`, and `Runtime` on that session once is what makes navigation
 * waiting, snapshots, and the request log cheap. Sessions are kept per target
 * and dropped when the target goes away; requests are buffered in a bounded
 * ring so a long browsing session cannot grow without limit.
 *
 * @module @local/browser-stack/lib/page
 */

import { call, documentState } from './dom.js'

/** Pause helper. */
export function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/** The page-session registry and its tool-facing helpers. */
export class BrowserPages {
  #cdp
  #maxRequests
  #states = new Map()
  #bySession = new Map()
  #opening = new Map()
  #generation = 0
  #closed = false
  #onProtocolEvent = (event) => { this.#onEvent(event) }
  #onDisconnect = () => {
    this.#generation += 1
    this.#states.clear()
    this.#bySession.clear()
    this.#opening.clear()
  }

  /**
   * @param {import('./cdp/client.js').CdpClient} cdp - shared client.
   * @param {{ maxRequests?: number }} [options] - ring-buffer bound.
   */
  constructor(cdp, { maxRequests = 400 } = {}) {
    this.#cdp = cdp
    this.#maxRequests = Number.isFinite(maxRequests) && maxRequests >= 1 ? Math.trunc(maxRequests) : 400
    cdp.on('event', this.#onProtocolEvent)
    cdp.on('disconnect', this.#onDisconnect)
  }

  #addRequest(state, record) {
    state.byRequestId.set(record.requestId, record)
    state.requests.push(record)
    while (state.requests.length > this.#maxRequests) {
      const dropped = state.requests.shift()
      if (state.byRequestId.get(dropped.requestId) === dropped) state.byRequestId.delete(dropped.requestId)
    }
  }

  /** Buffer one protocol event into the owning page state. */
  #onEvent({ method, params, sessionId }) {
    if (method === 'Target.detachedFromTarget') {
      const detached = this.#bySession.get(params.sessionId)
      if (detached !== undefined) {
        this.#states.delete(detached.target.targetId)
        this.#bySession.delete(params.sessionId)
      }
      return
    }
    if (sessionId === undefined) return
    const state = this.#bySession.get(sessionId)
    if (state === undefined) return
    if (method === 'Network.requestWillBeSent') {
      const redirected = state.byRequestId.get(params.requestId)
      if (redirected && params.redirectResponse) {
        redirected.status = params.redirectResponse.status
        redirected.durationMs = Date.now() - redirected.startedAt
      }
      state.seq += 1
      const record = {
        id: state.seq,
        requestId: params.requestId,
        url: params.request.url,
        method: params.request.method,
        type: params.type,
        frameId: params.frameId,
        status: null,
        mimeType: null,
        startedAt: Date.now(),
        durationMs: null,
      }
      this.#addRequest(state, record)
      return
    }
    if (method === 'Network.responseReceived') {
      const record = state.byRequestId.get(params.requestId)
      if (record !== undefined) {
        record.status = params.response.status
        record.mimeType = params.response.mimeType
        record.fromCache = params.response.fromDiskCache === true
        return
      }
      state.seq += 1
      this.#addRequest(state, {
        id: state.seq,
        requestId: params.requestId,
        url: params.response.url,
        method: '',
        type: params.type,
        frameId: params.frameId,
        status: params.response.status,
        mimeType: params.response.mimeType,
        startedAt: Date.now(),
        durationMs: null,
      })
      return
    }
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      const record = state.byRequestId.get(params.requestId)
      if (record !== undefined) {
        record.durationMs = Date.now() - record.startedAt
        if (method === 'Network.loadingFailed') record.error = params.errorText
      }
      return
    }
    if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      state.mainFrameId = params.frame.id
      state.target.url = params.frame.url
    }
    if (method === 'Page.navigatedWithinDocument' && params.frameId === state.mainFrameId) {
      state.target.url = params.url
    }
  }

  #assertOpen() {
    if (this.#closed) throw new Error('page manager is closed')
  }

  async #createState(target, generation) {
    const sessionId = await this.#cdp.attach(target.targetId)
    if (this.#closed || generation !== this.#generation) throw new Error('page session invalidated; retry the operation')
    const state = { target, sessionId, seq: 0, requests: [], byRequestId: new Map() }
    this.#states.set(target.targetId, state)
    this.#bySession.set(sessionId, state)
    for (const domain of ['Page', 'Network', 'Runtime']) {
      try {
        await this.#cdp.send(`${domain}.enable`, {}, { sessionId })
      } catch {
        // Domains are best-effort; a refusal makes the dependent tool fail later.
      }
    }
    if (this.#closed || generation !== this.#generation || this.#states.get(target.targetId) !== state) {
      throw new Error('page session invalidated; retry the operation')
    }
    try {
      const { frameTree } = await this.#cdp.send('Page.getFrameTree', {}, { sessionId })
      state.mainFrameId = frameTree?.frame?.id
    } catch { /* Older targets may not expose a frame tree. */ }
    return state
  }

  /**
   * Every page target the browser currently has.
   * @returns {Promise<Array<Record<string, any>>>} page target infos.
   */
  async tabs() {
    return this.#cdp.pages()
  }

  /**
   * Resolve a page target from a tool argument.
   * @param {string|number|undefined} spec - page index, target id, or omitted.
   * @param {{ create?: boolean }} [options] - create an about:blank page when none exists.
   * @returns {Promise<Record<string, any>>} the page target.
   */
  async page(spec, { create = true } = {}) {
    let pages = await this.#cdp.pages()
    if (pages.length === 0 && create) {
      await this.#cdp.send('Target.createTarget', { url: 'about:blank', background: true })
      pages = await this.#cdp.pages()
    }
    if (pages.length === 0) throw new Error('the browser has no page target')
    if (spec === undefined || spec === null || spec === '') return pages[0]
    const text = String(spec)
    const byTarget = pages.find((page) => page.targetId === text)
    if (byTarget !== undefined) return byTarget
    const index = Number(text)
    if (Number.isInteger(index) && index >= 0 && index < pages.length) return pages[index]
    throw new Error(`no page matches ${text}; pages: ${pages.map((page, i) => `${i}:${page.url}`).join(' | ')}`)
  }

  /**
   * Attach (once) and return the live state for a target.
   * @param {Record<string, any>} target - page target.
   * @returns {Promise<{ target: Record<string, any>, sessionId: string, seq: number, requests: Array<Record<string, any>> }>} page state.
   */
  async state(target) {
    this.#assertOpen()
    const opening = this.#opening.get(target.targetId)
    if (opening !== undefined) return opening
    const existing = this.#states.get(target.targetId)
    if (existing !== undefined) {
      existing.target = target
      return existing
    }
    const pending = this.#createState(target, this.#generation).finally(() => {
      if (this.#opening.get(target.targetId) === pending) {
        this.#opening.delete(target.targetId)
      }
    })
    this.#opening.set(target.targetId, pending)
    return pending
  }

  /**
   * Evaluate a self-contained function inside the page.
   * @param {{ sessionId: string }} state - page state.
   * @param {Function} fn - self-contained function.
   * @param {unknown} [args] - single argument.
   * @param {{ awaitPromise?: boolean, timeoutMs?: number }} [options] - evaluation options.
   * @returns {Promise<any>} the function's value.
   */
  async evaluate(state, fn, args = {}, { awaitPromise = false, timeoutMs = 15000 } = {}) {
    const result = await this.#cdp.send('Runtime.evaluate', {
      expression: call(fn, args),
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    }, { sessionId: state.sessionId, timeoutMs })
    if (result.exceptionDetails !== undefined) {
      const detail = result.exceptionDetails
      const message = detail.exception?.description ?? detail.text ?? 'evaluation failed'
      throw new Error(message.split('\n')[0])
    }
    return result.result?.value
  }

  /**
   * Poll the document until it reaches a load state.
   * @param {{ sessionId: string }} state - page state.
   * @param {{ until?: 'complete'|'domcontentloaded', timeoutMs?: number }} [options] - target state.
   * @returns {Promise<Record<string, any>|null>} last observed state, or null on timeout.
   */
  async waitForReady(state, { until = 'complete', timeoutMs = 20000 } = {}) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const observed = await this.evaluate(state, documentState, {}, { timeoutMs: Math.max(1, Math.min(3000, deadline - Date.now())) })
        if (until === 'domcontentloaded' ? observed.readyState !== 'loading' : observed.readyState === 'complete') {
          return observed
        }
      } catch {
        // During navigation the execution context is destroyed; poll again.
      }
      await sleep(Math.max(0, Math.min(120, deadline - Date.now())))
    }
    return null
  }

  /**
   * Navigate and wait for the requested load state.
   * @param {{ sessionId: string }} state - page state.
   * @param {string} url - destination.
   * @param {{ waitUntil?: string, timeoutMs?: number }} [options] - wait policy.
   * @returns {Promise<Record<string, unknown>>} navigation outcome.
   */
  async navigate(state, url, { waitUntil = 'load', timeoutMs = 25000 } = {}) {
    return this.navigateCommand(state, 'Page.navigate', { url }, { waitUntil, timeoutMs, url })
  }

  /** Wait for a committed navigation before inspecting the new document. */
  async navigateCommand(state, method, params, { waitUntil = 'load', timeoutMs = 25000, url } = {}) {
    const deadline = Date.now() + timeoutMs
    let onEvent
    let timer
    const committed = waitUntil === 'none' ? null : new Promise((resolve) => {
      onEvent = (event) => {
        if (event.sessionId !== state.sessionId) return
        if ((event.method === 'Page.frameNavigated' && !event.params.frame.parentId)
            || (event.method === 'Page.navigatedWithinDocument' && event.params.frameId === state.mainFrameId)) {
          resolve(true)
        }
      }
      this.#cdp.on('event', onEvent)
      timer = setTimeout(() => resolve(false), timeoutMs)
    })
    try {
      const result = await this.#cdp.send(method, params, { sessionId: state.sessionId, timeoutMs })
      if (result.errorText !== undefined) return { ok: false, error: result.errorText, url }
      if (committed === null) return { ok: true, url, loaderId: result.loaderId }
      const observed = await committed ? await this.waitForReady(state, {
        until: waitUntil === 'domcontentloaded' ? 'domcontentloaded' : 'complete',
        timeoutMs: Math.max(0, deadline - Date.now()),
      }) : null
      return observed === null
        ? { ok: true, url, warning: `document did not reach ${waitUntil} within ${timeoutMs}ms` }
        : { ok: true, url: observed.url, title: observed.title }
    } finally {
      clearTimeout(timer)
      if (onEvent) this.#cdp.off('event', onEvent)
    }
  }

  /**
   * The buffered requests of one page.
   * @param {{ requests: Array<Record<string, any>> }} state - page state.
   * @param {{ filter?: string, limit?: number, onlyDocument?: boolean }} [options] - filtering.
   * @returns {Array<Record<string, any>>} matching requests, newest last.
   */
  requests(state, { filter = '', limit = 50, onlyDocument = false } = {}) {
    const wanted = filter.toLowerCase()
    return state.requests
      .filter((record) => wanted === '' || record.url.toLowerCase().includes(wanted))
      .filter((record) => !onlyDocument || (record.type === 'Document' && record.frameId === state.mainFrameId))
      .slice(-limit)
  }

  /** Drop buffered requests for one page. */
  clearRequests(state) {
    state.requests.length = 0
    state.byRequestId.clear()
  }

  /** Detach every session and forget the buffers. */
  async close() {
    if (this.#closed) return
    this.#closed = true
    this.#generation += 1
    this.#cdp.off('event', this.#onProtocolEvent)
    this.#cdp.off('disconnect', this.#onDisconnect)
    for (const state of this.#states.values()) {
      try {
        if (this.#cdp.connected) await this.#cdp.detach(state.sessionId)
      } catch {
        // A closed target has nothing to detach.
      }
    }
    this.#states.clear()
    this.#bySession.clear()
    this.#opening.clear()
  }
}
