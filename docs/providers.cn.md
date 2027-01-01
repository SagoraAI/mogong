# 厂商端点兼容性

> 墨工 Mogong 设计文档 · v0.3.0（2027-01-01）· [English](providers.md) · [返回文档索引](index.cn.md)

墨工只通过 **OpenAI 兼容协议**或内置的**原生适配器**接入模型。本页列出内置预设、用于抹平端点差异的 profile 开关，以及已在真实端点验证过的结果。

## 内置预设

| 预设 | 类型 | 默认 baseUrl | Key 环境变量 | 默认模型 |
|---|---|---|---|---|
| `deepseek` | openai-compatible | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| `qwen`（`dashscope`） | openai-compatible | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `qwen-plus` |
| `zhipu`（`glm`、`bigmodel`） | openai-compatible | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPUAI_API_KEY` | `glm-4.6` |
| `kimi`（`moonshot`） | openai-compatible | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` | `kimi-k2-turbo-preview` |
| `minimax` | openai-compatible | `https://api.minimaxi.com/v1` | `MINIMAX_API_KEY` | `MiniMax-M2` |
| `siliconflow` | openai-compatible | `https://api.siliconflow.cn/v1` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V3` |
| `openrouter` | openai-compatible | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | 需自填 |
| `openai` | openai-compatible | `https://api.openai.com/v1` | `OPENAI_API_KEY` | 需自填 |
| `gemini` | gemini（原生） | `https://generativelanguage.googleapis.com` | `GEMINI_API_KEY` | `gemini-2.5-pro` |
| `ollama` | ollama（`/v1` 兼容） | `http://localhost:11434/v1` | 免鉴权 | 需自填 |
| `mock` | mock | — | — | `mock` |

任意 profile 都可以在 `settings.json` 的 `providers.<name>` 下自定义（`baseUrl`、`apiKeyEnv`、`model`、`models`、`contextWindow`、`maxTokens`、`headers`、`extraBody`、`streamUsage`、`maxTokensField` 等），见[技术架构 §5.3](05-technical-architecture.cn.md)。

## 用于处理端点差异的 profile 开关

| 开关 | 取值 | 适用场景 |
|---|---|---|
| `streamUsage` | `true`（默认）/ `false` | 端点拒绝 `stream_options` 或不回报 usage（墨工改用本地估算） |
| `maxTokensField` | `max_tokens`（默认）/ `max_completion_tokens` | 端点拒绝 `max_tokens` |
| `temperature` | 默认不发送 | 只有显式配置才发送——部分推理模型拒绝该参数 |
| `headers` | `{ "X-...": "..." }` | 额外的鉴权 / 代理 / 追踪请求头 |
| `extraBody` | 合并进请求体的对象 | 厂商专属参数，如 `enable_thinking`、`reasoning_effort`、`thinking` |
| `contextWindow` | 数值 | 端点上下文小于（或大于）默认 128000 时 |
| `models` | 字符串数组 | `/model` 展示的候选模型 |

## 原生适配器

### `ollama-native` —— Ollama 原生 `/api/chat`

在 profile 上设置 `type: "ollama-native"`（默认 baseUrl `http://localhost:11434`，免 Key）。流式响应为 NDJSON：`thinking` 进入思考增量，`tool_calls` 的参数直接是对象，`prompt_eval_count` / `eval_count` 映射为用量。

```jsonc
{
  "provider": "ollama-local",
  "providers": {
    "ollama-local": { "type": "ollama-native", "model": "qwen3:8b", "contextWindow": 32768 }
  }
}
```

`ollama` 预设本身仍走 OpenAI 兼容的 `/v1` 端点。

### `gemini` —— Gemini `generateContent`

`gemini` 预设使用 `type: "gemini"`，端点 `v1beta/models/<model>:streamGenerateContent?alt=sse`，请求头 `x-goog-api-key`，使用 `systemInstruction` 与 `functionDeclarations` / `functionResponse` 传递工具；`thought: true` 的片段进入思考增量。

```jsonc
{ "provider": "gemini", "providers": { "gemini": { "model": "gemini-2.5-pro" } } }
```

## 已验证的端点

真实端点检查通过 `npm run smoke -- --provider <name> --model <model>`（流式文本 + 一次工具调用）与 `-p` 端到端任务完成。

| 日期 | 厂商 | 模型 | 流式文本 | 工具调用 | CLI 端到端 | 备注 |
|---|---|---|---|---|---|---|
| 2026-12-30 | DeepSeek | `deepseek-chat` | ✅ | ✅ | ✅（3 轮 Write → Bash → 汇报） | 回报 prompt cache 命中（`cacheReadTokens`）；TUI 审批 + Write 会话已验证 |
| 2026-12-30 | DeepSeek | `deepseek-reasoner` | ✅ | ✅ | ✅（JSON 模式） | `reasoning_content` 作为 thinking 消费 |

其他预设与原生适配器目前由假 transport 的单元测试覆盖；真实端点验证结果会陆续补进本表。遇到兼容问题请用 **Provider compatibility report** issue 模板反馈（厂商、模型、baseUrl 类型、尝试过的开关、脱敏后的报错文本——不要贴 Key）。
