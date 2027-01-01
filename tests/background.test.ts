import { describe, expect, it } from 'vitest';
import { BackgroundTaskManager, type BackgroundTaskSnapshot } from '../src/tasks/background.js';
import { BashTool } from '../src/tools/bash.js';
import { FileStateTracker } from '../src/tools/file-state.js';
import { TodoList, type ToolContext } from '../src/tools/types.js';

function makeCtx(manager: BackgroundTaskManager): ToolContext {
  return {
    cwd: process.cwd(),
    sessionId: 'test-session',
    settings: {} as ToolContext['settings'],
    fileState: new FileStateTracker(),
    todos: new TodoList(),
    background: manager,
  };
}

function waitDone(manager: BackgroundTaskManager): Promise<BackgroundTaskSnapshot> {
  return new Promise((resolve) => {
    const unsub = manager.subscribe((task) => {
      if (task.status !== 'running') {
        unsub();
        resolve(task);
      }
    });
  });
}

/** 延迟一段时间后再输出指定文本的 shell 命令（cmd.exe 没有 sleep，用 ping 代替） */
function delayedEcho(text: string, ms: number): string {
  if (process.platform === 'win32') {
    const pings = Math.max(2, Math.ceil(ms / 1000) + 1);
    return `ping -n ${pings} 127.0.0.1 > nul & echo ${text}`;
  }
  return `sleep ${ms / 1000}; echo ${text}`;
}

describe('后台 Bash 任务管理', () => {
  it('register/finish 更新状态并通知订阅者，重复 finish 忽略', () => {
    const m = new BackgroundTaskManager();
    const seen: BackgroundTaskSnapshot[] = [];
    const unsub = m.subscribe((s) => seen.push(s));
    const handle = m.register({ description: '后台任务', command: 'echo hi' });
    expect(handle.id).toBe('bash_1');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.status).toBe('running');
    handle.finish(0, 'hi');
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({ status: 'completed', exitCode: 0, output: 'hi', description: '后台任务' });
    handle.finish(1, 'ignored');
    expect(seen).toHaveLength(2);
    expect(m.list()).toHaveLength(1);
    expect(m.get(handle.id)!.status).toBe('completed');
    unsub();
  });

  it('detachForeground 调用一次 detach 后返回 false', () => {
    const m = new BackgroundTaskManager();
    let detached = 0;
    m.setForeground({
      description: 'd',
      command: 'c',
      detach: () => {
        detached += 1;
      },
    });
    expect(m.detachForeground()).toBe(true);
    expect(detached).toBe(1);
    expect(m.detachForeground()).toBe(false);
  });

  it('run_in_background 立即返回任务 ID，完成后通知输出与退出码', async () => {
    const m = new BackgroundTaskManager();
    const done = waitDone(m);
    const res = await BashTool.execute(
      { command: delayedEcho('bg-ok', 200), description: '后台测试', run_in_background: true },
      makeCtx(m),
    );
    expect(res.isError).toBeFalsy();
    expect(res.display).toBe('Running in the background');
    expect(res.content).toContain('bash_1');
    const snap = await done;
    expect(snap.status).toBe('completed');
    expect(snap.exitCode).toBe(0);
    expect(snap.output).toContain('bg-ok');
  });

  it('后台命令非零退出码记为 failed', async () => {
    const m = new BackgroundTaskManager();
    const done = waitDone(m);
    await BashTool.execute({ command: 'exit 3', description: '失败任务', run_in_background: true }, makeCtx(m));
    const snap = await done;
    expect(snap.status).toBe('failed');
    expect(snap.exitCode).toBe(3);
  });

  it('前台 Bash 可被 Ctrl+B（detachForeground）转入后台，立即返回结果并在结束时收到通知', async () => {
    const m = new BackgroundTaskManager();
    const done = waitDone(m);
    const p = BashTool.execute({ command: delayedEcho('fg-ok', 300), description: '前台转后台' }, makeCtx(m));
    expect(m.list()).toHaveLength(0);
    expect(m.detachForeground()).toBe(true);
    const res = await p;
    expect(res.display).toBe('Running in the background');
    expect(res.content).toContain('bash_1');
    const snap = await done;
    expect(snap.status).toBe('completed');
    expect(snap.output).toContain('fg-ok');
    expect(snap.description).toBe('前台转后台');
  });

  it('前台 Bash 正常结束时清理 foreground（不能再被转入后台）', async () => {
    const m = new BackgroundTaskManager();
    const res = await BashTool.execute({ command: 'echo done-ok' }, makeCtx(m));
    expect(res.isError).toBeFalsy();
    expect(res.content).toContain('done-ok');
    expect(m.detachForeground()).toBe(false);
  });
});
