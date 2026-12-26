/** Concierge：一份全局记忆 + 一个知识库，整个 Coopanion 共用；本地索引 + 自动回忆。 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, readdir, stat, unlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { Language } from 'cortico/core/language.ts';
import type {
  BlobInput,
  ToolDef,
  ToolOutcome,
  World,
  WorldHost,
  WorldStreamSocket,
  WorldWebUiDecl,
} from 'cortico/core/types.ts';
import {
  ConciergeStore,
  DOC_CONTENT_MAX_CHARS,
  DOC_TITLE_MAX_CHARS,
  MEMORY_MAX_CHARS,
  type ConciergeSettings,
  type VectorIndexData,
} from './store.ts';
import {
  buildIndex,
  formatSearchResults,
  highlightTerms,
  searchIndex,
  type ConciergeIndex,
  type SearchHits,
} from './search.ts';
import { cosineSimilarity, embedTexts, type EmbeddingConfig } from './embeddings.ts';
import { DesktopController, keysToSendKeys, type ScreenFrame } from './desktop.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
const PANEL_ID = 'notebook';
const COMPANION_PANEL_ID = 'companion';
const SEARCH_LIMIT = 5;
const AUTO_RECALL_LIMIT = 3;
const EMBEDDING_KEY_NAME = 'CONCIERGE_EMBEDDING_KEY';
const SEMANTIC_MIN = 0.25;
const EMBEDDING_BATCH = 32;
const execFileAsync = promisify(execFile);
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};
const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.wmv': 'video/x-ms-wmv',
};
const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

export const CONCIERGE_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'concierge_search',
    description:
      '在用户的记忆和知识库里按关键词查一查。用户问起你以前知道的事、他的偏好，或者他让你存过的资料时，先用它查；查不到就照实说没记住，不要编。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '要查的关键词或那句话。' },
      },
      required: ['query'],
    },
  },
  {
    name: 'concierge_remember',
    description:
      '记下一条关于用户的事实或偏好。只记用户明确告诉你、值得长期记住的一句话；寒暄、一次性的请求和你自己的猜测不要记。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: `要记的一句话，最多 ${MEMORY_MAX_CHARS} 字。` },
      },
      required: ['text'],
    },
  },
  {
    name: 'concierge_add_knowledge',
    description:
      '把一份完整资料存进用户的知识库，之后可以检索。内容要整份给出，不要先摘要；title 不给就用正文开头当标题。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: `资料标题，可不填；最多 ${DOC_TITLE_MAX_CHARS} 字。` },
        content: { type: 'string', description: `资料正文，整份原文；最多 ${DOC_CONTENT_MAX_CHARS} 个字符。` },
      },
      required: ['content'],
    },
  },
  {
    name: 'concierge_look',
    description:
      '看当前电脑屏幕，或看本地的一张图片、本地视频某一秒的画面。用户说“看看我的屏幕 / 这张图是什么意思 / 这个视频 / 弹幕在说什么 / 帮我看看哪里有问题”时用它。按实际看到的内容回答；看不清就说不清，不要编。',
    tags: ['read', 'snapshot'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: {
          type: 'string',
          enum: ['screen', 'file'],
          description: 'screen=当前整个屏幕（默认）；file=本地文件（图片或视频）',
        },
        path: { type: 'string', description: 'target=file 时的本地文件路径。' },
        at: { type: 'number', minimum: 0, description: '视频取第几秒的画面，默认 0。' },
      },
    },
  },
  {
    name: 'concierge_files',
    description:
      '查看这台电脑的本地文件：列目录，或读一个文本文件。用户让你找文件、看本机文档、看图片/视频在哪时用。图片和视频的内容用 concierge_look 看；这里只列目录和读文本。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'read'], description: 'list=列目录（默认）；read=读文本文件' },
        path: { type: 'string', description: '目录或文件路径；list 不填时列出用户主目录。' },
        limit: { type: 'integer', minimum: 1, maximum: 300, description: 'list 最多返回多少项，默认 200。' },
        maxChars: { type: 'integer', minimum: 100, maximum: 30000, description: 'read 最多返回多少字符，默认 12000。' },
      },
    },
  },
  {
    name: 'concierge_control',
    description:
      '操控这台电脑的鼠标和键盘：移动/点击/拖拽鼠标、滚动、输入文字、按快捷键。只有用户明确让你操作电脑时才用；必须先在「陪看」标签打开「允许 Coo 操控电脑」。坐标使用最近一次 concierge_look 屏幕截图的像素坐标。删除、发送、付款、登录/验证码等先让用户自己来或先征得同意。',
    tags: ['act'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key'],
        },
        x: { type: 'integer', minimum: 0, description: '截图里的横坐标' },
        y: { type: 'integer', minimum: 0, description: '截图里的纵坐标' },
        toX: { type: 'integer', minimum: 0, description: 'drag 的终点横坐标' },
        toY: { type: 'integer', minimum: 0, description: 'drag 的终点纵坐标' },
        text: { type: 'string', maxLength: 4000, description: 'action=type 时输入的文字' },
        keys: { type: 'string', description: 'action=key 时的按键，例如 ctrl+s、enter、ctrl+a delete' },
        amount: { type: 'integer', minimum: -30, maximum: 30, description: 'action=scroll 的格数，正数向下' },
      },
      required: ['action'],
    },
  },
];

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function isChinese(language?: Language): boolean {
  return !language || language === 'zh' || language === 'zh-Hant';
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function textDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function fileMime(path: string): string {
  const ext = extname(path).toLowerCase();
  return IMAGE_MIME[ext] ?? VIDEO_MIME[ext] ?? AUDIO_MIME[ext] ?? 'application/octet-stream';
}

function isImagePath(path: string): boolean {
  return Boolean(IMAGE_MIME[extname(path).toLowerCase()]);
}

function isVideoPath(path: string): boolean {
  return Boolean(VIDEO_MIME[extname(path).toLowerCase()]);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function resolveFfmpeg(): string {
  const configured = process.env.FFMPEG_PATH?.trim();
  if (configured && existsSync(configured)) return configured;
  if (process.platform === 'win32') {
    for (const candidate of ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe']) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'ffmpeg';
}

function looksLikeText(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 4096);
  for (let i = 0; i < end; i += 1) {
    if (bytes[i] === 0) return false;
  }
  return true;
}

export interface ConciergeWorldOptions {
  dataDir: string;
  secret?: (name: string) => string;
  storeSecret?: (name: string, value: string) => void;
}

export class ConciergeWorld implements World {
  readonly id = 'concierge';
  private readonly store: ConciergeStore;
  private host?: WorldHost;
  private settings: ConciergeSettings;
  private index: ConciergeIndex | null = null;
  private indexDirty = true;
  private readonly opts: ConciergeWorldOptions;
  /** 自动回忆 / 自动记忆各自处理到的最新用户消息 cursor。 */
  private lastRecallCursor = -1;
  private lastMemoryCursor = -1;
  /** 打开着面板页的推送连接；写入后向它们广播最新状态，避免必须切换页面才刷新。 */
  private readonly streamClients = new Set<WorldStreamSocket>();
  private autoIndexStatus: 'idle' | 'indexing' | 'error' = 'idle';
  private autoIndexError = '';
  private autoIndexTask: Promise<void> | null = null;
  private autoIndexQueued = false;
  /** 陪看：桌面截图/鼠标键盘桥；最近一次屏幕截图用来换算控制坐标。 */
  private readonly desktop = new DesktopController();
  private lastScreen: ScreenFrame | null = null;

  constructor(options: ConciergeWorldOptions) {
    this.opts = options;
    this.store = new ConciergeStore(options.dataDir);
    this.settings = this.store.readSettings();
  }

  /** 环境模板没有占位符，返回空对象表示使用模板原文。 */
  envPromptVars(): Record<string, string> {
    return {};
  }

  tools(): ToolDef[] {
    return [
      this.searchTool(),
      this.rememberTool(),
      this.addKnowledgeTool(),
      this.lookTool(),
      this.filesTool(),
      this.controlTool(),
    ];
  }

  webUi(language?: Language): WorldWebUiDecl {
    const zh = isChinese(language);
    return {
      label: zh ? '聚合管理' : 'Concierge',
      panels: [
        {
          id: PANEL_ID,
          title: zh ? '记忆与知识库' : 'Memory & Knowledge',
          description: zh ? '一份全局记忆，一个知识库。' : 'One shared memory and one knowledge base.',
        },
        {
          id: COMPANION_PANEL_ID,
          title: zh ? '陪看' : 'Together',
          description: zh
            ? '看屏幕、看文件、看视频，和 Coo 一起看、一起聊、也能让它动手操作。'
            : 'Watch the screen, local files and videos with Coo — and let it operate the computer when allowed.',
        },
      ],
      invoke: (panel, method, args) => this.panelInvoke(panel, method, args),
      stream: (panel, socket) => this.stream(panel, socket),
      promptDocs: [
        {
          key: 'worlds.concierge.envPrompt',
          title: zh ? 'Concierge · 环境提示词' : 'Concierge · Environment prompt',
          description: zh
            ? '告诉 Coo 什么时候查、什么时候记、什么时候存资料。'
            : 'Tells Coo when to search, remember, or add a document.',
          path: ENV_PROMPT_FILE,
          role: 'envPrompt',
        },
      ],
      storage: [
        {
          key: 'concierge-memory',
          label: zh ? '记忆' : 'Memories',
          kind: 'disk',
          location: this.store.memoryFile,
          stat: () => (zh ? `${this.store.listMemories().length} 条` : `${this.store.listMemories().length} entries`),
          clear: () => {
            this.store.clearMemories();
            this.invalidateIndex();
            this.scheduleAutoIndex();
            this.broadcastState();
            return zh ? '已清空记忆。' : 'Memories cleared.';
          },
        },
        {
          key: 'concierge-knowledge',
          label: zh ? '知识库' : 'Knowledge base',
          kind: 'disk',
          location: this.store.knowledgeFile,
          stat: () => (zh ? `${this.store.listDocs().length} 篇` : `${this.store.listDocs().length} documents`),
          clear: () => {
            this.store.clearDocs();
            this.invalidateIndex();
            this.scheduleAutoIndex();
            this.broadcastState();
            return zh ? '已清空知识库。' : 'Knowledge base cleared.';
          },
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    try {
      const head = host.store.latestCursor();
      this.lastRecallCursor = head;
      this.lastMemoryCursor = head;
    } catch {
      // A missing event store just means automatic recall cannot run.
    }
    this.scheduleAutoIndex();
  }

  async stop(): Promise<void> {
    this.host = undefined;
    this.lastScreen = null;
    this.desktop.close();
  }

  /** 一轮结束：预取与最后一句用户消息相关的记忆/资料（搭下一批投递），并按设置自动记下明确要求记住的话。 */
  onTurnEnded(): void {
    if (this.settings.autoRecall) {
      void this.autoRecall().catch(() => {});
    }
    if (this.settings.autoMemory) {
      void this.autoRemember().catch(() => {});
    }
  }

  private invalidateIndex(): void {
    this.indexDirty = true;
  }

  /** 面板推送：连上先发一份当前状态；之后每次写入广播新状态，打开着的面板不用切换页面。 */
  private stream(panel: string, socket: WorldStreamSocket): void {
    if (panel !== PANEL_ID) throw new Error(`未知面板：${panel}`);
    this.streamClients.add(socket);
    socket.onClose(() => this.streamClients.delete(socket));
    this.sendState(socket);
  }

  private sendState(socket: WorldStreamSocket, frame = ''): void {
    if (!socket.open) return;
    try {
      socket.send(frame || JSON.stringify({ type: 'state', state: this.panelState() }));
    } catch {
      this.streamClients.delete(socket);
    }
  }

  private broadcastState(state?: Record<string, unknown>): void {
    if (this.streamClients.size === 0) return;
    const frame = JSON.stringify({ type: 'state', state: state ?? this.panelState() });
    for (const socket of [...this.streamClients]) this.sendState(socket, frame);
  }

  private panelStateAndBroadcast(): Record<string, unknown> {
    const state = this.panelState();
    this.broadcastState(state);
    return state;
  }

  /**
   * 自动增量索引：写入后重建关键词索引；配了 embedding 就补算缺少的向量。
   * 同时只跑一份任务；期间又有写入就等这一轮跑完再补一轮。
   */
  private scheduleAutoIndex(): void {
    if (this.autoIndexTask) {
      this.autoIndexQueued = true;
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        do {
          this.autoIndexQueued = false;
          this.autoIndexStatus = 'indexing';
          this.autoIndexError = '';
          try {
            const index = this.ensureIndex(true);
            this.broadcastState();
            if (this.embeddingConfig()) await this.syncVectorIndex(index);
            this.autoIndexStatus = 'idle';
          } catch (error) {
            this.autoIndexStatus = 'error';
            this.autoIndexError = error instanceof Error ? error.message : String(error);
          }
          this.broadcastState();
        } while (this.autoIndexQueued);
      } finally {
        if (this.autoIndexTask === task) this.autoIndexTask = null;
        if (this.autoIndexQueued) this.scheduleAutoIndex();
      }
    });
    this.autoIndexTask = task;
  }

  private async waitForAutoIndex(): Promise<void> {
    while (this.autoIndexTask) {
      await this.autoIndexTask.catch(() => {});
    }
  }

  private ensureIndex(force = false): ConciergeIndex {
    if (!force && !this.indexDirty && this.index) return this.index;
    const index = buildIndex(this.store.listMemories(), this.store.listDocs());
    this.index = index;
    this.indexDirty = false;
    try {
      this.store.writeIndex(index);
    } catch {
      // The index can always be rebuilt from the data files.
    }
    return index;
  }

  private embeddingKey(): string {
    try {
      return this.opts.secret?.(EMBEDDING_KEY_NAME) ?? '';
    } catch {
      return '';
    }
  }

  private embeddingConfig(): EmbeddingConfig | null {
    if (!this.settings.embeddingEnabled) return null;
    const url = this.settings.embeddingUrl.trim();
    const model = this.settings.embeddingModel.trim();
    if (!url || !model) return null;
    return { url, model, key: this.embeddingKey() };
  }

  private vectorInfo(): { count: number; dim: number; updatedAt: string } {
    const data = this.store.readVectors();
    return {
      count: data ? Object.keys(data.vectors).length : 0,
      dim: data?.dim ?? 0,
      updatedAt: data?.updatedAt ?? '',
    };
  }

  /** Refresh the local vector cache for the current chunks/memories; embeddings come only from the user's endpoint. */
  private async syncVectorIndex(
    index: ConciergeIndex,
  ): Promise<{ data: VectorIndexData; config: EmbeddingConfig } | null> {
    const config = this.embeddingConfig();
    if (!config) return null;
    const needed = new Map<string, { text: string; hash: string }>();
    const addNeeded = (key: string, text: string) => needed.set(key, { text, hash: textDigest(text) });
    for (const chunk of index.chunks) addNeeded(`c:${chunk.docId}:${chunk.seq}`, chunk.text);
    const memoryTexts = new Map(this.store.listMemories().map((memory) => [memory.id, memory.text]));
    for (const entry of index.memories) addNeeded(`m:${entry.id}`, memoryTexts.get(entry.id) ?? '');
    const saved = this.store.readVectors();
    const sameConfig = saved && saved.url === config.url && saved.model === config.model;
    const vectors: Record<string, number[]> = {};
    if (saved && sameConfig) {
      for (const [key, entry] of needed) {
        const vec = saved.vectors[key];
        if (saved.hashes?.[key] === entry.hash && Array.isArray(vec) && vec.length > 0) vectors[key] = vec;
      }
    }
    const missing = [...needed.entries()].filter(([key]) => !vectors[key]);
    for (let i = 0; i < missing.length; i += EMBEDDING_BATCH) {
      const batch = missing.slice(i, i + EMBEDDING_BATCH);
      const returned = await embedTexts(
        config,
        batch.map(([, entry]) => (entry.text || ' ').slice(0, 6000)),
      );
      returned.forEach((vector, position) => {
        const key = batch[position]?.[0];
        if (key) vectors[key] = vector;
      });
    }
    const hashes: Record<string, string> = {};
    for (const [key, entry] of needed) {
      if (vectors[key]) hashes[key] = entry.hash;
    }
    const data: VectorIndexData = {
      url: config.url,
      model: config.model,
      dim: Object.values(vectors)[0]?.length ?? 0,
      vectors,
      hashes,
      updatedAt: new Date().toISOString(),
    };
    this.store.writeVectors(data);
    return { data, config };
  }

  /** Keyword index first; when embeddings are configured, semantic hits fuse in by rank. */
  private async hybridSearch(query: string, limit: number): Promise<SearchHits> {
    const index = this.ensureIndex();
    const memories = this.store.listMemories();
    const docs = this.store.listDocs();
    const keyword = searchIndex(index, memories, docs, query, limit);
    if (!this.embeddingConfig()) return keyword;
    let semantic: SearchHits | null = null;
    try {
      const synced = await this.syncVectorIndex(index);
      if (!synced) return keyword;
      const [queryVec] = await embedTexts(synced.config, [query]);
      if (!queryVec) return keyword;
      const memoryById = new Map(memories.map((memory) => [memory.id, memory]));
      const memoryRanked = index.memories
        .map((entry) => ({
          id: entry.id,
          score: cosineSimilarity(queryVec, synced.data.vectors[`m:${entry.id}`] ?? []),
        }))
        .filter((entry) => entry.score >= SEMANTIC_MIN && memoryById.has(entry.id))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
      const bestDocs = new Map<string, { score: number; chunk: (typeof index.chunks)[number] }>();
      for (const chunk of index.chunks) {
        const vec = synced.data.vectors[`c:${chunk.docId}:${chunk.seq}`];
        if (!vec) continue;
        const score = cosineSimilarity(queryVec, vec);
        if (score < SEMANTIC_MIN) continue;
        const previous = bestDocs.get(chunk.docId);
        if (!previous || score > previous.score) bestDocs.set(chunk.docId, { score, chunk });
      }
      const docById = new Map(docs.map((doc) => [doc.id, doc]));
      const docRanked = Array.from(bestDocs.entries())
        .filter(([id]) => docById.has(id))
        .sort((a, b) => b[1].score - a[1].score)
        .slice(0, limit);
      semantic = {
        memories: memoryRanked.map((entry) => ({
          memory: memoryById.get(entry.id)!,
          score: entry.score,
        })),
        docs: docRanked.map(([id, matched]) => ({
          doc: docById.get(id)!,
          score: matched.score,
          snippet: matched.chunk.text.replace(/\s+/g, ' ').slice(0, 240),
        })),
      };
    } catch {
      return keyword;
    }
    if (!semantic || (semantic.memories.length === 0 && semantic.docs.length === 0)) return keyword;
    const fusedMemories = new Map<string, { hit: SearchHits['memories'][number]; score: number }>();
    keyword.memories.forEach((hit, rank) => {
      fusedMemories.set(hit.memory.id, { hit, score: 1 / (60 + rank + 1) });
    });
    semantic.memories.forEach((hit, rank) => {
      const score = 1 / (60 + rank + 1);
      const existing = fusedMemories.get(hit.memory.id);
      if (existing) existing.score += score;
      else fusedMemories.set(hit.memory.id, { hit, score });
    });
    const fusedDocs = new Map<string, { hit: SearchHits['docs'][number]; score: number }>();
    keyword.docs.forEach((hit, rank) => {
      fusedDocs.set(hit.doc.id, { hit, score: 1 / (60 + rank + 1) });
    });
    semantic.docs.forEach((hit, rank) => {
      const score = 1 / (60 + rank + 1);
      const existing = fusedDocs.get(hit.doc.id);
      if (existing) existing.score += score;
      else fusedDocs.set(hit.doc.id, { hit, score });
    });
    return {
      memories: [...fusedMemories.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.hit),
      docs: [...fusedDocs.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.hit),
    };
  }

  /** 从事件库最近的一段里取最后一条新的用户消息（桌宠气泡/对话页、控制台对话）。 */
  private latestUserMessage(afterCursor: number): { cursor: number; text: string } | null {
    const host = this.host;
    if (!host) return null;
    let events;
    try {
      events = host.store.range({ limit: 80 });
    } catch {
      return null;
    }
    let latest: { cursor: number; text: string } | null = null;
    for (const event of events) {
      if (event.cursor <= afterCursor) continue;
      let text = '';
      if (event.type === 'desktop-pet.message' || event.type === 'desktop-pet.speech') {
        if (typeof event.meta?.text === 'string') text = event.meta.text;
      } else if (event.type === 'console.message') {
        text = typeof event.meta?.body === 'string' ? event.meta.body : event.text;
      }
      text = text.trim();
      if (text) latest = { cursor: event.cursor, text };
    }
    return latest;
  }

  private async autoRecall(): Promise<void> {
    const host = this.host;
    if (!host) return;
    const message = this.latestUserMessage(this.lastRecallCursor);
    if (!message) return;
    this.lastRecallCursor = message.cursor;
    const query = message.text.slice(0, 300).trim();
    if (query.length < 2) return;
    const index = this.ensureIndex();
    const hits = searchIndex(index, this.store.listMemories(), this.store.listDocs(), query, AUTO_RECALL_LIMIT);
    if (hits.memories.length === 0 && hits.docs.length === 0) return;

    const lines = [
      '【自动回忆 · 仅供参考】上一条消息可能和这些记忆/资料有关。和当前话题相关就自然用上；无关就忽略，别当清单念。',
    ];
    for (const hit of hits.memories) lines.push(`- 记忆：${clip(hit.memory.text, 180)}`);
    for (const hit of hits.docs) lines.push(`- 资料《${hit.doc.title}》：${clip(hit.snippet, 200)}`);
    await host.pushEvent(
      {
        type: 'concierge.recall',
        ts: new Date().toISOString(),
        source: this.id,
        origin: 'internal',
        senderKey: 'concierge.auto-recall',
        text: lines.join('\n'),
        meta: {
          query: query.slice(0, 120),
          memoryIds: hits.memories.map((hit) => hit.memory.id),
          docIds: hits.docs.map((hit) => hit.doc.id),
        },
      },
      { trigger: 'piggyback' },
    );
  }

  /** 自动记忆初版：用户明确说「记住… / 记一下… / 别忘了…」时，把那句话自动存成一条记忆。 */
  private async autoRemember(): Promise<void> {
    const message = this.latestUserMessage(this.lastMemoryCursor);
    if (!message) return;
    this.lastMemoryCursor = message.cursor;
    const match = message.text.match(/(?:请|帮我)?(?:记住|记一下|记下来|别忘了|不要忘了)[：:，,\s]*([\s\S]+)$/);
    if (!match) return;
    const candidate = (match[1] ?? '').trim().replace(/^[「“"']+|[」”"']+$/g, '').trim();
    if (candidate.length < 4) return;
    const result = this.store.addMemory(candidate.length > 500 ? candidate.slice(0, 500) : candidate);
    if (!result.duplicate) {
      this.invalidateIndex();
      this.scheduleAutoIndex();
      this.broadcastState();
    }
  }

  private searchTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[0],
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('query 不能为空。');
        const hits = await this.hybridSearch(query, SEARCH_LIMIT);
        return formatSearchResults(query, hits);
      },
    };
  }

  private rememberTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[1],
      handler: async (args) => {
        const result = this.store.addMemory(args.text);
        if (result.duplicate) return '这条已经记过了，没有重复记。';
        this.invalidateIndex();
        this.scheduleAutoIndex();
        this.broadcastState();
        return `已记下，现在共有 ${result.count} 条记忆。`;
      },
    };
  }

  private addKnowledgeTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[2],
      handler: async (args) => {
        const result = this.store.addDoc(args.title, args.content);
        if (result.duplicate) return `这份内容已经在知识库里了（《${result.item.title}》），没有重复存。`;
        this.invalidateIndex();
        this.scheduleAutoIndex();
        this.broadcastState();
        return `已存进知识库《${result.item.title}》，现在共有 ${result.count} 篇。`;
      },
    };
  }

  private imageOutcome(text: string, bytes: Buffer, mime: string, name: string, fallbackText: string): ToolOutcome {
    const canSee = !this.host || this.host.modelFacts.accepts(mime);
    if (!canSee) return { text: `${text}\n（当前模型不能接收图片，只有这段文字。）` };
    return { text, blobs: [{ bytes, mime, name, fallbackText }] };
  }

  private lookTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[3],
      handler: async (args) => {
        if (args.target === 'file') {
          return this.lookAtFile(String(args.path ?? ''), Number(args.at ?? 0));
        }
        const frame = await this.captureScreenFrame();
        return this.imageOutcome(
          `当前屏幕截图：${frame.width}×${frame.height}（原屏幕 ${frame.screenWidth}×${frame.screenHeight}）。concierge_control 的 x/y 使用这张截图的像素坐标。`,
          frame.bytes,
          'image/jpeg',
          'screen.jpg',
          '当前屏幕截图',
        );
      },
    };
  }

  private filesTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[4],
      handler: async (args) => {
        const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
        if (args.action === 'read') {
          return this.readLocalText(rawPath, this.clampInt(args.maxChars, 100, 30000, 12000));
        }
        return this.listLocalDirectory(rawPath, this.clampInt(args.limit, 1, 300, 200));
      },
    };
  }

  private controlTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[5],
      handler: async (args) => {
        if (!this.settings.companionControl) {
          throw new Error('操控电脑还没开启。请让用户在「陪看」标签打开「允许 Coo 操控电脑」后再试。');
        }
        const action = String(args.action ?? '');
        const needsPoint = ['move', 'click', 'double_click', 'right_click', 'drag', 'scroll'].includes(action);
        const hasPoint = args.x !== undefined && args.y !== undefined;
        const point = needsPoint && (action !== 'scroll' || hasPoint) ? this.screenshotPoint(args.x, args.y) : null;
        switch (action) {
          case 'move':
            await this.desktop.moveMouse(point!.x, point!.y);
            return `鼠标移到截图坐标 (${args.x}, ${args.y})。`;
          case 'click':
            await this.desktop.clickMouse(point!.x, point!.y, 'left', 1);
            return `在截图坐标 (${args.x}, ${args.y}) 左键单击。`;
          case 'double_click':
            await this.desktop.clickMouse(point!.x, point!.y, 'left', 2);
            return `在截图坐标 (${args.x}, ${args.y}) 左键双击。`;
          case 'right_click':
            await this.desktop.clickMouse(point!.x, point!.y, 'right', 1);
            return `在截图坐标 (${args.x}, ${args.y}) 右键单击。`;
          case 'drag': {
            if (args.toX === undefined || args.toY === undefined) throw new Error('drag 需要 x、y、toX、toY。');
            const to = this.screenshotPoint(args.toX, args.toY);
            await this.desktop.dragMouse(point!.x, point!.y, to.x, to.y);
            return `从截图坐标 (${args.x}, ${args.y}) 拖到 (${args.toX}, ${args.toY})。`;
          }
          case 'scroll': {
            const amount = Math.trunc(Number(args.amount ?? 0));
            if (!Number.isFinite(amount) || amount === 0) throw new Error('scroll 的 amount 不能为 0。');
            await this.desktop.scrollMouse(amount, point?.x, point?.y);
            return amount > 0 ? `向下滚了 ${amount} 格。` : `向上滚了 ${-amount} 格。`;
          }
          case 'type': {
            const text = typeof args.text === 'string' ? args.text : '';
            if (!text) throw new Error('type 需要 text。');
            await this.desktop.typeText(text);
            return `已输入 ${Array.from(text).length} 个字符。`;
          }
          case 'key': {
            const keys = typeof args.keys === 'string' ? args.keys.trim() : '';
            if (!keys) throw new Error('key 需要 keys。');
            await this.desktop.sendKeys(keysToSendKeys(keys));
            return `已按：${keys}。`;
          }
          default:
            throw new Error(`未知操作：${action}`);
        }
      },
    };
  }

  private clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(number)));
  }

  private async captureScreenFrame(): Promise<ScreenFrame> {
    const frame = await this.desktop.captureScreen(1600);
    this.lastScreen = frame;
    return frame;
  }

  private screenshotPoint(xValue: unknown, yValue: unknown): { x: number; y: number } {
    const x = Number(xValue);
    const y = Number(yValue);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      throw new Error('x、y 必须是截图里的非负坐标。');
    }
    const screen = this.lastScreen;
    if (!screen) throw new Error('先调用 concierge_look 看屏幕，再用截图里的坐标操作。');
    return {
      x: screen.originX + Math.round((x * screen.screenWidth) / screen.width),
      y: screen.originY + Math.round((y * screen.screenHeight) / screen.height),
    };
  }

  private async lookAtFile(rawPath: string, at: number): Promise<ToolOutcome> {
    if (!rawPath) throw new Error('path 不能为空。');
    const target = resolve(rawPath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error(`不是文件：${target}`);
    const ext = extname(target).toLowerCase();
    const imageMime = IMAGE_MIME[ext];
    if (imageMime) {
      if (info.size > 20 * 1024 * 1024) throw new Error('图片超过 20 MB，无法直接看。');
      return this.imageOutcome(
        `本地图片：${basename(target)}（${formatFileSize(info.size)}）。`,
        await readFile(target),
        imageMime,
        basename(target),
        `图片：${basename(target)}`,
      );
    }
    if (VIDEO_MIME[ext]) {
      const seconds = Number.isFinite(at) && at > 0 ? at : 0;
      const out = join(tmpdir(), `concierge-frame-${Date.now()}-${randomBytes(4).toString('hex')}.jpg`);
      try {
        await execFileAsync(
          resolveFfmpeg(),
          [
            '-y',
            '-loglevel',
            'error',
            '-ss',
            String(seconds),
            '-i',
            target,
            '-frames:v',
            '1',
            '-vf',
            'scale=1600:-2',
            '-q:v',
            '4',
            out,
          ],
          { timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024 },
        );
        const bytes = await readFile(out);
        if (bytes.length === 0) throw new Error('没有取到画面。');
        return this.imageOutcome(
          `本地视频《${basename(target)}》第 ${seconds} 秒的画面。`,
          bytes,
          'image/jpeg',
          'video-frame.jpg',
          `视频第 ${seconds} 秒的画面`,
        );
      } catch (error) {
        throw new Error(`视频取帧失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await unlink(out).catch(() => {});
      }
    }
    const bytes = await readFile(target);
    if (!looksLikeText(bytes)) throw new Error('这个文件不是支持的图片、视频或文本文件。');
    const text = bytes.toString('utf8');
    return { text: `本地文本文件《${basename(target)}》：\n\n${text.slice(0, 15000)}` };
  }

  private async listLocalDirectory(rawPath: string, limit: number): Promise<string> {
    const dir = resolve(rawPath || homedir());
    const info = await stat(dir);
    if (!info.isDirectory()) throw new Error(`不是目录：${dir}`);
    const entries = await readdir(dir, { withFileTypes: true });
    const sorted = entries
      .slice()
      .sort(
        (a, b) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) ||
          a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
      );
    const shown = sorted.slice(0, limit);
    const lines = [
      `目录：${dir}`,
      `共 ${entries.length} 项${entries.length > limit ? `，只列前 ${limit} 项` : ''}`,
    ];
    for (const entry of shown) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        lines.push(`[dir] ${entry.name}  ${full}`);
        continue;
      }
      let size = 0;
      try {
        size = (await stat(full)).size;
      } catch {
        // An entry we cannot stat can still be listed by name.
      }
      const ext = extname(entry.name).toLowerCase();
      const kind = IMAGE_MIME[ext] ? 'image' : VIDEO_MIME[ext] ? 'video' : AUDIO_MIME[ext] ? 'audio' : 'file';
      lines.push(`[${kind}] ${entry.name}  ${formatFileSize(size)}  ${full}`);
    }
    lines.push('', '图片/视频内容用 concierge_look target=file path=... 看；文本用 concierge_files action=read path=... 读。');
    return lines.join('\n');
  }

  private async readLocalText(rawPath: string, maxChars: number): Promise<string> {
    if (!rawPath) throw new Error('path 不能为空。');
    const target = resolve(rawPath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error(`不是文件：${target}`);
    const ext = extname(target).toLowerCase();
    if (IMAGE_MIME[ext] || VIDEO_MIME[ext] || AUDIO_MIME[ext]) {
      return `这是${IMAGE_MIME[ext] ? '图片' : VIDEO_MIME[ext] ? '视频' : '音频'}文件，请用 concierge_look target=file path=${target} 查看画面。`;
    }
    if (info.size > 20 * 1024 * 1024) throw new Error('文本文件超过 20 MB，无法直接读。');
    const bytes = await readFile(target);
    if (!looksLikeText(bytes)) throw new Error('这个文件看起来不是文本文件。');
    const decoded = bytes.toString('utf8');
    const clipped =
      decoded.length > maxChars ? `${decoded.slice(0, maxChars)}\n…（已截断，原文 ${decoded.length} 字符）` : decoded;
    return `文件：${target}（${formatFileSize(info.size)}）\n\n${clipped}`;
  }

  private async companionFileResult(rawPath: string): Promise<unknown> {
    if (!rawPath) throw new Error('path 不能为空。');
    const target = resolve(rawPath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error(`不是文件：${target}`);
    if (info.size > 800 * 1024 * 1024) throw new Error('文件超过 800 MB，陪看暂不直接读。');
    const hash = createHash('sha256');
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const stream = createReadStream(target);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolvePromise());
      stream.on('error', rejectPromise);
    });
    return {
      $file: {
        mime: fileMime(target),
        path: target,
        bytes: info.size,
        sha256: hash.digest('hex'),
      },
    };
  }

  private panelState(): Record<string, unknown> {
    const index = this.ensureIndex();
    return {
      memories: this.store
        .listMemories()
        .map(({ id, text, updatedAt }) => ({ id, text, updatedAt }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      docs: this.store
        .listDocs()
        .map(({ id, title, content, updatedAt }) => ({
          id,
          title,
          chars: Array.from(content).length,
          updatedAt,
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      index: {
        chunks: index.chunks.length,
        terms: index.termCount,
        builtAt: index.builtAt,
        autoStatus: this.autoIndexStatus,
        autoError: this.autoIndexError,
      },
      settings: { ...this.settings, embeddingHasKey: this.embeddingKey() !== '' },
      embedding: this.vectorInfo(),
    };
  }

  private exportState(): Record<string, unknown> {
    return {
      format: 'concierge-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      memories: this.store.listMemories().map(({ text, createdAt, updatedAt }) => ({ text, createdAt, updatedAt })),
      docs: this.store
        .listDocs()
        .map(({ title, content, createdAt, updatedAt }) => ({ title, content, createdAt, updatedAt })),
    };
  }

  private importPayload(value: unknown): { memories: number; docs: number; skipped: number } {
    const payload = recordOf(value);
    if (payload.format !== 'concierge-export' || payload.version !== 1) {
      throw new Error('这不是 Concierge 的导出文件（format / version 不匹配）。');
    }
    if (!Array.isArray(payload.memories) || !Array.isArray(payload.docs)) {
      throw new Error('导入文件缺少 memories 或 docs 数组。');
    }
    let memories = 0;
    let docs = 0;
    let skipped = 0;
    for (const item of payload.memories) {
      try {
        const text = typeof item === 'string' ? item : recordOf(item).text;
        const result = this.store.addMemory(text);
        if (result.duplicate) skipped += 1;
        else memories += 1;
      } catch {
        skipped += 1;
      }
    }
    for (const item of payload.docs) {
      try {
        const entry = recordOf(item);
        const result = this.store.addDoc(entry.title, entry.content);
        if (result.duplicate) skipped += 1;
        else docs += 1;
      } catch {
        skipped += 1;
      }
    }
    this.invalidateIndex();
    return { memories, docs, skipped };
  }

  private async panelInvoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (panel !== PANEL_ID && panel !== COMPANION_PANEL_ID) throw new Error(`未知面板：${panel}`);
    const arg = recordOf(args[0]);
    switch (method) {
      case 'load':
        return this.panelState();
      case 'search': {
        const query = typeof arg.query === 'string' ? arg.query.trim() : '';
        const hits = await this.hybridSearch(query, 20);
        return {
          memories: hits.memories.map((hit) => ({
            id: hit.memory.id,
            text: hit.memory.text,
            updatedAt: hit.memory.updatedAt,
          })),
          docs: hits.docs.map((hit) => ({
            id: hit.doc.id,
            title: hit.doc.title,
            snippet: hit.snippet,
          })),
          terms: highlightTerms(query),
        };
      }
      case 'addMemory':
        this.store.addMemory(arg.text);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'updateMemory':
        this.store.updateMemory(String(arg.id ?? ''), arg.text);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'removeMemory':
        this.store.removeMemory(String(arg.id ?? ''));
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'addDoc':
        this.store.addDoc(arg.title, arg.content);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'getDoc': {
        const doc = this.store.getDoc(String(arg.id ?? ''));
        return { id: doc.id, title: doc.title, content: doc.content, updatedAt: doc.updatedAt };
      }
      case 'updateDoc':
        this.store.updateDoc(String(arg.id ?? ''), arg.title, arg.content);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'removeDoc':
        this.store.removeDoc(String(arg.id ?? ''));
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'reindex': {
        await this.waitForAutoIndex();
        this.ensureIndex(true);
        const config = this.embeddingConfig();
        try {
          if (config) {
            this.store.writeVectors({
              url: config.url,
              model: config.model,
              dim: 0,
              vectors: {},
              updatedAt: new Date().toISOString(),
            });
            await this.syncVectorIndex(this.ensureIndex(true));
          }
          this.autoIndexStatus = 'idle';
          this.autoIndexError = '';
        } catch (error) {
          this.autoIndexStatus = 'error';
          this.autoIndexError = error instanceof Error ? error.message : String(error);
          this.broadcastState();
          throw error;
        }
        return this.panelStateAndBroadcast();
      }
      case 'exportData':
        return this.exportState();
      case 'importData': {
        const imported = this.importPayload(arg.payload);
        this.scheduleAutoIndex();
        return { ...this.panelStateAndBroadcast(), imported };
      }
      case 'saveSettings': {
        const embeddingEnabled =
          typeof arg.embeddingEnabled === 'boolean' ? arg.embeddingEnabled : this.settings.embeddingEnabled;
        const embeddingUrl =
          typeof arg.embeddingUrl === 'string' ? arg.embeddingUrl.trim() : this.settings.embeddingUrl;
        const embeddingModel =
          typeof arg.embeddingModel === 'string' ? arg.embeddingModel.trim() : this.settings.embeddingModel;
        if (embeddingEnabled && (!embeddingUrl || !embeddingModel)) {
          throw new Error('启用 embedding 之前，先填接口地址和模型名。');
        }
        const embeddingChanged =
          embeddingEnabled !== this.settings.embeddingEnabled ||
          embeddingUrl !== this.settings.embeddingUrl ||
          embeddingModel !== this.settings.embeddingModel ||
          (typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim() !== '');
        this.settings = this.store.writeSettings({
          autoRecall: typeof arg.autoRecall === 'boolean' ? arg.autoRecall : undefined,
          autoMemory: typeof arg.autoMemory === 'boolean' ? arg.autoMemory : undefined,
          embeddingEnabled,
          embeddingUrl,
          embeddingModel,
          companionControl:
            typeof arg.companionControl === 'boolean' ? arg.companionControl : undefined,
        });
        if (typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim() !== '') {
          try {
            this.opts.storeSecret?.(EMBEDDING_KEY_NAME, arg.embeddingKey.trim());
          } catch (error) {
            throw new Error(`embedding 密钥保存失败：${error instanceof Error ? error.message : String(error)}`);
          }
          this.settings = this.store.readSettings();
        }
        if (embeddingChanged) this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      }
      case 'embeddingTest': {
        const url =
          typeof arg.embeddingUrl === 'string' && arg.embeddingUrl.trim()
            ? arg.embeddingUrl.trim()
            : this.settings.embeddingUrl;
        const model =
          typeof arg.embeddingModel === 'string' && arg.embeddingModel.trim()
            ? arg.embeddingModel.trim()
            : this.settings.embeddingModel;
        const key =
          typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim()
            ? arg.embeddingKey.trim()
            : this.embeddingKey();
        if (!url || !model) throw new Error('先填 embedding 接口地址和模型名。');
        const [vector] = await embedTexts({ url, model, key }, ['concierge embedding probe']);
        return { ok: true, dim: vector?.length ?? 0 };
      }
      case 'screenFrame': {
        const frame = await this.captureScreenFrame();
        return { $binary: { mime: 'image/jpeg', base64: frame.bytes.toString('base64') } };
      }
      case 'companionFile':
        return this.companionFileResult(String(arg.path ?? ''));
      default:
        throw new Error(`未知操作：${method}`);
    }
  }
}
