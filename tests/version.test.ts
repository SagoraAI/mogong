import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseTagVersion, VERSION } from '../src/core/version.js';

const pkg = JSON.parse(
  fs.readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
) as { version: string };

describe('版本号（git tag 为权威来源）', () => {
  it('parseTagVersion 接受 v 前缀与非预发布版本', () => {
    expect(parseTagVersion('v0.1.0')).toBe('0.1.0');
    expect(parseTagVersion('0.1.0')).toBe('0.1.0');
    expect(parseTagVersion('  v1.20.300  ')).toBe('1.20.300');
  });

  it('parseTagVersion 接受预发布标识（如 v0.2.0-rc.1）', () => {
    expect(parseTagVersion('v0.2.0-rc.1')).toBe('0.2.0-rc.1');
    expect(parseTagVersion('v1.0.0-alpha.2')).toBe('1.0.0-alpha.2');
    expect(parseTagVersion('v0.1.0-dev.3.g0fbfe5b.dirty')).toBe('0.1.0-dev.3.g0fbfe5b.dirty');
  });

  it('parseTagVersion 拒绝非 semver', () => {
    for (const bad of ['', 'v', 'v1', 'v1.2', 'v1.2.3.4', 'latest', 'v01.2.3', 'v1.2.3+build', 'v1.2.3-']) {
      expect(parseTagVersion(bad)).toBeNull();
    }
  });

  it('VERSION 是合法 semver；未构建时回退到 package.json 的版本', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    // 单元测试从源码运行：src/build-info.json 不存在，因此应回退到 package.json
    expect(VERSION).toBe(parseTagVersion(pkg.version));
  });
});
