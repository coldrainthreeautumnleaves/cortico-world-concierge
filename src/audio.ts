/** 听声：用 WASAPI 系统环回采集，降成 16 kHz 单声道 WAV，交给语音转文字接口。 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface LoopbackHandle {
  startSystemAudio(callback: (chunk: Buffer) => void): void;
  stop(): void;
}

interface LoopbackModule {
  LoopbackCapture: new () => LoopbackHandle;
}

export function loadLoopbackCapture(): LoopbackModule {
  if (process.platform !== 'win32') {
    throw new Error('听声音目前只支持 Windows（WASAPI 系统环回）。');
  }
  const mod = require('loopback-capture') as LoopbackModule;
  if (!mod?.LoopbackCapture) throw new Error('loopback-capture 模块不可用。');
  return mod;
}

/** 粗略测音量：全部采样太慢，抽样算平均振幅（0–32768）；用于跳过纯静音。 */
export function pcmEnergy(chunks: Buffer[]): number {
  let total = 0;
  let count = 0;
  for (const chunk of chunks) {
    const samples = Math.floor(chunk.length / 2);
    const step = Math.max(1, Math.floor(samples / 2000));
    for (let i = 0; i < samples; i += step) {
      total += Math.abs(chunk.readInt16LE(i * 2));
      count += 1;
    }
  }
  return count === 0 ? 0 : total / count;
}

/** 48 kHz 立体声 16-bit PCM → 16 kHz 单声道 16-bit WAV。 */
export function pcmToWav16kMono(chunks: Buffer[]): Buffer {
  const source = Buffer.concat(chunks);
  const frames = Math.floor(source.length / 4);
  const outFrames = Math.floor(frames / 3);
  const samples = new Int16Array(outFrames);
  for (let i = 0; i < outFrames; i += 1) {
    let sum = 0;
    for (let k = 0; k < 3; k += 1) {
      const frame = i * 3 + k;
      sum += source.readInt16LE(frame * 4);
      sum += source.readInt16LE(frame * 4 + 2);
    }
    samples[i] = Math.max(-32768, Math.min(32767, Math.round(sum / 6)));
  }
  return encodeWavPcm16(samples, 16_000);
}

/** 录一小段电脑正在播放的声音（默认 8 秒）→ 16k 单声道 WAV，用于听歌识曲。 */
export function captureLoopbackWav16k(durationMs = 8_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let capture: LoopbackHandle;
    try {
      capture = new (loadLoopbackCapture().LoopbackCapture)();
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const chunks: Buffer[] = [];
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        capture.stop();
      } catch {
        // The capture can already be closed after a device change.
      }
      try {
        resolve(pcmToWav16kMono(chunks));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    timer = setTimeout(finish, Math.max(1_000, Math.min(20_000, durationMs)));
    try {
      capture.startSystemAudio((chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    } catch (error) {
      settled = true;
      if (timer) clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function encodeWavPcm16(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) buffer.writeInt16LE(samples[i]!, 44 + i * 2);
  return buffer;
}

/** 全英文的自动转写结果再用 language=zh 复核：复核出中文说明原音频是中文被误判，用中文；仍是英文就是真英文。 */
export function preferVerifiedTranscript(autoTranscript: string, zhTranscript: string): string {
  return /[\u3400-\u9fff]/.test(zhTranscript) ? zhTranscript.trim() : autoTranscript;
}

export async function transcribeWav(
  wav: Buffer,
  config: { url: string; model: string; key: string; language?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!config.url || !config.model || !config.key) throw new Error('语音转文字接口还没配置好。');
  const form = new FormData();
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'hearing.wav');
  form.append('model', config.model);
  if (config.language) form.append('language', config.language);
  const response = await fetchImpl(config.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.key}` },
    body: form,
    signal: AbortSignal.timeout(30_000),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`语音转文字接口返回 HTTP ${response.status}：${raw.slice(0, 200)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('语音转文字接口返回的不是 JSON。');
  }
  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  return typeof record?.text === 'string' ? record.text : '';
}
