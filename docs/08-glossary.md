# Appendix A · Glossary

> Mogong design docs · Appendix · v0.2.0 (2027-01-01) · [中文](08-glossary.cn.md) · [Back to index](index.md)

| Term | Meaning |
|---|---|
| Provider | Model backend adapter (`openai-compatible` / `ollama` / `mock`) |
| Profile | Configuration profile of a provider (baseUrl, key source, default model, switches) |
| Turn | One model call plus the tool executions it triggers |
| AgentEvent | The unified event stream the Runtime exposes to the UI |
| micro-compact / full compact | Clearing old tool results / LLM-summarized compaction |
| Approver | Approval callback: hands the permission engine's `ask` to the end user |
| Hard denial | Built-in, non-overridable blacklist of dangerous operations |
