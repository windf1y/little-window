/**
 * In-page scripts.
 *
 * Each exported function is serialized with {@link call} and evaluated inside
 * the page, so they must stay self-contained: no imports, no closures over
 * module scope, and every argument arrives through the single parameter object.
 *
 * `snapshot` is the only one that writes state: it rebuilds `window.__dshNodes`,
 * a uid → element map that `act` and `screenshot` resolve. A navigation or
 * reload drops that map, which is why a stale uid reports "run browser_snapshot
 * again" instead of silently clicking the wrong thing.
 *
 * @module @local/browser-stack/lib/dom
 */

/**
 * Serialize a script and its arguments into one evaluable expression.
 * @param {Function} fn - self-contained function.
 * @param {unknown} [args] - argument passed as the single parameter.
 * @returns {string} expression for `Runtime.evaluate`.
 */
export function call(fn, args = {}) {
  return `(${fn.toString()})(${JSON.stringify(args)})`
}

/**
 * Build a readable element tree and number every actionable element.
 * @param {{ max: number, includeText: boolean }} args - bounds for the walk.
 * @returns {Record<string, unknown>} snapshot text and counts.
 */
export function snapshot(args) {
  const SKIP = ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'HEAD', 'META', 'LINK']
  const INTERACTIVE = ['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'OPTION', 'LABEL']
  const store = (window.__dshNodes = window.__dshNodes || {})
  store.map = new Map()
  store.seq = store.seq || 0
  const lines = []
  const max = args.max || 500

  const visible = (el) => {
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return false
    const style = getComputedStyle(el)
    return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
  }
  const role = (el) => {
    const declared = el.getAttribute('role')
    if (declared) return declared
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'button') return 'button'
    if (tag === 'select') return 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'summary') return 'summary'
    if (tag === 'input') {
      if (el.type === 'checkbox') return 'checkbox'
      if (el.type === 'radio') return 'radio'
      if (el.type === 'submit' || el.type === 'button') return 'button'
      return 'textbox'
    }
    return 'element'
  }
  const label = (el) => {
    if (el.tagName === 'INPUT' && el.type === 'password') {
      return el.getAttribute('aria-label') || el.getAttribute('placeholder') || 'password'
    }
    const raw = el.getAttribute('aria-label')
      || el.getAttribute('placeholder')
      || el.getAttribute('title')
      || el.getAttribute('alt')
      || (el.tagName === 'INPUT' ? el.value : '')
      || el.innerText
      || ''
    return String(raw).trim().replace(/\s+/g, ' ').slice(0, 90)
  }
  const actionable = (el) => INTERACTIVE.includes(el.tagName)
    || el.hasAttribute('role')
    || el.isContentEditable
    || el.hasAttribute('onclick')
    || (el.tabIndex >= 0 && el.tagName !== 'BODY' && el.tagName !== 'HTML')

  const walk = (parent, depth) => {
    for (const child of parent.children) {
      if (lines.length >= max) return
      if (SKIP.includes(child.tagName) || !visible(child)) continue
      if (actionable(child)) {
        const uid = `u${++store.seq}`
        store.map.set(uid, child)
        lines.push(`${'  '.repeat(depth)}- ${role(child)} "${label(child)}" @${uid}`)
        walk(child, depth + 1)
        continue
      }
      const text = child.children.length === 0 ? String(child.textContent || '').trim().replace(/\s+/g, ' ') : ''
      if (text.length > 0) {
        if (args.includeText !== false && text.length > 1) {
          lines.push(`${'  '.repeat(depth)}- text "${text.slice(0, 120)}"`)
        }
        continue
      }
      walk(child, depth + 1)
    }
  }

  if (document.body) walk(document.body, 0)
  return {
    url: location.href,
    title: document.title,
    count: store.map.size,
    truncated: lines.length >= max,
    text: lines.join('\n'),
  }
}

/**
 * Resolve one uid to its viewport rectangle.
 * @param {{ uid: string }} args - target uid.
 * @returns {Record<string, unknown>} rectangle or a stale-uid marker.
 */
export function rectOf(args) {
  const store = window.__dshNodes
  const el = store && store.map ? store.map.get(args.uid) : undefined
  if (!el || !el.isConnected) return { ok: false, stale: true }
  el.scrollIntoView({ block: 'center', inline: 'center' })
  const rect = el.getBoundingClientRect()
  return {
    ok: true,
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    width: rect.width,
    height: rect.height,
    tag: el.tagName.toLowerCase(),
    value: 'value' in el ? String(el.value).slice(0, 200) : undefined,
    text: String(el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120),
  }
}

/**
 * Write a value into an input, textarea, or contenteditable, firing the events
 * frameworks listen for.
 * @param {{ uid: string, text: string, submit: boolean }} args - target and text.
 * @returns {Record<string, unknown>} outcome.
 */
export function fill(args) {
  const store = window.__dshNodes
  const el = store && store.map ? store.map.get(args.uid) : undefined
  if (!el || !el.isConnected) return { ok: false, stale: true }
  if (!el.isContentEditable && !['INPUT', 'TEXTAREA'].includes(el.tagName)) {
    return { ok: false, error: 'fill requires an input, textarea, or contenteditable element' }
  }
  el.focus()
  if (el.isContentEditable) {
    el.textContent = args.text
  } else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')
    if (setter && setter.set) setter.set.call(el, args.text)
    else el.value = args.text
  }
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  return { ok: true, tag: el.tagName.toLowerCase(), value: String(el.value ?? args.text).slice(0, 200) }
}

/**
 * Choose an option in a `<select>` by visible label or value.
 * @param {{ uid: string, value: string }} args - target and option text.
 * @returns {Record<string, unknown>} outcome.
 */
export function selectOption(args) {
  const store = window.__dshNodes
  const el = store && store.map ? store.map.get(args.uid) : undefined
  if (!el || !el.isConnected) return { ok: false, stale: true }
  if (el.tagName !== 'SELECT') return { ok: false, error: 'not a select element' }
  const option = Array.from(el.options).find((item) => item.value === args.value || item.text.trim() === args.value)
  if (!option) return { ok: false, error: `no option matches ${args.value}`, options: Array.from(el.options).map((item) => item.text.trim()).slice(0, 20) }
  el.value = option.value
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return { ok: true, value: el.value }
}

/**
 * Scroll the page or a container.
 * @param {{ uid?: string, x: number, y: number }} args - target and delta.
 * @returns {Record<string, unknown>} outcome.
 */
export function scroll(args) {
  if (args.uid) {
    const store = window.__dshNodes
    const el = store && store.map ? store.map.get(args.uid) : undefined
    if (!el || !el.isConnected) return { ok: false, stale: true }
    el.scrollBy(args.x || 0, args.y || 0)
    return { ok: true, target: 'element' }
  }
  window.scrollBy(args.x || 0, args.y || 0)
  return { ok: true, target: 'window', scrollY: window.scrollY }
}

/**
 * Report the document load state, used to wait after navigation.
 * @returns {Record<string, unknown>} ready state and location.
 */
export function documentState() {
  return {
    readyState: document.readyState,
    url: location.href,
    title: document.title,
  }
}
