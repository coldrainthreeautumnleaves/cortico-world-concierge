/** world 的纯工具函数（格式化/截断/文本摘要等）。 */
import { createHash } from 'node:crypto';
import type { Language } from 'cortico/core/language.ts';
import { DEFAULT_LIVE_CROP, type LiveCrop } from './live-capture.ts';
import type { PendingMemoryTurn } from './store.ts';
import { AUDIO_WINDOW_MS, AUTO_MEMORY_IDLE_MINUTES, AUTO_MEMORY_MAX_CHARS, MEDIA_POLL_INTERVAL_MS } from './constants.ts';

export function sanitizeLiveCrop(input: unknown, fallback: LiveCrop = DEFAULT_LIVE_CROP): LiveCrop {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const x = Math.max(0, Math.min(0.95, num(raw.x, fallback.x)));
  const y = Math.max(0, Math.min(0.95, num(raw.y, fallback.y)));
  const width = Math.max(0.02, Math.min(1 - x, num(raw.width, fallback.width)));
  const height = Math.max(0.02, Math.min(1 - y, num(raw.height, fallback.height)));
  return { x, y, width, height };
}

export function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function isChinese(language?: Language): boolean {
  return !language || language === 'zh' || language === 'zh-Hant';
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function textDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function autoMemoryIdleMs(): number {
  const override = Number(process.env.CONCIERGE_AUTO_MEMORY_IDLE_MS);
  return Number.isFinite(override) && override > 0 ? override : AUTO_MEMORY_IDLE_MINUTES * 60 * 1000;
}

export function mediaPollIntervalMs(): number {
  const override = Number(process.env.CONCIERGE_MEDIA_POLL_MS);
  return Number.isFinite(override) && override > 0 ? override : MEDIA_POLL_INTERVAL_MS;
}

export function audioWindowMs(): number {
  const override = Number(process.env.CONCIERGE_AUDIO_WINDOW_MS);
  return Number.isFinite(override) && override > 0 ? override : AUDIO_WINDOW_MS;
}

/** 一段待蒸对话按插件的方式拼成文本：从新到旧塞进预算；单轮过大时保留最新的部分。 */
export function renderAutoMemoryTurns(turns: PendingMemoryTurn[]): { text: string; count: number } {
  let text = '';
  let count = 0;
  for (const turn of turns) {
    const parts: string[] = [];
    if (turn.user.trim()) parts.push(`用户：${turn.user.trim()}`);
    if (turn.assistant.trim()) parts.push(`助手：${turn.assistant.trim()}`);
    const part = parts.join('\n\n');
    if (!part) continue;
    const next = text ? `${text}\n\n${part}` : part;
    if (next.length <= AUTO_MEMORY_MAX_CHARS) {
      text = next;
      count += 1;
      continue;
    }
    if (count === 0) {
      const marker = '（前文省略）\n';
      return { text: marker + part.slice(-(AUTO_MEMORY_MAX_CHARS - marker.length)), count: 1 };
    }
    break;
  }
  return { text, count };
}
