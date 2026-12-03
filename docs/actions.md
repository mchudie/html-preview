# GitHub Actions 构建与测试

第一阶段只生成可下载的测试产物，不创建标签、Release 或更新发布。

## 运行入口

`.github/workflows/build.yml` 在以下情况运行：

- 推送到 `main`。
- 向 `main` 提交 Pull Request。
- 在 Actions 页面选择 **Build and test → Run workflow**。

| 任务 | Runner | 原生架构 | 产物 |
| --- | --- | --- | --- |
| windows-x64 | windows-2025 | x64 | portable EXE |
| macos-arm64 | macos-15 | arm64 | DMG |
| macos-x64 | macos-15-intel | x64 | DMG |
| linux-x64 | ubuntu-22.04 | x64 | AppImage |

四个任务独立执行，某个平台失败时其他平台继续运行，方便同时发现兼容性问题。同一分支的新提交会取消尚未完成的旧运行。

## 每个任务的验证顺序

1. 使用固定的 Node.js 24.22.3 和 `npm ci` 安装锁定依赖。
2. 运行 TypeScript 检查并构建生产代码。
3. 使用真实 Electron 运行源码构建的集成测试。
4. 使用 electron-builder 打包，显式指定 `publish: never`。
5. 对打包后的原生应用主体再次执行同一套集成测试。
6. 生成 SHA-256 校验文件和构建信息，上传 Actions artifacts。

Linux 的集成测试运行在 Xvfb、Openbox 和独立 D-Bus 会话组成的虚拟桌面中。测试请求统一窗口尺寸，并以系统实际提供的尺寸为准；等待原生视图应用布局后再拖动分隔线，减少桌面分辨率和异步布局造成的差异。

打包后的测试对象分别是 Windows 的解包 EXE、macOS `.app` 中的可执行文件、Linux AppImage 打包目录中的可执行文件。这验证了实际打包的应用主体；安装器交互、AppImage 挂载和下载后的系统信任提示仍需要各平台安装体验验证。

## 下载与报告

成功任务上传 `html-preview-<平台>-<架构>`，其中包含：

- `HTML-Preview-<版本>-<系统>-<架构>.<扩展名>`。
- `SHA256SUMS.txt`：应用文件的 SHA-256。
- `BUILD-INFO.json`：版本、平台、架构、Git 提交、运行编号及签名状态。

文件名由 electron-builder 返回的实际产物清单确定。Linux AppImage 使用 `x86_64`，对应任务和构建信息中的 `x64`。

`test-results-<平台>-<架构>` 包含源码与打包程序的 JUnit 报告、Electron 日志、窗口状态和工具界面截图。失败时仍上传已经生成的报告；不会上传浏览器用户数据目录。

产物和报告保留 **7 天**，下载需要登录 GitHub。过期后可重新运行工作流生成。Actions 产物不是正式 Release 下载入口。

## 第一阶段签名范围

- Windows 沿用未签名的 portable 构建。
- macOS 使用无证书的 **ad-hoc 临时签名**，满足重打包应用在构建机上运行测试的需要；CI 关闭 Hardened Runtime，不使用 Developer ID 证书，也不请求 Apple 公证。这些是测试包。
- Linux 生成 AppImage。

工作流仅具有 `contents: read` 权限，未传入发布令牌或签名 Secrets。开发者身份签名、公证和自动发布 Release 另行接入。

## 本地复现

```sh
npm ci
npm run build
npm run ci:test
npm run ci:package
npm run ci:test:packaged
npm run ci:collect
```

Linux 无桌面环境时，分别使用 `bash scripts/test-linux.sh test` 和 `bash scripts/test-linux.sh test-packaged`。系统依赖见 workflow 的安装步骤。应在目标平台和架构的原生环境中执行。

CI 打包目录为 `artifacts/ci-package/`，下载包暂存于 `artifacts/ci-download/`，不会覆盖本地 `npm run dist` 的 `release/` 目录。

图标源文件为 `resources/icon.svg`。运行 `npm run icons` 可重新生成 PNG、ICO 和 ICNS；生成结果作为源码资源提交，CI 无需安装额外图像工具。

官方 Actions 固定到具体提交，并标注对应版本。升级时应同时核对 action 的 Node.js 运行时、托管 runner 及 artifact 行为。

依赖变更后应在没有 `node_modules` 的干净目录验证 `npm ci`。锁文件需要包含所有平台的可选依赖；已有 Windows 依赖目录上的增量安装不能替代这个检查。
