/**
 * `cdp_call` — one raw Chrome DevTools Protocol command.
 *
 * The escape hatch for everything the typed tools do not model yet: emulation
 * overrides, tracing, extensions, browser-context management. Page-scoped
 * domains need a session, so a `page` argument attaches for the duration of the
 * call.
 *
 * @module @local/browser-stack/tools/cdp-call
 */

import { compact, jsonText } from '../lib/format.js'

export const id = 'cdp-call'

/**
 * Tool definitions contributed by this module.
 * @param {{ cdp: import('../lib/cdp/client.js').CdpClient }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ cdp }) {
  return [{
    name: 'cdp_call',
    description:
      'Send one raw Chrome DevTools Protocol command to the attached browser. Browser-level domains work as-is; '
      + 'page-scoped domains need a session, so pass page (page index or target id) to attach for this call, or '
      + 'sessionId to reuse one. Returns the protocol result as JSON.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['method'],
      properties: {
        method: {
          type: 'string',
          description: 'Protocol method, for example Browser.getVersion, Target.getTargets or Runtime.evaluate.',
        },
        params: {
          type: 'object',
          additionalProperties: true,
          description: 'Command parameters, passed through unchanged.',
        },
        page: {
          type: 'string',
          description: 'Page index (as listed by browser_pages) or a raw target id; attaches a session for this call.',
        },
        sessionId: {
          type: 'string',
          description: 'Existing flat session id, when the caller already holds one.',
        },
        timeoutMs: { type: 'number', description: 'Command deadline in milliseconds; default 30000.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{
          type: 'text',
          text: `${value.method}${value.sessionId === undefined ? '' : ` (session ${value.sessionId})`}\n${jsonText(value.result)}`,
        }]
      },
    },
    async execute(args) {
      const params = args.params ?? {}
      const timeoutMs = args.timeoutMs
      if (typeof args.sessionId === 'string' && args.sessionId.length > 0) {
        const result = await cdp.send(args.method, params, { sessionId: args.sessionId, timeoutMs })
        return compact({ method: args.method, sessionId: args.sessionId, result })
      }
      if (typeof args.page === 'string' && args.page.length > 0) {
        const result = await cdp.sendToPage(args.page, args.method, params, { timeoutMs })
        return compact({ method: args.method, page: args.page, result })
      }
      const result = await cdp.send(args.method, params, { timeoutMs })
      return compact({ method: args.method, result })
    },
  }]
}
