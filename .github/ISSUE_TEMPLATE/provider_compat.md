---
name: Provider compatibility report
about: Report how an OpenAI-compatible provider or model behaves with Mogong
title: "[Provider] "
labels: provider-compat
---

## Provider

- Provider name / preset (or "custom"):
- Model:
- Base URL type (official endpoint / proxy / local — do not paste keys):

## Profile switches tried

- `streamUsage`:
- `maxTokensField`:
- `temperature`:
- `extraBody`:
- `headers`:

## What works

<!-- e.g. plain chat streaming, tool calls, multi-turn tool loops, usage reporting -->

## What does not work

<!-- e.g. tool_calls arguments not assembled, reasoning missing, HTTP 400 on some parameter -->

## Error details

<!-- Response status + body snippet (redact secrets), or stderr from `mogong -p ...`. -->

```
```

## Environment

- Mogong version:
- Node.js version:
- OS:
