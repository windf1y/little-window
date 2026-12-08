# Browser Stack（chrome-cdp）

[English](README.md) | 简体中文

面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的浏览器自动化插件。启动或复用可调试的 Chrome，通过 [Chrome DevTools Protocol（CDP）](https://chromedevtools.github.io/devtools-protocol/) 提供九个工具。

代码仅使用 Node.js 内置模块。Chrome 以独立进程运行，无需额外的 MCP 服务或运行时 npm 依赖。包名为 `@local/browser-stack`，插件 ID 为 `browser-stack`。

![智能体通过 CDP 驱动 Chrome](docs/preview.svg)

## 运行要求

- **Node.js 22.4 或更高版本**，启用内置全局 `WebSocket`。
- 本机安装 Chrome/Chromium，或有可访问的 CDP 调试端点。
- 作为插件使用时需要 DeepSeek Harness 及其 `tools` 服务；CDP 客户端也可单独导入。

## 安装

在当前项目目录执行，确保 PATH 中有 `dsh` 和 `pnpm`：

```sh
dsh plugin --profile web add .
dsh --profile web
```

默认配置声明于 [cordis.patch.yml](cordis.patch.yml)。Profile 管理见宿主的[安装文档](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/publish.html)。本项目没有独立 CLI，`private` 字段用于防止误发布至 npm。

默认连接 `http://127.0.0.1:9222`；端点不可用时使用专用 profile 启动 Chrome。本机覆盖配置可放入**不提交**的 `cordis.local.patch.yml`：

```yaml
- id: browser-stack
  name: '@local/browser-stack'
  config:
    endpoint: 'http://127.0.0.1:9222'
    autoLaunch: true
    chromePath: 'C:\Program Files\Google\Chrome\Application\chrome.exe'
    headless: false
```

使用 `dsh --profile web --patch ./cordis.local.patch.yml` 启动。请将路径改为当前系统的 Chrome 路径。连接自行管理的浏览器时，设置 `autoLaunch: false` 和对应端点。可以连接远程或 HTTPS 端点，自动启动仅适用于本机 HTTP 端点。

## 工具

| 工具 | 功能 |
| --- | --- |
| `browser_pages` | 列出、新建、关闭标签页，返回页面索引和 target ID。 |
| `browser_navigate` | 导航、刷新、前进、后退，支持 `load`、`domcontentloaded`、`none` 等待策略。 |
| `browser_snapshot` | 生成文本树，为可见的可操作元素提供 `@u12` 等句柄。 |
| `browser_act` | 点击、填写、输入、按键、悬停、滚动、选择选项。 |
| `browser_screenshot` | 将视口、整页或元素截图保存为 PNG、JPEG、WebP。 |
| `browser_eval` | 在页面执行 JavaScript，可等待 Promise。 |
| `browser_cookies` | 读取、设置、删除 Cookie，含 HttpOnly；默认脱敏。 |
| `browser_network` | 查看或清空请求日志，按 URL 或主文档请求过滤。 |
| `cdp_call` | 发送浏览器级或页面会话级原始 CDP 命令。 |

工具参数示例：

```json
{"tool":"browser_navigate","arguments":{"url":"https://example.com"}}
{"tool":"browser_snapshot","arguments":{"page":"0"}}
{"tool":"browser_act","arguments":{"page":"0","action":"click","uid":"u12"}}
{"tool":"browser_screenshot","arguments":{"page":"0","fullPage":true}}
```

请使用最新快照返回的真实句柄。句柄仅对相应页面和快照有效；导航或元素替换后应重新获取快照。关闭标签页后索引可能改变，持续定位建议使用 target ID。快照暂不遍历 iframe 和 Shadow DOM。截图返回文件路径，需用宿主提供的图像读取工具查看，例如宿主支持时使用 `read_image`。

## 配置

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `endpoint` | `http://127.0.0.1:9222` | CDP HTTP 发现端点。 |
| `autoLaunch` | `true` | 不可用时启动，断线后尝试恢复。 |
| `chromePath` | 按系统选择，见下方 | Chrome 可执行文件路径。 |
| `userDataDir` | `<home>/.cache/dsh-cdp/chrome-profile` | 专用持久化浏览器 profile。 |
| `headless` | `false` | 添加 `--headless=new`。 |
| `windowSize` | `1440,900` | 初始窗口大小。 |
| `shotDir` | `<home>/.cache/dsh-cdp/shots` | 截图目录。 |
| `maxRequests` | `400` | 每个已连接页面的请求缓存上限。 |
| `extraArgs` | `[]` | 额外 Chrome 参数。 |
| `launchTimeoutMs` | `20000` | 浏览器启动超时。 |
| `probeTimeoutMs` | `1500` | 端点探测超时。 |
| `connectTimeoutMs` | `8000` | HTTP 发现及 WebSocket 建连各阶段超时。 |
| `commandTimeoutMs` | `30000` | 默认 CDP 命令超时。 |

默认可执行文件路径：

- Windows：`C:\Program Files\Google\Chrome\Application\chrome.exe`
- macOS：`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
- Linux：`/usr/bin/google-chrome`

启动参数包含 `--disable-blink-features=AutomationControlled`，不添加 `--enable-automation`。这些设置不保证自动化行为无法被检测；复用已有浏览器不会改变其参数。

## 单独使用 CDP 客户端

先启动可调试浏览器，再在项目目录以 ES 模块运行：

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

## 开发与验证

```sh
npm run check
npm test
npm pack --dry-run
```

无需安装依赖或构建。Windows 上若 PowerShell 阻止执行 `npm.ps1`，可使用 `npm.cmd`。

真实浏览器测试需将 `CDP_TEST_CHROME` 设为 Chrome 路径，再运行 `npm run test:browser`。PowerShell 示例：

```powershell
$env:CDP_TEST_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd run test:browser
Remove-Item Env:\CDP_TEST_CHROME
```

测试使用全新的临时 profile 和调试端口，未设置变量时跳过。GitHub Actions 在 Windows/Linux 的 Node.js 22/24 上执行基础检查，不运行 Chrome 或完整 Harness 宿主。

在 `tools/` 中添加导出 `tools({ cdp, pages, config })` 的 `.js` 文件即可扩展工具，注册器会自动发现。`lib/dom.js` 中的页面脚本会序列化后注入，必须保持自包含。

```text
index.js                 插件入口和配置
lib/cdp/                 CDP 连接和 Chrome 启动
lib/page.js              页面会话、导航和请求缓存
lib/dom.js               页面快照和交互脚本
tools/                   九个工具及自动注册逻辑
locale/                  中英文宿主元信息
test/                    单元测试及可选浏览器集成测试
docs/                    预览图与插件详情
```

## 隐私与生命周期

调试连接可操作该 profile 并读取 Cookie，请使用可信的本机接口与专用 profile。`reveal: true`、脚本执行、原始 CDP、截图、请求 URL 均可能在结果中暴露敏感数据。

停用插件会移除工具、断开 CDP 并取消自动恢复。Chrome 以 detached 模式启动，**会继续运行**，需自行关闭；profile 在重启间保留。端点上已有的浏览器会被直接复用，不区分其启动来源。

## 参考项目

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)：本项目使用的宿主框架，遵循其插件接口、工具注册和 bundle 配置方式。
- [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/)：浏览器连接、页面交互、截图、Cookie 和网络请求查看所使用的协议及文档。
- [chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp)：早期方案中提及的浏览器桥接工具。当前版本已改为直接通过 CDP 连接 Chrome，不依赖或运行其 MCP 服务。
