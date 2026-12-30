import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'mogong';

function readVersion(): string {
  try {
    // src/core/version.ts 与 dist/core/version.js 都在包根下一级目录
    const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const VERSION = readVersion();
