/** 听歌识曲：用 MIT 许可的 shazamio-core 生成音频指纹，发到 Shazam 的公开识别接口。 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export interface RecognizedSong {
  title: string;
  artist: string;
  provider: 'shazam';
  url?: string;
}

interface DecodedSignature {
  readonly number_samples: number;
  readonly samplems: number;
  readonly uri: string;
  free?: () => void;
}

interface ShazamCore {
  recognizeBytes(bytes: Uint8Array): DecodedSignature[];
}

interface ShazamResponse {
  matches?: unknown[];
  track?: {
    title?: unknown;
    subtitle?: unknown;
    url?: unknown;
  };
}

export function parseShazamResponse(input: unknown): RecognizedSong | null {
  if (!input || typeof input !== 'object') return null;
  const record = input as ShazamResponse;
  if (!Array.isArray(record.matches) || record.matches.length === 0) return null;
  const track = record.track;
  if (!track || typeof track.title !== 'string' || !track.title.trim()) return null;
  return {
    title: track.title.trim(),
    artist: typeof track.subtitle === 'string' ? track.subtitle.trim() : '',
    provider: 'shazam',
    ...(typeof track.url === 'string' ? { url: track.url } : {}),
  };
}

export async function recognizeSignature(
  signatureUri: string,
  sampleMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<RecognizedSong | null> {
  const language = 'zh-CN';
  const country = 'CN';
  const url =
    `https://amp.shazam.com/discovery/v5/${language}/${country}/iphone/-/tag/${randomUUID()}/${randomUUID()}` +
    '?sync=true&webv3=true&sampling=true&connected=&shazamapiversion=v3&sharehub=true&hubv5minorversion=v5.1&hidelb=true&video=v3';
  const body = JSON.stringify({
    timezone: 'Asia/Shanghai',
    signature: { uri: signatureUri, samplems: sampleMs },
    timestamp: Date.now(),
    context: {},
    geolocation: {},
  });
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'X-Shazam-Platform': 'IPHONE',
      'X-Shazam-AppVersion': '14.1.0',
      Accept: '*/*',
      'Content-Type': 'application/json',
      'Accept-Language': language,
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return null;
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    return null;
  }
  return parseShazamResponse(raw);
}

/** 用一段 16 kHz 单声道 16-bit WAV 做指纹识别；识别不出来或网络失败返回 null。 */
export async function recognizeSongFromWav(
  wav: Uint8Array,
  fetchImpl: typeof fetch = fetch,
): Promise<RecognizedSong | null> {
  if (!wav || wav.length === 0) return null;
  let core: ShazamCore;
  let signatures: DecodedSignature[] = [];
  try {
    core = require('shazamio-core') as ShazamCore;
    if (typeof core.recognizeBytes !== 'function') return null;
    signatures = core.recognizeBytes(wav);
    if (!signatures.length) return null;
    let best = signatures[0];
    for (const signature of signatures) {
      if (signature.samplems >= best.samplems) best = signature;
    }
    if (!best.uri) return null;
    return await recognizeSignature(best.uri, best.samplems, fetchImpl);
  } catch {
    return null;
  } finally {
    for (const signature of signatures) {
      try {
        signature.free?.();
      } catch {
        // The wasm object may already have been collected.
      }
    }
  }
}
