# Browser Stack (chrome-cdp)

English | [简体中文](README.zh-CN.md)

A browser automation plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It launches or reuses a debuggable Chrome and exposes nine tools through the [Chrome DevTools Protocol (CDP)](https://chromedevtools.github.io/devtools-protocol/).

The code uses only Node.js built-ins. Chrome runs as a separate process; no additional MCP server or runtime npm dependencies are needed. Package: `@local/browser-stack`. Plugin ID: `browser-stack`.

![Agent tools driving Chrome through CDP](docs/preview.svg)

## Requirements

- Node.js **22.4 or later**, with the built-in global `WebSocket` enabled.
- Chrome/Chromium installed locally, or an existing reachable CDP endpoint.
- DeepSeek Harness with its `tools` service for plugin use. The CDP client also works independently.

## Installation

From this checkout, with `dsh` and `pnpm` on PATH:

```sh
dsh plugin --profile web add .
dsh --profile web
```

The bundle declares defaults in [cordis.patch.yml](cordis.patch.yml). Profile management is covered in the host's [installation guide](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish.html). This package has no standalone CLI and is marked `private` to prevent accidental npm publication.

The plugin connects to `http://127.0.0.1:9222` by default, launching Chrome with a dedicated profile when unavailable. For overrides, create an **untracked** `cordis.local.patch.yml`:

```yaml
- id: browser-stack
  name: '@local/browser-stack'
  config:
    endpoint: 'http://127.0.0.1:9222'
    autoLaunch: true
    chromePath: 'C:\Program Files\Google\Chrome\Application\chrome.exe'
    headless: false
```

Run `dsh --profile web --patch ./cordis.local.patch.yml`. Use your system's Chrome path. Set `autoLaunch: false` to connect to a browser you manage yourself. Remote/HTTPS endpoints support attachment; automatic launch requires a local HTTP endpoint.

## Tools

| Tool | Purpose |
| --- | --- |
| `browser_pages` | List, open, or close tabs; returns page indices and target IDs. |
| `browser_navigate` | Navigate, reload, or move through history; supports `load`, `domcontentloaded`, and `none`. |
| `browser_snapshot` | A text tree with handles such as `@u12` for visible actionable elements. |
| `browser_act` | Click, fill, type, press a key, hover, scroll, or select an option. |
| `browser_screenshot` | Save a viewport, full-page, or element screenshot as PNG, JPEG, or WebP. |
| `browser_eval` | Evaluate JavaScript in the page, optionally awaiting a promise. |
| `browser_cookies` | List, set, or delete cookies, including HttpOnly; values are masked by default. |
| `browser_network` | List or clear buffered network requests; filter by URL or top-level document. |
| `cdp_call` | Send a raw browser-level or page-session CDP command. |

Example tool arguments:

```json
{"tool":"browser_navigate","arguments":{"url":"https://example.com"}}
{"tool":"browser_snapshot","arguments":{"page":"0"}}
{"tool":"browser_act","arguments":{"page":"0","action":"click","uid":"u12"}}
{"tool":"browser_screenshot","arguments":{"page":"0","fullPage":true}}
```

Use the actual handle from the latest snapshot. Handles are scoped to the page and snapshot; take another snapshot after navigation or replacement of elements. Page indices can change when tabs close; use target IDs for stable selection. Snapshots do not traverse iframes or shadow roots. Screenshots return a file path to open with the host's image reader, such as `read_image` when available.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `endpoint` | `http://127.0.0.1:9222` | CDP HTTP discovery endpoint. |
| `autoLaunch` | `true` | Launch when unavailable; attempt recovery after disconnect. |
| `chromePath` | Platform-specific, below | Chrome executable. |
| `userDataDir` | `<home>/.cache/dsh-cdp/chrome-profile` | Dedicated persistent browser profile. |
| `headless` | `false` | Launch with `--headless=new`. |
| `windowSize` | `1440,900` | Initial window size. |
| `shotDir` | `<home>/.cache/dsh-cdp/shots` | Screenshot directory. |
| `maxRequests` | `400` | Maximum buffered requests per attached page. |
| `extraArgs` | `[]` | Additional Chrome arguments. |
| `launchTimeoutMs` | `20000` | Browser startup deadline. |
| `probeTimeoutMs` | `1500` | Endpoint probe timeout. |
| `connectTimeoutMs` | `8000` | Timeout for each HTTP discovery / WebSocket opening stage. |
| `commandTimeoutMs` | `30000` | Default CDP command timeout. |

Default executable paths:

- Windows: `C:\Program Files\Google\Chrome\Application\chrome.exe`
- macOS: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
- Linux: `/usr/bin/google-chrome`

Launch arguments include `--disable-blink-features=AutomationControlled` and omit `--enable-automation`. These settings do not guarantee undetectable automation. Reusing an existing browser does not change its flags.

## Direct CDP usage

Run this as an ES module from the repository with a debugging browser already running:

```js
import { CdpClient } from './lib/cdp/index.js'

const cdp = new CdpClient({ endpoint: 'http://127.0.0.1:9222' })
try {
  console.log(await cdp.send('Browser.getVersion'))
  console.log(await cdp.pages())
} finally {
  await cdp.close()
}
```

## Development

```sh
npm run check
npm test
npm pack --dry-run
```

No dependency installation or build is required. On Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`.

Set `CDP_TEST_CHROME` to a Chrome executable and run `npm run test:browser` for the real-browser integration test. PowerShell example:

```powershell
$env:CDP_TEST_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd run test:browser
Remove-Item Env:\CDP_TEST_CHROME
```

The test uses a fresh temporary profile and debugging port; it skips when the variable is unset. GitHub Actions checks Node.js 22/24 on Windows/Linux, without Chrome or the full Harness host.

Add `.js` tool modules under `tools/`, exporting `tools({ cdp, pages, config })`. The registry discovers them automatically. In-page functions in `lib/dom.js` are serialized and must be self-contained.

```text
index.js                 Plugin entry and configuration
lib/cdp/                 CDP transport and Chrome startup
lib/page.js              Sessions, navigation, network buffer
lib/dom.js               In-page snapshot and interaction scripts
tools/                   Nine tools and automatic registration
locale/                  English and Chinese host metadata
test/                    Unit and optional browser integration tests
docs/                    Preview and plugin details
```

## Privacy and lifecycle

The debugging connection can control the profile and read its cookies. Use a trusted local interface and a dedicated profile. `reveal: true`, evaluation, raw CDP, screenshots, and request URLs can expose sensitive data in results.

Unloading the plugin removes its tools, disconnects CDP, and cancels recovery. Chrome is launched detached and **continues running** until you close it; its profile persists across restarts. An existing browser on the endpoint is reused regardless of who started it.

## References

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): the host framework whose plugin interface, tool registration, and bundle configuration this project uses.
- [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/): the protocol and documentation used to implement browser connections, page interactions, screenshots, cookies, and network inspection.
- [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp): the browser bridge referenced by the earlier design. The current version connects to Chrome directly over CDP and does not depend on or run its MCP server.
