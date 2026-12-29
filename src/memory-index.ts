/** memory-index：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { existsSync } from 'node:fs';

import { join, resolve } from 'node:path';

import { type MemoryEntry, type VectorIndexData } from './store.ts';

import { buildIndex, searchIndex, type ConciergeIndex, type SearchHits } from './search.ts';
import { cosineSimilarity, embedTexts, type EmbeddingConfig } from './embeddings.ts';

import { EMBEDDING_KEY_NAME, ASR_KEY_NAME, SEMANTIC_MIN, EMBEDDING_BATCH, AUTO_INDEX_DEBOUNCE_MS } from './constants.ts';
import { clip, textDigest } from './util.ts';

export function captureSpokenMemoryFromTapImpl(self: ConciergeWorld, event: unknown): void {
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string; arguments?: unknown };
    };
    if (streamEvent.type !== 'response.output_item.done') return;
    const item = streamEvent.item;
    if (!item || item.type !== 'function_call' || item.name !== 'pet_say') return;
    let args: { script?: unknown };
    try {
      args = typeof item.arguments === 'string' ? (JSON.parse(item.arguments) as { script?: unknown }) : {};
    } catch {
      return;
    }
    if (typeof args.script === 'string') self.captureSpokenPromise(args.script);
  }

export function captureSpokenPromiseImpl(self: ConciergeWorld, script: string): void {
    const cue =
      /(?:我)?(?:记小本本|记在小本本|记到小本本|记进小本本|记入小本本|记下来了?|记下了?|记住了?|记下来|记一下)[：:，,\s]*/u;
    // 只有气泡里真的出现“记下了 / 记小本本”这类承诺才兜底；普通回复不能把用户上一句话误存成记忆。
    if (!cue.test(script)) return;
    // 还要用户这一轮确实让记（记住/记一下/记小本本…）：平时看视频听歌聊天里随口说「记下了 / 记着」不写进记忆。
    const message = self.latestUserMessage(-1);
    if (
      !message ||
      !/(?:记住|记一下|记下来|记下|别忘了|不要忘了|记小本本|记到小本本|记在小本本|记进小本本|记入小本本|小本本记)/u.test(
        message.text,
      )
    ) {
      return;
    }
    const cleaned = script.replace(/【[^】]*】/g, '\n').replace(/<[^>]*>/g, '\n');
    const sentences = cleaned.split(/[。！？!?\n]+/u).map((part) => part.trim()).filter(Boolean);
    let candidate = '';
    for (const sentence of sentences) {
      if (!cue.test(sentence)) continue;
      const text = sentence
        .replace(cue, ' ')
        .replace(/^[\s,，、:：;；-]+|[\s,，、:：;；-]+$/gu, '')
        .replace(/^(?:好|好的|行|嗯|嗯嗯|可以|对|知道了|明白了)[,，、\s]*/u, '')
        .trim();
      if (text.length >= 2) {
        candidate = text;
        break;
      }
    }
    if (!candidate) candidate = message.text.replace(/\s+/g, ' ').trim();
    if (candidate.length < 4) return;
    const result = self.store.addMemory(candidate.length > 500 ? candidate.slice(0, 500) : candidate);
    if (result.duplicate) return;
    self.invalidateIndex();
    self.scheduleAutoIndex();
    self.broadcastState();
  }

export function invalidateIndexImpl(self: ConciergeWorld): void {
    self.indexDirty = true;
  }

export function scheduleAutoIndexImpl(self: ConciergeWorld): void {
    if (self.autoIndexTask) {
      self.autoIndexQueued = true;
      return;
    }
    if (self.autoIndexTimer) return;
    self.autoIndexTimerDone = new Promise((resolve) => {
      self.autoIndexTimerResolve = resolve;
    });
    const timer = setTimeout(() => {
      self.autoIndexTimer = null;
      const resolve = self.autoIndexTimerResolve;
      self.autoIndexTimerResolve = null;
      self.autoIndexTimerDone = null;
      resolve?.();
      void self.runAutoIndexTask();
    }, AUTO_INDEX_DEBOUNCE_MS);
    timer.unref?.();
    self.autoIndexTimer = timer;
  }

export function clearAutoIndexTimerImpl(self: ConciergeWorld): void {
    if (self.autoIndexTimer) {
      clearTimeout(self.autoIndexTimer);
      self.autoIndexTimer = null;
    }
    self.autoIndexTimerResolve?.();
    self.autoIndexTimerResolve = null;
    self.autoIndexTimerDone = null;
  }

