/**
 * `browser_snapshot` and `browser_act` — read the page as a numbered tree, then
 * act on the numbers.
 *
 * The snapshot assigns `@u<number>` handles to every actionable element and
 * keeps the handle → element map in the page. `browser_act` resolves a handle to
 * a real input event (CDP `Input` for clicks, keys, and hovers; in-page setters
 * for form values so frameworks observe the change). A navigation clears the
 * map, and a stale handle fails with an explicit "snapshot again" hint rather
 * than clicking something else.
 *
 * @module @local/browser-stack/tools/dom
 */

import { compact } from '../lib/format.js'
import { fill as fillScript, rectOf, scroll as scrollScript, selectOption, snapshot as snapshotScript } from '../lib/dom.js'

export const id = 'dom'

/** Key codes `press` understands, mapped to CDP key event fields. */
const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
}

/** Throw the shared "the page moved" error for a stale handle. */
function staleUid(uid) {
  return new Error(`uid ${uid} is no longer attached to the page; run browser_snapshot again`)
}

/**
 * Tool definitions contributed by this module.
 * @param {{ cdp: import('../lib/cdp/client.js').CdpClient, pages: import('../lib/page.js').BrowserPages }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ cdp, pages }) {
  const press = async (state, key) => {
    const mapped = KEYS[key]
    if (mapped === undefined) throw new Error(`press supports ${Object.keys(KEYS).join(', ')}; got ${key}`)
    const base = { key: mapped.key, code: mapped.code, windowsVirtualKeyCode: mapped.windowsVirtualKeyCode, nativeVirtualKeyCode: mapped.windowsVirtualKeyCode }
    await cdp.send('Input.dispatchKeyEvent', { type: mapped.text === undefined ? 'rawKeyDown' : 'keyDown', ...base, ...(mapped.text === undefined ? {} : { text: mapped.text }) }, { sessionId: state.sessionId })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, { sessionId: state.sessionId })
    return { ok: true }
  }

  const clickAt = async (state, point) => {
    const shared = { x: point.x, y: point.y, button: 'left', clickCount: 1 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' }, { sessionId: state.sessionId })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...shared }, { sessionId: state.sessionId })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...shared }, { sessionId: state.sessionId })
    return { ok: true }
  }

  return [{
    name: 'browser_snapshot',
    description:
      'Read the page as a numbered text tree of actionable elements (link, button, textbox, …) plus short text '
      + 'fragments. Each element gets an @u<number> handle for browser_act. Re-run it after a navigation or any '
      + 'change that replaces elements; stale handles are rejected.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
        max: { type: 'number', description: 'Maximum lines to emit, default 400.' },
        includeText: { type: 'boolean', description: 'Include static text fragments, default true.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        const head = `${value.title || '(untitled)'} — ${value.url}\n${value.count} actionable element(s)${value.truncated ? ', truncated' : ''}`
        return [{ type: 'text', text: value.text.length === 0 ? `${head}\n(no visible content)` : `${head}\n${value.text}` }]
      },
    },
    async execute(args) {
      const target = await pages.page(args.page)
      const state = await pages.state(target)
      const result = await pages.evaluate(state, snapshotScript, {
        max: Math.min(Math.max(Math.trunc(args.max ?? 400), 20), 1500),
        includeText: args.includeText !== false,
      })
      return compact({ ...result, page: args.page })
    },
  }, {
    name: 'browser_act',
    description:
      'Interact with the page using a handle from browser_snapshot: click, fill a form field, type text into the '
      + 'focused element, press a key, hover, scroll, or choose a select option. Clicks, hovers, and key presses go '
      + 'through real input events; fills fire the input and change events frameworks listen for.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['click', 'fill', 'type', 'press', 'hover', 'scroll', 'select'],
          description: 'What to do with the target.',
        },
        uid: { type: 'string', description: 'Handle from browser_snapshot, such as u12.' },
        text: { type: 'string', description: 'fill/type: the text to enter.' },
        key: { type: 'string', description: 'press: Enter, Tab, Escape, Backspace, Delete, arrows, PageUp, PageDown, Home, End, Space.' },
        value: { type: 'string', description: 'select: option value or visible label.' },
        x: { type: 'number', description: 'scroll: horizontal delta, default 0.' },
        y: { type: 'number', description: 'scroll: vertical delta, default 600.' },
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(args, value) {
        if (value.action === 'scroll') {
          const where = value.target === 'element' ? `uid ${args.uid}` : 'window'
          return [{ type: 'text', text: `scrolled ${where}${value.scrollY === undefined ? '' : ` to y=${value.scrollY}`}` }]
        }
        if (value.action === 'press') return [{ type: 'text', text: `pressed ${value.key}` }]
        const detail = value.value === undefined ? '' : ` → ${String(value.value).slice(0, 120)}`
        const failure = value.ok === false ? ` failed${value.error ? `: ${value.error}` : ''}` : ''
        return [{ type: 'text', text: `${value.action} ${value.uid ?? ''}${detail}${failure}` }]
      },
    },
    async execute(args) {
      const target = await pages.page(args.page)
      const state = await pages.state(target)
      const action = args.action

      if (action === 'press') {
        return compact({ action, key: args.key, ...(await press(state, args.key)) })
      }
      if (action === 'scroll') {
        const moved = await pages.evaluate(state, scrollScript, { uid: args.uid, x: args.x ?? 0, y: args.y ?? 600 })
        if (moved?.stale) throw staleUid(args.uid)
        return compact({ action, uid: args.uid, ...moved })
      }
      if (args.uid === undefined) throw new Error(`${action} needs a uid from browser_snapshot`)
      const point = await pages.evaluate(state, rectOf, { uid: args.uid })
      if (point?.ok === false) throw staleUid(args.uid)

      if (action === 'click') {
        return compact({ action, uid: args.uid, ...(await clickAt(state, point)), text: point.text })
      }
      if (action === 'hover') {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' }, { sessionId: state.sessionId })
        return compact({ action, uid: args.uid, ok: true })
      }
      if (action === 'fill') {
        const filled = await pages.evaluate(state, fillScript, { uid: args.uid, text: args.text ?? '' })
        if (filled?.stale) throw staleUid(args.uid)
        return compact({ action, uid: args.uid, ...filled })
      }
      if (action === 'type') {
        await clickAt(state, point)
        await cdp.send('Input.insertText', { text: args.text ?? '' }, { sessionId: state.sessionId })
        return compact({ action, uid: args.uid, ok: true, value: args.text })
      }
      if (action === 'select') {
        const chosen = await pages.evaluate(state, selectOption, { uid: args.uid, value: args.value ?? '' })
        if (chosen?.stale) throw staleUid(args.uid)
        return compact({ action, uid: args.uid, ...chosen })
      }
      throw new Error(`unsupported action ${action}`)
    },
  }]
}
