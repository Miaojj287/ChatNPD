---
name: feishu-cli-first
description: 优先使用本机 lark-cli 读取和操作飞书/Lark 文档、知识库、OKR、消息、表格、云盘等内容；当用户提供飞书链接、token，或要求在飞书里查看、创建、编辑、发送、更新内容时使用。
metadata:
  requires:
    bins: ["lark-cli"]
---

# 飞书 CLI 优先

处理飞书任务时，先使用 `lark-cli`，不要因为浏览器未登录、网页无权限或连接器缺失就先走浏览器。只有 CLI 明确不支持目标能力，或用户明确要求操作网页界面时，才使用浏览器。

## 工作方式

1. 用 `lark-cli <domain> --help` 判断领域和可用 shortcut；优先使用 `+` 开头的 shortcut。
2. 用 `lark-cli skills list` 找到匹配的官方内嵌 skill，再用 `lark-cli skills read <skill>` 完整读取入口说明。仅按其中路由读取当前场景需要的 reference。
3. 文档 URL（包括 `/wiki/`）的正文读取和编辑走 `lark-cli docs +fetch` / `docs +update`；知识库节点、目录、空间管理才走 `lark-cli wiki`。飞书原生 OKR 对象走 `lark-cli okr`。
4. 默认以用户身份执行支持身份选择的文档操作（`--as user`）。遇到认证、身份或 scope 错误时，再读取 `lark-shared` 并修复；不要预先重登或覆盖配置。
5. 编辑前读取最新内容和 block ID，优先做最小范围的局部修改；除非用户明确要求完全重建，否则不要 `overwrite`。
6. 每次写入后重新读取受影响范围，核对内容、结构、负责人、指标、链接及资源块，确认没有遗漏或意外删除。
7. 尊重 CLI 显示的风险等级。高风险写入只有在用户对具体动作确认后才传 `--yes`；普通写入也不得超出用户授权范围。

CLI 若不可用或能力不足，简要说明原因，再选择连接器、API 或浏览器作为后备。
