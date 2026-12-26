/** Concierge：一份全局记忆 + 一个知识库，整个 Coopanion 共用；本地索引 + 自动回忆。 */
import { fileURLToPath } from 'node:url';
import type { Language } from 'cortico/core/language.ts';
import type { ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import {
  ConciergeStore,
  DOC_CONTENT_MAX_CHARS,
  DOC_TITLE_MAX_CHARS,
  MEMORY_MAX_CHARS,
  type ConciergeSettings,
} from './store.ts';
import {
  buildIndex,
  formatSearchResults,
  highlightTerms,
  searchIndex,
  type ConciergeIndex,
} from './search.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
const PANEL_ID = 'notebook';
const SEARCH_LIMIT = 5;
const AUTO_RECALL_LIMIT = 3;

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

export interface ConciergeWorldOptions {
  dataDir: string;
}

export class ConciergeWorld implements World {
  readonly id = 'concierge';
  private readonly store: ConciergeStore;
  private host?: WorldHost;
  private settings: ConciergeSettings;
  private index: ConciergeIndex | null = null;
  private indexDirty = true;
  /** 自动回忆 / 自动记忆各自处理到的最新用户消息 cursor。 */
  private lastRecallCursor = -1;
  private lastMemoryCursor = -1;

  constructor(options: ConciergeWorldOptions) {
    this.store = new ConciergeStore(options.dataDir);
    this.settings = this.store.readSettings();
  }

  /** 环境模板没有占位符，返回空对象表示使用模板原文。 */
  envPromptVars(): Record<string, string> {
    return {};
  }

  tools(): ToolDef[] {
    return [this.searchTool(), this.rememberTool(), this.addKnowledgeTool()];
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
      ],
      invoke: (panel, method, args) => this.panelInvoke(panel, method, args),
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
  }

  async stop(): Promise<void> {
    this.host = undefined;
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
    if (!result.duplicate) this.invalidateIndex();
  }

  private searchTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[0],
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('query 不能为空。');
        const hits = searchIndex(
          this.ensureIndex(),
          this.store.listMemories(),
          this.store.listDocs(),
          query,
          SEARCH_LIMIT,
        );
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
        return `已存进知识库《${result.item.title}》，现在共有 ${result.count} 篇。`;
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
      },
      settings: this.settings,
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
    if (panel !== PANEL_ID) throw new Error(`未知面板：${panel}`);
    const arg = recordOf(args[0]);
    switch (method) {
      case 'load':
        return this.panelState();
      case 'search': {
        const query = typeof arg.query === 'string' ? arg.query.trim() : '';
        const hits = searchIndex(
          this.ensureIndex(),
          this.store.listMemories(),
          this.store.listDocs(),
          query,
          20,
        );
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
        return this.panelState();
      case 'updateMemory':
        this.store.updateMemory(String(arg.id ?? ''), arg.text);
        this.invalidateIndex();
        return this.panelState();
      case 'removeMemory':
        this.store.removeMemory(String(arg.id ?? ''));
        this.invalidateIndex();
        return this.panelState();
      case 'addDoc':
        this.store.addDoc(arg.title, arg.content);
        this.invalidateIndex();
        return this.panelState();
      case 'getDoc': {
        const doc = this.store.getDoc(String(arg.id ?? ''));
        return { id: doc.id, title: doc.title, content: doc.content, updatedAt: doc.updatedAt };
      }
      case 'updateDoc':
        this.store.updateDoc(String(arg.id ?? ''), arg.title, arg.content);
        this.invalidateIndex();
        return this.panelState();
      case 'removeDoc':
        this.store.removeDoc(String(arg.id ?? ''));
        this.invalidateIndex();
        return this.panelState();
      case 'reindex': {
        this.ensureIndex(true);
        return this.panelState();
      }
      case 'exportData':
        return this.exportState();
      case 'importData': {
        const imported = this.importPayload(arg.payload);
        return { ...this.panelState(), imported };
      }
      case 'saveSettings':
        this.settings = this.store.writeSettings({
          autoRecall: typeof arg.autoRecall === 'boolean' ? arg.autoRecall : undefined,
          autoMemory: typeof arg.autoMemory === 'boolean' ? arg.autoMemory : undefined,
        });
        return this.panelState();
      default:
        throw new Error(`未知操作：${method}`);
    }
  }
}
