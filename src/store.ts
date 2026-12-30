/** Concierge 自己的本地存储：一份记忆、一个知识库，都是普通 JSON 文件。 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EMOTION_AXES, initialEmotion, type EmotionAxis, type EmotionState } from './proactive.ts';
import { achievementState } from './achievements.ts';
import { applySettingsPatch, parseSettings, type ConciergeSettings } from './settings.ts';

export { CONCIERGE_DEFAULT_SETTINGS, normalizeLiveWindowBinding } from './settings.ts';
export type { ConciergeSettings, LiveWindowBinding, ReplyLanguage } from './settings.ts';

export interface MemoryEntry {
  id: string;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export const MEMORY_MAX_CHARS = 2000;
export const DOC_TITLE_MAX_CHARS = 120;
export const DOC_CONTENT_MAX_CHARS = 200_000;
export const KNOWLEDGE_DERIVED_MARKER = '<!-- generated-from-memories -->';

function readList<T>(file: string): T[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error(`${file} 的内容不是数组，拒绝读取。`);
    return parsed as T[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function writeList<T>(file: string, list: T[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

function cleanMemoryText(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) throw new Error('记忆内容不能为空。');
  if (Array.from(text).length > MEMORY_MAX_CHARS) throw new Error(`一条记忆最多 ${MEMORY_MAX_CHARS} 个字。`);
  return text;
}

/** 把一份长资料按段落/句子切成若干条可存进记忆的片段，每条不超过记忆上限。 */
export function splitForMemory(value: unknown): string[] {
  let rest = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (!rest) return [];
  const limit = MEMORY_MAX_CHARS - 100;
  const chunks: string[] = [];
  while (Array.from(rest).length > limit) {
    const chars = Array.from(rest);
    const head = chars.slice(0, limit).join('');
    let cut = -1;
    for (const sep of ['\n\n', '\n', '。', '！', '？', '；', '. ', '; ']) {
      const at = head.lastIndexOf(sep);
      if (at > 0) cut = Math.max(cut, at + sep.length);
    }
    if (cut < Math.floor(limit / 2)) cut = limit;
    const chunk = chars.slice(0, cut).join('').trim();
    if (chunk) chunks.push(chunk);
    rest = chars.slice(cut).join('').trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export interface AddResult<T> {
  item: T;
  duplicate: boolean;
  count: number;
}

export interface VectorIndexData {
  url: string;
  model: string;
  dim: number;
  vectors: Record<string, number[]>;
  /** 每条向量对应文本的摘要；文本改了就要重算，不能沿用旧向量。 */
  hashes?: Record<string, string>;
  updatedAt: string;
}

export interface PendingMemoryTurn {
  user: string;
  assistant: string;
  at: string;
}

/** 主动陪伴的持久状态：情绪、作息、主动搭话退避、最近一起做的事/看过的画面、交情。 */
export interface LifeMoment {
  at: number;
  text: string;
}

/** 各类「一起做过的事」的累计次数（不随最近列表截断）。 */
export interface LifeActivityCounts {
  audio: number;
  media: number;
  game: number;
  danmaku: number;
  touch: number;
}

export interface LifeState {
  emotion: EmotionState;
  /** 上次用户说话/触摸的时间。 */
  lastInteractionAt: number;
  /** 上次主动叫醒 Coo 的时间（无论它开没开口）。 */
  lastProactiveAt: number;
  /** 连续几次主动叫醒后 Coo 都选择不开口（用于退避）。 */
  backoffRound: number;
  /** 上次 Coo 真的开口的时间。 */
  lastSpokeAt: number;
  /** 最近一起做过的事（听歌/看视频/打游戏/被戳…），新的在后。 */
  sharedMoments: LifeMoment[];
  /** 最近看过的画面（窗口标题/媒体标题），新的在后。 */
  screenMemory: LifeMoment[];
  /** 最近一次做梦（睡觉时生成，醒来可提起）。 */
  dream: { at: number; text: string } | null;
  /** 是否在按作息睡觉。 */
  sleeping: boolean;
  /** 第一次见到用户的时间（交情起点）。 */
  firstSeenAt: number;
  /** 交情点数：用户说话/触摸、Coo 主动开口都会涨一点。 */
  bond: number;
  /** 一起做过的事总次数（不随最近列表截断）。 */
  sharedCount: number;
  /** Coo 主动开口的次数。 */
  proactiveSpokeCount: number;
  /** 各类一起做过的事的次数。 */
  activityCounts: LifeActivityCounts;
  /** 已经解锁并庆祝过的成就 id，避免重复提醒。 */
  unlockedAchievements: string[];
  /** 已经扫描到哪条宿主事件（避免重复算互动）。 */
  lastUserCursor: number;
}

export interface AutoMemoryState {
  /** 已完成的对话轮次，等静默到期后一起蒸馏。 */
  pendingTurns: PendingMemoryTurn[];
  /** 已捕获到哪条用户事件；重启后从下一条新消息继续，不重蒸旧对话。 */
  lastUserCursor: number;
  lastActivityAt: string;
  lastRunAt: string;
  lastResult: string;
  lastError: string;
}

export class ConciergeStore {
  readonly memoryFile: string;
  readonly knowledgeFile: string;
  readonly legacyKnowledgeFile: string;
  readonly settingsFile: string;
  readonly vectorsFile: string;
  readonly autoMemoryFile: string;
  readonly lifeFile: string;
  readonly archiveDir: string;
  /** 进程内缓存：这些文件只由本 store 写，读多写少，避免每次访问都整份同步读盘。 */
  private memoriesCache: MemoryEntry[] | null = null;
  private knowledgeCache: string | null = null;
  private settingsCache: ConciergeSettings | null = null;
  private vectorsCache: VectorIndexData | null | undefined = undefined;
  private autoMemoryCache: AutoMemoryState | null = null;

  constructor(readonly dataDir: string) {
    this.memoryFile = join(dataDir, 'concierge-memory.json');
    this.knowledgeFile = join(dataDir, 'concierge-knowledge.md');
    this.legacyKnowledgeFile = join(dataDir, 'concierge-knowledge.json');
    this.settingsFile = join(dataDir, 'concierge-settings.json');
    this.vectorsFile = join(dataDir, 'concierge-vectors.json');
    this.autoMemoryFile = join(dataDir, 'concierge-auto-memory.json');
    this.lifeFile = join(dataDir, 'concierge-life.json');
    this.archiveDir = join(dataDir, 'concierge-archive');
    this.migrateLegacyKnowledge();
    this.migrateKnowledgeToMemories();
  }

  /** 旧版多篇资料 JSON 一次性拼成单个 Markdown 文件；旧文件留着当备份，不删。 */
  private migrateLegacyKnowledge(): void {
    if (existsSync(this.knowledgeFile) || !existsSync(this.legacyKnowledgeFile)) return;
    try {
      const legacy = readList<{ title: string; content: string }>(this.legacyKnowledgeFile);
      if (legacy.length === 0) return;
      const content = legacy.map((doc) => `## ${doc.title}\n${doc.content}`).join('\n\n---\n\n');
      this.writeKnowledgeContent(`${content}\n`);
    } catch {
      // Keep the legacy JSON intact if it cannot be read; the file editor starts empty.
    }
  }

  /**
   * 0.8.0 的知识库还是手写文件；0.9.0 起知识库完全由记忆自动生成。
   * 第一次启动时把旧知识库内容转成记忆条目，避免升级丢内容；之后由索引覆盖成派生文件。
   */
  private migrateKnowledgeToMemories(): void {
    if (!existsSync(this.knowledgeFile)) return;
    let content: string;
    try {
      content = this.readKnowledgeContent();
    } catch {
      return;
    }
    if (!content.trim() || content.includes(KNOWLEDGE_DERIVED_MARKER)) return;
    const list = this.listMemories();
    const seen = new Set(list.map((entry) => entry.text));
    for (const section of content.split(/\n\n---\n\n/)) {
      const cleaned = section.replace(/^#{1,6}\s*/gm, '').trim();
      if (!cleaned) continue;
      for (const chunk of splitForMemory(cleaned)) {
        if (seen.has(chunk)) continue;
        const now = new Date().toISOString();
        list.push({ id: randomUUID(), text: chunk, createdAt: now, updatedAt: now });
        seen.add(chunk);
      }
    }
    if (list.length > 0) this.writeMemories(list);
    this.syncKnowledgeFromMemories(list);
  }

  /** 知识库是记忆的派生物：整个文件从当前全部记忆重新生成，一条记忆一个带 id 的段落。 */
  syncKnowledgeFromMemories(memories: MemoryEntry[] = this.listMemories()): void {
    const header = `# 记忆知识库\n\n${KNOWLEDGE_DERIVED_MARKER}\n`;
    if (memories.length === 0) {
      this.writeKnowledgeContent('');
      return;
    }
    const sections = memories.map((entry) => `<!-- memory:${entry.id} -->\n${entry.text}`);
    this.writeKnowledgeContent(`${header}\n${sections.join('\n\n')}\n`);
  }

  private readKnowledgeContent(): string {
    if (this.knowledgeCache !== null) return this.knowledgeCache;
    try {
      this.knowledgeCache = readFileSync(this.knowledgeFile, 'utf8');
      return this.knowledgeCache;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.knowledgeCache = '';
        return '';
      }
      throw error;
    }
  }

  private writeKnowledgeContent(content: string): void {
    mkdirSync(dirname(this.knowledgeFile), { recursive: true });
    const tmp = `${this.knowledgeFile}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, this.knowledgeFile);
    this.knowledgeCache = content;
  }

  readKnowledgeFile(): { path: string; content: string; chars: number; updatedAt: string } {
    const content = this.readKnowledgeContent();
    let updatedAt = '';
    try {
      updatedAt = statSync(this.knowledgeFile).mtime.toISOString();
    } catch {
      // file not created yet
    }
    return { path: this.knowledgeFile, content, chars: Array.from(content).length, updatedAt };
  }

  /** 内部用的缓存数组（不要直接交给外部修改）。 */
  private loadMemories(): MemoryEntry[] {
    if (!this.memoriesCache) this.memoriesCache = readList<MemoryEntry>(this.memoryFile);
    return this.memoriesCache;
  }

  private writeMemories(list: MemoryEntry[]): void {
    writeList(this.memoryFile, list);
    this.memoriesCache = list.map((entry) => ({ ...entry }));
  }

  listMemories(): MemoryEntry[] {
    return this.loadMemories().map((entry) => ({ ...entry }));
  }

  addMemory(value: unknown): AddResult<MemoryEntry> {
    const text = cleanMemoryText(value);
    const list = this.loadMemories();
    const existing = list.find((entry) => entry.text === text);
    if (existing) return { item: existing, duplicate: true, count: list.length };
    const now = new Date().toISOString();
    const entry: MemoryEntry = { id: randomUUID(), text, createdAt: now, updatedAt: now };
    list.push(entry);
    this.writeMemories(list);
    return { item: entry, duplicate: false, count: list.length };
  }

  updateMemory(id: string, value: unknown): MemoryEntry {
    const text = cleanMemoryText(value);
    const list = this.loadMemories();
    const entry = list.find((one) => one.id === id);
    if (!entry) throw new Error('找不到这条记忆，可能已经被删掉了。');
    if (entry.text !== text) {
      entry.text = text;
      entry.updatedAt = new Date().toISOString();
      this.writeMemories(list);
    }
    return entry;
  }

  removeMemory(id: string): void {
    const list = this.loadMemories();
    const next = list.filter((one) => one.id !== id);
    if (next.length === list.length) throw new Error('找不到这条记忆，可能已经被删掉了。');
    this.writeMemories(next);
  }

  clearMemories(): void {
    this.writeMemories([]);
  }

  readAutoMemoryState(): AutoMemoryState {
    if (this.autoMemoryCache) {
      return {
        ...this.autoMemoryCache,
        pendingTurns: this.autoMemoryCache.pendingTurns.map((turn) => ({ ...turn })),
      };
    }
    const fallback: AutoMemoryState = {
      pendingTurns: [],
      lastUserCursor: -1,
      lastActivityAt: '',
      lastRunAt: '',
      lastResult: '',
      lastError: '',
    };
    try {
      const raw = JSON.parse(readFileSync(this.autoMemoryFile, 'utf8')) as Partial<AutoMemoryState>;
      const turns = Array.isArray(raw.pendingTurns) ? raw.pendingTurns : [];
      const state: AutoMemoryState = {
        pendingTurns: turns
          .filter((entry): entry is PendingMemoryTurn => Boolean(entry && typeof entry === 'object'))
          .map((entry) => ({
            user: typeof entry.user === 'string' ? entry.user : '',
            assistant: typeof entry.assistant === 'string' ? entry.assistant : '',
            at: typeof entry.at === 'string' ? entry.at : '',
          }))
          .filter((entry) => entry.user.trim() !== '' || entry.assistant.trim() !== ''),
        lastUserCursor:
          typeof raw.lastUserCursor === 'number' && Number.isFinite(raw.lastUserCursor) ? raw.lastUserCursor : -1,
        lastActivityAt: typeof raw.lastActivityAt === 'string' ? raw.lastActivityAt : '',
        lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : '',
        lastResult: typeof raw.lastResult === 'string' ? raw.lastResult : '',
        lastError: typeof raw.lastError === 'string' ? raw.lastError : '',
      };
      this.autoMemoryCache = state;
      return {
        ...state,
        pendingTurns: state.pendingTurns.map((turn) => ({ ...turn })),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // A damaged state file should not block the panel; the pending queue starts over.
      }
      this.autoMemoryCache = fallback;
      return {
        ...fallback,
        pendingTurns: fallback.pendingTurns.map((turn) => ({ ...turn })),
      };
    }
  }

  writeAutoMemoryState(state: AutoMemoryState): void {
    writeJson(this.autoMemoryFile, state);
    this.autoMemoryCache = {
      ...state,
      pendingTurns: state.pendingTurns.map((turn) => ({ ...turn })),
    };
  }

  readLifeState(): LifeState {
    const now = Date.now();
    const fallback: LifeState = {
      emotion: initialEmotion(now),
      lastInteractionAt: 0,
      lastProactiveAt: 0,
      backoffRound: 0,
      lastSpokeAt: 0,
      sharedMoments: [],
      screenMemory: [],
      dream: null,
      sleeping: false,
      firstSeenAt: now,
      bond: 0,
      sharedCount: 0,
      proactiveSpokeCount: 0,
      activityCounts: { audio: 0, media: 0, game: 0, danmaku: 0, touch: 0 },
      unlockedAchievements: [],
      lastUserCursor: -1,
    };
    try {
      const raw = JSON.parse(readFileSync(this.lifeFile, 'utf8')) as Partial<LifeState>;
      const base = initialEmotion(now);
      const axes = { ...base.axes };
      for (const axis of EMOTION_AXES) {
        const value = raw.emotion?.axes?.[axis as EmotionAxis];
        if (typeof value === 'number' && Number.isFinite(value)) axes[axis] = Math.max(0, Math.min(100, value));
      }
      const moments = (value: unknown): LifeMoment[] =>
        Array.isArray(value)
          ? value
              .filter((item): item is LifeMoment => Boolean(item && typeof item === 'object'))
              .map((item) => ({ at: Number(item.at) || 0, text: typeof item.text === 'string' ? item.text : '' }))
              .filter((item) => item.text.trim() !== '')
              .slice(-20)
          : [];
      const num = (value: unknown, fallbackValue = 0): number =>
        typeof value === 'number' && Number.isFinite(value) ? value : fallbackValue;
      const sharedMoments = moments(raw.sharedMoments);
      const screenMemory = moments(raw.screenMemory);
      // 旧状态没有分类计数：从最近一起做过的事里推断一个起点，之后继续累加。
      const inferActivity = (text: string): keyof LifeActivityCounts | null => {
        if (/弹幕/.test(text)) return 'danmaku';
        if (/游戏/.test(text)) return 'game';
        if (/视频|直播/.test(text)) return 'media';
        if (/听|歌|音乐/.test(text)) return 'audio';
        if (/戳|摸|扔|拎|抱|蹭|喂/.test(text)) return 'touch';
        return null;
      };
      const inferred: LifeActivityCounts = { audio: 0, media: 0, game: 0, danmaku: 0, touch: 0 };
      for (const item of sharedMoments) {
        const kind = inferActivity(item.text);
        if (kind) inferred[kind] += 1;
      }
      const rawActivity = (raw.activityCounts && typeof raw.activityCounts === 'object'
        ? raw.activityCounts
        : {}) as Partial<LifeActivityCounts>;
      const activityCounts: LifeActivityCounts = {
        audio: Math.max(0, Math.round(num(rawActivity.audio, inferred.audio))),
        media: Math.max(0, Math.round(num(rawActivity.media, inferred.media))),
        game: Math.max(0, Math.round(num(rawActivity.game, inferred.game))),
        danmaku: Math.max(0, Math.round(num(rawActivity.danmaku, inferred.danmaku))),
        touch: Math.max(0, Math.round(num(rawActivity.touch, inferred.touch))),
      };
      const dream =
        raw.dream && typeof raw.dream === 'object' && typeof raw.dream.text === 'string' && raw.dream.text.trim()
          ? { at: num(raw.dream.at), text: raw.dream.text }
          : null;
      const state: LifeState = {
        emotion: {
          axes,
          energy: typeof raw.emotion?.energy === 'number' && Number.isFinite(raw.emotion.energy)
            ? Math.max(0, Math.min(100, raw.emotion.energy))
            : base.energy,
          updatedAt: num(raw.emotion?.updatedAt, now),
        },
        lastInteractionAt: num(raw.lastInteractionAt),
        lastProactiveAt: num(raw.lastProactiveAt),
        backoffRound: Math.max(0, Math.min(4, Math.round(num(raw.backoffRound)))),
        lastSpokeAt: num(raw.lastSpokeAt),
        sharedMoments,
        screenMemory,
        dream,
        sleeping: raw.sleeping === true,
        firstSeenAt: num(raw.firstSeenAt, now) || now,
        bond: Math.max(0, num(raw.bond)),
        sharedCount: Math.max(0, Math.round(num(raw.sharedCount, sharedMoments.length))),
        proactiveSpokeCount: Math.max(0, Math.round(num(raw.proactiveSpokeCount, raw.lastSpokeAt ? 1 : 0))),
        activityCounts,
        unlockedAchievements: Array.isArray(raw.unlockedAchievements)
          ? raw.unlockedAchievements.filter((id): id is string => typeof id === 'string')
          : [],
        lastUserCursor: num(raw.lastUserCursor, -1),
      };
      // 旧状态第一次读到新字段时，把当前已经达到的成就记为已解锁，避免启动时集中补发庆祝。
      if (!Array.isArray(raw.unlockedAchievements)) {
        state.unlockedAchievements = achievementState(state, now)
          .filter((item) => item.unlocked)
          .map((item) => item.id);
      }
      return state;
    } catch {
      return fallback;
    }
  }

  writeLifeState(state: LifeState): void {
    writeJson(this.lifeFile, state);
  }

  appendAutoMemoryArchive(entry: { at: string; turns: number; transcript: string }): void {
    mkdirSync(this.archiveDir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    appendFileSync(join(this.archiveDir, `${day}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
  }

  readSettings(): ConciergeSettings {
    if (this.settingsCache) return this.cloneSettings(this.settingsCache);
    try {
      const settings = parseSettings(JSON.parse(readFileSync(this.settingsFile, 'utf8')));
      this.settingsCache = settings;
      return this.cloneSettings(settings);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // A broken settings file falls back to the defaults instead of blocking the panel.
      }
      const settings = parseSettings({});
      this.settingsCache = settings;
      return this.cloneSettings(settings);
    }
  }

  private cloneSettings(settings: ConciergeSettings): ConciergeSettings {
    return {
      ...settings,
      liveWindow: settings.liveWindow
        ? { ...settings.liveWindow, crop: { ...settings.liveWindow.crop } }
        : null,
      liveWeights: { ...settings.liveWeights },
    };
  }

  writeSettings(patch: unknown): ConciergeSettings {
    const next = applySettingsPatch(this.readSettings(), patch);
    writeJson(this.settingsFile, next);
    this.settingsCache = next;
    return this.cloneSettings(next);
  }

  readVectors(): VectorIndexData | null {
    if (this.vectorsCache !== undefined) return this.vectorsCache;
    try {
      const parsed = JSON.parse(readFileSync(this.vectorsFile, 'utf8')) as VectorIndexData;
      if (parsed && typeof parsed === 'object' && parsed.vectors && typeof parsed.vectors === 'object') {
        this.vectorsCache = parsed;
        return parsed;
      }
    } catch {
      // No vector index yet (or it is unreadable): it will be rebuilt when needed.
    }
    this.vectorsCache = null;
    return null;
  }

  writeVectors(data: VectorIndexData): void {
    writeJson(this.vectorsFile, data);
    this.vectorsCache = data;
  }
}