export async function runAutoIndexTaskImpl(self: ConciergeWorld): Promise<void> {
    if (self.autoIndexTask) {
      self.autoIndexQueued = true;
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        do {
          self.autoIndexQueued = false;
          self.autoIndexStatus = 'indexing';
          self.autoIndexError = '';
          try {
            const index = self.ensureIndex();
            self.broadcastState();
            // 让合并广播先把 indexing 这一帧推出去，再继续同步的收尾（没有 embedding 时不会自然让出）。
            await Promise.resolve();
            if (self.embeddingConfig()) await self.syncVectorIndex(index);
            self.autoIndexStatus = 'idle';
          } catch (error) {
            self.autoIndexStatus = 'error';
            self.autoIndexError = error instanceof Error ? error.message : String(error);
          }
          self.broadcastState();
        } while (self.autoIndexQueued);
      } finally {
        if (self.autoIndexTask === task) self.autoIndexTask = null;
        if (self.autoIndexQueued) self.scheduleAutoIndex();
      }
    });
    self.autoIndexTask = task;
    await task;
  }

export async function waitForAutoIndexImpl(self: ConciergeWorld): Promise<void> {
    while (self.autoIndexTimer || self.autoIndexTask) {
      const pending = self.autoIndexTask ?? self.autoIndexTimerDone;
      if (!pending) break;
      await pending.catch(() => {});
    }
  }

export function ensureIndexImpl(self: ConciergeWorld, force = false): ConciergeIndex {
    if (!force && !self.indexDirty && self.index) return self.index;
    const memories = self.store.listMemories();
    // 知识库不是独立数据：从全部记忆重新生成单文件；记忆没变就不重写整个文件。
    const signature = textDigest(JSON.stringify(memories.map((entry) => [entry.id, entry.updatedAt, entry.text])));
    if (force || signature !== self.knowledgeSignature || !existsSync(self.store.knowledgeFile)) {
      self.store.syncKnowledgeFromMemories(memories);
      self.knowledgeSignature = signature;
    }
    const index = buildIndex(memories);
    self.index = index;
    self.indexDirty = false;
    return index;
  }

export function embeddingKeyImpl(self: ConciergeWorld): string {
    try {
      return self.opts.secret?.(EMBEDDING_KEY_NAME) ?? '';
    } catch {
      return '';
    }
  }

export function asrKeyImpl(self: ConciergeWorld): string {
    try {
      const own = self.opts.secret?.(ASR_KEY_NAME) ?? '';
      return own.trim() || self.embeddingKey();
    } catch {
      return self.embeddingKey();
    }
  }

export function asrHasOwnKeyImpl(self: ConciergeWorld): boolean {
    try {
      return Boolean((self.opts.secret?.(ASR_KEY_NAME) ?? '').trim());
    } catch {
      return false;
    }
  }

export function embeddingConfigImpl(self: ConciergeWorld): EmbeddingConfig | null {
    if (!self.settings.embeddingEnabled) return null;
    const url = self.settings.embeddingUrl.trim();
    const model = self.settings.embeddingModel.trim();
    if (!url || !model) return null;
    return { url, model, key: self.embeddingKey() };
  }

export function vectorInfoImpl(self: ConciergeWorld): { count: number; dim: number; updatedAt: string } {
    const data = self.store.readVectors();
    return {
      count: data ? Object.keys(data.vectors).length : 0,
      dim: data?.dim ?? 0,
      updatedAt: data?.updatedAt ?? '',
    };
  }

export async function syncVectorIndexImpl(self: ConciergeWorld, index: ConciergeIndex, memories?: MemoryEntry[]): Promise<{ data: VectorIndexData; config: EmbeddingConfig } | null> {
    const config = self.embeddingConfig();
    if (!config) return null;
    const needed = new Map<string, { text: string; hash: string }>();
    const addNeeded = (key: string, text: string) => needed.set(key, { text, hash: textDigest(text) });
    const memoryTexts = new Map<string, string>(
      (memories ?? self.store.listMemories()).map((memory): [string, string] => [memory.id, memory.text]),
    );
    for (const entry of index.memories) addNeeded(`m:${entry.id}`, memoryTexts.get(entry.id) ?? '');
    const saved = self.store.readVectors();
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
    const savedCount = saved ? Object.keys(saved.vectors).length : 0;
    const changed =
      !saved || !sameConfig || missing.length > 0 || savedCount !== Object.keys(vectors).length;
    // 没变化就不重写整个向量文件（查询时每次都会走到这里）。
    if (!changed && saved) return { data: saved, config };
    const data: VectorIndexData = {
      url: config.url,
      model: config.model,
      dim: Object.values(vectors)[0]?.length ?? 0,
      vectors,
      hashes,
      updatedAt: new Date().toISOString(),
    };
    self.store.writeVectors(data);
    return { data, config };
  }

