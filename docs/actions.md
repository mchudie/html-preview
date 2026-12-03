# GitHub Actions 构建、测试与发布

分支、PR 和手动运行用于构建验证；推送版本标签后，在四个平台构建与测试全部通过、产物校验完整后自动发布 GitHub Release。工作流不会替你创建版本标签。

## 运行入口

`.github/workflows/build.yml` 在以下情况运行：

- 推送到 `main`。
- 推送 `v*` 标签，例如 `v0.1.0` 或 `v0.2.0-beta.1`。
- 向 `main` 提交 Pull Request。
- 在 Actions 页面选择 **Build, test and release → Run workflow**，进行构建验证。

| 任务 | Runner | 原生架构 | 产物 |
| --- | --- | --- | --- |
| windows-x64 | windows-2025 | x64 | portable EXE |
| macos-arm64 | macos-15 | arm64 | DMG |
| macos-x64 | macos-15-intel | x64 | DMG |
| linux-x64 | ubuntu-22.04 | x64 | AppImage |

四个任务独立执行，某个平台失败时其他平台继续运行，方便同时发现兼容性问题。同一分支的新提交会取消旧运行；标签运行不会被后续同标签运行中断，避免上传过程中被取消。

构建前先核对 `package.json` 和锁文件的版本。版本标签必须符合 SemVer，并严格等于 `v` 加项目版本；不匹配会在构建开始前失败。四个构建任务检出同一个已校验的提交。

## 每个任务的验证顺序

1. 使用固定的 Node.js 24.22.3 和 `npm ci` 安装锁定依赖。
2. 运行 TypeScript 检查并构建生产代码。
3. 使用真实 Electron 运行源码构建的集成测试。
4. 使用 electron-builder 打包，显式指定 `publish: never`。
5. 对打包后的原生应用主体再次执行同一套集成测试。
6. 生成 SHA-256 校验文件和构建信息，上传 Actions artifacts。

四个任务全部通过后，汇总任务下载本次运行的四份应用产物，重新核对平台、架构、版本、提交号、运行编号、文件大小和 SHA-256。普通分支运行也执行这一步，便于持续验证发布包的完整性。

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

汇总任务还会上传 `release-metadata`，包含合并的构建信息、校验文件和发布计划。只有标签运行会上传短期中转的 `release-bundle`，该中转包保留 1 天。重跑同一工作流时可更新本次运行的 Actions 产物。

## 标签自动发布

只有 `push` 事件中的 `v*` 标签会进入发布任务；普通分支、PR，以及手动选择标签运行都不会发布。发布任务显式依赖版本校验、整个构建矩阵和产物汇总全部成功。

发布步骤：

1. 再次核对远程标签仍指向已经测试的提交，支持轻量标签和带注释标签。
2. 创建草稿 Release，生成变更说明，附上构建记录和签名状态。
3. 上传四个平台文件、合并的 `BUILD-INFO.json` 和 `SHA256SUMS.txt`。
4. 核对上传结果及完整的六个附件，再复查标签，最后公开 Release。

上传中断时保留草稿。重跑可续传或替换这个工作流自己创建的草稿附件；不会修改已经公开的 Release。同一提交的版本已经发布且附件完整时，重跑会直接保留原版本，避免重建时间戳造成资产变化。已有不属于本流程的同名 Release、标签被移动或附件异常时，任务会停止并报告原因。

若中转产物已经过期，使用该标签运行的 **Re-run all jobs** 重新构建完整产物，再继续发布。

`v0.2.0-beta.1` 等预发布版本会标记为 prerelease，不设为 Latest。正式版本由 GitHub 按版本规则选择 Latest。

当前版本是 `0.1.0`，准备发布时，在包含本工作流的提交上执行：

```sh
git tag -a v0.1.0 -m "Release v0.1.0"
git push origin v0.1.0
```

以后升级版本时，先使用 `npm version <版本> --no-git-tag-version` 更新项目与锁文件版本，提交并推送代码，再创建、推送对应标签。工作流会按标签构建，不会根据标签自动修改项目版本。

## 当前签名范围与权限

- Windows 沿用未签名的 portable 构建。
- macOS 使用无证书的 **ad-hoc 临时签名**，满足重打包应用在构建机上运行测试的需要；CI 关闭 Hardened Runtime，不使用 Developer ID 证书，也不请求 Apple 公证。这些是测试包。
- Linux 生成 AppImage。

版本校验、构建和汇总任务仅具有 `contents: read` 权限。只有最后的标签发布任务拥有 `contents: write`，通过 GitHub 自动提供的 `GITHUB_TOKEN` 调用 API，不需要个人访问令牌。开发者身份签名和公证凭据尚未接入。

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
