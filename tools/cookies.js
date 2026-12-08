/**
 * `browser_cookies` — read and write the browser cookie store over CDP.
 *
 * Command placement matters and is not guessable: the `Network` cookie commands
 * only exist on a page session, while `Storage.getCookies` exists on the browser
 * target. Listing therefore uses `Network.getAllCookies` inside a page session
 * (it returns the whole store, not just that page's cookies) and falls back to
 * `Storage.getCookies` if that command is unavailable. A page is created when
 * the browser has no page target.
 *
 * Only this path sees HttpOnly cookies: `document.cookie` and `cookieStore` in
 * the page cannot read them, but they are sent with every matching request and
 * appear here with their `httpOnly`, `secure`, `sameSite` and partition metadata.
 *
 * @module @local/browser-stack/tools/cookies
 */

import { compact, expiryText, maskValue, table } from '../lib/format.js'

export const id = 'cookies'

/**
 * Project one protocol cookie into a stable, model-facing record.
 * @param {Record<string, any>} cookie - protocol cookie.
 * @param {boolean} reveal - whether to keep the raw value.
 * @returns {Record<string, any>} projected record.
 */
function projectCookie(cookie, reveal) {
  return compact({
    name: cookie.name,
    value: reveal ? cookie.value : maskValue(cookie.value),
    domain: cookie.domain,
    path: cookie.path,
    httpOnly: cookie.httpOnly === true,
    secure: cookie.secure === true,
    sameSite: cookie.sameSite,
    session: cookie.session === true || typeof cookie.expires !== 'number' || cookie.expires <= 0,
    expires: cookie.expires,
    size: cookie.size,
    priority: cookie.priority,
    partitionKey: cookie.partitionKey,
  })
}

/**
 * Tool definitions contributed by this module.
 * @param {{ cdp: import('../lib/cdp/client.js').CdpClient, pages: import('../lib/page.js').BrowserPages }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ cdp, pages }) {
  const readAll = async (state) => {
    try {
      const result = await cdp.send('Network.getAllCookies', {}, { sessionId: state.sessionId })
      return { source: 'Network.getAllCookies', cookies: result.cookies ?? [] }
    } catch {
      const result = await cdp.send('Storage.getCookies', {})
      return { source: 'Storage.getCookies', cookies: result.cookies ?? [] }
    }
  }

  return [{
    name: 'browser_cookies',
    description:
      'Read, set, or delete cookies in the attached Chrome through the DevTools cookie store. Listing returns every '
      + 'cookie the browser holds for the matching domain — including HttpOnly ones that page JavaScript cannot read '
      + '— with httpOnly, secure, sameSite, expiry, path and partition metadata, plus the CDP command that produced '
      + 'the list. Values stay masked unless reveal is true.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'set', 'delete'],
          description: 'list reads the store; set writes one cookie; delete removes one cookie.',
        },
        domain: {
          type: 'string',
          description: 'list: keep cookies whose domain contains this text, for example weibo.com. set/delete: cookie domain when url is omitted.',
        },
        name: {
          type: 'string',
          description: 'list: keep only this cookie name. set/delete: the cookie name.',
        },
        value: { type: 'string', description: 'set: the cookie value.' },
        url: { type: 'string', description: 'set/delete: URL the cookie belongs to; preferred over domain.' },
        path: { type: 'string', description: 'set/delete: cookie path, default /.' },
        httpOnly: { type: 'boolean', description: 'set: mark the cookie HttpOnly.' },
        secure: { type: 'boolean', description: 'set: mark the cookie Secure.' },
        sameSite: { type: 'string', enum: ['Strict', 'Lax', 'None'], description: 'set: SameSite policy.' },
        expires: { type: 'number', description: 'set: expiry as a Unix timestamp in seconds; omit for a session cookie.' },
        reveal: { type: 'boolean', description: 'list: return raw values instead of masked ones. Puts secrets in the transcript.' },
        limit: { type: 'number', description: 'list: maximum cookies returned, default 100, at most 500.' },
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        if (value.action !== 'list') {
          const where = value.url ?? `${value.domain ?? ''}${value.path ?? ''}`
          return [{
            type: 'text',
            text: `${value.action === 'set' ? 'Set' : 'Deleted'} cookie ${value.name}${where === '' ? '' : ` on ${where}`}${value.ok === false ? ' — refused by the browser' : ''}.`,
          }]
        }
        const scope = value.domain === undefined ? '' : ` (domain contains ${value.domain})`
        const head = `Cookies: ${value.cookies.length} of ${value.total}${scope}${value.truncated ? ', truncated' : ''} — read with ${value.source}`
        if (value.cookies.length === 0) return [{ type: 'text', text: `${head}\nNo cookie matches.` }]
        return [{
          type: 'text',
          text: `${head}\n${table(
            ['name', 'value', 'domain', 'path', 'httpOnly', 'secure', 'sameSite', 'expires'],
            value.cookies.map((cookie) => [
              cookie.name,
              cookie.value,
              cookie.domain,
              cookie.path,
              cookie.httpOnly ? 'true' : 'false',
              cookie.secure ? 'true' : 'false',
              cookie.sameSite,
              expiryText(cookie.expires),
            ]),
          )}`,
        }]
      },
    },
    async execute(args) {
      const target = await pages.page(args.page)
      const state = await pages.state(target)

      if (args.action === 'list') {
        const { source, cookies } = await readAll(state)
        const limit = Math.min(Math.max(Math.trunc(args.limit ?? 100), 1), 500)
        const wanted = args.domain === undefined ? null : String(args.domain).toLowerCase()
        const matched = cookies
          .filter((cookie) => wanted === null || String(cookie.domain).toLowerCase().includes(wanted))
          .filter((cookie) => args.name === undefined || cookie.name === args.name)
          .sort((a, b) => String(a.domain).localeCompare(String(b.domain)) || String(a.name).localeCompare(String(b.name)))
        const reveal = args.reveal === true
        const shown = matched.slice(0, limit).map((cookie) => projectCookie(cookie, reveal))
        return compact({
          action: 'list',
          source,
          total: matched.length,
          domain: args.domain,
          reveal,
          truncated: matched.length > shown.length,
          cookies: shown,
        })
      }

      if (args.name === undefined || args.name.length === 0) throw new Error(`${args.action} needs a cookie name`)
      const location = args.url === undefined
        ? {
            ...(args.domain === undefined ? {} : { domain: args.domain }),
            path: args.path ?? '/',
          }
        : { url: args.url, ...(args.path === undefined ? {} : { path: args.path }) }

      if (args.action === 'set') {
        const result = await cdp.send('Network.setCookie', {
          name: args.name,
          value: args.value ?? '',
          ...location,
          ...(args.httpOnly === undefined ? {} : { httpOnly: args.httpOnly }),
          ...(args.secure === undefined ? {} : { secure: args.secure }),
          ...(args.sameSite === undefined ? {} : { sameSite: args.sameSite }),
          ...(args.expires === undefined ? {} : { expires: args.expires }),
        }, { sessionId: state.sessionId })
        return compact({
          action: 'set',
          source: 'Network.setCookie',
          name: args.name,
          domain: args.domain,
          url: args.url,
          ok: result.success !== false,
        })
      }
      await cdp.send('Network.deleteCookies', { name: args.name, ...location }, { sessionId: state.sessionId })
      return compact({ action: 'delete', source: 'Network.deleteCookies', name: args.name, domain: args.domain, url: args.url, ok: true })
    },
  }]
}
