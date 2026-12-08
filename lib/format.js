/**
 * Small formatting helpers shared by tool modules.
 *
 * @module @local/browser-stack/lib/format
 */

/**
 * Mask a secret-ish value while keeping enough of it to recognise.
 * @param {string} value - raw value.
 * @returns {string} masked value; short values are fully hidden.
 */
export function maskValue(value) {
  const text = String(value ?? '')
  if (text.length === 0) return ''
  if (text.length <= 10) return '*'.repeat(text.length)
  return `${text.slice(0, 6)}…${text.slice(-4)}`
}

/**
 * Render a Unix timestamp in seconds as an ISO date.
 * @param {number} seconds - expiry in seconds, or a non-positive value for a session cookie.
 * @returns {string} ISO date or `session`.
 */
export function expiryText(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return 'session'
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')
}

/**
 * Render rows as a plain pipe table that stays readable in a chat transcript.
 * @param {string[]} headers - column titles.
 * @param {string[][]} rows - cell text.
 * @returns {string} table text.
 */
export function table(headers, rows) {
  const widths = headers.map((header, column) => Math.max(
    header.length,
    ...rows.map((row) => String(row[column] ?? '').length),
  ))
  const line = (cells) => cells.map((cell, column) => String(cell ?? '').padEnd(widths[column])).join(' | ').trimEnd()
  return [line(headers), widths.map((width) => '-'.repeat(width)).join('-|-'), ...rows.map(line)].join('\n')
}

/**
 * Drop what a canonical tool value cannot carry: `undefined` object members and
 * non-finite numbers. CDP responses omit fields freely, so every tool result
 * passes through here before it is returned.
 * @param {unknown} value - candidate value.
 * @returns {unknown} a lossless-JSON copy.
 */
export function compact(value) {
  if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return null
  if (Array.isArray(value)) return value.map((item) => compact(item))
  if (value !== null && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      if (typeof item === 'number' && !Number.isFinite(item)) continue
      out[key] = compact(item)
    }
    return out
  }
  return value
}

/**
 * Bound a JSON value for transcript display.
 * @param {unknown} value - value to stringify.
 * @param {number} [limit] - maximum characters.
 * @returns {string} bounded JSON text.
 */
export function jsonText(value, limit = 4000) {
  let text
  try {
    text = JSON.stringify(value, null, 2)
  } catch (err) {
    text = String(value)
  }
  if (text === undefined) return ''
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text
}
