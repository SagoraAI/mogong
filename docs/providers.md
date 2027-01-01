# Provider Compatibility

> Mogong docs · v0.2.0 (2027-01-01) · [中文](providers.cn.md) · [Back to index](index.md)

Mogong reaches models only through the **OpenAI-compatible protocol** or built-in **native adapters**. This page lists the presets, the profile switches used to smooth over endpoint differences, and what has been verified against real endpoints.

## Presets

| Preset | Type | Default base URL | Key env var | Default model |
|---|---|---|---|---|
| `deepseek` | openai-compatible | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| `qwen` (`dashscope`) | openai-compatible | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `DASHSCOPE_API_KEY` | `qwen-plus` |
| `zhipu` (`glm`, `bigmodel`) | openai-compatible | `https://open.bigmodel.cn/api/paas/v4` | `ZHIPUAI_API_KEY` | `glm-4.6` |
| `kimi` (`moonshot`) | openai-compatible | `https://api.moonshot.cn/v1` | `MOONSHOT_API_KEY` | `kimi-k2-turbo-preview` |
| `minimax` | openai-compatible | `https://api.minimaxi.com/v1` | `MINIMAX_API_KEY` | `MiniMax-M2` |
| `siliconflow` | openai-compatible | `https://api.siliconflow.cn/v1` | `SILICONFLOW_API_KEY` | `deepseek-ai/DeepSeek-V3` |
| `openrouter` | openai-compatible | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` | set manually |
| `openai` | openai-compatible | `https://api.openai.com/v1` | `OPENAI_API_KEY` | set manually |
| `gemini` | gemini (native) | `https://generativelanguage.googleapis.com` | `GEMINI_API_KEY` | `gemini-2.5-pro` |
| `ollama` | ollama (`/v1` compatible) | `http://localhost:11434/v1` | no key | set manually |
| `mock` | mock | — | — | `mock` |

Any profile can be customized under `providers.<name>` in `settings.json` (`baseUrl`, `apiKeyEnv`, `model`, `models`, `contextWindow`, `maxTokens`, `headers`, `extraBody`, `streamUsage`, `maxTokensField`, …). See [Technical Architecture §5.3](05-technical-architecture.md).

## Profile switches for endpoint quirks

| Switch | Values | Use when |
|---|---|---|
| `streamUsage` | `true` (default) / `false` | the endpoint rejects `stream_options` or never reports usage (Mogong then estimates tokens locally) |
| `maxTokensField` | `max_tokens` (default) / `max_completion_tokens` | the endpoint rejects `max_tokens` |
| `temperature` | unset by default | only sent when you set it — some reasoning models reject it |
| `headers` | `{ "X-...": "..." }` | extra auth / proxy / tracing headers |
| `extraBody` | object merged into the request body | vendor-specific parameters such as `enable_thinking`, `reasoning_effort`, `thinking` |
| `contextWindow` | number | the endpoint's context is smaller (or larger) than the default 128000 |
| `models` | string[] | candidates shown by `/model` |

## Native adapters

### `ollama-native` — Ollama native `/api/chat`

Use a profile with `type: "ollama-native"` (default baseUrl `http://localhost:11434`, no key needed). Streaming uses NDJSON chunks; `thinking` chunks become thinking deltas, `tool_calls` arguments arrive as objects, and `prompt_eval_count` / `eval_count` map to usage.

```jsonc
{
  "provider": "ollama-local",
  "providers": {
    "ollama-local": { "type": "ollama-native", "model": "qwen3:8b", "contextWindow": 32768 }
  }
}
```

The `ollama` preset itself stays on the OpenAI-compatible `/v1` endpoint.

### `gemini` — Gemini `generateContent`

The `gemini` preset uses `type: "gemini"`, the endpoint `v1beta/models/<model>:streamGenerateContent?alt=sse`, header `x-goog-api-key`, `systemInstruction`, and `functionDeclarations` / `functionResponse` for tools. `thought: true` parts become thinking deltas.

```jsonc
{ "provider": "gemini", "providers": { "gemini": { "model": "gemini-2.5-pro" } } }
```

## Verified endpoints

Real-endpoint checks are run with `npm run smoke -- --provider <name> --model <model>` (plain streaming + one tool call) and `-p` end-to-end tasks.

| Date | Provider | Model | Streaming | Tool call | CLI end-to-end | Notes |
|---|---|---|---|---|---|---|
| 2026-12-30 | DeepSeek | `deepseek-chat` | ✅ | ✅ | ✅ (3 turns, Write → Bash → report) | prompt cache hits reported via `cacheReadTokens`; TUI session verified (approval + Write) |
| 2026-12-30 | DeepSeek | `deepseek-reasoner` | ✅ | ✅ | ✅ (JSON mode) | `reasoning_content` consumed as thinking |

Other presets and native adapters are covered by unit tests with fake transports; real-endpoint results are added here as they are verified. Please open a **Provider compatibility report** issue when something misbehaves (provider, model, base URL type, switches tried, redacted error text — never API keys).
