/** 本地检索索引：知识库按段落切块，记忆一条一项；中文单字+二元组，英文/数字按词。 */
import type { KnowledgeDoc, MemoryEntry } from './store.ts';

export interface IndexedChunk {
  docId: string;
  seq: number;
  text: string;
  tokens: Record<string, number>;
  titleTokens: Record<string, number>;
  length: number;
}

export interface IndexedMemory {
  id: string;
  tokens: Record<string, number>;
  length: number;
}

export interface ConciergeIndex {
  chunks: IndexedChunk[];
  memories: IndexedMemory[];
  df: Record<string, number>;
  totalItems: number;
  termCount: number;
  builtAt: string;
}

export interface MemoryHit {
  memory: MemoryEntry;
  score: number;
}

export interface DocHit {
  doc: KnowledgeDoc;
  score: number;
  snippet: string;
}

export interface SearchHits {
  memories: MemoryHit[];
  docs: DocHit[];
}

const TOKEN_RE = /[a-z0-9_]+|[\u3400-\u9fff]+/gu;

/** 建索引用的词项：英文/数字整词；中文每一段取单字和相邻二元组。 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const match of text.toLowerCase().matchAll(TOKEN_RE)) {
    const part = match[0];
    if (/^[\u3400-\u9fff]+$/u.test(part)) {
      const chars = Array.from(part);
      for (const ch of chars) out.push(ch);
      for (let i = 0; i < chars.length - 1; i += 1) out.push(chars[i] + chars[i + 1]);
    } else {
      out.push(part);
    }
  }
  return out;
}

/** 查询词项：中文二元组（单字查询才用单字），英文/数字整词。 */
export function queryTokens(query: string): string[] {
  const out: string[] = [];
  for (const match of query.toLowerCase().matchAll(TOKEN_RE)) {
    const part = match[0];
    if (/^[\u3400-\u9fff]+$/u.test(part)) {
      const chars = Array.from(part);
      if (chars.length === 1) out.push(chars[0]);
      for (let i = 0; i < chars.length - 1; i += 1) out.push(chars[i] + chars[i + 1]);
    } else {
      out.push(part);
    }
  }
  return Array.from(new Set(out));
}

/** 搜索结果里画高亮用：按空格/标点切的原始词，不拆字。 */
export function highlightTerms(query: string): string[] {
  const split = /[\s，。、,.;；:：!！?？"'“”‘’()（）\[\]【】<>《》]+/u;
  const terms = Array.from(new Set(query.toLowerCase().split(split).filter(Boolean)));
  return terms.length > 0 ? terms : [query.trim().toLowerCase()].filter(Boolean);
}

function countTokens(text: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const token of tokenize(text)) counts[token] = (counts[token] ?? 0) + 1;
  return counts;
}

/** 文档按空行分段；超长段再按句子/长度切成不超过 max 的块。 */
export function splitIntoChunks(content: string, max = 420): string[] {
  const paragraphs = content.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
  const out: string[] = [];
  const pushLong = (text: string) => {
    let buffer = '';
    for (const sentence of text.split(/(?<=[。！？!?；;\n])/u)) {
      if (!sentence) continue;
      if (sentence.length > max) {
        if (buffer.trim()) out.push(buffer.trim());
        buffer = '';
        for (let i = 0; i < sentence.length; i += max) out.push(sentence.slice(i, i + max).trim());
      } else if ((buffer + sentence).length > max) {
        out.push(buffer.trim());
        buffer = sentence;
      } else {
        buffer += sentence;
      }
    }
    if (buffer.trim()) out.push(buffer.trim());
  };
  for (const paragraph of paragraphs) {
    if (paragraph.length <= max) out.push(paragraph);
    else pushLong(paragraph);
  }
  if (out.length === 0 && content.trim()) out.push(content.trim().slice(0, max));
  return out;
}

export function buildIndex(
  memories: MemoryEntry[],
  docs: KnowledgeDoc[],
  builtAt = new Date().toISOString(),
): ConciergeIndex {
  const df: Record<string, number> = {};
  const chunks: IndexedChunk[] = [];
  const indexedMemories: IndexedMemory[] = [];
  for (const doc of docs) {
    const titleTokens = countTokens(doc.title);
    for (const [seq, text] of splitIntoChunks(doc.content).entries()) {
      const tokens = countTokens(text);
      for (const term of new Set([...Object.keys(tokens), ...Object.keys(titleTokens)])) {
        df[term] = (df[term] ?? 0) + 1;
      }
      chunks.push({ docId: doc.id, seq, text, tokens, titleTokens, length: text.length });
    }
  }
  for (const memory of memories) {
    const tokens = countTokens(memory.text);
    for (const term of Object.keys(tokens)) df[term] = (df[term] ?? 0) + 1;
    indexedMemories.push({ id: memory.id, tokens, length: memory.text.length });
  }
  return {
    chunks,
    memories: indexedMemories,
    df,
    totalItems: chunks.length + indexedMemories.length,
    termCount: Object.keys(df).length,
    builtAt,
  };
}

