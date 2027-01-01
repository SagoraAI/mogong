# Contributing to Mogong

Thanks for your interest in contributing to **Mogong (墨工)**! Bug reports, provider presets, compatibility notes, documentation and code are all welcome.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) and the [design docs](docs/index.md) first — they explain the architecture and the conventions this project follows.

## Ground rules

- **No Anthropic API adapter.** Mogong is vendor-neutral and reaches models only through the OpenAI-compatible protocol or new `Provider` implementations. Do not add Anthropic Messages API support or `@anthropic-ai/sdk`.
- **Keep dependencies minimal.** Runtime dependencies are `ink`, `react`, `zod` only — no vendor SDKs, no telemetry, no HTTP client libraries.
- **Docs are bilingual.** English files are the default (`README.md`, `docs/*.md`); Chinese editions carry the `.cn.md` suffix (`README.cn.md`, `docs/*.cn.md`). If you change behaviour or documentation, update both.
- **Never commit secrets.** API keys, tokens or personal data must not appear in code, tests, examples, logs or issues.
- **Tests run offline.** `npm test` must pass without network access or real API keys. Use `MockProvider` or an injected `fetchFn`.

## Development setup

Requires Node.js ≥ 20.

```bash
git clone https://github.com/SagoraAI/mogong.git
cd mogong
npm install            # also builds dist/ via the prepare script
npm run dev            # run src/cli.ts directly with tsx
npm run typecheck
npm test               # vitest, offline
npm run build
```

Optional manual check against a real provider (uses your own key):

```bash
export DEEPSEEK_API_KEY=sk-...
npm run smoke -- --provider deepseek --model deepseek-chat
```

## Project layout

See [Technical Architecture §5.12](docs/05-technical-architecture.md#512-source-layout). In short:

- `src/core/` — canonical message model, `StreamEvent`, `Provider` interface
- `src/providers/` — OpenAI-compatible adapter (`openai.ts`, `sse.ts`), scripted `mock.ts`
- `src/tools/` — `Tool` interface + built-in tools
- `src/permissions/`, `src/hooks/`, `src/mcp/` — permission engine, hooks, MCP client
- `src/agent/` — loop, runtime, context/compaction, cost
- `src/commands/`, `src/session/`, `src/ui/` — slash commands, JSONL sessions, TUI + headless output
- `src/cli.ts`, `src/cli-args.ts` — entry point and argument parsing
- `tests/` — vitest suites (unit, MockProvider integration, MCP fixture, CLI smoke)

## Ways to contribute

### A new provider preset (config only)

Add an entry to your `settings.json` and test it; share it in an issue or in `examples/`:

```jsonc
{
  "provider": "my-provider",
  "providers": {
    "my-provider": {
      "baseUrl": "https://api.example.com/v1",
      "apiKeyEnv": "MY_PROVIDER_API_KEY",
      "model": "my-model",
      "contextWindow": 128000
    }
  }
}
```

If the preset is broadly useful, add it to `PROVIDER_PRESETS` in `src/config/presets.ts`, update the preset table in both READMEs and both `05-technical-architecture` docs, and add a test in `tests/config.test.ts`.

### A new tool or slash command

Follow the conventions in [Design Planning §6.3](docs/06-design-planning.md) — one `defineTool({...})` file per tool, registered in `src/tools/index.ts`, with tests; slash commands live in `src/commands/registry.ts`.

### Bug reports

Use the issue templates. Include `mogong --version`, Node version, OS, provider + model (never the API key), and the steps to reproduce. For TUI issues, a copy of the stderr log or a `-p --output-format json` run helps.

### Provider compatibility reports

OpenAI-compatible endpoints differ in small ways (reasoning fields, `stream_options`, `max_tokens`, tool-call formatting). If a provider misbehaves, use the *Provider compatibility report* template and include which profile switches you tried (`streamUsage`, `maxTokensField`, `extraBody`, `headers`).

## Tests and quality

- Add or update tests for every behaviour change; bug fixes deserve a regression test.
- Prefer real tools + `MockProvider` for integration tests (see `tests/agent-loop.test.ts`) and a fake `fetchFn` for provider tests (see `tests/providers.test.ts`).
- Before opening a PR, run:

```bash
npm run typecheck && npm test && npm run build
```

## Pull requests

- Keep PRs small and focused; one logical change per PR.
- Write commit messages in English and keep them concise.
- Update `CHANGELOG.md` under `[Unreleased]` for user-visible changes.
- Update both the English and Chinese documentation when behaviour or configuration changes.
- Make sure CI (typecheck + tests + build on Node 20/22/24) is green.

## Releasing

The git tag is the source of truth for the version; `package.json` is kept in sync from it.

1. Move `[Unreleased]` in `CHANGELOG.md` to `[X.Y.Z] - YYYY-MM-DD`.
2. `npm run version:sync -- --version X.Y.Z` writes `package.json` (prereleases allowed: `0.2.0-rc.1`).
3. Commit, then create an annotated tag: `git tag -a vX.Y.Z -m "vX.Y.Z"`.
4. `npm publish` — `prepublishOnly` runs `npm run version:check` and refuses to publish when `package.json` and the tag disagree (or when HEAD has no `v*` tag).

`npm run build` derives the runtime version from the tag and writes it to `dist/build-info.json`; commits between tags get a `-dev.<commits>.<sha>[.dirty]` suffix. Use `npm run version:sync` (without `--version`) to re-sync `package.json` from the tag on HEAD. `mogong --version` prints the plain version without the `v` prefix.

## License

By contributing, you agree that your contributions are licensed under the MIT-NC license — see [LICENSE](LICENSE).
