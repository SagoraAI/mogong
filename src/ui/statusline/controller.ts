import type { StatusLineBalanceSettings, StatusLineSettings } from '../../config/settings.js';
import { errorMessage } from '../../core/errors.js';
import { t } from '../../i18n.js';
import { BalanceFetcher } from './balance.js';
import { formatBuiltinStatusLine } from './builtin.js';
import { runStatusLineCommand } from './command.js';
import type { StatusLinePayload } from './types.js';

/** 状态行来源：default 表示未配置（沿用墨工默认状态栏） */
export type StatusLineMode = 'default' | 'builtin' | 'command';

export interface StatusLineControllerOptions {
  settings?: StatusLineSettings;
  /** 取环境变量（余额接口 Key）用 */
  env?: NodeJS.ProcessEnv;
  /** 当前 provider 的 apiKeyEnv 名与已解析到的 Key：余额未单独配置 apiKeyEnv 时用它们 */
  providerApiKeyEnv?: string;
  providerApiKey?: string;
  cwd?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** 外部命令产出新文本 / 余额刷新后调用，用于触发 TUI 重绘 */
  onUpdate?: () => void;
  /** 需要提示用户的警告（命令失败、余额查询失败），相同消息只报一次 */
  onWarn?: (message: string) => void;
}

/** 校验 statusLine 配置，返回需要提示用户的警告（同时决定实际生效的模式） */
export function validateStatusLineSettings(settings: unknown): string[] {
  const warnings: string[] = [];
  if (settings === undefined) return warnings;
  const s = settings as Record<string, unknown>;
  if (s.type !== undefined && s.type !== 'builtin' && s.type !== 'command') {
    warnings.push(t('tui.statusLineBadType'));
  }
  if (s.type === 'command' && (typeof s.command !== 'string' || s.command.trim() === '')) {
    warnings.push(t('tui.statusLineNoCommand'));
  }
  if (s.balance !== undefined) {
    const b = s.balance as Record<string, unknown>;
    if (typeof b.apiUrl !== 'string' || b.apiUrl.trim() === '') warnings.push(t('tui.statusLineBadBalance'));
  }
  return warnings;
}

/** 把状态 JSON 压成指纹，用于判断是否值得重跑外部命令（notice 每次复制都会变，不代表状态变化） */
function commandFingerprint(payload: StatusLinePayload): string {
  return JSON.stringify({
    version: payload.version,
    provider: payload.provider,
    model: payload.model,
    mode: payload.mode,
    sessionId: payload.sessionId,
    busy: payload.busy,
    turn: payload.turn,
    session: payload.session,
    context: payload.context,
  });
}

/**
 * 状态行控制器（与 React 解耦，便于单测）：
 * - `type: 'builtin'`：渲染内建 HUD，并在配置了 `balance` 时按 `cacheSeconds` 拉余额；
 * - `type: 'command'`：异步跑外部命令（状态变化或 `refreshInterval` 到期时重跑），输出未就绪时回退默认状态栏；
 * - 未配置 / 配置无效：`render()` 返回 null，TUI 沿用默认状态栏。
 */
export class StatusLineController {
  readonly mode: StatusLineMode;
  private readonly settings: StatusLineSettings;
  private readonly opts: StatusLineControllerOptions;
  private readonly balanceFetcher: BalanceFetcher | null = null;
  private lastPayload: StatusLinePayload | null = null;
  private fingerprint = '';
  private commandText: string | null = null;
  private lastRunAt = 0;
  private commandInFlight = false;
  private commandPending = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  private readonly reportedWarnings = new Set<string>();
  private readonly now: () => number;

  constructor(opts: StatusLineControllerOptions = {}) {
    this.opts = opts;
    this.settings = opts.settings ?? {};
    this.now = opts.now ?? (() => Date.now());
    this.mode = resolveMode(opts.settings);
    if (this.mode === 'command') {
      const intervalSeconds = Math.max(0, Number(this.settings.refreshInterval ?? 0) || 0);
      if (intervalSeconds > 0) {
        this.timer = setInterval(() => {
          if (this.disposed) return;
          this.opts.onUpdate?.();
        }, intervalSeconds * 1000);
        this.timer.unref?.();
      }
    }
    if (this.mode === 'builtin') this.balanceFetcher = this.createBalanceFetcher();
  }