function scoreTokens(
  tokens: Record<string, number>,
  titleTokens: Record<string, number> | undefined,
  length: number,
  weights: Map<string, number>,
): number {
  let score = 0;
  for (const [term, weight] of weights) {
    const tf = tokens[term] ?? 0;
    const inTitle = titleTokens ? (titleTokens[term] ?? 0) : 0;
    if (tf > 0 || inTitle > 0) {
      score += weight * ((tf > 0 ? 1 + Math.log(tf) : 0) + inTitle * 1.6);
    }
  }
  return score / (1 + 0.0015 * length);
}

function makeSnippet(text: string, query: string): string {
  const terms = queryTokens(query).sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  let index = -1;
  let length = 0;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at !== -1 && (index === -1 || at < index)) {
      index = at;
      length = term.length;
    }
  }
  const flat = text.replace(/\s+/g, ' ').trim();
  if (index === -1) return flat.length > 180 ? `${flat.slice(0, 180)}…` : flat;
  const start = Math.max(0, index - 48);
  const end = Math.min(text.length, index + length + 110);
  const part = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${part}${end < text.length ? '…' : ''}`;
}

export function searchIndex(
  index: ConciergeIndex,
  memories: MemoryEntry[],
  docs: KnowledgeDoc[],
  query: string,
  limit = 5,
): SearchHits {
  const terms = queryTokens(query.trim());
  if (terms.length === 0 || index.totalItems === 0) return { memories: [], docs: [] };
  const weights = new Map<string, number>();
  for (const term of terms) {
    const df = index.df[term] ?? 0;
    if (df > 0) weights.set(term, Math.log(1 + (index.totalItems - df + 0.5) / (df + 0.5)));
  }
  if (weights.size === 0) return { memories: [], docs: [] };

  const memoryById = new Map(memories.map((memory) => [memory.id, memory]));
  const memoryHits = index.memories
    .map((entry) => {
      const memory = memoryById.get(entry.id);
      return memory
        ? { memory, score: scoreTokens(entry.tokens, undefined, entry.length, weights) }
        : null;
    })
    .filter((hit): hit is MemoryHit => Boolean(hit && hit.score > 0))
    .sort((a, b) => b.score - a.score || b.memory.updatedAt.localeCompare(a.memory.updatedAt))
    .slice(0, limit);

  const docById = new Map(docs.map((doc) => [doc.id, doc]));
  const bestChunks = new Map<string, { chunk: IndexedChunk; score: number }>();
  for (const chunk of index.chunks) {
    const score = scoreTokens(chunk.tokens, chunk.titleTokens, chunk.length, weights);
    if (score <= 0) continue;
    const previous = bestChunks.get(chunk.docId);
    if (!previous || score > previous.score) bestChunks.set(chunk.docId, { chunk, score });
  }
  const docHits = Array.from(bestChunks.values())
    .map(({ chunk, score }) => {
      const doc = docById.get(chunk.docId);
      return doc ? { doc, score, snippet: makeSnippet(chunk.text, query) } : null;
    })
    .filter((hit): hit is DocHit => Boolean(hit))
    .sort((a, b) => b.score - a.score || b.doc.updatedAt.localeCompare(a.doc.updatedAt))
    .slice(0, limit);

  return { memories: memoryHits, docs: docHits };
}

export function formatSearchResults(query: string, hits: SearchHits): string {
  const blocks: string[] = [];
  if (hits.memories.length > 0) {
    const lines = hits.memories.map((hit) => {
      const text = hit.memory.text.length > 500 ? `${hit.memory.text.slice(0, 500)}…` : hit.memory.text;
      return `- ${text}`;
    });
    blocks.push(`记忆（${hits.memories.length} 条）：\n${lines.join('\n')}`);
  }
  if (hits.docs.length > 0) {
    const lines = hits.docs.map((hit) => `- 《${hit.doc.title}》：${hit.snippet}`);
    blocks.push(`知识库（${hits.docs.length} 篇）：\n${lines.join('\n')}`);
  }
  if (blocks.length === 0) return `没有在记忆和知识库里找到和「${query}」有关的内容。`;
  return `在记忆和知识库里按「${query}」查到：\n\n${blocks.join('\n\n')}`;
}
