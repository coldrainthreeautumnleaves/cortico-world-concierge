/** 关键词检索：不建索引、不联网；中文按单字切二元组，英文按词。 */
import type { KnowledgeDoc, MemoryEntry } from './store.ts';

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

interface Feature {
  term: string;
  weight: number;
}

const SPLIT = /[\s，。、,.;；:：!！?？"'“”‘’()（）\[\]【】<>《》]+/u;

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    from = at + needle.length;
  }
}

function featuresOf(query: string): Feature[] {
  const terms = query.toLowerCase().split(SPLIT).filter(Boolean);
  const map = new Map<string, number>();
  for (const term of terms) {
    map.set(term, Math.max(map.get(term) ?? 0, 3));
    const chars = Array.from(term);
    if (chars.length >= 2 && /[\u3400-\u9fff]/u.test(term)) {
      for (let i = 0; i < chars.length - 1; i += 1) {
        const bigram = `${chars[i]}${chars[i + 1]}`;
        if (!map.has(bigram)) map.set(bigram, 1);
      }
    }
  }
  return Array.from(map, ([term, weight]) => ({ term, weight }));
}

function scoreOf(lowerText: string, features: Feature[]): number {
  let score = 0;
  for (const { term, weight } of features) score += countOccurrences(lowerText, term) * weight;
  return score;
}

function snippetOf(text: string, features: Feature[]): string {
  const lower = text.toLowerCase();
  let index = -1;
  let weight = 0;
  let length = 0;
  for (const feature of features) {
    const at = lower.indexOf(feature.term);
    if (at === -1) continue;
    if (index === -1 || feature.weight > weight || (feature.weight === weight && at < index)) {
      index = at;
      weight = feature.weight;
      length = feature.term.length;
    }
  }
  if (index === -1) {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > 90 ? `${flat.slice(0, 90)}…` : flat;
  }
  const start = Math.max(0, index - 36);
  const end = Math.min(text.length, index + length + 72);
  const flat = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${flat}${end < text.length ? '…' : ''}`;
}

function latestFirst(a: string, b: string): number {
  return b.localeCompare(a);
}

export function searchLibrary(
  memories: MemoryEntry[],
  docs: KnowledgeDoc[],
  query: string,
  limit = 5,
): SearchHits {
  const features = featuresOf(query.trim());
  if (features.length === 0) return { memories: [], docs: [] };
  const memoryHits = memories
    .map((memory) => ({ memory, score: scoreOf(memory.text.toLowerCase(), features) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || latestFirst(a.memory.updatedAt, b.memory.updatedAt))
    .slice(0, limit);
  const docHits = docs
    .map((doc) => ({
      doc,
      score: scoreOf(`${doc.title}\n${doc.content}`.toLowerCase(), features),
    }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || latestFirst(a.doc.updatedAt, b.doc.updatedAt))
    .slice(0, limit)
    .map((hit) => ({ ...hit, snippet: snippetOf(hit.doc.content, features) }));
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
