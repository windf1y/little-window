import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../index.js'
import { buildArgs, portOf } from '../lib/cdp/chrome.js'
import { compact, maskValue } from '../lib/format.js'
import { BrowserPages } from '../lib/page.js'
import { tools as visionTools } from '../tools/vision.js'
import { tools as pageTools } from '../tools/pages.js'
import { tools as rawTools } from '../tools/cdp-call.js'
import { registerTools } from '../tools/index.js'

class FakeCdp extends EventEmitter {
  connected = true
  attaches = 0
  detached = []
  async attach() { await Promise.resolve(); return `session-${++this.attaches}` }
  async detach(id) { this.detached.push(id) }
  async send(method) {
    return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main' } } } : {}
  }
}

test('configuration uses home-relative paths and rejects invalid values', () => {
  const config = normalizeConfig({ userDataDir: null, shotDir: null, maxRequests: 0.5, commandTimeoutMs: Infinity })
  assert.equal(config.userDataDir, join(homedir(), '.cache', 'dsh-cdp', 'chrome-profile'))
  assert.equal(config.shotDir, join(homedir(), '.cache', 'dsh-cdp', 'shots'))
  assert.equal(config.maxRequests, 400)
  assert.equal(config.commandTimeoutMs, 30000)
  assert.equal(normalizeConfig({ maxRequests: 2.9 }).maxRequests, 2)
  assert.throws(() => normalizeConfig({ endpoint: 'file:///tmp' }), /http/)
  assert.equal(portOf('http://localhost'), '80')
  assert.equal(portOf('https://localhost'), '443')
  const args = buildArgs(config)
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'))
  assert.ok(!args.includes('--remote-allow-origins=*'))
})

test('short secrets stay fully masked and compact returns lossless JSON', () => {
  for (const value of ['123456789', '1234567890']) assert.match(maskValue(value), /^\*+$/)
  assert.equal(maskValue('12345678901'), '123456…8901')
  const value = compact({ a: undefined, b: Infinity, c: [undefined, NaN, -Infinity, { d: undefined, e: 2 }] })
  assert.deepEqual(value, { c: [null, null, null, { e: 2 }] })
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value)
})

test('page sessions share concurrent attachment and invalidate on detach/disconnect', async () => {
  const cdp = new FakeCdp()
  const pages = new BrowserPages(cdp)
  const target = { targetId: 'target' }
  const states = await Promise.all([pages.state(target), pages.state(target), pages.state(target)])
  assert.equal(cdp.attaches, 1)
  assert.equal(states[0], states[2])
  cdp.emit('event', { method: 'Target.detachedFromTarget', params: { sessionId: states[0].sessionId } })
  const next = await pages.state(target)
  assert.notEqual(next.sessionId, states[0].sessionId)
  cdp.emit('disconnect')
  assert.notEqual((await pages.state(target)).sessionId, next.sessionId)
  await pages.close()
  assert.equal(cdp.listenerCount('event'), 0)
  assert.equal(cdp.listenerCount('disconnect'), 0)
  await assert.rejects(pages.state(target), /closed/)
})

test('network log bounds orphan responses and tracks redirects without dropping active records', async () => {
  const cdp = new FakeCdp()
  const pages = new BrowserPages(cdp, { maxRequests: 2 })
  const state = await pages.state({ targetId: 'target' })
  const emit = (method, params) => cdp.emit('event', { method, params, sessionId: state.sessionId })
  for (let i = 0; i < 4; i++) {
    emit('Network.responseReceived', { requestId: String(i), type: 'Document', frameId: i === 3 ? 'child' : 'main', response: { url: `http://example.invalid/${i}`, status: 200 } })
  }
  assert.equal(state.requests.length, 2)
  assert.equal(state.byRequestId.size, 2)
  assert.equal(pages.requests(state, { onlyDocument: true }).length, 1)
  emit('Network.requestWillBeSent', { requestId: 'redirect', request: { url: 'http://example.invalid/start', method: 'GET' } })
  emit('Network.requestWillBeSent', { requestId: 'redirect', redirectResponse: { status: 302 }, request: { url: 'http://example.invalid/end', method: 'GET' } })
  emit('Network.requestWillBeSent', { requestId: 'other', request: { url: 'http://example.invalid/other', method: 'GET' } })
  emit('Network.responseReceived', { requestId: 'redirect', response: { status: 200 } })
  assert.equal(state.requests.find((r) => r.url.endsWith('/end')).status, 200)
  emit('Network.loadingFailed', { requestId: 'other', errorText: 'failed' })
  assert.equal(state.requests.at(-1).error, 'failed')
  pages.clearRequests(state)
  assert.equal(state.byRequestId.size, 0)
  await pages.close()
})

