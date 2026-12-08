/**
 * `browser_screenshot` — capture the viewport, the full page, or one element to
 * a PNG/JPEG file and return its path.
 *
 * Images are written rather than returned inline: the harness only attaches
 * images through its attachment store, so a path plus `read_image` is the
 * portable contract for both the main agent and subagents.
 *
 * @module @local/browser-stack/tools/vision
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { compact } from '../lib/format.js'

export const id = 'vision'

/**
 * Absolute document coordinates of one uid, so a clip survives scrolling.
 * @param {{ uid: string }} args - target handle.
 * @returns {Record<string, unknown>} rect in CSS pixels.
 */
function absoluteRectOf(args) {
  const store = window.__dshNodes
  const element = store && store.map ? store.map.get(args.uid) : undefined
  if (!element || !element.isConnected) return { ok: false, stale: true }
  element.scrollIntoView({ block: 'center', inline: 'center' })
  const rect = element.getBoundingClientRect()
  return {
    ok: true,
    x: rect.left + window.scrollX,
    y: rect.top + window.scrollY,
    width: rect.width,
    height: rect.height,
  }
}

/** Format bytes for a readable result line. */
function sizeText(bytes) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Tool definitions contributed by this module.
 * @param {{ cdp: import('../lib/cdp/client.js').CdpClient, pages: import('../lib/page.js').BrowserPages, config: Record<string, any> }} browser - shared facade.
 * @returns {Array<Record<string, any>>} tool definitions.
 */
export function tools({ cdp, pages, config }) {
  return [{
    name: 'browser_screenshot',
    description:
      'Capture the visible viewport, the whole page, or one snapshot handle to an image file. Returns the absolute '
      + 'path; inspect it with read_image. Defaults to the viewport as PNG.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        page: { type: 'string', description: 'Page index or target id; default the first tab.' },
        fullPage: { type: 'boolean', description: 'Capture the entire scrollable page, default false.' },
        uid: { type: 'string', description: 'Capture only this browser_snapshot handle.' },
        format: { type: 'string', enum: ['png', 'jpeg', 'webp'], description: 'Image format, default png.' },
        quality: { type: 'number', description: 'Compression quality 0-100 for jpeg and webp.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{
          type: 'text',
          text: `Screenshot saved to ${value.path} (${value.width}×${value.height}, ${sizeText(value.bytes)}). Inspect it with read_image.`,
        }]
      },
    },
    async execute(args) {
      const target = await pages.page(args.page)
      const state = await pages.state(target)
      const format = args.format ?? 'png'
      let clip
      if (typeof args.uid === 'string') {
        const rect = await pages.evaluate(state, absoluteRectOf, { uid: args.uid })
        if (rect?.ok === false) throw new Error(`uid ${args.uid} is no longer attached to the page; run browser_snapshot again`)
        clip = { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)), scale: 1 }
      } else if (args.fullPage === true) {
        const metrics = await cdp.send('Page.getLayoutMetrics', {}, { sessionId: state.sessionId })
        const size = metrics.cssContentSize ?? metrics.contentSize
        clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 }
      }
      const shot = await cdp.send('Page.captureScreenshot', {
        format,
        ...(args.quality === undefined || format === 'png' ? {} : { quality: Math.min(Math.max(Math.trunc(args.quality), 0), 100) }),
        ...(clip === undefined ? {} : { clip, captureBeyondViewport: true }),
      }, { sessionId: state.sessionId, timeoutMs: 30000 })

      let width = clip?.width
      let height = clip?.height
      if (clip === undefined) {
        const viewport = await pages.evaluate(state, () => ({ width: window.innerWidth, height: window.innerHeight }))
        width = viewport.width
        height = viewport.height
      }

      const dir = config.shotDir
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `shot-${randomUUID()}.${format}`)
      const bytes = Buffer.from(shot.data, 'base64')
      writeFileSync(path, bytes)
      return compact({
        path,
        bytes: bytes.length,
        format,
        width,
        height,
        url: state.target.url,
        fullPage: args.fullPage === true,
      })
    },
  }]
}