export async function hybridSearchImpl(self: ConciergeWorld, query: string, limit: number): Promise<SearchHits> {
    const index = self.ensureIndex();
    const memories = self.store.listMemories();
    const keyword = searchIndex(index, memories, query, limit);
    if (!self.embeddingConfig()) return keyword;
    let semantic: SearchHits | null = null;
    try {
      const synced = await self.syncVectorIndex(index, memories);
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
      semantic = {
        memories: memoryRanked.map((entry) => ({
          memory: memoryById.get(entry.id)!,
          score: entry.score,
        })),
      };
    } catch {
      return keyword;
    }
    if (!semantic || semantic.memories.length === 0) return keyword;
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
    return {
      memories: [...fusedMemories.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.hit),
    };
  }

export function latestUserMessageImpl(self: ConciergeWorld, afterCursor: number, beforeTs?: string): { cursor: number; text: string } | null {
    const host = self.host;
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
      // 只取某个时刻之前到达的事件（投递期间新到的用户消息不属于当前这一批）。
      if (beforeTs !== undefined && typeof event.ts === 'string' && event.ts > beforeTs) continue;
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

export async function autoRecallImpl(self: ConciergeWorld): Promise<void> {
    const host = self.host;
    if (!host) return;
    // 只在这一批用户消息刚投递、模型还没开始回答时补进去；晚到就放弃，避免变成回复之后的另一轮。
    if (self.runPhaseState !== 'delivering') return;
    const message = self.latestUserMessage(self.lastRecallCursor);
    if (!message) return;
    self.lastRecallCursor = message.cursor;
    const query = message.text.slice(0, 300).trim();
    if (query.length < 2) return;
    // 自动回忆带的是全部记忆（按更新时间排序，最多 40 条 / 5000 字）；
    // 不再顺带做一次用不上的检索（检索结果原本只取了恒为空的 docs）。
    const allMemories = self.store
      .listMemories()
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const shownMemories: Array<{ id: string; text: string }> = [];
    let budget = 0;
    for (const memory of allMemories) {
      if (shownMemories.length >= 40 || budget >= 5000) break;
      const text = clip(memory.text.replace(/\s+/g, ' '), 240);
      shownMemories.push({ id: memory.id, text });
      budget += text.length;
    }
    if (shownMemories.length === 0) return;

    const lines = [
      '【自动回忆 · 仅供参考】下面是根据用户刚才这条消息自动带上的记忆和资料。和当前话题相关就自然用上；无关就忽略，别当清单念。',
    ];
    if (shownMemories.length > 0) {
      lines.push('记忆：');
      for (const memory of shownMemories) lines.push(`- ${memory.text}`);
      const hiddenCount = allMemories.length - shownMemories.length;
      if (hiddenCount > 0) lines.push(`- 还有 ${hiddenCount} 条记忆没展开；需要时用 concierge_search 查。`);
    }
    await host.pushEvent(
      {
        type: 'concierge.recall',
        ts: new Date().toISOString(),
        source: self.id,
        origin: 'internal',
        senderKey: 'concierge.auto-recall',
        text: lines.join('\n'),
        meta: {
          query: query.slice(0, 120),
          memoryIds: shownMemories.map((memory) => memory.id),
        },
      },
      { trigger: 'preempt' },
    );
  }

export async function autoRememberImpl(self: ConciergeWorld): Promise<void> {
    const message = self.latestUserMessage(self.lastMemoryCursor);
    if (!message) return;
    self.lastMemoryCursor = message.cursor;
    const match = message.text.match(
      /(?:请|帮我)?(?:记住|记一下|记下来|记下|别忘了|不要忘了|记小本本(?:上|里)?|记到小本本(?:上)?|记在小本本(?:上)?|记进小本本(?:上)?|记入小本本(?:上)?|小本本记一下|小本本记下)[：:，,\s]*([\s\S]+)$/,
    );
    const trailing = match
      ? null
      : message.text.match(
          /^([\s\S]+?)[，,。.!！?？\s]*(?:记小本本(?:上|里)?|记到小本本(?:上)?|记在小本本(?:上)?)[。.!！?？\s]*$/,
        );
    if (!match && !trailing) return;
    const candidate = (match?.[1] ?? trailing?.[1] ?? '').trim().replace(/^[「“"']+|[」”"']+$/g, '').trim();
    if (candidate.length < 4) return;
    const result = self.store.addMemory(candidate.length > 500 ? candidate.slice(0, 500) : candidate);
    if (!result.duplicate) {
      self.invalidateIndex();
      self.scheduleAutoIndex();
      self.broadcastState();
    }
  }
