/**
 * `browser_network` — the buffered request log of one page.
 *
 * The log is filled by `Network.requestWillBeSent` / `responseReceived` /
 * `loadingFinished` events on the page session, so it works without enabling
 * DevTools and without replaying requests. It is bounded per page and cleared
 * on demand, which is what a future network diff tool builds on.
 *
 * @module @local/browser-stack/tools/network
 */

import { compact, table } from '../lib/format.js'

export const id = 'network'

/**
 * Tool definitions contributed by this module.
 * @param {{ pages: import('../lib/page.js').BrowserPages }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ pages }) {
  return [{
    name: 'browser_network',
    description:
      'List the network requests one page has made, newest last, with method, status, type and duration; or clear '
      + 'the log. Filter by a URL fragment and restrict to document requests when you only care about navigations.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'clear'],
          description: 'list returns buffered requests; clear empties the buffer for that page.',
        },
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
        filter: { type: 'string', description: 'list: keep requests whose URL contains this text.' },
        onlyDocument: { type: 'boolean', description: 'list: keep only top-level document requests.' },
        limit: { type: 'number', description: 'list: newest N requests, default 50, at most 400.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        if (value.action === 'clear') return [{ type: 'text', text: `Cleared ${value.cleared} buffered request(s).` }]
        if (value.requests.length === 0) return [{ type: 'text', text: `No buffered request${value.filter ? ` matching ${value.filter}` : ''}.` }]
        return [{
          type: 'text',
          text: `${value.requests.length} of ${value.total} buffered request(s)\n${table(
            ['id', 'status', 'method', 'type', 'ms', 'url'],
            value.requests.map((record) => [
              String(record.id),
              record.status === null ? '—' : String(record.status),
              record.method || '—',
              record.type ?? '—',
              record.durationMs === null || record.durationMs === undefined ? '—' : String(record.durationMs),
              String(record.url).slice(0, 90),
            ]),
          )}`,
        }]
      },
    },
    async execute(args) {
      const target = await pages.page(args.page)
      const state = await pages.state(target)
      if (args.action === 'clear') {
        const cleared = state.requests.length
        pages.clearRequests(state)
        return compact({ action: 'clear', cleared, page: args.page })
      }
      const limit = Math.min(Math.max(Math.trunc(args.limit ?? 50), 1), 400)
      const requests = pages.requests(state, {
        filter: args.filter ?? '',
        limit,
        onlyDocument: args.onlyDocument === true,
      }).map((record) => ({
        id: record.id,
        method: record.method,
        status: record.status,
        type: record.type,
        mimeType: record.mimeType,
        durationMs: record.durationMs,
        fromCache: record.fromCache,
        error: record.error,
        url: record.url,
      }))
      return compact({
        action: 'list',
        page: args.page,
        filter: args.filter,
        total: state.requests.length,
        requests,
      })
    },
  }]
}