  /** 渲染当前状态行文本；返回 null 表示沿用默认状态栏 */
  render(payload: StatusLinePayload): string | null {
    if (this.mode === 'default') return null;
    if (this.mode === 'command') return this.commandText;
    const balance = this.balanceFetcher?.balance ?? null;
    return formatBuiltinStatusLine(balance ? { ...payload, balance } : payload);
  }

  /** 报告新状态：按需触发余额刷新 / 外部命令重跑（异步，结果通过 onUpdate 通知） */
  update(payload: StatusLinePayload): void {
    if (this.disposed) return;
    this.lastPayload = payload;
    if (this.mode === 'builtin') {
      this.maybeRefreshBalance();
      return;
    }
    if (this.mode === 'command') void this.maybeRunCommand(payload);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private warn(message: string): void {
    if (this.reportedWarnings.has(message)) return;
    this.reportedWarnings.add(message);
    this.opts.onWarn?.(message);
  }

  private createBalanceFetcher(): BalanceFetcher | null {
    const cfg: StatusLineBalanceSettings | undefined = this.settings.balance;
    if (!cfg || typeof cfg.apiUrl !== 'string' || cfg.apiUrl.trim() === '') return null;
    const env = this.opts.env ?? process.env;
    const keyEnv = cfg.apiKeyEnv ?? this.opts.providerApiKeyEnv;
    const apiKey = (keyEnv ? env[keyEnv] : undefined) ?? this.opts.providerApiKey;
    return new BalanceFetcher({
      apiUrl: cfg.apiUrl.trim(),
      currency: cfg.currency ?? 'CNY',
      apiKey,
      cacheSeconds: cfg.cacheSeconds,
      fetchImpl: this.opts.fetchImpl,
      now: this.now,
    });
  }

  private maybeRefreshBalance(): void {
    const fetcher = this.balanceFetcher;
    if (!fetcher?.isStale(this.now())) return;
    fetcher
      .refresh()
      .then(() => {
        if (!this.disposed) this.opts.onUpdate?.();
      })
      .catch((err: unknown) => {
        if (this.disposed) return;
        this.warn(t('tui.statusLineBalanceFailed', { error: errorMessage(err) }));
      });
  }

  private async maybeRunCommand(payload: StatusLinePayload): Promise<void> {
    const command = (this.settings.command ?? '').trim();
    if (!command) return;
    if (this.commandInFlight) {
      this.commandPending = true;
      return;
    }
    const fp = commandFingerprint(payload);
    const intervalMs = Math.max(0, Number(this.settings.refreshInterval ?? 0) || 0) * 1000;
    const due = fp !== this.fingerprint || (intervalMs > 0 && this.now() - this.lastRunAt >= intervalMs);
    if (!due) return;

    this.commandInFlight = true;
    this.fingerprint = fp;
    this.lastRunAt = this.now();
    try {
      const res = await runStatusLineCommand(command, payload, {
        timeoutSeconds: this.settings.timeout,
        cwd: this.opts.cwd,
        env: this.opts.env,
      });
      if (this.disposed) return;
      if (res.ok && res.text !== undefined) {
        const changed = res.text !== this.commandText;
        this.commandText = res.text;
        if (changed) this.opts.onUpdate?.();
      } else {
        // 命令失败：保留上一次成功的文本（没有则回退默认状态栏），并提示一次
        this.warn(t('tui.statusLineCommandFailed', { error: res.error ?? 'unknown' }));
      }
    } finally {
      this.commandInFlight = false;
      const next = this.lastPayload;
      if (this.commandPending && next && !this.disposed) {
        this.commandPending = false;
        void this.maybeRunCommand(next);
      }
    }
  }
}

function resolveMode(settings?: StatusLineSettings): StatusLineMode {
  if (!settings) return 'default';
  if (settings.type === 'command') {
    return typeof settings.command === 'string' && settings.command.trim() !== '' ? 'command' : 'default';
  }
  // builtin（默认）与非法 type 都按内建 HUD 处理
  return 'builtin';
}
