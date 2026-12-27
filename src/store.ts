/** Concierge 自己的本地存储：一份记忆、一个知识库，都是普通 JSON 文件。 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LIVE_WEIGHT_DEFAULTS, normalizeLiveWeights, type LiveWeights } from './live-comments.ts';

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
  readonly indexFile: string;
  readonly settingsFile: string;
  readonly vectorsFile: string;
  readonly autoMemoryFile: string;
  readonly archiveDir: string;

  constructor(readonly dataDir: string) {
    this.memoryFile = join(dataDir, 'concierge-memory.json');
    this.knowledgeFile = join(dataDir, 'concierge-knowledge.md');
    this.legacyKnowledgeFile = join(dataDir, 'concierge-knowledge.json');
    this.indexFile = join(dataDir, 'concierge-index.json');
    this.settingsFile = join(dataDir, 'concierge-settings.json');
    this.vectorsFile = join(dataDir, 'concierge-vectors.json');
    this.autoMemoryFile = join(dataDir, 'concierge-auto-memory.json');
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
    if (list.length > 0) writeList(this.memoryFile, list);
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
    try {
      return readFileSync(this.knowledgeFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  private writeKnowledgeContent(content: string): void {
    mkdirSync(dirname(this.knowledgeFile), { recursive: true });
    const tmp = `${this.knowledgeFile}.tmp`;
    writeFileSync(tmp, content, 'utf8');
    renameSync(tmp, this.knowledgeFile);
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

  listMemories(): MemoryEntry[] {
    return readList<MemoryEntry>(this.memoryFile);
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
    const list = this.listMemories();
    const existing = list.find((entry) => entry.text === text);
    if (existing) return { item: existing, duplicate: true, count: list.length };
    const now = new Date().toISOString();
    const entry: MemoryEntry = { id: randomUUID(), text, createdAt: now, updatedAt: now };
    list.push(entry);
    writeList(this.memoryFile, list);
    return { item: entry, duplicate: false, count: list.length };
  }

  updateMemory(id: string, value: unknown): MemoryEntry {
    const text = cleanMemoryText(value);
    const list = this.listMemories();
    const entry = list.find((one) => one.id === id);
    if (!entry) throw new Error('找不到这条记忆，可能已经被删掉了。');
    if (entry.text !== text) {
      entry.text = text;
      entry.updatedAt = new Date().toISOString();
      writeList(this.memoryFile, list);
    }
    return entry;
  }

  removeMemory(id: string): void {
    const list = this.listMemories();
    const next = list.filter((one) => one.id !== id);
    if (next.length === list.length) throw new Error('找不到这条记忆，可能已经被删掉了。');
    writeList(this.memoryFile, next);
  }

  clearMemories(): void {
    writeList(this.memoryFile, []);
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
      return {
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
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // A damaged state file should not block the panel; the pending queue starts over.
      }
      return fallback;
    }
  }

  writeAutoMemoryState(state: AutoMemoryState): void {
    writeJson(this.autoMemoryFile, state);
  }

  appendAutoMemoryArchive(entry: { at: string; turns: number; transcript: string }): void {
    mkdirSync(this.archiveDir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    appendFileSync(join(this.archiveDir, `${day}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
  }

  readSettings(): ConciergeSettings {
    try {
      const parsed = JSON.parse(readFileSync(this.settingsFile, 'utf8')) as Partial<ConciergeSettings>;
      return {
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
        replyLanguage:
          parsed.replyLanguage === 'en' || parsed.replyLanguage === 'auto' ? parsed.replyLanguage : 'zh',
        liveWindow: normalizeLiveWindowBinding(parsed.liveWindow),
        liveEnabled: parsed.liveEnabled !== false,
        liveAuto: parsed.liveAuto !== false,
        liveReplyEnabled: parsed.liveReplyEnabled !== false,
        liveSelfNames: typeof parsed.liveSelfNames === 'string' ? parsed.liveSelfNames.trim() : '',
        liveWeights: normalizeLiveWeights(parsed.liveWeights),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // A broken settings file falls back to the defaults instead of blocking the panel.
      }
      return { ...CONCIERGE_DEFAULT_SETTINGS };
    }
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
    return next;
  }

  writeIndex(index: unknown): void {
    writeJson(this.indexFile, index);
  }

  readVectors(): VectorIndexData | null {
    try {
      const parsed = JSON.parse(readFileSync(this.vectorsFile, 'utf8')) as VectorIndexData;
      if (parsed && typeof parsed === 'object' && parsed.vectors && typeof parsed.vectors === 'object') return parsed;
    } catch {
      // No vector index yet (or it is unreadable): it will be rebuilt when needed.
    }
    return null;
  }

  writeVectors(data: VectorIndexData): void {
    writeJson(this.vectorsFile, data);
  }
}
