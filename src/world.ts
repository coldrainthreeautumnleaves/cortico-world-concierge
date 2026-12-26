/** Concierge 第一版：一份全局记忆 + 一个知识库，整个 Coopanion 共用。 */
import { fileURLToPath } from 'node:url';
import type { Language } from 'cortico/core/language.ts';
import type { ToolDef, World, WorldHost, WorldWebUiDecl } from 'cortico/core/types.ts';
import {
  ConciergeStore,
  DOC_CONTENT_MAX_CHARS,
  DOC_TITLE_MAX_CHARS,
  MEMORY_MAX_CHARS,
} from './store.ts';
import { formatSearchResults, searchLibrary } from './search.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
const PANEL_ID = 'notebook';
const SEARCH_LIMIT = 5;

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

export interface ConciergeWorldOptions {
  dataDir: string;
}

export class ConciergeWorld implements World {
  readonly id = 'concierge';
  private readonly store: ConciergeStore;

  constructor(options: ConciergeWorldOptions) {
    this.store = new ConciergeStore(options.dataDir);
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
            return zh ? '已清空知识库。' : 'Knowledge base cleared.';
          },
        },
      ],
    };
  }

  async start(_host: WorldHost): Promise<void> {}

  async stop(): Promise<void> {}

  private searchTool(): ToolDef {
    return {
      ...CONCIERGE_TOOL_DECLS[0],
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('query 不能为空。');
        const hits = searchLibrary(this.store.listMemories(), this.store.listDocs(), query, SEARCH_LIMIT);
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
        return `已存进知识库《${result.item.title}》，现在共有 ${result.count} 篇。`;
      },
    };
  }

  private panelState(): Record<string, unknown> {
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
    };
  }

  private async panelInvoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (panel !== PANEL_ID) throw new Error(`未知面板：${panel}`);
    const arg = recordOf(args[0]);
    switch (method) {
      case 'load':
        return this.panelState();
      case 'search': {
        const query = typeof arg.query === 'string' ? arg.query.trim() : '';
        const hits = searchLibrary(this.store.listMemories(), this.store.listDocs(), query, 20);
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
        };
      }
      case 'addMemory':
        this.store.addMemory(arg.text);
        return this.panelState();
      case 'updateMemory':
        this.store.updateMemory(String(arg.id ?? ''), arg.text);
        return this.panelState();
      case 'removeMemory':
        this.store.removeMemory(String(arg.id ?? ''));
        return this.panelState();
      case 'addDoc':
        this.store.addDoc(arg.title, arg.content);
        return this.panelState();
      case 'getDoc': {
        const doc = this.store.getDoc(String(arg.id ?? ''));
        return { id: doc.id, title: doc.title, content: doc.content, updatedAt: doc.updatedAt };
      }
      case 'updateDoc':
        this.store.updateDoc(String(arg.id ?? ''), arg.title, arg.content);
        return this.panelState();
      case 'removeDoc':
        this.store.removeDoc(String(arg.id ?? ''));
        return this.panelState();
      default:
        throw new Error(`未知操作：${method}`);
    }
  }
}
