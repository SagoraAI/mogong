# 附录 A 术语表

> 墨工 Mogong 设计文档 · 附录 · v0.2.0（2027-01-01）· [返回文档索引](index.cn.md) · [English](08-glossary.md)

| 术语 | 含义 |
|---|---|
| Provider | 模型后端适配器（`openai-compatible` / `ollama` / `mock`） |
| Profile | 某个 provider 的配置档案（baseUrl、密钥来源、默认模型、开关） |
| Turn | 一次模型调用 + 其触发的工具执行 |
| AgentEvent | Runtime 暴露给 UI 的统一事件流 |
| micro-compact / full compact | 清理旧工具结果 / LLM 摘要压缩 |
| Approver | 审批回调：把权限引擎的 `ask` 交给终端用户决定 |
| 硬拒绝 | 内置的不可覆盖的危险操作黑名单 |
