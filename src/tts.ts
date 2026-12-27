/** 气泡朗读：优先用 Edge 神经语音（流式、可被新气泡打断），失败时快速回退 Windows 本机中文语音。 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const TTS_SCRIPT = fileURLToPath(new URL('./tts.ps1', import.meta.url));
export const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';

type SpeechOutcome = 'ok' | 'failed' | 'cancelled';

/** 每次新朗读或打断都会递增；旧的朗读用旧 token 判断自己是否已经过期。 */
let speechToken = 0;
/** 当前正在播放/连接的朗读的取消函数。 */
let activeCancel: (() => void) | null = null;

/** 立刻停止当前朗读（播放器和 Edge 连接都停），用于新气泡一到就先念新的。 */
export function interruptSpeech(): void {
  speechToken += 1;
  const cancel = activeCancel;
  activeCancel = null;
  try {
    cancel?.();
  } catch {
    // Already stopped.
  }
}

function registerCancel(cancel: () => void): () => void {
  activeCancel = cancel;
  return () => {
    if (activeCancel === cancel) activeCancel = null;
  };
}

function clampVolume(volume: number): number {
  const value = Number.isFinite(volume) ? Math.round(volume) : 100;
  return Math.max(0, Math.min(100, value));
}

function clampSpeed(speed: number): number {
  const value = Number.isFinite(speed) ? speed : 1;
  return Math.max(0.5, Math.min(2, value));
}

function edgeRate(speed: number): string {
  const percent = Math.round((clampSpeed(speed) - 1) * 100);
  return percent >= 0 ? `+${percent}%` : `${percent}%`;
}

function sapiRate(speed: number): number {
  return Math.max(-10, Math.min(10, Math.round((clampSpeed(speed) - 1) * 10)));
}

interface EdgeTtsLike {
  streamAudio?: (text: string) => AsyncGenerator<Buffer | unknown>;
}

