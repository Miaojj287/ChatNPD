---
name: lark-vc-agent
version: 1.0.0
description: "仅当用户或上游配置显式指定 lark-vc-agent 时使用，相关请求统一交由 lark-meeting 技能处理。"
metadata:
  requires:
    bins: ["lark-cli"]
    skills: ["lark-meeting"]
---

本包保留 CLI 的技能入口。文中的 `references/...` 由 CLI 内嵌提供：使用 `lark-cli skills read lark-vc-agent <relative-path>` 读取，跨技能引用用 `lark-cli skills read <skill-name> <relative-path>`。若命令不在 PATH，使用能力目录已检测到的绝对 CLI 路径。


# Compatibility entry

本技能只用于兼容旧名称，不直接处理业务。

**MUST 完整读取 [`../lark-meeting/SKILL.md`](../lark-meeting/SKILL.md)，并按照其中的路由和行动指南执行。**
