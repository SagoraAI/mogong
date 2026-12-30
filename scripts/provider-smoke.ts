/**
 * Manual smoke test against a real OpenAI-compatible provider.
 *
 * Usage:
 *   export DEEPSEEK_API_KEY=sk-...
 *   npm run smoke -- --provider deepseek --model deepseek-chat
 *
 * Checks:
 *   1. plain streaming text
 *   2. a single tool call round (the model is asked to call an `echo` tool)
 *
 * The only network traffic goes to the configured provider endpoint.
 */
import process from 'node:process';
import { loadSettingsWithInfo, resolveModelConfig } from '../src/config/settings.js';
import { errorMessage } from '../src/core/errors.js';
import type { ContentBlock } from '../src/core/types.js';
import { createProvider } from '../src/providers/index.js';

interface SmokeArgs {
  provider?: string;
  model?: string;
}

function printHelp(): void {
  console.log('Usage: npm run smoke -- [--provider <name>] [--model <name>]');
  console.log('The provider API key must be present in its env var (e.g. DEEPSEEK_API_KEY).');
}

function parseSmokeArgs(argv: string[]): SmokeArgs {
  const out: SmokeArgs = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--provider') out.provider = argv[++i];
    else if (a === '--model') out.model = argv[++i];
    else if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      printHelp();
      process.exit(2);
    }
  }
  return out;
}

async function main(): Promise<number> {
  const args = parseSmokeArgs(process.argv.slice(2));
  const { settings } = loadSettingsWithInfo(process.cwd());
  const resolved = resolveModelConfig(settings, args, process.env);
  const provider = createProvider(resolved.providerName, resolved.profile);

  console.log(`provider : ${resolved.providerName}`);
  console.log(`model    : ${resolved.model}`);
  console.log(`baseUrl  : ${resolved.profile.baseUrl ?? '(provider default)'}`);
  console.log('');

  let failed = false;

  // 1) plain streaming text
  try {
    let text = '';
    let stop = '';
    for await (const ev of provider.stream({
      model: resolved.model,
      system: 'You are a concise assistant.',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with exactly: OK' }] }],
      tools: [],
      maxTokens: 64,
    })) {
      if (ev.type === 'text_delta') text += ev.text;
      else if (ev.type === 'done') stop = ev.stopReason;
    }
    const ok = text.trim().length > 0;
    console.log(
      `[1/2] text streaming : ${ok ? 'PASS' : 'FAIL'}  reply=${JSON.stringify(text.trim().slice(0, 40))} stop=${stop}`,
    );
    if (!ok) failed = true;
  } catch (err) {
    console.log(`[1/2] text streaming : FAIL  ${errorMessage(err)}`);
    failed = true;
  }

  // 2) tool call
  try {
    const tools = [
      {
        name: 'echo',
        description: 'Echo the given text back',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string', description: 'text to echo' } },
          required: ['text'],
        },
      },
    ];
    let assistant: { content: ContentBlock[] } | null = null;
    let stop = '';
    for await (const ev of provider.stream({
      model: resolved.model,
      system: 'You are a tool-calling assistant. Use the provided tool when asked.',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Call the echo tool with text "hello". Use the tool; do not answer directly.' },
          ],
        },
      ],
      tools,
      maxTokens: 256,
    })) {
      if (ev.type === 'done') {
        assistant = ev.message;
        stop = ev.stopReason;
      }
    }
    const toolUse = assistant?.content.find(
      (b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
    );
    if (toolUse) {
      console.log(`[2/2] tool call       : PASS  ${toolUse.name}(${JSON.stringify(toolUse.input)}) stop=${stop}`);
    } else {
      console.log(`[2/2] tool call       : FAIL  the model did not call the echo tool (stop=${stop})`);
      failed = true;
    }
  } catch (err) {
    console.log(`[2/2] tool call       : FAIL  ${errorMessage(err)}`);
    failed = true;
  }

  console.log('');
  console.log(failed ? 'Result: some checks FAILED' : 'Result: all checks passed');
  return failed ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(errorMessage(err));
    process.exitCode = 1;
  });
