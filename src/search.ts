/** 本地检索索引：记忆一条一项；中文单字+二元组，英文/数字按词。知识库是记忆的派生物，不单独索引。 */
import type { MemoryEntry } from './store.ts';

export interface IndexedMemory {
  id: string;
  tokens: Record<string, number>;
  length: number;
}

export interface ConciergeIndex {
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

export interface SearchHits {
  memories: MemoryHit[];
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

export function buildIndex(memories: MemoryEntry[], builtAt = new Date().toISOString()): ConciergeIndex {
  const df: Record<string, number> = {};
  const indexedMemories: IndexedMemory[] = [];
  for (const memory of memories) {
    const tokens = countTokens(memory.text);
    for (const term of Object.keys(tokens)) df[term] = (df[term] ?? 0) + 1;
    indexedMemories.push({ id: memory.id, tokens, length: memory.text.length });
  }
  return {
    memories: indexedMemories,
    df,
    totalItems: indexedMemories.length,
    termCount: Object.keys(df).length,
    builtAt,
  };
}

function scoreTokens(
  tokens: Record<string, number>,
  length: number,
  weights: Map<string, number>,
): number {
  let score = 0;
  for (const [term, weight] of weights) {
    const tf = tokens[term] ?? 0;
    if (tf > 0) score += weight * (1 + Math.log(tf));
  }
  return score / (1 + 0.0015 * length);
}

export function searchIndex(
  index: ConciergeIndex,
  memories: MemoryEntry[],
  query: string,
  limit = 5,
): SearchHits {
  const terms = queryTokens(query.trim());
  if (terms.length === 0 || index.totalItems === 0) return { memories: [] };
  const weights = new Map<string, number>();
  for (const term of terms) {
    const df = index.df[term] ?? 0;
    if (df > 0) weights.set(term, Math.log(1 + (index.totalItems - df + 0.5) / (df + 0.5)));
  }
  if (weights.size === 0) return { memories: [] };

  const memoryById = new Map(memories.map((memory) => [memory.id, memory]));
  const memoryHits = index.memories
    .map((entry) => {
      const memory = memoryById.get(entry.id);
      return memory
        ? { memory, score: scoreTokens(entry.tokens, entry.length, weights) }
        : null;
    })
    .filter((hit): hit is MemoryHit => Boolean(hit && hit.score > 0))
    .sort((a, b) => b.score - a.score || b.memory.updatedAt.localeCompare(a.memory.updatedAt))
    .slice(0, limit);

  return { memories: memoryHits };
}

export function formatSearchResults(query: string, hits: SearchHits): string {
  if (hits.memories.length === 0) return `没有在记忆里找到和「${query}」有关的内容。`;
  const lines = hits.memories.map((hit) => {
    const text = hit.memory.text.length > 500 ? `${hit.memory.text.slice(0, 500)}…` : hit.memory.text;
    return `- ${text}`;
  });
  return `在记忆里按「${query}」查到：\n\n记忆（${hits.memories.length} 条）：\n${lines.join('\n')}`;
}
