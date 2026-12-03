# HTML Preview

**原始网址，你的 HTML。** 一个为开发者准备的桌面 HTML 预览工具。

输入原始 HTTP(S) URL，在 CodeMirror 中编辑 HTML，点击预览。主文档来自编辑器，CSS、JavaScript、图片、iframe 和后续接口请求由 Chromium 正常联网加载。页面具有输入 URL 对应的 `location.href`、`location.origin` 和相对路径解析行为。

## 首版功能

- 左侧 CodeMirror 6：HTML/CSS/JavaScript 高亮、行号、折叠、补全、查找替换、撤销和自动换行。
- 右侧独立浏览器预览；左右分栏支持拖动，双击分隔线恢复默认比例。
- 右下方完整 Chromium DevTools，支持折叠和拖动高度。折叠后保留已打开的调试工具和日志。
- 显示页面加载状态、耗时、网络异常和控制台错误计数。
- 打开、保存 UTF-8 HTML 文件；未保存的修改在关闭窗口或打开其他文件时会提示。
- `Ctrl+Enter` 手动更新预览，避免编辑时反复执行页面脚本。
- 自带不依赖外部资源的交互示例，首次启动即可体验。

## 运行

需要 Node.js **24.11 或更新版本**以及 npm。

```sh
npm ci
npm run dev
```

运行生产构建：

```sh
npm run build
npm start
```

Electron 首次安装或运行时会下载对应平台的 Chromium 运行时，需要正常访问 npm 和 Electron 的发行下载地址。

## 使用

1. 在 URL 栏输入完整地址，例如 `https://example.com/path/page?lang=zh`。
2. 粘贴 HTML，或点击「打开」选择 `.html` / `.htm` 文件。
3. 点击「预览」，或者按 `Ctrl+Enter`。
4. 需要排查空白、样式或脚本问题时，按 `F12` 打开预览页面的开发者工具，查看 Console 和 Network。

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 更新预览 | Ctrl+Enter | Cmd+Enter |
| 打开 HTML | Ctrl+O | Cmd+O |
| 保存 HTML | Ctrl+S | Cmd+S |
| 聚焦 URL | Ctrl+L | Cmd+L |
| 查找 / 替换 | Ctrl+F | Cmd+F |
| 展开 / 折叠 DevTools | F12 | F12 |

分隔线支持键盘操作：聚焦后使用方向键调整尺寸。仅分栏比例和 DevTools 高度保存在本机；HTML 和 URL 不自动写入文件，使用「保存」显式保存 HTML。

## 工作方式

应用界面、预览页面和 DevTools 分别运行在独立的视图中。预览使用单独的内存会话，不继承系统浏览器的登录状态。

1. 点击预览时，主进程短暂注册目标会话的 HTTP 或 HTTPS `protocol.handle`，并通过 `webRequest` 识别目标地址的主框架 GET 导航。
2. 返回编辑器中的 UTF-8 HTML 前，立即移除协议接管。主文档保留目标地址，随后创建的资源加载器直接使用 Chromium 原生网络。
3. CSS、模块、重定向、Cookies、流式响应和后续请求都由浏览器原生处理。因此，同地址的 `fetch` 或 iframe 不会被误替换成主 HTML。
4. 再次预览时建立新的文档，并清除预览会话中的 Service Worker 和 Cache Storage，确保同址更新及 hash 变化不会复用旧 HTML。会话里的 Cookies 和其他站点存储保留到应用关闭。
5. DevTools 通过 `setDevToolsWebContents` 嵌入右下方的 `WebContentsView`，布局变化同步到原生视图的边界。

参考：[Electron 请求接管](https://www.electronjs.org/docs/latest/api/net#netfetchinput-init)、[WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)、[嵌入 DevTools](https://www.electronjs.org/docs/latest/api/web-contents#contentssetdevtoolswebcontentsdevtoolswebcontents)。

## 当前范围

- 主文档由本地 HTML 提供，不向输入地址提交原始主文档请求。
- 页面脚本、资源、链接和表单具有正常联网行为；工具不是网络请求的只读回放器。
- 页面自己发起的新导航或浏览器刷新会正常访问服务器。需要重新加载编辑器中的 HTML 时，使用工具的「预览」按钮或 `Ctrl+Enter`。
- 预览页面保持浏览器同源和证书检查，禁用 Node.js 集成，启用进程沙箱和上下文隔离。
- 第一版不提供 Cookies 导入、自定义请求头、请求方法或请求体配置，也不导入 SAZ / HAR。
- 第一版阻止弹出窗口、文件下载和相机/麦克风等权限请求；不接管系统外部协议。
- 文件以 UTF-8 读取和保存，最大 10 MB。非 UTF-8 抓包正文需要先转换。
- 历史 HTML 中的过期状态、登录依赖或已失效的资源地址，仍然会受对应服务的行为影响。

## 开发

```text
src/
  main/        窗口、文件对话框、会话、请求接管和原生视图
  preload/     工具界面使用的最小 IPC 接口
  renderer/    工具栏、CodeMirror、布局、状态和示例
  shared/      进程间的数据类型与通道名称
resources/     应用图标
tests/         使用真实 Electron 的端到端测试
docs/          实现与验证说明
```

```sh
npm run typecheck  # TypeScript 检查
npm test           # 构建后启动真实 Electron 执行测试
npm run pack       # 生成可直接运行的应用目录
npm run dist       # 为当前平台生成发行包
npm run icons      # 从 SVG 重新生成各平台图标
```

Windows 默认生成 portable EXE，macOS 配置为 DMG，Linux 配置为 AppImage。测试需要可用的图形桌面；Linux CI 配置了 Xvfb、Openbox 和 D-Bus，复现命令见下方 Actions 说明。

## Actions 与 Release

[Build, test and release](https://github.com/mchudie/html-preview/actions/workflows/build.yml) 在推送 `main`、提交 PR、推送 `v*` 标签或手动触发时，为 Windows x64、macOS arm64 / x64、Linux x64 分别构建和测试。

每个平台先测试源码构建，再测试打包后的应用主体。全部通过后，汇总任务核对四份产物的版本、提交号和 SHA-256。Actions 测试产物保留 7 天，登录 GitHub 后可从对应运行页面下载。

推送与项目版本一致的标签（例如 `v0.1.0`）会在完整验证后自动发布 [GitHub Release](https://github.com/mchudie/html-preview/releases)。附件先上传到草稿，全部完整后再公开；已发布版本不会被覆盖。普通分支、PR 和手动运行只做验证。

Windows 包未签名；macOS 产物使用 ad-hoc 签名，未经过 Developer ID 签名或 Apple 公证。

具体平台、验证范围、报告和本地复现命令见 [Actions 说明](docs/actions.md)。

测试仅使用本机 HTTP 服务与内置示例，不访问真实账号。覆盖原始 origin、外部 CSS/模块、Cookies、请求体、同地址 fetch/iframe、同址刷新、DevTools、分栏拖动、错误提示和文件读写。测试产物在被 Git 忽略的 `artifacts/` 下。

打包工具链中的 `minimatch` 和 `tar` 使用 `package.json` 的定向 overrides 固定到修复版本。更新 electron-builder 时应一并复查，避免旧间接依赖重新进入锁文件。

抓包、真实页面、会话数据和个人验证脚本放在被忽略的 `.local/` / `artifacts/` 中，不应加入源码。依赖由 `package-lock.json` 锁定。

## 许可证

[MIT](LICENSE)
