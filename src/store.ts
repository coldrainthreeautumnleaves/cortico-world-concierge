/** Concierge 自己的本地存储：一份记忆、一个知识库，都是普通 JSON 文件。 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIVE_WEIGHT_DEFAULTS, normalizeLiveWeights, type LiveWeights } from './live-comments.ts';
import { EMOTION_AXES, initialEmotion, normalizeClock, type EmotionAxis, type EmotionState } from './proactive.ts';

export interface MemoryEntry {
  id: string;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export const MEMORY_MAX_CHARS = 2000;
export const DOC_TITLE_MAX_CHARS = 120;
export const DOC_CONTENT_MAX_CHARS = 200_000;
export const KNOWLEDGE_FILE_MAX_CHARS = 500_000;
export const KNOWLEDGE_DOC_ID = 'knowledge-file';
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

function cleanDocContent(value: unknown): string {
  const content = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new Error('资料正文不能为空。');
  if (content.length > DOC_CONTENT_MAX_CHARS) throw new Error(`一份资料最多 ${DOC_CONTENT_MAX_CHARS} 个字符。`);
  return content;
}

function cleanDocTitle(value: unknown, content: string): string {
  let title = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!title) {
    title = content.split('\n').map((line) => line.trim()).find(Boolean) ?? '未命名';
  }
  title = Array.from(title).slice(0, DOC_TITLE_MAX_CHARS).join('');
  return title || '未命名';
}

export interface AddResult<T> {
  item: T;
  duplicate: boolean;
  count: number;
}

/** 自动陪聊回复语言：zh=一律中文（默认）；en=一律英文；auto=英文内容用英文、其余中文。 */
export type ReplyLanguage = 'zh' | 'en' | 'auto';

