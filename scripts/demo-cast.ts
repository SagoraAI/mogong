#!/usr/bin/env tsx
/**
 * 生成 asciinema v2 录制文件（.cast）：用 mock provider 跑一次无头会话，把带工具调用与
 * 流式输出的演示内容写成 cast。没有录屏工具的环境里也能产出可播放 / 可转 GIF 的素材：
 *   asciinema play demo.cast
 *   agg demo.cast demo.gif
 *
 * 用法：npm run demo:cast -- [输出路径，默认 demo.cast]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli.js');
if (!fs.existsSync(cli)) {
  process.stderr.write('未找到 dist/cli.js，请先运行 npm run build\n');
  process.exit(1);
}

const outPath = path.resolve(process.argv[2] ?? 'demo.cast');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-demo-'));
const cwd = path.join(tmp, 'proj');
const home = path.join(tmp, 'home');
fs.mkdirSync(path.join(cwd, '.mogong'), { recursive: true });
fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(cwd, 'README.md'), '# Demo\n\nA tiny demo project.\n');
fs.writeFileSync(
  path.join(cwd, '.mogong', 'settings.json'),
  JSON.stringify({
    provider: 'mock',
    model: 'mock',
    providers: {
      mock: {
        type: 'mock',
        script: [
          { text: '我先看看仓库里有哪些 Markdown 文件。', toolUse: [{ name: 'Glob', input: { pattern: '*.md' } }] },
          {
            text: '把接下来的步骤记入待办。',
            toolUse: [
              {
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: '浏览仓库文件', status: 'completed' },
                    { content: '总结项目结构', status: 'in_progress' },
                  ],
                },
              },
            ],
          },
          { text: '完成：这是一个最小演示仓库（README.md），mock 工具调用已成功执行。' },
        ],
      },
    },
  }),
);

const prompt = '帮我了解这个仓库';
const res = spawnSync(process.execPath, [cli, '-p', prompt, '--allowedTools', 'TodoWrite'], {
  cwd,
  env: { ...process.env, MOGONG_HOME: home, MOGONG_LANG: 'zh' },
  encoding: 'utf8',
  timeout: 30000,
});

let output = `\x1b[1;36m$ mogong -p "${prompt}"\x1b[0m\n`;
const stderrLines = (res.stderr ?? '').trim().split('\n').filter(Boolean);
for (const line of stderrLines) output += `\x1b[2m${line}\x1b[0m\n`;
output += `${(res.stdout ?? '').trim()}\n`;
fs.rmSync(tmp, { recursive: true, force: true });

// 按行构造带时间轴的 cast 事件，模拟逐段输出
const lines = output
  .split('\n')
  .map((l, i, arr) => (i < arr.length - 1 ? `${l}\n` : l))
  .filter((l) => l.length > 0);
const events: Array<[number, 'o', string]> = [];
let t = 0.3;
for (const line of lines) {
  events.push([Number(t.toFixed(2)), 'o', line]);
  t += 0.35;
}
const header = {
  version: 2,
  width: 100,
  height: 30,
  timestamp: Math.floor(Date.now() / 1000),
  title: 'Mogong demo (mock provider)',
  env: { TERM: 'xterm-256color', SHELL: '/bin/bash' },
};
const cast = [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join('\n');
fs.writeFileSync(outPath, `${cast}\n`);
process.stdout.write(`已写入 ${outPath}（${lines.length} 行）\n`);
process.stdout.write(
  '可用 asciinema play <file> 回放，或用 agg <file> demo.gif 转 GIF（需自行安装 asciinema / agg）。\n',
);
