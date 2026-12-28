/** 本机桌面桥：通过常驻 PowerShell 进程截屏，并用 Win32 发送鼠标/键盘输入。 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ForegroundState, ScreenSample } from './game.ts';

const WORKER_FILE = fileURLToPath(new URL('./desktop-worker.ps1', import.meta.url));

export interface ScreenFrame {
  bytes: Buffer;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  originX: number;
  originY: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface WorkerReply {
  id?: unknown;
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}

export class DesktopController {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private stdoutBuffer = '';
  private stderrTail = '';
  private captureSeq = 0;
  /** 前台窗口快照：陪看/游戏/弹幕/直播几路轮询共用，300ms 内不重复问 worker。 */
  private foregroundCache: { at: number; value: ForegroundState | null } | null = null;
  private foregroundInFlight: Promise<ForegroundState | null> | null = null;
  /** 低分辨率采样短缓存：同一采样宽度 250ms 内复用，避免几路轮询同一帧重复问 worker。 */
  private sampleCache = new Map<number, { at: number; value: ScreenSample }>();
  private sampleInFlight = new Map<number, Promise<ScreenSample>>();

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null) return this.child;
    if (process.platform !== 'win32') throw new Error('陪看目前只支持 Windows 桌面。');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', WORKER_FILE],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.child = child;
    this.stdoutBuffer = '';
    this.stderrTail = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.readStdout(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4000);
    });
    child.on('error', (error) => this.failAll(new Error(`桌面桥启动失败：${error.message}`)));
    child.on('exit', (code) => {
      const detail = this.stderrTail.trim();
      this.failAll(
        new Error(`桌面桥已退出（${code ?? 'unknown'}）${detail ? `：${detail.slice(0, 300)}` : ''}`),
      );
    });
    return child;
  }

  private readStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline = this.stdoutBuffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      newline = this.stdoutBuffer.indexOf('\n');
      if (!line) continue;
      let reply: WorkerReply;
      try {
        reply = JSON.parse(line) as WorkerReply;
      } catch {
        continue;
      }
      const id = typeof reply.id === 'number' ? reply.id : Number(reply.id);
      if (!Number.isInteger(id)) continue;
      const pending = this.pending.get(id);
      if (!pending) continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (reply.ok === false) pending.reject(new Error(reply.error || '桌面操作失败。'));
      else pending.resolve(reply);
    }
  }

  private failAll(error: Error): void {
    if (this.child && this.child.exitCode === null && error.message.includes('桌面桥已退出')) {
      // The child already exited; just remember that it is gone.
      this.child = null;
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private request<T>(payload: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.ensureWorker();
    } catch (error) {
      return Promise.reject(error);
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('桌面操作超时。'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, 'utf8');
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async captureScreen(maxWidth = 1600): Promise<ScreenFrame> {
    const out = join(
      tmpdir(),
      `concierge-screen-${process.pid}-${Date.now()}-${(this.captureSeq += 1)}-${randomBytes(3).toString('hex')}.jpg`,
    );
    try {
      const meta = await this.request<{
        originX?: number;
        originY?: number;
        screenWidth?: number;
        screenHeight?: number;
        width?: number;
        height?: number;
      }>({ action: 'capture', out, maxWidth }, 25_000);
      const bytes = await readFile(out);
      return {
        bytes,
        width: Number(meta.width ?? 0),
        height: Number(meta.height ?? 0),
        screenWidth: Number(meta.screenWidth ?? 0),
        screenHeight: Number(meta.screenHeight ?? 0),
        originX: Number(meta.originX ?? 0),
        originY: Number(meta.originY ?? 0),
      };
    } finally {
      await unlink(out).catch(() => {});
    }
  }

  /** 抓一帧低分辨率灰度采样，用来判断画面有没有明显变化（不写图片文件）。 */
  async captureSample(sampleWidth = 32): Promise<ScreenSample> {
    const cached = this.sampleCache.get(sampleWidth);
    if (cached && Date.now() - cached.at < 250) return cached.value;
    const inFlight = this.sampleInFlight.get(sampleWidth);
    if (inFlight) return inFlight;
    const task = this.request<{ width?: unknown; height?: unknown; gray?: unknown }>(
      { action: 'sample', sampleWidth },
      15_000,
    )
      .then((reply) => {
        const gray = Array.isArray(reply.gray)
          ? reply.gray.map((value) => Number(value)).filter((value) => Number.isFinite(value))
          : [];
        const sample: ScreenSample = {
          width: Number(reply.width ?? 0),
          height: Number(reply.height ?? 0),
          gray,
        };
        this.sampleCache.set(sampleWidth, { at: Date.now(), value: sample });
        return sample;
      })
      .finally(() => {
        if (this.sampleInFlight.get(sampleWidth) === task) this.sampleInFlight.delete(sampleWidth);
      });
    this.sampleInFlight.set(sampleWidth, task);
    return task;
  }

  /** 通过常驻桌面桥读当前前台窗口，避免每次轮询都新起一个 PowerShell。 */
  async readForegroundState(): Promise<ForegroundState | null> {
    if (this.foregroundCache && Date.now() - this.foregroundCache.at < 300) {
      return this.foregroundCache.value;
    }
    if (this.foregroundInFlight) return this.foregroundInFlight;
    const task = this.request<{
      active?: unknown;
      process?: unknown;
      title?: unknown;
      fullscreen?: unknown;
      state?: unknown;
      width?: unknown;
      height?: unknown;
    }>({ action: 'gameState' }, 8_000)
      .then((reply) => {
        const value: ForegroundState | null =
          reply.active !== true
            ? null
            : {
                active: true,
                process: typeof reply.process === 'string' ? reply.process : '',
                title: typeof reply.title === 'string' ? reply.title : '',
                fullscreen: reply.fullscreen === true,
                state: typeof reply.state === 'number' ? reply.state : 0,
                width: Number(reply.width ?? 0),
                height: Number(reply.height ?? 0),
              };
        this.foregroundCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        if (this.foregroundInFlight === task) this.foregroundInFlight = null;
      });
    this.foregroundInFlight = task;
    return task;
  }

  /** 距上次鼠标/键盘输入过了多少秒（Windows GetLastInputInfo，只读空闲时长，不记录按键内容）。 */
  async idleSeconds(): Promise<number> {
    const reply = await this.request<{ idleSeconds?: unknown }>({ action: 'idle' }, 8_000);
    const value = Number(reply.idleSeconds);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  }

  moveMouse(x: number, y: number): Promise<void> {
    return this.request<void>({ action: 'move', x, y }, 10_000);
  }

  clickMouse(x: number, y: number, button: 'left' | 'right' | 'middle', count = 1): Promise<void> {
    return this.request<void>({ action: 'click', x, y, button, count }, 12_000);
  }

  dragMouse(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    return this.request<void>({ action: 'drag', x: fromX, y: fromY, toX, toY }, 20_000);
  }

  scrollMouse(amount: number, x?: number, y?: number): Promise<void> {
    return this.request<void>({ action: 'scroll', amount, x, y }, 20_000);
  }

  typeText(text: string): Promise<void> {
    return this.request<void>({ action: 'type', text }, 30_000);
  }

  sendKeys(sendKeys: string): Promise<void> {
    return this.request<void>({ action: 'key', sendKeys }, 20_000);
  }

  close(): void {
    const child = this.child;
    this.child = null;
    this.foregroundCache = null;
    this.sampleCache.clear();
    this.failAll(new Error('桌面桥已关闭。'));
    if (child && child.exitCode === null) {
      try {
        child.stdin.end();
      } catch {
        // already closed
      }
      child.kill();
    }
  }
}

const KEY_NAMES: Record<string, string> = {
  enter: '{ENTER}',
  return: '{ENTER}',
  tab: '{TAB}',
  esc: '{ESC}',
  escape: '{ESC}',
  backspace: '{BACKSPACE}',
  delete: '{DELETE}',
  del: '{DELETE}',
  insert: '{INSERT}',
  up: '{UP}',
  down: '{DOWN}',
  left: '{LEFT}',
  right: '{RIGHT}',
  home: '{HOME}',
  end: '{END}',
  pageup: '{PGUP}',
  pagedown: '{PGDN}',
  space: ' ',
  f1: '{F1}',
  f2: '{F2}',
  f3: '{F3}',
  f4: '{F4}',
  f5: '{F5}',
  f6: '{F6}',
  f7: '{F7}',
  f8: '{F8}',
  f9: '{F9}',
  f10: '{F10}',
  f11: '{F11}',
  f12: '{F12}',
};

/** "ctrl+s" / "enter" / "ctrl+a delete" → Windows Forms SendKeys syntax. */
export function keysToSendKeys(keys: string): string {
  const chords = keys.trim().split(/\s+/).filter(Boolean);
  if (chords.length === 0) throw new Error('keys 不能为空。');
  return chords
    .map((chord) =>
      chord
        .split('+')
        .map((raw) => {
          const key = raw.trim().toLowerCase();
          if (!key) throw new Error(`无法识别按键组合：${chord}`);
          if (key === 'ctrl' || key === 'control') return '^';
          if (key === 'alt') return '%';
          if (key === 'shift') return '+';
          if (key === 'win' || key === 'meta' || key === 'cmd') {
            throw new Error('SendKeys 不支持 Win 键，请使用 ctrl/alt/shift 组合。');
          }
          if (KEY_NAMES[key]) return KEY_NAMES[key];
          if (/^[a-z0-9]$/.test(key)) return key;
          if (key.length === 1) return `{${key}}`;
          throw new Error(`无法识别按键：${raw}`);
        })
        .join(''),
    )
    .join(' ');
}