export interface ConciergeSettings {
  /** 每轮结束后，用最后一句用户消息预取相关记忆/资料，搭下一批投递。 */
  autoRecall: boolean;
  /** 开启后，把用户明确说「记住…」的话自动存进记忆。默认关。 */
  autoMemory: boolean;
  /** 可选：OpenAI 兼容的 embeddings 接口，用来做语义检索。 */
  embeddingEnabled: boolean;
  embeddingUrl: string;
  embeddingModel: string;
  /** 听声（系统环回）语音转写的接口；留空用 embedding 同源的 /audio/transcriptions 或默认硅基流动。 */
  asrUrl: string;
  /** 听声转写模型；留空默认 Qwen/Qwen3-ASR-1.7B（免费可用 FunAudioLLM/SenseVoiceSmall）。 */
  asrModel: string;
  /** 陪看能力开关：看屏幕 / 看图片视频 / 查本地文件 / 操控鼠标键盘。 */
  companionScreen: boolean;
  companionMedia: boolean;
  companionFiles: boolean;
  /** 最高风险的系统级操作：修改/移动/删除文件、卸载应用、清理临时文件。默认关，开启需红色确认。 */
  systemAdmin: boolean;
  /** 允许 Coo 通过 concierge_control 移动/点击鼠标、按键和输入文字。默认关。 */
  companionControl: boolean;
  /** 允许 Coo 在会话里搜歌、解析音乐链接、取歌词、读取正在播放。 */
  mediaEnabled: boolean;
  /** 换歌时主动把当前歌曲和歌词交给 Coo，让它像朋友一样有情绪地陪听。 */
  mediaCompanion: boolean;
  /** 把 Coo 的气泡文字用本机中文语音实时读出来。 */
  voiceEnabled: boolean;
  /** 朗读用的音色；Edge 神经语音名，或 local 表示本机 SAPI。 */
  voiceName: string;
  /** 朗读音量 0–100。 */
  voiceVolume: number;
  /** 朗读语速倍率 0.5–2.0（1=原速）。 */
  voiceSpeed: number;
  /** 用 WASAPI 环回真正听系统声音，转成文字后交给 Coo 陪听。默认关。 */
  audioListening: boolean;
  /** 检测到全屏游戏时自动看屏幕陪玩、夸/吐槽/提醒。 */
  gameCompanion: boolean;
  /** 自动搭话最短间隔（秒）：每个自动陪聊功能各自冷却；默认 0（不等待），可在面板改。 */
  companionIntervalSeconds: number;
  /** 智能切换思考：陪聊默认关闭思考（回复更快），用户提出需要分析/写代码/推理的问题时临时打开，回答完恢复关闭。默认开。 */
  smartThinking: boolean;
  /** 久别回来问候：离开电脑超过约 10 分钟，回来动鼠标/键盘时 Coo 主动打个招呼。默认开。 */
  awayGreeting: boolean;
  /** 戳一戳回应：用户戳、摸、扔或拎起桌宠时，Coo 用一两句话抱怨/撒娇/回应（不只做动作不说话）。默认开。 */
  touchReply: boolean;
  /** 主动搭话（自主发言）：安静一阵后叫醒 Coo，看一眼屏幕，由它自己决定开不开口。默认开。 */
  proactiveEnabled: boolean;
  /** 主动搭话的安静间隔（分钟，1–240）：安静够这么久才叫醒一次。默认 15。 */
  proactiveIntervalMinutes: number;
  /** 主动搭话的命中概率（%，0–100）：到点按这个概率叫醒，没命中就不打扰。默认 60。 */
  proactiveProbability: number;
  /** 主动搭话时顺手看一眼屏幕（附当前截图）。默认开。 */
  proactiveScreen: boolean;
  /** 主动搭话的自定义提示词（可用 {time} / {quiet} / {round} 占位符）；留空用内置提示。 */
  proactivePrompt: string;
  /** 勿扰时段起止（HH:MM）：这段时间不主动搭话。 */
  proactiveQuietStart: string;
  proactiveQuietEnd: string;
  /** 作息：按睡觉时段睡觉、做梦、醒来；睡觉时不主动搭话。默认开。 */
  rhythmEnabled: boolean;
  rhythmSleepStart: string;
  rhythmSleepEnd: string;
  /** 情绪：自己的十二条情绪轴和精力，会随时间回落、随互动变化，并在提示词里告诉 Coo。默认开。 */
  emotionEnabled: boolean;
  /** 自动陪聊回复语言：听声 / 陪看 / 游戏 / 自动弹幕共用；默认 zh（中文）。 */
  replyLanguage: ReplyLanguage;
  /**
   * 绑定的直播窗口（抖音/抖音直播伴侣/B站直播姬等）：抓这个窗口的评论区做 OCR，窗口被遮挡也能读。
   * 没绑定时自动弹幕观察仍走前台抖音整屏截图。
   */
  liveWindow: LiveWindowBinding | null;
  /** 绑定窗口的直播评论采集开关（关掉只暂停抓窗口，不影响整屏弹幕）。 */
  liveEnabled: boolean;
  /** 傻瓜式：自动找直播窗口（抖音 / 直播伴侣 / 直播姬）、自动绑定与默认评论区；窗口重开自动重绑。默认开。 */
  liveAuto: boolean;
  /** 是否把抓到的新评论交给 Coo 自己挑着回复（关掉只记记忆，不让 Coo 开口）。 */
  liveReplyEnabled: boolean;
  /** 自己的直播间昵称（逗号分隔）：识别到这些人的发言不投喂、不记记忆（避免接自己的话）。 */
  liveSelfNames: string;
  /** 按评论类型设置的回复权重：0–10，0 表示只看不投喂。 */
  liveWeights: LiveWeights;
}

export interface LiveWindowBinding {
  hwnd: string;
  pid: number;
  processName: string;
  title: string;
  startTime: string;
  /** 评论区在窗口客户区里的相对位置（0–1）。 */
  crop: { x: number; y: number; width: number; height: number };
}

export function normalizeLiveWindowBinding(input: unknown): LiveWindowBinding | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const hwnd = String(raw.hwnd ?? '').trim();
  const pid = typeof raw.pid === 'number' && Number.isFinite(raw.pid) ? Math.round(raw.pid) : 0;
  const processName = typeof raw.processName === 'string' ? raw.processName.trim() : '';
  const startTime = typeof raw.startTime === 'string' ? raw.startTime.trim() : '';
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!hwnd || pid <= 0 || !processName || !startTime) return null;
  const cropRaw = (raw.crop && typeof raw.crop === 'object' ? raw.crop : {}) as Record<string, unknown>;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const x = Math.max(0, Math.min(0.95, num(cropRaw.x, 0.78)));
  const y = Math.max(0, Math.min(0.95, num(cropRaw.y, 0.3)));
  const width = Math.max(0.02, Math.min(1 - x, num(cropRaw.width, 0.17)));
  const height = Math.max(0.02, Math.min(1 - y, num(cropRaw.height, 0.63)));
  return { hwnd, pid, processName, title, startTime, crop: { x, y, width, height } };
}

