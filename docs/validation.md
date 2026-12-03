# 首版验证记录

验证日期：2026-12-03。平台：Windows，Node.js 24.11.1。

## 自动化

`npm test` 会先检查 TypeScript 和生产构建，再启动真实 Electron 与本机 HTTP 测试服务。

源码构建和 `release/win-unpacked/HTML Preview.exe` 均通过完整测试：10 组场景，测试运行器共报告 11 项通过（含外层测试）。

- HTTPS 示例页面的 URL / origin 正确，预览中没有 Node.js 或应用 IPC 接口。
- 主文档不请求上游服务器，CSS 和动态模块从正常 HTTP 地址加载。
- 相同地址的 fetch 与 iframe 正常联网，POST 正文和会话 Cookies 保留。
- 同址重复预览、仅 hash 变化时仍加载更新后的 HTML。
- 重定向后的模块使用最终 URL 解析相对依赖；先前注册的 Service Worker 不会覆盖再次预览的 HTML。
- 非 HTTP(S) 地址、无效地址、空 HTML 被拒绝，现有预览保留。
- DevTools 嵌入右下方，支持折叠 / 再展开，横向和纵向拖动同步更新原生视图。
- HTTP 错误与脚本错误计数可以从工具界面看到。
- 停止尚未完成的资源加载后显示「已停止」，不会误报成功。
- HTML 文件可以通过打开 / 保存操作读写，中文及 CRLF 换行能够往返保留。

## 实际样本

使用此前实验中的 DeviceCode 主 HTML，在其原始 Microsoft 登录 URL 下预览；未导入 Cookies，未回放抓包子资源。

- 页面标题：登录到您的帐户。
- 页面 body 可见，opacity 为 1。
- 检测到 4 个非 hidden 输入元素。
- 主脚本、样式及页面控件正常加载。
- 工具的网络与控制台异常计数均为 0。

真实 HTML、页面状态和本次本地报告不进入源码仓库。

## 手动检查

使用实际 Windows 窗口检查了编辑器 / 预览布局、F12 展开 DevTools，以及原生鼠标拖动调整 DevTools 高度。

单文件 `release/HTML-Preview-0.1.0-x64.exe` 已直接启动验证：应用图标、编辑器、真实 HTTPS origin 下的示例页面以及 F12 内嵌 DevTools 正常。便携启动器使用原生窗口检查，打包后的应用主体使用 Playwright 自动化测试。

以上为首版 Windows 本机验证记录。后续跨平台验证由 [Build and test](https://github.com/mchudie/html-preview/actions/workflows/build.yml) 持续执行，验证范围与测试产物说明见 [Actions 文档](actions.md)。开发者身份签名、公证和自动发布 Release 尚未接入。
