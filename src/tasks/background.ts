/** 后台 Bash 任务管理：登记后台任务、跟踪完成状态、支持把前台 Bash 转入后台（Ctrl+B） */

export type BackgroundStatus = 'running' | 'completed' | 'failed';

export interface BackgroundTaskSnapshot {
  id: string;
  description: string;
  command: string;
  status: BackgroundStatus;
  /** 退出码；被信号终止或启动失败时为 null */
  exitCode: number | null;
  startedAt: number;
  endedAt?: number;
  /** 合并后的 stdout/stderr（已截断） */
  output: string;
}

export interface BackgroundTaskHandle {
  readonly id: string;
  /** 进程结束时上报退出码与输出 */
  finish(exitCode: number | null, output: string): void;
}

/** 当前前台运行的 Bash（可被 Ctrl+B 转入后台） */
export interface ForegroundBash {
  description: string;
  command: string;
  /** 转入后台：由 Bash 工具把当前子进程改为后台任务并立即返回工具结果 */
  detach(): void;
}

export class BackgroundTaskManager {
  private seq = 0;
  private readonly tasks = new Map<string, BackgroundTaskSnapshot>();
  private readonly listeners = new Set<(task: BackgroundTaskSnapshot) => void>();
  private foreground: ForegroundBash | null = null;

  nextId(): string {
    this.seq += 1;
    return `bash_${this.seq}`;
  }

  /** 注册一个后台任务并返回句柄；finish 时更新状态并通知订阅者 */
  register(info: { id?: string; description: string; command: string }): BackgroundTaskHandle {
    const id = info.id ?? this.nextId();
    const snapshot: BackgroundTaskSnapshot = {
      id,
      description: info.description,
      command: info.command,
      status: 'running',
      exitCode: null,
      startedAt: Date.now(),
      output: '',
    };
    this.tasks.set(id, snapshot);
    this.emit(snapshot);
    return {
      id,
      finish: (exitCode, output) => {
        const cur = this.tasks.get(id);
        if (cur?.status !== 'running') return;
        const next: BackgroundTaskSnapshot = {
          ...cur,
          status: exitCode === 0 ? 'completed' : 'failed',
          exitCode,
          endedAt: Date.now(),
          output,
        };
        this.tasks.set(id, next);
        this.emit(next);
      },
    };
  }

  setForeground(entry: ForegroundBash): void {
    this.foreground = entry;
  }

  clearForeground(entry: ForegroundBash): void {
    if (this.foreground === entry) this.foreground = null;
  }

  /** 把当前前台 Bash 转入后台；没有可转的命令时返回 false */
  detachForeground(): boolean {
    const entry = this.foreground;
    if (!entry) return false;
    this.foreground = null;
    entry.detach();
    return true;
  }

  get(id: string): BackgroundTaskSnapshot | undefined {
    const task = this.tasks.get(id);
    return task ? { ...task } : undefined;
  }

  list(): BackgroundTaskSnapshot[] {
    return [...this.tasks.values()].map((t) => ({ ...t }));
  }

  /** 订阅任务状态变化（注册 running、完成/失败），返回取消订阅函数 */
  subscribe(listener: (task: BackgroundTaskSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(task: BackgroundTaskSnapshot): void {
    const copy = { ...task };
    for (const listener of [...this.listeners]) {
      try {
        listener(copy);
      } catch {
        /* 监听者异常不影响任务状态 */
      }
    }
  }
}
