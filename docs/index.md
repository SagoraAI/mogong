[中文](index.cn.md) | **English**

# Mogong (墨工) · Design Documentation Index

> v0.2 (2026-12-30) · [SagoraAI community](https://github.com/SagoraAI) · Status: v0.1.0 MVP implemented (M0–M3 complete, M4 core complete, see [Project Plan](07-project-plan.md))

**Mogong (墨工)** is an AI coding agent for the terminal, positioned as **vendor-neutral and protocol-first**: it is not tied to any model vendor, does not integrate the Anthropic API, and reaches DeepSeek, Qwen, Zhipu GLM, Kimi, MiniMax, SiliconFlow, OpenRouter, OpenAI, Gemini, Ollama and other models through the OpenAI-compatible protocol, plus native adapters for Ollama and Gemini.

> Getting started: [README.md](../README.md) (English) · [README.cn.md](../README.cn.md) (中文).

## Documents

| # | Document | Question it answers | Main content |
|---|---|---|---|
| 1 | [Project Vision](01-vision.md) | Why we build it | Background & problem, positioning, target users, core value, design principles, non-goals, success criteria |
| 2 | [Functional Requirements](02-functional-requirements.md) | What it does | Feature map, requirement list (FR-x.x with priority and acceptance criteria), typical user scenarios |
| 3 | [Product Architecture](03-product-architecture.md) | What it looks like | Product surfaces, user journeys, UI design, extension system, data artifacts, competitive position |
| 4 | [Technical Requirements](04-technical-requirements.md) | What constraints it must meet | Runtime environment, non-functional requirements, dependency constraints, OpenAI compatibility matrix, security requirements |
| 5 | [Technical Architecture](05-technical-architecture.md) | How it is implemented | Layered architecture, core data model, provider layer, agent loop, tool system, permission system, context management, extension mechanisms, session storage, UI layer, CLI & configuration, test strategy |
| 6 | [Design Planning](06-design-planning.md) | Key decisions & conventions | Design decisions (ADR summary), UX conventions, extension conventions, security design, compatibility & evolution |
| 7 | [Project Plan](07-project-plan.md) | How and in what order | Milestones M0–M4, work breakdown & estimates, release plan, community collaboration, risks & mitigations, roadmap |
| A | [Glossary](08-glossary.md) | — | Provider, Profile, Turn, AgentEvent and other terms |
| P | [Provider Compatibility](providers.md) | Which models work, and how to configure them | Adapter types, preset reference, per-vendor quirks, troubleshooting |

## Reading Guide

- **First time here**: 1 → 2 → 3
- **Contributing code**: 1 → 5 → 6 → 7
- **Only using / integrating it**: 3 → 6.2 (UX conventions)
- **Reviewing the design**: 6.1 (key decisions) → 4 (constraints) → 5 (implementation)

## Numbering Convention

Section numbers run continuously across all documents: `§1.x` belongs to *Project Vision*, `§2.x` to *Functional Requirements*, …, `§7.x` to *Project Plan*. A reference such as "see §5.6" means section 5.6 of *Technical Architecture*; every number can be found in the corresponding document.

## Maintaining the Docs

- Change the matching document before changing code
- Record requirement changes in *Functional Requirements* with a priority; append decisions to *Design Planning* 6.1; update progress and milestones in *Project Plan* 7.1
