import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, normalizeConfig } from '../index.js'
import { CdpClient, ensureChrome, getCdp } from '../lib/cdp/index.js'
import { BrowserPages, sleep } from '../lib/page.js'
import { registerTools } from '../tools/index.js'

test('nine tools and disposal work against an isolated headless Chrome', { skip: !process.env.CDP_TEST_CHROME, timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'browser-stack-integration-'))
  const http = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><title>${req.url === '/second' ? 'Second' : 'First'}</title>
      <label>Message <input id="message"></label>
      <input type="password" value="hidden-password-value">
      <button onclick="document.title='Clicked'">Click me</button>
      <select><option value="a">Alpha</option><option value="b">Beta</option></select>
      <div style="height:1200px">Long page</div>`)
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const origin = `http://127.0.0.1:${http.address().port}`
  // Reserve a second ephemeral port, then release it for our Chrome only.
  const reservation = createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const config = normalizeConfig({
    chromePath: process.env.CDP_TEST_CHROME,
    endpoint: `http://127.0.0.1:${port}`,
    userDataDir: join(dir, 'profile'), shotDir: join(dir, 'shots'), headless: true,
  })
  const cdp = new CdpClient(config)
  const pages = new BrowserPages(cdp)
  let launched
  t.after(async () => {
    await pages.close()
    if (launched?.launched) {
      try { await cdp.send('Browser.close') } catch { /* Chrome can close before replying. */ }
    }
    await cdp.close()
    await new Promise((resolve) => http.close(resolve))
    // Windows may briefly keep the profile locked while Chrome exits.
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  launched = await ensureChrome(config)
  assert.equal(launched.launched, true)
  const tools = new Map()
  const dispose = await registerTools({ tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } } }, { cdp, pages, config })
  const run = (name, args = {}) => tools.get(name).execute(args)
  const opened = await run('browser_pages', { action: 'new', url: 'about:blank' })
  const page = opened.targetId
  const navigated = await run('browser_navigate', { page, url: origin })
  assert.equal(navigated.title, 'First')
  assert.equal(navigated.warning, undefined)
  const snapshot = await run('browser_snapshot', { page })
  assert.ok(!snapshot.text.includes('hidden-password-value'))
  const inputUid = snapshot.text.match(/textbox "" @(u\d+)/)[1]
  assert.equal((await run('browser_act', { page, action: 'fill', uid: inputUid, text: 'hello' })).ok, true)
  assert.equal((await run('browser_eval', { page, expression: 'document.querySelector("#message").value' })).result, 'hello')
  const buttonUid = snapshot.text.match(/button "Click me" @(u\d+)/)[1]
  await run('browser_act', { page, action: 'click', uid: buttonUid })
  assert.equal((await run('browser_eval', { page, expression: 'document.title' })).result, 'Clicked')
  for (const fullPage of [false, true]) {
    const shot = await run('browser_screenshot', { page, fullPage })
    const data = await readFile(shot.path)
    assert.equal(data.readUInt32BE(16), shot.width)
    assert.equal(data.readUInt32BE(20), shot.height)
  }
  assert.equal((await run('browser_cookies', { page, action: 'set', url: origin, name: 'test', value: '123456789', httpOnly: true })).ok, true)
  const cookies = await run('browser_cookies', { page, action: 'list', name: 'test' })
  assert.equal(cookies.cookies[0].value, '*********')
  assert.equal(cookies.cookies[0].httpOnly, true)
  await run('browser_cookies', { page, action: 'delete', url: origin, name: 'test' })
  assert.equal((await run('browser_cookies', { page, action: 'list', name: 'test' })).total, 0)
  assert.ok((await run('browser_network', { page, action: 'list', onlyDocument: true })).requests.length > 0)
  assert.ok((await run('cdp_call', { method: 'Browser.getVersion' })).result.product)
  await run('browser_navigate', { page, url: `${origin}/second` })
  assert.equal((await run('browser_navigate', { page, action: 'back' })).title, 'Clicked')
  assert.equal((await run('browser_navigate', { page, action: 'forward' })).title, 'Second')
  assert.equal((await run('browser_navigate', { page, action: 'reload', waitUntil: 'domcontentloaded' })).title, 'Second')
  const previous = await pages.state(await pages.page(page))
  await cdp.close()
  const next = await pages.state(await pages.page(page))
  assert.notEqual(next.sessionId, previous.sessionId)
  assert.equal((await run('browser_eval', { page, expression: 'document.title' })).result, 'Second')
  await run('browser_pages', { action: 'close', page })
  dispose()

  // An explicit plugin shutdown must cancel the already scheduled reconnect.
  let onDispose
  let removed = 0
  await apply({
    logger: { info() {} },
    on(event, callback) { if (event === 'dispose') onDispose = callback },
    tools: { register() { return () => { removed++ } } },
  }, config)
  const shared = getCdp()
  await shared.close()
  await onDispose()
  await sleep(1700)
  assert.equal(shared.connected, false)
  assert.equal(shared.listenerCount('disconnect'), 0)
  assert.equal(removed, 9)
})
