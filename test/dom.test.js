import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { call, snapshot, rectOf, fill } from '../lib/dom.js'

function element(tagName, children = [], props = {}) {
  return {
    tagName, children, isConnected: true, tabIndex: -1,
    getAttribute: () => null, hasAttribute: () => false,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 30 }),
    scrollIntoView() {},
    ...props,
  }
}

test('snapshot finds nested inputs, hides password text, and invalidates previous handles', () => {
  const input = element('INPUT', [], { type: 'password', value: 'secret-value' })
  const context = {
    window: {}, document: { body: element('BODY', [element('LABEL', [input], { innerText: 'Password' })]), title: 'Test' },
    location: { href: 'http://test.invalid' },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  }
  const first = runInNewContext(call(snapshot, { max: 100 }), context)
  assert.equal(first.count, 2)
  assert.ok(!first.text.includes('secret-value'))
  const uid = [...context.window.__dshNodes.map.keys()][0]
  runInNewContext(call(snapshot, { max: 100 }), context)
  assert.equal(runInNewContext(call(rectOf, { uid }), context).stale, true)
  const labelUid = [...context.window.__dshNodes.map.keys()][0]
  const result = runInNewContext(call(fill, { uid: labelUid, text: 'text' }), context)
  assert.equal(result.ok, false)
  assert.match(result.error, /requires an input/)
})
