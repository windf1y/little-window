/**
 * `browser_eval` — run caller-supplied JavaScript in the page.
 *
 * Kept separate from `browser_act` because it is the escape hatch for reading
 * data out of a page whose structure the snapshot does not model, and because
 * its result is the caller's own value rather than a harness-shaped record.
 *
 * @module @local/browser-stack/tools/script
 */

import { compact, jsonText } from '../lib/format.js'

export const id = 'script'

/**
 * Tool definitions contributed by this module.
 * @param {{ cdp: import('../lib/cdp/client.js').CdpClient, pages: import('../lib/page.js').BrowserPages }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ cdp, pages }) {
  return [{
    name: 'browser_eval',
    description:
      'Evaluate an expression in the page and return its value. Await promises with awaitPromise. Exceptions are '
      + 'reported as errors; the call does not retry.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['expression'],
      properties: {
        expression: { type: 'string', description: 'JavaScript expression or IIFE evaluated in the page.' },
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
        awaitPromise: { type: 'boolean', description: 'Wait for a returned promise, default false.' },
        timeoutMs: { type: 'number', description: 'Evaluation deadline in milliseconds, default 15000.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: jsonText(value.result, 4000) }]
      },
    },
    async execute(args) {
      const target = await pages.page(args.page)
      const state = await pages.state(target)
      const response = await cdp.send('Runtime.evaluate', {
        expression: args.expression,
        returnByValue: true,
        awaitPromise: args.awaitPromise === true,
        userGesture: true,
      }, { sessionId: state.sessionId, ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }) })
      if (response.exceptionDetails !== undefined) {
        const detail = response.exceptionDetails
        throw new Error((detail.exception?.description ?? detail.text ?? 'evaluation failed').split('\n')[0])
      }
      const result = response.result ?? {}
      return compact({
        result: result.value === undefined ? { type: result.type, description: result.description } : result.value,
        type: result.type,
      })
    },
  }]
}
