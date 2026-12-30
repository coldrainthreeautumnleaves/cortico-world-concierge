/**
 * 直播评论记忆：把采集到的观众评论记在本机 JSON 里，可改文字、写备注、删单条、清空。
 * 做法参照 MIT 许可的扩展 cortico-world-live-comments（yangcy123456）的 lib/memory.js，
 * 改成 Concierge 自己的文件位置（dataDir/live-comments-memory.json）与更简单的同步落盘。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LiveCommentKind } from './live-comments.ts';
import { looksLikeCountOrUi } from './live-comments.ts';

export const LIVE_MEMORY_LIMIT = 500;
/** 同一人 10 分钟内重复同一句只记一条。 */
const LIVE_MEMORY_DEDUPE_MS = 10 * 60 * 1000;
const FILE_NAME = 'live-comments-memory.json';
const KINDS = new Set<LiveCommentKind>(['chat', 'gift', 'follow', 'enter']);

export interface LiveMemoryEntry {
  id: string;
  sender: string;
  text: string;
  kind: LiveCommentKind;
  at: number;
  note: string;
  reply: string;
  edited: number;
}

export interface LiveMemorySnapshot {
  size: number;
  lastError: string;
  file: string;
  items: LiveMemoryEntry[];
}

const clean = (value: unknown): string =>
  String(value ?? '')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, 200);

const kindLabel: Record<LiveCommentKind, string> = { chat: '弹幕', gift: '礼物', follow: '关注', enter: '进场' };

/** 给模型看的记忆行：类型 + 备注 + 回过的话。 */
export function liveMemoryLine(entry: LiveMemoryEntry): string {
  const note = entry.note ? `（备注：${entry.note}）` : '';
  const reply = entry.reply ? ` → 你回过：${entry.reply}` : '';
  return `- ${entry.sender}（${kindLabel[entry.kind] ?? '弹幕'}）：${entry.text}${note}${reply}`;
}

function tidy(entry: Partial<LiveMemoryEntry>): LiveMemoryEntry {
  return {
    id: String(entry.id),
    sender: clean(entry.sender) || '观众',
    text: clean(entry.text),
    kind: KINDS.has(entry.kind as LiveCommentKind) ? (entry.kind as LiveCommentKind) : 'chat',
    at: Number(entry.at) || Date.now(),
    note: clean(entry.note),
    reply: clean(entry.reply),
    edited: Number(entry.edited) || 0,
  };
}

function valid(entry: unknown): entry is Partial<LiveMemoryEntry> {
  if (!entry || typeof entry !== 'object') return false;
  const raw = entry as Record<string, unknown>;
  return Boolean(raw.id && raw.sender !== undefined && raw.text);
}

export class LiveCommentMemory {
  private readonly file: string;
  private readonly limit: number;
  private entries: LiveMemoryEntry[] = [];
  private lastError = '';

  constructor(options: { dir: string; limit?: number }) {
    this.file = join(options.dir, FILE_NAME);
    this.limit = options.limit ?? LIVE_MEMORY_LIMIT;
    this.load();
  }

  get filePath(): string {
    return this.file;
  }

  private load(): void {
    try {
      if (!existsSync(this.file)) {
        this.entries = [];
        return;
      }
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { entries?: unknown };
      const rows = Array.isArray(parsed?.entries) ? parsed.entries.filter(valid).map(tidy) : [];
      this.entries = rows.filter((entry) => entry.text).slice(-this.limit);
      this.lastError = '';
    } catch (error) {
      this.lastError = `弹幕记忆文件无法读取，已从空记忆开始：${error instanceof Error ? error.message : String(error)}`;
      try {
        renameSync(this.file, `${this.file}.broken`);
      } catch {
        // The broken copy is best effort.
      }
      this.entries = [];
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, entries: this.entries }, null, 1), 'utf8');
      renameSync(tmp, this.file);
      this.lastError = '';
    } catch (error) {
      this.lastError = `弹幕记忆保存失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }

  add(input: { id?: string; sender: string; text: string; kind?: LiveCommentKind; at?: number }): LiveMemoryEntry | null {
    const row = tidy({
      id: input.id || `mem-${Date.now().toString(36)}-${this.entries.length}`,
      sender: input.sender,
      text: input.text,
      kind: input.kind ?? 'chat',
      at: input.at ?? Date.now(),
    });
    if (!row.text) return null;
    // 抖音视频界面的点赞/评论/收藏数字、按钮字不是观众评论：别写进直播记忆（记忆会进提示词喂给 Coo）。
    if (looksLikeCountOrUi(row.text) || looksLikeCountOrUi(`${row.sender}：${row.text}`)) return null;
    const dup = this.entries.find(
      (entry) => entry.sender === row.sender && entry.text === row.text && Math.abs(entry.at - row.at) < LIVE_MEMORY_DEDUPE_MS,
    );
    if (dup) {
      dup.at = Math.max(dup.at, row.at);
      this.save();
      return dup;
    }
    this.entries.push(row);
    if (this.entries.length > this.limit) this.entries = this.entries.slice(-this.limit);
    this.save();
    return row;
  }

  attachReply(target: { id?: string; sender?: string; text?: string }, reply: string): LiveMemoryEntry | null {
    const word = clean(reply);
    if (!word) return null;
    const entry =
      this.entries.find((row) => target.id && row.id === target.id) ||
      this.entries.find((row) => row.sender === clean(target.sender) && row.text === clean(target.text));
    if (!entry) return null;
    entry.reply = word;
    entry.edited = Date.now();
    this.save();
    return entry;
  }

  get(id: string): LiveMemoryEntry | null {
    return this.entries.find((row) => row.id === String(id)) || null;
  }

  update(id: string, patch: { text?: string; note?: string }): LiveMemoryEntry {
    const entry = this.get(id);
    if (!entry) throw new Error('这条弹幕记忆不存在，可能已被删除');
    if (patch.text !== undefined) {
      const next = clean(patch.text);
      if (!next) throw new Error('弹幕记忆内容不能为空');
      entry.text = next;
    }
    if (patch.note !== undefined) entry.note = clean(patch.note);
    entry.edited = Date.now();
    this.save();
    return entry;
  }

  remove(id: string): { removed: number } {
    const before = this.entries.length;
    this.entries = this.entries.filter((row) => row.id !== String(id));
    if (this.entries.length === before) throw new Error('这条弹幕记忆不存在，可能已被删除');
    this.save();
    return { removed: before - this.entries.length };
  }

  clear(): { removed: number } {
    const removed = this.entries.length;
    this.entries = [];
    this.save();
    return { removed };
  }

  list(options: { limit?: number } = {}): LiveMemoryEntry[] {
    const limit = Math.max(1, Math.min(this.limit, options.limit ?? 50));
    return this.entries.slice(-limit);
  }

  digest(limit = 10): string {
    const rows = this.entries
      .filter((entry) => !looksLikeCountOrUi(entry.text) && !looksLikeCountOrUi(`${entry.sender}：${entry.text}`))
      .slice(-Math.max(1, limit));
    return rows.length ? rows.map(liveMemoryLine).join('\n') : '（还没有记住任何观众发言）';
  }

  get size(): number {
    return this.entries.length;
  }

  snapshot(limit = 30): LiveMemorySnapshot {
    return { size: this.size, lastError: this.lastError, file: this.file, items: this.list({ limit }) };
  }
}