export const CONCIERGE_DEFAULT_SETTINGS: ConciergeSettings = {
  autoRecall: true,
  autoMemory: false,
  embeddingEnabled: false,
  embeddingUrl: '',
  embeddingModel: '',
  asrUrl: '',
  asrModel: '',
  companionScreen: true,
  companionMedia: true,
  companionFiles: true,
  systemAdmin: false,
  companionControl: false,
  mediaEnabled: true,
  mediaCompanion: false,
  voiceEnabled: true,
  voiceName: 'zh-CN-XiaoxiaoNeural',
  voiceVolume: 100,
  voiceSpeed: 1.5,
  audioListening: false,
  gameCompanion: false,
  companionIntervalSeconds: 0,
  smartThinking: true,
  awayGreeting: true,
  touchReply: true,
  proactiveEnabled: true,
  proactiveIntervalMinutes: 15,
  proactiveProbability: 60,
  proactiveScreen: true,
  proactivePrompt: '',
  proactiveQuietStart: '23:00',
  proactiveQuietEnd: '08:00',
  rhythmEnabled: true,
  rhythmSleepStart: '23:00',
  rhythmSleepEnd: '07:00',
  emotionEnabled: true,
  replyLanguage: 'zh',
  liveWindow: null,
  liveEnabled: true,
  liveAuto: true,
  liveReplyEnabled: true,
  liveSelfNames: '',
  liveWeights: { ...LIVE_WEIGHT_DEFAULTS },
};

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
      const legacy = readList<KnowledgeDoc>(this.legacyKnowledgeFile);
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

  writeKnowledgeFile(rawContent: unknown): void {
    const content = String(rawContent ?? '').replace(/\r\n/g, '\n');
    if (content.includes('\u0000')) throw new Error('知识库文件不能包含二进制内容。');
    if (content.length > KNOWLEDGE_FILE_MAX_CHARS) {
      throw new Error(`知识库文件最多 ${KNOWLEDGE_FILE_MAX_CHARS} 个字符。`);
    }
    this.writeKnowledgeContent(content);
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

  listDocs(): KnowledgeDoc[] {
    const content = this.readKnowledgeContent();
    if (!content.trim()) return [];
    let updatedAt = new Date().toISOString();
    try {
      updatedAt = statSync(this.knowledgeFile).mtime.toISOString();
    } catch {
      // keep the fallback timestamp
    }
    return [{ id: KNOWLEDGE_DOC_ID, title: '记忆知识库', content, createdAt: updatedAt, updatedAt }];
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

  addDoc(rawTitle: unknown, rawContent: unknown): AddResult<KnowledgeDoc> {
    const content = cleanDocContent(rawContent);
    const existing = this.readKnowledgeContent();
    if (existing.includes(content)) {
      const item = this.listDocs()[0];
      if (item) return { item, duplicate: true, count: 1 };
    }
    const title = cleanDocTitle(rawTitle, content);
    const now = new Date().toISOString();
    const hasTitle = String(rawTitle ?? '').trim() !== '';
    const piece = `${hasTitle ? `## ${title}\n` : ''}${content}`.trimEnd();
    const next = existing.trim() ? `${existing.trimEnd()}\n\n---\n\n${piece}\n` : `${piece}\n`;
    this.writeKnowledgeContent(next);
    const doc: KnowledgeDoc = { id: KNOWLEDGE_DOC_ID, title, content: next, createdAt: now, updatedAt: now };
    return { item: doc, duplicate: false, count: 1 };
  }

  getDoc(id: string): KnowledgeDoc {
    if (id !== KNOWLEDGE_DOC_ID) throw new Error('知识库现在是一个本地文件，没有单独的资料条目。');
    const doc = this.listDocs()[0];
    if (!doc) throw new Error('知识库文件还是空的。');
    return doc;
  }

  updateDoc(id: string, _rawTitle: unknown, rawContent: unknown): KnowledgeDoc {
    if (id !== KNOWLEDGE_DOC_ID) throw new Error('知识库现在是一个本地文件，没有单独的资料条目。');
    const content = cleanDocContent(rawContent);
    this.writeKnowledgeContent(`${content}\n`);
    const doc = this.listDocs()[0];
    if (!doc) throw new Error('知识库文件写入后读不出来。');
    return doc;
  }

  removeDoc(id: string): void {
    if (id !== KNOWLEDGE_DOC_ID) throw new Error('知识库现在是一个本地文件，没有单独的资料条目。');
    if (this.listDocs().length === 0) throw new Error('知识库文件还是空的。');
    this.writeKnowledgeContent('');
  }

  clearDocs(): void {
    this.writeKnowledgeContent('');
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
      const dream =
        raw.dream && typeof raw.dream === 'object' && typeof raw.dream.text === 'string' && raw.dream.text.trim()
          ? { at: num(raw.dream.at), text: raw.dream.text }
          : null;
      return {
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
        sharedMoments: moments(raw.sharedMoments),
        screenMemory: moments(raw.screenMemory),
        dream,
        sleeping: raw.sleeping === true,
        firstSeenAt: num(raw.firstSeenAt, now) || now,
        bond: Math.max(0, num(raw.bond)),
        lastUserCursor: num(raw.lastUserCursor, -1),
      };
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
      const parsed = JSON.parse(readFileSync(this.settingsFile, 'utf8')) as Partial<ConciergeSettings>;
      const settings: ConciergeSettings = {
        autoRecall: parsed.autoRecall !== false,
        autoMemory: parsed.autoMemory === true,
        embeddingEnabled: parsed.embeddingEnabled === true,
        embeddingUrl: typeof parsed.embeddingUrl === 'string' ? parsed.embeddingUrl.trim() : '',
        embeddingModel: typeof parsed.embeddingModel === 'string' ? parsed.embeddingModel.trim() : '',
        asrUrl: typeof parsed.asrUrl === 'string' ? parsed.asrUrl.trim() : '',
        asrModel: typeof parsed.asrModel === 'string' ? parsed.asrModel.trim() : '',
        companionScreen: parsed.companionScreen !== false,
        companionMedia: parsed.companionMedia !== false,
        companionFiles: parsed.companionFiles !== false,
        systemAdmin: parsed.systemAdmin === true,
        companionControl: parsed.companionControl === true,
        mediaEnabled: parsed.mediaEnabled !== false,
        mediaCompanion: parsed.mediaCompanion === true,
        voiceEnabled: parsed.voiceEnabled !== false,
        voiceName:
          typeof parsed.voiceName === 'string' && parsed.voiceName.trim()
            ? parsed.voiceName.trim()
            : 'zh-CN-XiaoxiaoNeural',
        voiceVolume:
          typeof parsed.voiceVolume === 'number' && Number.isFinite(parsed.voiceVolume)
            ? Math.max(0, Math.min(100, Math.round(parsed.voiceVolume)))
            : 100,
        voiceSpeed:
          typeof parsed.voiceSpeed === 'number' && Number.isFinite(parsed.voiceSpeed)
            ? Math.max(0.5, Math.min(2, parsed.voiceSpeed))
            : 1.5,
        audioListening: parsed.audioListening === true,
        gameCompanion: parsed.gameCompanion === true,
        companionIntervalSeconds:
          typeof parsed.companionIntervalSeconds === 'number' && Number.isFinite(parsed.companionIntervalSeconds)
            ? Math.max(0, Math.min(600, Math.round(parsed.companionIntervalSeconds)))
            : 0,
        smartThinking: parsed.smartThinking !== false,
        awayGreeting: parsed.awayGreeting !== false,
        touchReply: parsed.touchReply !== false,
        proactiveEnabled: parsed.proactiveEnabled !== false,
        proactiveIntervalMinutes:
          typeof parsed.proactiveIntervalMinutes === 'number' && Number.isFinite(parsed.proactiveIntervalMinutes)
            ? Math.max(1, Math.min(240, Math.round(parsed.proactiveIntervalMinutes)))
            : 15,
        proactiveProbability:
          typeof parsed.proactiveProbability === 'number' && Number.isFinite(parsed.proactiveProbability)
            ? Math.max(0, Math.min(100, Math.round(parsed.proactiveProbability)))
            : 60,
        proactiveScreen: parsed.proactiveScreen !== false,
        proactivePrompt: typeof parsed.proactivePrompt === 'string' ? parsed.proactivePrompt : '',
        proactiveQuietStart: normalizeClock(parsed.proactiveQuietStart, '23:00'),
        proactiveQuietEnd: normalizeClock(parsed.proactiveQuietEnd, '08:00'),
        rhythmEnabled: parsed.rhythmEnabled !== false,
        rhythmSleepStart: normalizeClock(parsed.rhythmSleepStart, '23:00'),
        rhythmSleepEnd: normalizeClock(parsed.rhythmSleepEnd, '07:00'),
        emotionEnabled: parsed.emotionEnabled !== false,
        replyLanguage:
          parsed.replyLanguage === 'en' || parsed.replyLanguage === 'auto' ? parsed.replyLanguage : 'zh',
        liveWindow: normalizeLiveWindowBinding(parsed.liveWindow),
        liveEnabled: parsed.liveEnabled !== false,
        liveAuto: parsed.liveAuto !== false,
        liveReplyEnabled: parsed.liveReplyEnabled !== false,
        liveSelfNames: typeof parsed.liveSelfNames === 'string' ? parsed.liveSelfNames.trim() : '',
        liveWeights: normalizeLiveWeights(parsed.liveWeights),
      };
      this.settingsCache = settings;
      return this.cloneSettings(settings);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // A broken settings file falls back to the defaults instead of blocking the panel.
      }
      this.settingsCache = { ...CONCIERGE_DEFAULT_SETTINGS };
      return this.cloneSettings(this.settingsCache);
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

  writeSettings(patch: Partial<ConciergeSettings>): ConciergeSettings {
    const next: ConciergeSettings = {
      ...this.readSettings(),
      ...(typeof patch.autoRecall === 'boolean' ? { autoRecall: patch.autoRecall } : {}),
      ...(typeof patch.autoMemory === 'boolean' ? { autoMemory: patch.autoMemory } : {}),
      ...(typeof patch.embeddingEnabled === 'boolean' ? { embeddingEnabled: patch.embeddingEnabled } : {}),
      ...(typeof patch.embeddingUrl === 'string' ? { embeddingUrl: patch.embeddingUrl.trim() } : {}),
      ...(typeof patch.embeddingModel === 'string' ? { embeddingModel: patch.embeddingModel.trim() } : {}),
      ...(typeof patch.asrUrl === 'string' ? { asrUrl: patch.asrUrl.trim() } : {}),
      ...(typeof patch.asrModel === 'string' ? { asrModel: patch.asrModel.trim() } : {}),
      ...(typeof patch.companionScreen === 'boolean' ? { companionScreen: patch.companionScreen } : {}),
      ...(typeof patch.companionMedia === 'boolean' ? { companionMedia: patch.companionMedia } : {}),
      ...(typeof patch.companionFiles === 'boolean' ? { companionFiles: patch.companionFiles } : {}),
      ...(typeof patch.systemAdmin === 'boolean' ? { systemAdmin: patch.systemAdmin } : {}),
      ...(typeof patch.companionControl === 'boolean' ? { companionControl: patch.companionControl } : {}),
      ...(typeof patch.mediaEnabled === 'boolean' ? { mediaEnabled: patch.mediaEnabled } : {}),
      ...(typeof patch.mediaCompanion === 'boolean' ? { mediaCompanion: patch.mediaCompanion } : {}),
      ...(typeof patch.voiceEnabled === 'boolean' ? { voiceEnabled: patch.voiceEnabled } : {}),
      ...(typeof patch.voiceName === 'string' && patch.voiceName.trim()
        ? { voiceName: patch.voiceName.trim() }
        : {}),
      ...(typeof patch.voiceVolume === 'number' && Number.isFinite(patch.voiceVolume)
        ? { voiceVolume: Math.max(0, Math.min(100, Math.round(patch.voiceVolume))) }
        : {}),
      ...(typeof patch.voiceSpeed === 'number' && Number.isFinite(patch.voiceSpeed)
        ? { voiceSpeed: Math.max(0.5, Math.min(2, patch.voiceSpeed)) }
        : {}),
      ...(typeof patch.audioListening === 'boolean' ? { audioListening: patch.audioListening } : {}),
      ...(typeof patch.gameCompanion === 'boolean' ? { gameCompanion: patch.gameCompanion } : {}),
      ...(typeof patch.companionIntervalSeconds === 'number' && Number.isFinite(patch.companionIntervalSeconds)
        ? { companionIntervalSeconds: Math.max(0, Math.min(600, Math.round(patch.companionIntervalSeconds))) }
        : {}),
      ...(typeof patch.smartThinking === 'boolean' ? { smartThinking: patch.smartThinking } : {}),
      ...(typeof patch.awayGreeting === 'boolean' ? { awayGreeting: patch.awayGreeting } : {}),
      ...(typeof patch.touchReply === 'boolean' ? { touchReply: patch.touchReply } : {}),
      ...(typeof patch.proactiveEnabled === 'boolean' ? { proactiveEnabled: patch.proactiveEnabled } : {}),
      ...(typeof patch.proactiveIntervalMinutes === 'number' && Number.isFinite(patch.proactiveIntervalMinutes)
        ? { proactiveIntervalMinutes: Math.max(1, Math.min(240, Math.round(patch.proactiveIntervalMinutes))) }
        : {}),
      ...(typeof patch.proactiveProbability === 'number' && Number.isFinite(patch.proactiveProbability)
        ? { proactiveProbability: Math.max(0, Math.min(100, Math.round(patch.proactiveProbability))) }
        : {}),
      ...(typeof patch.proactiveScreen === 'boolean' ? { proactiveScreen: patch.proactiveScreen } : {}),
      ...(typeof patch.proactivePrompt === 'string' ? { proactivePrompt: patch.proactivePrompt } : {}),
      ...(typeof patch.proactiveQuietStart === 'string'
        ? { proactiveQuietStart: normalizeClock(patch.proactiveQuietStart, '23:00') }
        : {}),
      ...(typeof patch.proactiveQuietEnd === 'string'
        ? { proactiveQuietEnd: normalizeClock(patch.proactiveQuietEnd, '08:00') }
        : {}),
      ...(typeof patch.rhythmEnabled === 'boolean' ? { rhythmEnabled: patch.rhythmEnabled } : {}),
      ...(typeof patch.rhythmSleepStart === 'string'
        ? { rhythmSleepStart: normalizeClock(patch.rhythmSleepStart, '23:00') }
        : {}),
      ...(typeof patch.rhythmSleepEnd === 'string'
        ? { rhythmSleepEnd: normalizeClock(patch.rhythmSleepEnd, '07:00') }
        : {}),
      ...(typeof patch.emotionEnabled === 'boolean' ? { emotionEnabled: patch.emotionEnabled } : {}),
      ...(patch.replyLanguage === 'zh' || patch.replyLanguage === 'en' || patch.replyLanguage === 'auto'
        ? { replyLanguage: patch.replyLanguage }
        : {}),
      ...('liveWindow' in patch
        ? { liveWindow: patch.liveWindow ? normalizeLiveWindowBinding(patch.liveWindow) : null }
        : {}),
      ...(typeof patch.liveEnabled === 'boolean' ? { liveEnabled: patch.liveEnabled } : {}),
      ...(typeof patch.liveAuto === 'boolean' ? { liveAuto: patch.liveAuto } : {}),
      ...(typeof patch.liveReplyEnabled === 'boolean' ? { liveReplyEnabled: patch.liveReplyEnabled } : {}),
      ...(typeof patch.liveSelfNames === 'string' ? { liveSelfNames: patch.liveSelfNames.trim() } : {}),
      ...(patch.liveWeights !== undefined ? { liveWeights: normalizeLiveWeights(patch.liveWeights) } : {}),
    };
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