function resolveFfplay(): string {
  const configured = process.env.FFPLAY_PATH?.trim();
  if (configured && existsSync(configured)) return configured;
  if (process.platform === 'win32') {
    for (const candidate of ['C:\\ffmpeg\\bin\\ffplay.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffplay.exe']) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'ffplay';
}

/** 去掉舞台说明、动作标签和 Markdown 符号，只留下适合朗读的文字。 */
export function cleanSpeechText(raw: string): string {
  return String(raw ?? '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_~#>|]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

async function speakWithEdge(
  text: string,
  voice: string,
  volume: number,
  speed: number,
  token: number,
): Promise<SpeechOutcome> {
  const { EdgeTTS } = require('node-edge-tts') as { EdgeTTS: new (opts: Record<string, unknown>) => EdgeTtsLike };
  const options = {
    voice,
    lang: 'zh-CN',
    outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
    // Edge 偶尔连接超时/429：5 秒还没开始出声就重试，别让用户等满 20 秒。
    timeout: 5_000,
    rate: edgeRate(speed),
  };
  // Edge 在连续使用时会短暂返回 429；隔几百毫秒再连通常就好。
  // 多次快速重试，避免一遇到 429 就掉到音色完全不同的本机 Huihui 语音。
  // 总等待仍封顶约 12 秒，不因为重试让用户干等。
  const retryDelays = [0, 250, 500, 900, 1_400];
  const edgeStartedAt = Date.now();
  for (let attempt = 0; attempt < retryDelays.length; attempt += 1) {
    if (token !== speechToken) return 'cancelled';
    if (attempt > 0) {
      const wait = retryDelays[attempt];
      if (Date.now() - edgeStartedAt + wait > 13_000) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (token !== speechToken) return 'cancelled';
    }
    if (token !== speechToken) return 'cancelled';
    let ffplay: ReturnType<typeof spawn> | null = null;
    let iterator: AsyncGenerator<Buffer | unknown> | null = null;
    let unregister: (() => void) | null = null;
    let cancelled = false;
    try {
      const tts = new EdgeTTS(options);
      if (typeof tts.streamAudio !== 'function') return 'failed';
      iterator = tts.streamAudio(text);
      ffplay = spawn(
        resolveFfplay(),
        ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-volume', String(clampVolume(volume)), '-f', 'mp3', '-i', 'pipe:0'],
        { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] },
      );
      const stdin = ffplay.stdin;
      if (!stdin) {
        ffplay.kill();
        return 'failed';
      }
      stdin.on('error', () => {});
      const closed = new Promise<number | null>((resolve) => {
        ffplay!.once('close', (code) => resolve(code));
        ffplay!.once('error', () => resolve(-1));
      });
      const cancel = () => {
        cancelled = true;
        try {
          ffplay?.kill();
        } catch {
          // Already gone.
        }
        try {
          void iterator?.return(undefined).catch(() => {});
        } catch {
          // Already closed.
        }
      };
      unregister = registerCancel(cancel);
      let gotAudio = false;
      while (true) {
        const next = await iterator.next();
        if (next.done) break;
        if (cancelled || token !== speechToken) {
          cancel();
          break;
        }
        if (!Buffer.isBuffer(next.value)) continue;
        gotAudio = true;
        if (!stdin.write(next.value)) {
          try {
            await once(stdin, 'drain');
          } catch {
            cancel();
            break;
          }
        }
      }
      try {
        stdin.end();
      } catch {
        // Already closed.
      }
      const code = await closed;
      if (cancelled || token !== speechToken) return 'cancelled';
      if (gotAudio && code === 0) return 'ok';
    } catch {
      if (cancelled || token !== speechToken) return 'cancelled';
      try {
        ffplay?.kill();
      } catch {
        // Already gone.
      }
    } finally {
      unregister?.();
    }
  }
  return token !== speechToken ? 'cancelled' : 'failed';
}

async function speakWithSapi(text: string, volume: number, speed: number, token: number): Promise<SpeechOutcome> {
  if (process.platform !== 'win32') return 'failed';
  const base64 = Buffer.from(text, 'utf8').toString('base64');
  return await new Promise<SpeechOutcome>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          TTS_SCRIPT,
          base64,
          String(clampVolume(volume)),
          String(sapiRate(speed)),
        ],
        { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] },
      );
    } catch {
      resolve('failed');
      return;
    }
    let settled = false;
    let cancelled = false;
    let unregister: (() => void) | null = null;
    const finish = (outcome: SpeechOutcome) => {
      if (settled) return;
      settled = true;
      unregister?.();
      resolve(outcome);
    };
    unregister = registerCancel(() => {
      cancelled = true;
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      finish('cancelled');
    });
    child.once('error', () => finish('failed'));
    child.once('close', (code) => {
      if (cancelled || token !== speechToken) finish('cancelled');
      else finish(code === 0 ? 'ok' : 'failed');
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      finish('failed');
    }, 120_000);
    timer.unref?.();
  });
}

export async function speakText(
  raw: string,
  voiceName = DEFAULT_VOICE,
  volume = 100,
  speed = 1.5,
  onFallback?: (voiceName: string) => void,
): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const text = cleanSpeechText(raw);
  if (!text) return false;
  // 新气泡一开口就打断上一段朗读，让耳朵听到的永远是当前气泡。
  interruptSpeech();
  const token = speechToken;
  if (voiceName && voiceName !== 'local') {
    const outcome = await speakWithEdge(text, voiceName, volume, speed, token);
    if (outcome === 'cancelled' || token !== speechToken) return false;
    if (outcome === 'ok') return true;
    // 在线神经语音失败时不再偷偷换成另一个本机音色（会突然蹦出别的音色）：
    // 这一句跳过；想用本机语音请在音色里明确选「本机语音」。
    try {
      onFallback?.(voiceName);
    } catch {
      // Logging must never block speech.
    }
    return false;
  }
  return (await speakWithSapi(text, volume, speed, token)) === 'ok';
}
