**中文** | [English](index.md)

# 墨工 Mogong · 设计文档索引

> v0.2（2026-12-30）· 归属 [SagoraAI 社区](https://github.com/SagoraAI) · 状态：v0.1.0 MVP 已实现（M0–M3 完成，M4 核心完成，见[项目计划](07-project-plan.cn.md)）

**墨工（Mogong）** 是一个运行在终端里的 AI 编码 Agent，定位为 **厂商中立、协议优先**：不绑定任何模型厂商，不接入 Anthropic API，通过 OpenAI 兼容协议接入 DeepSeek、通义千问、智谱 GLM、Kimi、MiniMax、SiliconFlow、OpenRouter、OpenAI、Gemini、Ollama 等各家模型，另附 Ollama 原生与 Gemini 原生适配器。

> 快速上手：[README.md](../README.md)（英文默认）· [README.cn.md](../README.cn.md)（中文）。

## 文档列表

| # | 文档 | 回答的问题 | 主要内容 |
|---|---|---|---|
| 1 | [项目愿景](01-vision.cn.md) | 为什么做 | 背景与问题、定位、目标用户、核心价值、设计原则、非目标、成功标准 |
| 2 | [功能需求](02-functional-requirements.cn.md) | 做什么 | 功能地图、需求清单（FR-x.x，含优先级与验收标准）、典型用户场景 |
| 3 | [产品架构](03-product-architecture.cn.md) | 长什么样 | 产品形态、用户旅程、界面设计、扩展体系、数据产物、竞品生态位 |
| 4 | [技术需求](04-technical-requirements.cn.md) | 要满足什么约束 | 运行环境、非功能需求、依赖约束、OpenAI 兼容矩阵、安全需求 |
| 5 | [技术架构](05-technical-architecture.cn.md) | 怎么实现 | 分层架构、核心数据模型、Provider 层、Agent 循环、工具系统、权限系统、上下文管理、扩展机制、会话存储、界面层、CLI 与配置、测试策略 |
| 6 | [设计规划](06-design-planning.cn.md) | 关键决策与规范 | 设计决策（ADR 摘要）、体验设计规范、扩展设计规范、安全设计、兼容性与演进设计 |
| 7 | [项目计划](07-project-plan.cn.md) | 怎么做、先做什么 | 里程碑 M0–M4、工作分解与估算、版本发布计划、社区协作、风险与应对、路线图 |
| 附 | [术语表](08-glossary.cn.md) | — | Provider、Profile、Turn、AgentEvent 等术语 |
| 兼 | [Provider 兼容性](providers.cn.md) | 哪些模型能用、怎么配 | 适配器类型、预设速查、各厂商差异与排错 |

## 阅读指南

- **第一次了解项目**：1 → 2 → 3
- **参与开发**：1 → 5 → 6 → 7
- **只关心如何使用/集成**：3 → 6.2（体验规范）
- **评审方案**：6.1（关键设计决策）→ 4（约束）→ 5（实现）

## 编号约定

章节编号在全部文档间连续：`§1.x` 属于《项目愿景》，`§2.x` 属于《功能需求》，……，`§7.x` 属于《项目计划》。正文中出现的“见 §5.6” 即《技术架构》5.6 节，所有编号均可在对应文档内检索。

## 文档维护

- 修改设计前先改对应文档，再改代码
- 需求变更记在《功能需求》并标注优先级；决策记录追加在《设计规划》6.1；进度与里程碑更新在《项目计划》7.1
