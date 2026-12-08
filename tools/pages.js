/**
 * `browser_pages` and `browser_navigate` — tab inventory and navigation.
 *
 * @module @local/browser-stack/tools/pages
 */

import { compact, table } from '../lib/format.js'

export const id = 'pages'

/**
 * Tool definitions contributed by this module.
 * @param {{ cdp: import('../lib/cdp/client.js').CdpClient, pages: import('../lib/page.js').BrowserPages }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ cdp, pages }) {
  const listValue = async () => {
    const targets = await pages.tabs()
    return targets.map((target, index) => ({
      page: index,
      targetId: target.targetId,
      url: target.url,
      title: target.title,
    }))
  }

  return [{
    name: 'browser_pages',
    description:
      'List, open, or close browser tabs. Listing returns each page with the index that every other browser tool '
      + 'accepts as its `page` argument.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'new', 'close'],
          description: 'list reports tabs; new opens one; close shuts one down.',
        },
        url: { type: 'string', description: 'new: URL to open, default about:blank.' },
        page: { type: 'string', description: 'close: page index (as listed) or target id.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        if (value.action !== 'list') return [{ type: 'text', text: `${value.action}: ${value.page ?? value.url ?? ''} — ${value.ok ? 'ok' : 'failed'}` }]
        if (value.tabs.length === 0) return [{ type: 'text', text: 'No page tabs.' }]
        return [{
          type: 'text',
          text: table(
            ['page', 'title', 'url'],
            value.tabs.map((tab) => [String(tab.page), String(tab.title).slice(0, 40), String(tab.url).slice(0, 70)]),
          ),
        }]
      },
    },
    async execute(args) {
      if (args.action === 'list') {
        const tabs = await listValue()
        return compact({ action: 'list', count: tabs.length, tabs })
      }
      if (args.action === 'new') {
        const url = args.url ?? 'about:blank'
        const { targetId } = await cdp.send('Target.createTarget', { url, background: false })
        const tabs = await listValue()
        const opened = tabs.find((tab) => tab.targetId === targetId)
        return compact({ action: 'new', ok: true, url, page: opened?.page, targetId })
      }
      const target = await pages.page(args.page, { create: false })
      const result = await cdp.send('Target.closeTarget', { targetId: target.targetId })
      return compact({ action: 'close', ok: result.success !== false, page: args.page, url: target.url })
    },
  }, {
    name: 'browser_navigate',
    description:
      'Navigate a tab to a URL, or go back, forward, or reload. By default it waits until the document reports '
      + 'complete; pass waitUntil to stop earlier or not at all. Returns the settled URL and title.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: 'Destination URL; required unless action moves through history.' },
        action: {
          type: 'string',
          enum: ['url', 'back', 'forward', 'reload'],
          description: 'What to do; default url.',
        },
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
        waitUntil: {
          type: 'string',
          enum: ['load', 'domcontentloaded', 'none'],
          description: 'Load state to wait for; default load.',
        },
        timeoutMs: { type: 'number', description: 'Wait budget in milliseconds; default 25000.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        const head = value.ok === false ? `Navigation failed: ${value.error}` : `${value.url ?? ''}${value.title ? ` — ${value.title}` : ''}`
        return [{ type: 'text', text: value.warning ? `${head}\n${value.warning}` : head }]
      },
    },
    async execute(args) {
      const action = args.action ?? 'url'
      const target = await pages.page(args.page)
      const state = await pages.state(target)
      const timeoutMs = args.timeoutMs
      const options = { waitUntil: args.waitUntil ?? 'load', timeoutMs: timeoutMs ?? 25000 }
      if (action === 'reload') {
        return compact(await pages.navigateCommand(state, 'Page.reload', { ignoreCache: false }, options))
      }
      if (action === 'back' || action === 'forward') {
        const history = await cdp.send('Page.getNavigationHistory', {}, { sessionId: state.sessionId })
        const entry = history.entries[history.currentIndex + (action === 'back' ? -1 : 1)]
        if (!entry) return { ok: false, error: `no ${action} history entry`, url: target.url }
        return compact(await pages.navigateCommand(state, 'Page.navigateToHistoryEntry', { entryId: entry.id }, { ...options, url: entry.url }))
      }
      if (typeof args.url !== 'string' || args.url.length === 0) {
        throw new Error('browser_navigate needs a url when action is url')
      }
      return compact(await pages.navigate(state, args.url, {
        waitUntil: args.waitUntil ?? 'load',
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      }))
    },
  }]
}
