/** 气泡朗读：优先用 Edge 神经语音，失败时回退 Windows 本机中文语音。 */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const TTS_SCRIPT = fileURLToPath(new URL('./tts.ps1', import.meta.url));
export const DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';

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
  ttsPromise?: (text: string, file: string) => Promise<void>;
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

async function speakWithEdge(text: string, voice: string, volume: number, speed: number): Promise<boolean> {
  const { EdgeTTS } = require('node-edge-tts') as { EdgeTTS: new (opts: Record<string, unknown>) => EdgeTtsLike };
  const options = {
    voice,
    lang: 'zh-CN',
    outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
    timeout: 20_000,
    rate: edgeRate(speed),
  };
  // 1) Stream chunks straight into ffplay: first words start in ~0.6–1s instead of waiting for the whole mp3.
  try {
    const tts = new EdgeTTS(options);
    if (typeof tts.streamAudio === 'function') {
      const ffplay = spawn(
        resolveFfplay(),
        ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-volume', String(clampVolume(volume)), '-f', 'mp3', '-i', 'pipe:0'],
        { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] },
      );
      ffplay.stdin?.on('error', () => {});
      const closed = new Promise<number | null>((resolve) => {
        ffplay.once('close', (code) => resolve(code));
        ffplay.once('error', () => resolve(-1));
      });
      let gotAudio = false;
      try {
        for await (const chunk of tts.streamAudio(text)) {
          if (!Buffer.isBuffer(chunk)) continue;
          gotAudio = true;
          if (!ffplay.stdin.write(chunk)) await once(ffplay.stdin, 'drain');
        }
        try {
          ffplay.stdin.end();
        } catch {
          // Already closed.
        }
        const code = await closed;
        if (gotAudio && code === 0) return true;
      } catch {
        try {
          ffplay.kill();
        } catch {
          // Already gone.
        }
        await closed.catch(() => null);
      }
    }
  } catch {
    // Fall through to the buffered path below.
  }
  // 2) Buffered fallback: synthesize the whole mp3, then play it.
  const dir = await mkdtemp(join(tmpdir(), 'concierge-tts-'));
  const file = join(dir, 'voice.mp3');
  try {
    let ok = false;
    for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
      try {
        const tts = new EdgeTTS(options);
        if (typeof tts.ttsPromise !== 'function') return false;
        await tts.ttsPromise(text, file);
        const info = await stat(file).catch(() => null);
        ok = Boolean(info && info.size > 100);
      } catch {
        ok = false;
      }
      if (!ok && attempt === 0) await new Promise((resolve) => setTimeout(resolve, 700));
    }
    if (!ok) return false;
    await execFileAsync(
      resolveFfplay(),
      ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-volume', String(clampVolume(volume)), '-i', file],
      { timeout: 120_000, windowsHide: true, maxBuffer: 256 * 1024 },
    );
    return true;
  } catch {
    return false;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function speakWithSapi(text: string, volume: number, speed: number): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const base64 = Buffer.from(text, 'utf8').toString('base64');
  try {
    await execFileAsync(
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
      { timeout: 120_000, windowsHide: true, maxBuffer: 256 * 1024, encoding: 'utf8' },
    );
    return true;
  } catch {
    return false;
  }
}

export async function speakText(
  raw: string,
  voiceName = DEFAULT_VOICE,
  volume = 100,
  speed = 1.5,
): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const text = cleanSpeechText(raw);
  if (!text) return false;
  if (voiceName && voiceName !== 'local') {
    if (await speakWithEdge(text, voiceName, volume, speed)) return true;
  }
  return speakWithSapi(text, volume, speed);
}
