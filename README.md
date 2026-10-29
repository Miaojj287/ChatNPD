# ChatNPD

一个面向个人使用的 macOS AI 工作客户端实验，基于固定桌面快照 `26.1021.31345` 的资源进行二次开发，支持配置自己的模型服务。ChatNPD 是非官方项目。

## 主要功能

- AI 对话、历史管理、项目与 Git 工作区。
- Agent 工具调用、计划、文件修改与操作审批。
- 文档、表格、演示文件的查看、编辑和导出。
- 内置浏览器、下载管理、技能与插件、定时任务。
- Mini 快速对话，以及连接同一桌面会话的手机网页。

模型、图像和工具能力取决于所配置的服务。手机体验、听写及部分功能仍在完善，完整能力与样式迁移尚未完成。具体入口和验证范围见 [产品功能说明](docs/PRODUCT_FUNCTIONS.md)，也提供 [Word 版本](docs/ChatNPD%20产品功能说明.docx)。

## 使用

当前仓库保存已提取并修改的桌面资源，**不包含完整应用包，也尚不支持仅通过克隆仓库从零构建应用**。运行与重包需要将本项目已经准备好的 `ChatNPD.app` 放在项目根目录；其中包含 Electron、CLI 和辅助运行时。

已有应用包时，可以双击打开，或在项目根目录运行：

```sh
node scripts/chatnpd.mjs check
node scripts/chatnpd.mjs status
node scripts/chatnpd.mjs launch
```

首次使用时，在模型设置中填写服务 URL、API Key 和模型。个人配置与聊天数据保存在 `~/Library/Application Support/Codex Local/`，不随仓库上传。

## 开发

需要 macOS、Node.js `22.18+`（或 `24.11+`）及已有的 `ChatNPD.app`；重建原生模块还需要 Xcode 命令行工具。

```sh
# 安装本项目的打包与源码检查工具
npm ci

# 检查相对现有应用包发生变化的渲染模块
npm run validate

# 保存工作并正常退出 ChatNPD 后，在原位重包和签名
npm run repack
```

`repack` 默认更新桌面资源；同时更新手机网页时使用 `node scripts/repack.mjs`。原生听写代码修改后，先运行 `node source/native/rea-local-dictation/build.mjs`。

| 路径 | 内容 |
| --- | --- |
| `source/` | 可编辑的桌面、手机网页及原生模块资源 |
| `scripts/` | 检查、启动和打包工具 |
| `assets/` | Logo 与应用图标 |
| `docs/PRODUCT_FUNCTIONS.md` | 产品功能与使用说明 |
| `manifest.json` | 本地应用包的完整性信息，重包时自动更新 |

`source/.vite/` 与 `source/node_modules/` 包含直接维护的运行资源，后者含定制和已重建的原生依赖，按 vendor 保存在 Git 中。请在**项目根目录**安装开发工具，避免覆盖这些依赖。

应用包、参考快照、研究记录、内部交接与 Agent 配置由 `.gitignore` 排除，本地开发可以继续保留。