test('navigation waits for the new document and removes temporary listeners', async () => {
  const cdp = new FakeCdp()
  const pages = new BrowserPages(cdp)
  const state = await pages.state({ targetId: 'target' })
  let committed = false
  cdp.send = async (method) => {
    if (method === 'Page.reload') {
      setTimeout(() => {
        committed = true
        cdp.emit('event', { method: 'Page.frameNavigated', params: { frame: { id: 'main', url: 'http://new.invalid' } }, sessionId: state.sessionId })
      }, 15)
      return {}
    }
    assert.ok(committed, 'must not inspect the old complete document')
    return { result: { value: { readyState: 'complete', url: 'http://new.invalid', title: 'New' } } }
  }
  assert.equal((await pages.navigateCommand(state, 'Page.reload', {}, { timeoutMs: 200 })).title, 'New')
  assert.equal(cdp.listenerCount('event'), 1)
  cdp.send = async () => ({})
  assert.ok((await pages.navigateCommand(state, 'Page.reload', {}, { timeoutMs: 10 })).warning)
  assert.equal(cdp.listenerCount('event'), 1)
  await pages.close()
})

test('opening duplicate URLs identifies the tab returned by CDP', async () => {
  const cdp = { send: async () => ({ targetId: 'new' }) }
  const pages = { tabs: async () => [{ targetId: 'old', url: 'about:blank' }, { targetId: 'new', url: 'about:blank' }] }
  const tool = pageTools({ cdp, pages })[0]
  const result = await tool.execute({ action: 'new' })
  assert.equal(result.page, 1)
  assert.equal(result.targetId, 'new')
})

test('raw page commands preserve the caller deadline', async () => {
  const cdp = { sendToPage: async (...args) => { assert.equal(args[3].timeoutMs, 42); return { ok: true } } }
  const result = await rawTools({ cdp })[0].execute({ method: 'Runtime.evaluate', page: '0', timeoutMs: 42 })
  assert.equal(result.result.ok, true)
})

test('viewport screenshots return dimensions, allow zero quality, and use distinct files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'browser-stack-shots-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const calls = []
  const cdp = { send: async (_method, params) => { calls.push(params); return { data: Buffer.from('image').toString('base64') } } }
  const pages = { page: async () => ({}), state: async () => ({ target: { url: 'about:blank' } }), evaluate: async () => ({ width: 640, height: 480 }) }
  const tool = visionTools({ cdp, pages, config: { shotDir: dir } })[0]
  const [first, second] = await Promise.all([tool.execute({}), tool.execute({ format: 'webp', quality: 0 })])
  assert.equal(first.width, 640)
  assert.equal(first.height, 480)
  assert.notEqual(first.path, second.path)
  assert.equal(calls[1].quality, 0)
  assert.equal(await readFile(first.path, 'utf8'), 'image')
})

test('all nine tools register and dispose', async () => {
  const names = []
  let disposed = 0
  const unregister = await registerTools({ tools: { register(tool) { names.push(tool.name); return () => { disposed++ } } } }, {})
  assert.equal(names.length, 9)
  assert.equal(new Set(names).size, 9)
  unregister()
  assert.equal(disposed, 9)
})
