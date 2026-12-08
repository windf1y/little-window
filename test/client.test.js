import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { CdpClient, CdpError, fetchJson } from '../lib/cdp/client.js'

async function server(t, handler) {
  const http = createServer(handler)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => new Promise((resolve) => http.close(resolve)))
  return `http://127.0.0.1:${http.address().port}`
}

test('HTTP discovery reports bad status, JSON, and truncated bodies', async (t) => {
  const endpoint = await server(t, (req, res) => {
    if (req.url === '/status') { res.writeHead(403); res.end('no') }
    else if (req.url === '/broken') { res.writeHead(200, { 'Content-Length': '100' }); res.write('{'); setImmediate(() => res.destroy()) }
    else res.end('not JSON')
  })
  await assert.rejects(fetchJson(`${endpoint}/status`), /HTTP 403/)
  await assert.rejects(fetchJson(`${endpoint}/json`), /invalid JSON/)
  await assert.rejects(fetchJson(`${endpoint}/broken`), CdpError)
})

test('client routes replies, errors, timeouts, and closes pending calls', async (t) => {
  const sockets = []
  class FakeSocket extends EventTarget {
    readyState = 0
    constructor() {
      super()
      sockets.push(this)
      queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')) })
    }
    send(text) {
      const call = JSON.parse(text)
      if (call.method === 'Slow') return
      const message = call.method === 'Bad'
        ? { id: call.id, error: { code: -1, message: 'refused' } }
        : { id: call.id, result: { method: call.method } }
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })))
    }
    close() {
      this.readyState = 3
      queueMicrotask(() => this.dispatchEvent(new Event('close')))
    }
  }
  const real = globalThis.WebSocket
  globalThis.WebSocket = FakeSocket
  t.after(() => { globalThis.WebSocket = real })
  const endpoint = await server(t, (_req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://test.invalid' })))
  const cdp = new CdpClient({ endpoint, commandTimeoutMs: 20 })
  t.after(() => cdp.close())
  await Promise.all([cdp.connect(), cdp.connect()])
  assert.equal(sockets.length, 1)
  assert.deepEqual(await cdp.send('Good'), { method: 'Good' })
  await assert.rejects(cdp.send('Bad'), (err) => err.code === -1 && err.method === 'Bad')
  await assert.rejects(cdp.send('Slow'), /timed out/)
  const pending = cdp.send('Slow')
  await Promise.resolve()
  const rejected = assert.rejects(pending, /closed/)
  await cdp.close()
  await rejected
  await cdp.connect()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(cdp.connected, true, 'late close of the previous socket must not close the new one')
})

test('closing during discovery cancels the connection', async (t) => {
  let release
  const requestStarted = new Promise((resolve) => { release = resolve })
  let respond
  const endpoint = await server(t, (_req, res) => {
    respond = () => res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://test.invalid' }))
    release()
  })
  const cdp = new CdpClient({ endpoint })
  const rejected = assert.rejects(cdp.connect(), /cancelled/)
  await requestStarted
  await cdp.close()
  respond()
  await rejected
  assert.equal(cdp.connected, false)
})
