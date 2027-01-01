# 1. Project Vision

> Mogong design docs · Part 1 of 7 · v0.3.0 (2027-01-01) · [中文](01-vision.cn.md) · [Back to index](index.md) · Section numbers run continuously across all docs (§1.x)

## 1.1 Background & Problem

Terminal AI coding agents have proven to be a highly productive way to work, but the existing options all have shortcomings:

- **Closed source / locked to one model**: mainstream closed-source coding agents are tied to a single model vendor's API and cannot freely use Chinese models or local models
- **Chinese open source is vendor-led**: Qwen Code, Kimi Code, MiMo Code, Trae Agent and others are shipped by model vendors and their roadmaps serve their own models and commercial plans; several are forks of foreign projects
- **No leading vendor-neutral community project**: independent community projects (Omnion, LOWE, Feihong Code, etc.) are all small — there is no leading "vendor-neutral, model-agnostic" implementation
- **The reality for Chinese developers**: DeepSeek, Qwen, Zhipu GLM, Kimi, MiniMax and others all provide OpenAI-compatible APIs — cheap and locally deployable — but there is no mature agent tool that plugs them in out of the box

## 1.2 Positioning

> **Mogong (墨工) — a vendor-neutral, protocol-first coding agent for the terminal.**
> One loop, every compatible model.

The name "墨工" (Mògōng) comes from the artisans of the Mohist school: logic, pragmatism, and clever tools. The project belongs to the **SagoraAI community**, publishes its source under the MIT-NC license (no commercial use), and is not owned by any model vendor.

## 1.3 Target Users

| User | Need |
|---|---|
| Individual developers using Chinese model APIs | A mature, pleasant terminal coding agent with DeepSeek / Qwen / GLM / Kimi APIs — not locked to one vendor |
| Local model users (Ollama / vLLM / LM Studio) | Privacy, offline use, zero API cost |
| Small teams / corporate intranets | Self-hosted, auditable, configurable permission rules and hooks |
| Open-source contributors, model vendors | Add a model by writing a profile or a new `Provider` implementation |

## 1.4 Core Value

1. **Model freedom**: one CLI for every OpenAI-compatible endpoint, plus arbitrary custom endpoints and local Ollama
2. **Mature form**: a complete coding-agent experience — tool loop, permission approvals, memory files, MCP, hooks, subagents, context compaction, session resume
3. **Vendor-neutral and bilingual**: one protocol for Chinese and international models alike, English and Chinese docs, switchable UI language, CJK-aware token estimation
4. **Open & extensible**: pluggable Provider / Tool / Command / Hook / Skill
5. **Lightweight & controllable**: no vendor SDK, no telemetry, BYOK, few dependencies, auditable code

## 1.5 Design Principles

1. **Protocol-agnostic core**: normalized internal message model + event stream; upper layers never know which vendor's model is underneath
2. **Terminal-agnostic core**: the TUI and `--print` are just different consumers of the event stream; there is only one loop
3. **Configuration over code**: adding a model service is a config change (profile), not code
4. **Safe by default**: side-effecting operations require confirmation by default; path escapes and dangerous commands are covered by hard rules
5. **Few dependencies**: runtime depends only on five packages (`ink`, `react`, `zod`, `string-width`, `wrap-ansi`); HTTP and SSE are hand-written on native `fetch`
6. **Append-only persistence**: the session log is append-only; compaction is itself an event in the log

## 1.6 Non-Goals

| Non-goal | Reason |
|---|---|
| **No Anthropic (Claude) API integration** | No Anthropic Messages API adapter, no `@anthropic-ai/sdk` dependency. Models are reached only through the OpenAI-compatible protocol or future native adapters |
| Not tied to any model vendor | Presets are config templates and can be overridden freely |
| No IDE plugin / server edition | Terminal only for now; the event stream is designed to be reusable by IDEs / web UIs later |
| No token plans, no cloud hosting | Community project: BYOK (bring your own key) or local models |

## 1.7 Success Criteria

- **v0.1 shippable**: M0–M3 complete; `mogong -p` and the TUI work; 10 built-in tools + MCP + subagents + compaction; tests all green without network or real keys
- **Works out of the box**: configure one key env var and run (e.g. `export DEEPSEEK_API_KEY=... && mogong`)
- **Performance**: CLI cold start to interactive < 1s; extra rendering overhead on first token < 50ms
- **Compatibility**: all 8 preset endpoints listed in the docs can complete basic multi-turn tool calls
- **Community**: adding a vendor is a JSON change (profile) or a new `Provider` file; config templates can be contributed by the community

---
