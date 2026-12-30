import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  installPlugin,
  listInstalledPlugins,
  loadPluginIndex,
  removePlugin,
  searchPlugins,
} from '../src/plugins/install.js';
import { applyPluginSettings, loadPlugins } from '../src/plugins/registry.js';

let tmpRoot: string;
let cwd: string;
let home: string;
let sourceDir: string;

function writeSourcePlugin(dir: string, name = 'demo-plugin'): void {
  fs.mkdirSync(path.join(dir, 'commands'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugin.json'),
    JSON.stringify({
      name,
      version: '0.2.0',
      description: '演示插件',
      commands: 'commands',
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] },
      mcpServers: { demo: { command: 'echo', args: ['hi'] } },
    }),
  );
  fs.writeFileSync(path.join(dir, 'commands', 'greet.md'), '---\ndescription: 打招呼\n---\n对 $ARGUMENTS 打个招呼\n');
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mogong-plugininst-'));
  cwd = path.join(tmpRoot, 'proj');
  home = path.join(tmpRoot, 'home');
  sourceDir = path.join(tmpRoot, 'src-plugin');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  writeSourcePlugin(sourceDir);
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('插件安装 / 列表 / 卸载', () => {
  it('从本地目录安装：复制文件、合并 hooks / mcpServers 与命令', async () => {
    const info = await installPlugin(sourceDir, { cwd, homeDir: home });
    expect(info).toMatchObject({ name: 'demo-plugin', version: '0.2.0', enabled: true });
    expect(fs.existsSync(path.join(info.dir, 'plugin.json'))).toBe(true);
    expect(fs.existsSync(path.join(info.dir, 'commands', 'greet.md'))).toBe(true);

    const installed = listInstalledPlugins(home);
    expect(installed).toHaveLength(1);
    expect(installed[0]).toMatchObject({ name: 'demo-plugin', version: '0.2.0', enabled: true });

    const loaded = loadPlugins(cwd, home);
    expect(loaded.map((p) => p.name)).toEqual(['demo-plugin']);
    const merged = applyPluginSettings({}, cwd, home);
    expect(merged.hooks?.Stop).toHaveLength(1);
    expect(merged.mcpServers?.demo).toMatchObject({ command: 'echo' });

    // 重复安装被拒绝
    await expect(installPlugin(sourceDir, { cwd, homeDir: home })).rejects.toThrow('已安装');
  });

  it('通过索引搜索并按名称安装；索引支持本地文件', async () => {
    const registryFile = path.join(tmpRoot, 'registry.json');
    fs.writeFileSync(
      registryFile,
      JSON.stringify({
        plugins: [
          { name: 'demo-plugin', version: '0.2.0', description: '演示插件', path: sourceDir },
          { name: 'other-tool', description: 'something else', path: '/nonexistent' },
        ],
      }),
    );
    const all = await loadPluginIndex(registryFile);
    expect(all).toHaveLength(2);
    const hits = await searchPlugins(registryFile, '演示');
    expect(hits.map((h) => h.name)).toEqual(['demo-plugin']);
    expect(await searchPlugins(registryFile, 'zzz')).toEqual([]);

    const info = await installPlugin('demo-plugin', { cwd, homeDir: home, registry: registryFile });
    expect(info.name).toBe('demo-plugin');

    await expect(installPlugin('missing-name', { cwd, homeDir: home, registry: registryFile })).rejects.toThrow(
      '没有 "missing-name"',
    );
    await expect(installPlugin('some-name', { cwd, homeDir: home })).rejects.toThrow('没有配置插件索引');
  });

  it('卸载插件并拒绝非法名称或越界路径', async () => {
    await installPlugin(sourceDir, { cwd, homeDir: home });
    expect(removePlugin('demo-plugin', { homeDir: home }).removed).toBe(true);
    expect(listInstalledPlugins(home)).toHaveLength(0);
    expect(removePlugin('demo-plugin', { homeDir: home }).removed).toBe(false);
    expect(() => removePlugin('../escape', { homeDir: home })).toThrow('非法的插件名');
    expect(() => removePlugin('..', { homeDir: home })).toThrow('非法的插件名');
  });

  it('非法插件目录缺少 plugin.json 时报错', async () => {
    const emptyDir = path.join(tmpRoot, 'empty');
    fs.mkdirSync(emptyDir);
    await expect(installPlugin(emptyDir, { cwd, homeDir: home })).rejects.toThrow('不是有效的插件目录');
  });
});
