/**
 * 直播窗口抓取的 Node 侧客户端：常驻一个 PowerShell worker（src/live-capture.ps1），
 * 通过 stdin/stdout 的 JSON 行调用。抓的是指定窗口的客户区（WGC），窗口被遮挡也能读。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WORKER_SCRIPT = fileURLToPath(new URL('./live-capture.ps1', import.meta.url));

/** 绑定的直播窗口身份：hwnd 用字符串传，避免大整数精度问题；startTime 用来确认是同一个进程。 */
export interface LiveWindowTarget {
  hwnd: string;
  pid: number;
  processName: string;
  startTime: string;
  title?: string;
}

export interface LiveCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LiveWindowInfo extends LiveWindowTarget {
  title: string;
  width: number;
  height: number;
  dpi: number;
  minimized: boolean;
  windowClass: string;
}

export interface LiveWorkerLine {
  text: string;
  /** 相对裁剪后评论区图片的千分比坐标。 */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LiveCaptureResult {
  width: number;
  height: number;
  mime: string;
  variance: number;
  /** 请求 preview 时的 base64 图片（整窗预览是 JPEG，评论区是 PNG）。 */
  data?: string;
  ocr?: { lines: LiveWorkerLine[]; language?: string };
}

/** 直播间右侧互动栏的默认框选区（相对窗口客户区）；抖音直播间和直播伴侣都在这个位置附近。 */
export const DEFAULT_LIVE_CROP: LiveCrop = { x: 0.78, y: 0.3, width: 0.17, height: 0.63 };

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class LiveWindowWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private seq = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private stderrTail = '';

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    if (process.platform !== 'win32') throw new Error('直播窗口抓取只支持 Windows。');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WORKER_SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let index = this.buffer.indexOf('\n');
      while (index >= 0) {
        const line = this.buffer.slice(0, index).trim();
        this.buffer = this.buffer.slice(index + 1);
        if (line) this.handleLine(line);
        index = this.buffer.indexOf('\n');
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-600);
    });
    child.on('exit', () => {
      if (this.child === child) this.child = null;
      this.buffer = '';
      const detail = this.stderrTail.trim();
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`直播窗口抓取进程已退出${detail ? `：${detail}` : ''}`));
      }
      this.pending.clear();
    });
    child.on('error', () => {
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error('直播窗口抓取进程启动失败。'));
      }
      this.pending.clear();
    });
    this.child = child;
    return child;
  }

  private handleLine(line: string): void {
    let payload: { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
    try {
      payload = JSON.parse(line) as typeof payload;
    } catch {
      return;
    }
    const id = typeof payload.id === 'number' ? payload.id : Number(payload.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (payload.ok === true) pending.resolve(payload.result);
    else pending.reject(new Error(typeof payload.error === 'string' ? payload.error : '直播窗口抓取失败'));
  }

  private request<T>(op: string, args: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<T> {
    const child = this.ensure();
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`直播窗口抓取超时（${op}）`));
        try {
          child.kill();
        } catch {
          // The worker may already be gone.
        }
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        child.stdin.write(`${JSON.stringify({ id, op, args })}\n`);
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async listWindows(): Promise<LiveWindowInfo[]> {
    const result = await this.request<{ windows?: LiveWindowInfo[] }>('windows');
    return Array.isArray(result?.windows) ? result.windows : [];
  }

  async validate(target: LiveWindowTarget): Promise<LiveWindowInfo> {
    const result = await this.request<{ window: LiveWindowInfo }>('validate', { target });
    return result.window;
  }

  async capture(
    target: LiveWindowTarget,
    crop: LiveCrop,
    options: { full?: boolean; ocr?: boolean; preview?: boolean } = {},
  ): Promise<LiveCaptureResult> {
    return this.request<LiveCaptureResult>(
      'capture',
      {
        target,
        crop,
        full: options.full === true,
        ocr: options.ocr === true,
        preview: options.preview === true,
      },
      options.ocr ? 25_000 : 15_000,
    );
  }

  dispose(): void {
    const child = this.child;
    this.child = null;
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('直播窗口抓取已停止。'));
    }
    this.pending.clear();
    try {
      child?.kill();
    } catch {
      // Best effort.
    }
  }
}
