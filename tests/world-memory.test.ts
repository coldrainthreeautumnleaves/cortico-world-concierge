import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ToolCallContext, WorldStreamSocket } from 'cortico/core/types.ts';
import { dryMountWorld, fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { CONCIERGE } from '../src/definition.ts';
import type { ConciergeWorld } from '../src/world.ts';
import { distillTranscriptWithCoopanion, resolveAutoMemoryModel } from '../src/auto-distill.ts';
import { currentLyricAt, parseTimedLyrics, searchMusic, formatSong } from '../src/music.ts';
import { formatVideo, getDanmaku, parseBilibiliLink, searchVideos } from '../src/video.ts';
import { cleanSpeechText } from '../src/tts.ts';
import { pcmEnergy, pcmToWav16kMono, preferVerifiedTranscript } from '../src/audio.ts';
import { compareScreenSamples, isBlankScreenSample, isGameForeground } from '../src/game.ts';
import { parseShazamResponse, recognizeSignature } from '../src/recognize.ts';
import { parseBaiduResults } from '../src/web-search.ts';
import {
  cleanOcrText,
  danmakuAuthorNames,
  filterMovingScreenDanmaku,
  formatOcrForPrompt,
  likelyDanmakuLine,
} from '../src/ocr.ts';
import {
  LiveCommentTracker,
  LIVE_WEIGHT_DEFAULTS,
  byLiveWeight,
  classifyLiveComment,
  defaultLiveCropForWindow,
  detectLiveEndedPage,
  feedableLiveComments,
  formatLiveCommentLine,
  normalizeLiveWeights,
  parseLiveComments,
  pickLiveWindowCandidate,
  weightOfLiveComment,
} from '../src/live-comments.ts';
import { LiveCommentMemory } from '../src/live-memory.ts';
import { normalizeLiveWindowBinding } from '../src/store.ts';
import {
  applyEmotionEvent,
  bondLevel,
  clockLabel,
  decayEmotion,
  dominantMoods,
  dreamLine,
  emotionSummary,
  formatRecentMoments,
  inClockWindow,
  initialEmotion,
  normalizeClock,
  proactiveBackoffFactor,
  proactiveDue,
} from '../src/proactive.ts';
import { FakeHost } from './helpers/fake-host.ts';

let scratchDir: string;

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), 'concierge-world-'));
});

afterEach(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

const call = {} as ToolCallContext;

function makeWorld(): ConciergeWorld {
  const world = CONCIERGE.create(fakeWorldContext(CONCIERGE, { scratchDir })) as ConciergeWorld;
  // 场景自动识别默认开启；单测里默认关掉，免得每个用例都去读真实前台窗口（场景用例自己打开并模拟桌面）。
  world.settings = world.store.writeSettings({ sceneAuto: false });
  return world;
}

function tool(world: ConciergeWorld, name: string) {
  const found = world.tools().find((entry) => entry.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

async function invoke(world: ConciergeWorld, method: string, arg?: unknown): Promise<any> {
  const ui = world.webUi('zh');
  if (!ui.invoke) throw new Error('missing invoke');
  return ui.invoke('notebook', method, arg === undefined ? [] : [arg]);
}

describe('Concierge World', () => {
  it('start 不发多余事件，stop 无事发生', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    await world.start(host);
    expect(host.events).toEqual([]);
    await world.stop();
  });

  it('记一条、去重、按关键词查得到', async () => {
    const world = makeWorld();
    const remember = tool(world, 'concierge_remember');
    const first = await remember.handler({ text: '我喜欢喝美式咖啡' }, call);
    expect(first).toContain('已记下');
    const dup = await remember.handler({ text: '  我喜欢喝美式咖啡  ' }, call);
    expect(dup).toContain('已经记过');

    const search = tool(world, 'concierge_search');
    const hit = await search.handler({ query: '美式' }, call);
    expect(hit).toContain('我喜欢喝美式咖啡');
    const miss = await search.handler({ query: '深海潜水' }, call);
    expect(miss).toContain('没有');
  });

  it('加一份资料、去重、按中文关键词查得到片段', async () => {
    const world = makeWorld();
    const add = tool(world, 'concierge_add_knowledge');
    const content = '手冲咖啡建议水温在 90 度左右，粉水比 1:15。\n\n注水要慢一点。';
    const first = await add.handler({ content }, call);
    expect(first).toContain('已存入记忆 1 条');
    const dup = await add.handler({ title: '另一个标题', content }, call);
    expect(dup).toContain('没有重复存');

    const search = tool(world, 'concierge_search');
    const hit = await search.handler({ query: '手冲 水温' }, call);
    expect(hit).toContain('手冲咖啡建议水温在 90 度左右');
    expect(hit).toContain('90');
  });

  it('空记忆和空资料会被拒绝', async () => {
    const world = makeWorld();
    await expect(tool(world, 'concierge_remember').handler({ text: '   ' }, call)).rejects.toThrow();
    await expect(tool(world, 'concierge_add_knowledge').handler({ content: '  ' }, call)).rejects.toThrow();
  });

  it('面板：记忆的增改查删', async () => {
    const world = makeWorld();
    let state = await invoke(world, 'load');
    expect(state.memories).toEqual([]);

    state = await invoke(world, 'addMemory', { text: '我喜欢猫' });
    expect(state.memories).toHaveLength(1);
    const id = state.memories[0].id as string;
    expect(state.memories[0].text).toBe('我喜欢猫');

    state = await invoke(world, 'updateMemory', { id, text: '我喜欢猫和狗' });
    expect(state.memories[0].text).toBe('我喜欢猫和狗');

    const hits = await invoke(world, 'search', { query: '狗' });
    expect(hits.memories).toHaveLength(1);
    expect(hits.memories[0].text).toBe('我喜欢猫和狗');

    state = await invoke(world, 'removeMemory', { id });
    expect(state.memories).toEqual([]);
  });

  it('面板：记忆变更自动生成派生知识库文件；删除只移除被删记忆对应的段落', async () => {
    const world = makeWorld();
    let state = await invoke(world, 'addMemory', { text: '第一段内容，独特词：鲸落' });
    const firstId = state.memories[0].id as string;
    state = await invoke(world, 'addMemory', { text: '第二段内容，独特词：雪豹' });
    const secondId = state.memories.find((entry: { text: string }) => entry.text.includes('雪豹'))?.id as string;
    expect(state.memories).toHaveLength(2);
    expect(state.knowledgeFile.path.endsWith('concierge-knowledge.md')).toBe(true);
    expect(state.knowledgeFile.content).toContain(`<!-- memory:${firstId} -->`);
    expect(state.knowledgeFile.content).toContain(`<!-- memory:${secondId} -->`);
    expect(state.knowledgeFile.content).toContain('第一段内容');
    expect(state.knowledgeFile.content).toContain('第二段内容');

    const hits = await invoke(world, 'search', { query: '鲸落' });
    expect(hits.memories).toHaveLength(1);
    expect(hits.memories[0].text).toContain('鲸落');

    // 删掉第一条记忆：知识库里只少了那一条对应的段落，另一条还在。
    state = await invoke(world, 'removeMemory', { id: firstId });
    expect(state.memories).toHaveLength(1);
    expect(state.knowledgeFile.content).not.toContain('第一段内容');
    expect(state.knowledgeFile.content).not.toContain(`<!-- memory:${firstId} -->`);
    expect(state.knowledgeFile.content).toContain('第二段内容');
    expect(state.knowledgeFile.content).toContain(`<!-- memory:${secondId} -->`);
    const onDisk = readFileSync(state.knowledgeFile.path, 'utf8');
    expect(onDisk).toBe(state.knowledgeFile.content);

    state = await invoke(world, 'removeMemory', { id: secondId });
    expect(state.memories).toEqual([]);
    expect(state.knowledgeFile.content).toBe('');
  });

  it('旧版多篇知识库 JSON 自动合并迁移成一个 Markdown 文件，旧文件保留', async () => {
    const dataDir = join(scratchDir, 'deployment', 'data');
    mkdirSync(dataDir, { recursive: true });
    const legacyPath = join(dataDir, 'concierge-knowledge.json');
    writeFileSync(
      legacyPath,
      JSON.stringify([
        { id: 'a', title: '旧条目一', content: '旧内容一', createdAt: '', updatedAt: '' },
        { id: 'b', title: '旧条目二', content: '旧内容二', createdAt: '', updatedAt: '' },
      ]),
      'utf8',
    );
    const world = makeWorld();
    const state = await invoke(world, 'load');
    expect(state.memories).toHaveLength(2);
    expect(state.memories.map((entry: { text: string }) => entry.text).join('\n')).toContain('旧条目一');
    expect(state.memories.map((entry: { text: string }) => entry.text).join('\n')).toContain('旧内容一');
    expect(state.memories.map((entry: { text: string }) => entry.text).join('\n')).toContain('旧内容二');
    expect(state.knowledgeFile.path.endsWith('concierge-knowledge.md')).toBe(true);
    expect(state.knowledgeFile.content).toContain('generated-from-memories');
    expect(state.knowledgeFile.content).toContain('旧条目一');
    expect(state.knowledgeFile.content).toContain('旧内容一');
    expect(state.knowledgeFile.content).toContain('旧内容二');
    expect(state.knowledgeFile.content).not.toContain('---');
    expect(readFileSync(legacyPath, 'utf8')).toContain('旧内容一');
  });

  it('0.8.0 的单文件知识库在升级时转成记忆，之后知识库变成自动派生文件', async () => {
    const dataDir = join(scratchDir, 'deployment', 'data');
    mkdirSync(dataDir, { recursive: true });
    const oldFile = join(dataDir, 'concierge-knowledge.md');
    writeFileSync(oldFile, '## 旧标题\n旧文件里的正文内容。\n', 'utf8');
    const world = makeWorld();
    const state = await invoke(world, 'load');
    expect(state.memories).toHaveLength(1);
    expect(state.memories[0].text).toContain('旧标题');
    expect(state.memories[0].text).toContain('旧文件里的正文内容');
    expect(state.knowledgeFile.content).toContain('generated-from-memories');
    expect(state.knowledgeFile.content).toContain('旧文件里的正文内容');

    const again = makeWorld();
    const secondState = await invoke(again, 'load');
    expect(secondState.memories).toHaveLength(1);
  });

  it('旧版导出里的 docs 会在导入时转成记忆', async () => {
    const world = makeWorld();
    const state = await invoke(world, 'importData', {
      payload: {
        format: 'concierge-export',
        version: 1,
        memories: [],
        docs: [{ title: '旧资料', content: '旧资料正文。' }],
      },
    });
    expect(state.imported).toEqual({ memories: 1, docs: 0, skipped: 0 });
    expect(state.memories[0].text).toContain('旧资料');
    expect(state.memories[0].text).toContain('旧资料正文');
    expect(state.knowledgeFile.content).toContain('旧资料正文');
  });

  it('新建实例后数据还在（本地持久化）', async () => {
    const first = makeWorld();
    await tool(first, 'concierge_remember').handler({ text: '记住我喜欢海边' }, call);
    await tool(first, 'concierge_add_knowledge').handler({ title: '海边笔记', content: '傍晚的海边有橘子色的天。' }, call);

    const second = makeWorld();
    const hits = await tool(second, 'concierge_search').handler({ query: '海边' }, call);
    expect(hits).toContain('记住我喜欢海边');
    expect(hits).toContain('海边笔记');
  });

  it('全部记忆都进索引；知识库是派生文件，不再单独当作文档切块', async () => {
    const world = makeWorld();
    const body = `${'第一段'.repeat(60)}\n\n雪豹住在高山岩石带。\n\n第三段也有内容。`;
    await tool(world, 'concierge_add_knowledge').handler({ title: '动物笔记', content: body }, call);
    let state = await invoke(world, 'load');
    expect(state.index.items).toBe(1);
    expect(state.index.terms).toBeGreaterThan(0);
    expect(state.knowledgeFile.content).toContain('雪豹住在高山岩石带');
    const hits = await invoke(world, 'search', { query: '雪豹' });
    expect(hits.memories).toHaveLength(1);
    expect(hits.memories[0].text).toContain('雪豹');
    expect(hits.terms).toContain('雪豹');
    state = await invoke(world, 'reindex');
    expect(state.index.items).toBe(1);
    expect(state.knowledgeFile.content).toContain('雪豹住在高山岩石带');
  });

  it('导出后再导入：能还原内容，重复导入会跳过', async () => {
    const world = makeWorld();
    await tool(world, 'concierge_remember').handler({ text: '我喜欢海边' }, call);
    await tool(world, 'concierge_add_knowledge').handler({ title: '海边笔记', content: '傍晚的海边有橘子色的天。' }, call);
    const exported = await invoke(world, 'exportData');
    expect(exported.format).toBe('concierge-export');
    expect(exported.memories).toHaveLength(2);
    expect(exported.docs).toEqual([]);

    let state = await invoke(world, 'load');
    for (const entry of [...state.memories]) {
      await invoke(world, 'removeMemory', { id: entry.id });
    }
    expect((await invoke(world, 'load')).knowledgeFile.content).toBe('');
    state = await invoke(world, 'importData', { payload: exported });
    expect(state.imported).toEqual({ memories: 2, docs: 0, skipped: 0 });
    expect(state.memories.map((entry: { text: string }) => entry.text)).toContain('我喜欢海边');
    expect(state.memories.map((entry: { text: string }) => entry.text).join('\n')).toContain('海边笔记');
    expect(state.knowledgeFile.content).toContain('海边笔记');
    expect(state.knowledgeFile.content).toContain('橘子色');

    state = await invoke(world, 'importData', { payload: exported });
    expect(state.imported).toEqual({ memories: 0, docs: 0, skipped: 2 });
    expect(state.memories).toHaveLength(2);
    await expect(invoke(world, 'importData', { payload: { hello: 'world' } })).rejects.toThrow();
  });

  it('自动回忆：新消息投递时用这一句检索资料，并带上全部记忆，抢占补进当前轮', async () => {
    const world = makeWorld();
    await tool(world, 'concierge_remember').handler({ text: '我喜欢美式咖啡，不加糖。' }, call);
    await tool(world, 'concierge_add_knowledge').handler(
      { title: '咖啡笔记', content: '手冲咖啡建议水温在九十度左右。' },
      call,
    );
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 5,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：今天想喝咖啡',
      meta: { text: '今天想喝咖啡', via: 'chat' },
    }];
    await world.start(host);
    world.onRunPhase({ state: 'delivering', running: [], enteredAt: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const recall = host.events.find((event) => event.type === 'concierge.recall');
    expect(recall).toBeTruthy();
    expect(recall?.text).toContain('美式咖啡');
    expect(recall?.text).toContain('手冲咖啡');
    const idx = host.events.indexOf(recall!);
    expect(host.pushOpts[idx]?.trigger).toBe('preempt');
  });

  it('自动回忆只带记忆，不再做一次用不上的检索', async () => {
    const world = makeWorld();
    await tool(world, 'concierge_remember').handler({ text: '我喜欢美式咖啡，不加糖。' }, call);
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 5,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：今天想喝咖啡',
      meta: { text: '今天想喝咖啡', via: 'chat' },
    }];
    const internals = world as unknown as { hybridSearch: (...args: unknown[]) => Promise<unknown> };
    let searched = 0;
    internals.hybridSearch = async () => {
      searched += 1;
      return { memories: [] };
    };
    await world.start(host);
    world.onRunPhase({ state: 'delivering', running: [], enteredAt: new Date().toISOString() });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(searched).toBe(0);
    const recall = host.events.find((event) => event.type === 'concierge.recall');
    expect(recall?.text).toContain('美式咖啡');
    await world.stop();
  });

  it('自动事件的等待记录过期后不再把正常气泡当成自动陪聊', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      pendingAutoRemarks: Map<string, { pushedAt: number; spoke: boolean }>;
      speakBubbleFromTap: (event: unknown) => void;
      enqueueVoice: (text: string, voiceName?: string, volume?: number, speed?: number, auto?: boolean) => Promise<void>;
    };
    let autoFlag: boolean | null = null;
    internals.enqueueVoice = async (_text, _voiceName, _volume, _speed, auto = false) => {
      autoFlag = auto;
    };
    internals.pendingAutoRemarks.set('media', { pushedAt: Date.now() - 60_000, spoke: false });
    internals.speakBubbleFromTap({
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'pet_say', arguments: JSON.stringify({ script: '你好呀' }) },
    });
    expect(autoFlag).toBe(false);
    expect(internals.pendingAutoRemarks.size).toBe(0);
  });

  it('自动记忆：开启后把「记住…」整句自动存成记忆，默认关', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 8,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：记住：我喜欢雨天',
      meta: { text: '记住：我喜欢雨天', via: 'chat' },
    }];
    await world.start(host);
    world.onTurnEnded();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await invoke(world, 'load')).memories).toEqual([]);

    await invoke(world, 'saveSettings', { autoRecall: false, autoMemory: true });
    const host2 = new FakeHost();
    (host2.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 9,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：记住：我喜欢雨天',
      meta: { text: '记住：我喜欢雨天', via: 'chat' },
    }];
    await world.start(host2);
    world.onTurnEnded();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const state = await invoke(world, 'load');
    expect(state.memories.map((entry: { text: string }) => entry.text)).toContain('我喜欢雨天');
    expect(state.settings.autoMemory).toBe(true);
  });

  it('自动记忆也识别「记小本本」，并兜底 Coo 在气泡里说「记下了」', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 9,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：记小本本：我不吃香菜',
      meta: { text: '记小本本：我不吃香菜', via: 'chat' },
    }];
    await world.start(host);
    await invoke(world, 'saveSettings', { autoMemory: true, voiceEnabled: false });
    world.onTurnEnded();
    await new Promise((resolve) => setTimeout(resolve, 20));
    let state = await invoke(world, 'load');
    expect(state.memories.map((entry: { text: string }) => entry.text)).toContain('我不吃香菜');

    const tap = world.outputTap();
    expect(tap).toBeTruthy();
    tap?.onEvent({
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({ script: '【点头】好,PV 不删,我记下了<look>剩下的回头再说' }),
      },
    } as never);
    state = await invoke(world, 'load');
    expect(state.memories.map((entry: { text: string }) => entry.text)).toContain('PV 不删');
  });

  it('普通气泡回复不会把用户上一句话误存成记忆', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 9,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：今天天气不错',
      meta: { text: '今天天气不错', via: 'chat' },
    }];
    await world.start(host);
    await invoke(world, 'saveSettings', { voiceEnabled: false });
    const tap = world.outputTap();
    tap?.onEvent({
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({ script: '【微笑】今天阳光真好。' }),
      },
    } as never);
    expect((await invoke(world, 'load')).memories).toEqual([]);
    await world.stop();
  });

  it('看视频听歌时随口说「记下了」不会把 Coo 自己的话存进记忆', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 9,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'external',
      text: '用户：这首歌真好听',
      meta: { text: '这首歌真好听', via: 'chat' },
    }];
    await world.start(host);
    await invoke(world, 'saveSettings', { voiceEnabled: false });
    const tap = world.outputTap();
    tap?.onEvent({
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({ script: '【happy】这段旋律真好听，我记下了喵呜' }),
      },
    } as never);
    expect((await invoke(world, 'load')).memories).toEqual([]);
    await world.stop();
  });

  it('自动记忆：会话静默后归档、蒸馏，值得记的自动进入记忆并同步派生知识库', async () => {
    const previousIdle = process.env.CONCIERGE_AUTO_MEMORY_IDLE_MS;
    process.env.CONCIERGE_AUTO_MEMORY_IDLE_MS = '30';
    const world = makeWorld();
    try {
      const host = new FakeHost();
      (host.store as unknown as { latestCursor: () => number }).latestCursor = () => 10;
      (host.store as unknown as { range: () => unknown[] }).range = () => [{
        cursor: 11,
        ts: new Date().toISOString(),
        type: 'desktop-pet.message',
        source: 'desktop-pet',
        origin: 'internal',
        text: '用户：我不吃香菜，以后点菜别放香菜。',
        meta: { text: '我不吃香菜，以后点菜别放香菜。', via: 'chat' },
      }];
      await world.start(host);
      await invoke(world, 'saveSettings', { autoMemory: true, autoRecall: false, voiceEnabled: false });
      let capturedTranscript = '';
      (world as unknown as { distillTranscript: (text: string) => Promise<unknown> }).distillTranscript =
        async (transcript: string) => {
          capturedTranscript = transcript;
          return {
            ok: true,
            worth: true,
            title: '饮食禁忌',
            summary: '小冷不吃香菜，以后点菜别放。',
            keywords: ['香菜', '点菜'],
          };
        };
      world.onRunPhase({ state: 'delivering', running: [], enteredAt: new Date().toISOString() });
      const tap = world.outputTap();
      tap?.onEvent({
        type: 'response.output_item.done',
        item: {
          type: 'function_call',
          name: 'pet_say',
          arguments: JSON.stringify({ script: '【点头】好，以后点菜不放香菜。' }),
        },
      } as never);
      world.onTurnEnded();
      let state: any = await invoke(world, 'load');
      for (let i = 0; i < 100; i += 1) {
        if (state.memories.some((entry: { text: string }) => entry.text.includes('小冷不吃香菜'))) break;
        await new Promise((resolve) => setTimeout(resolve, 15));
        state = await invoke(world, 'load');
      }
      expect(capturedTranscript).toContain('用户：我不吃香菜，以后点菜别放香菜。');
      expect(capturedTranscript).toContain('助手：好，以后点菜不放香菜。');
      const memory = state.memories.find((entry: { text: string }) => entry.text.includes('小冷不吃香菜'));
      expect(memory?.text).toContain('## 饮食禁忌');
      expect(memory?.text).toContain('关键词：香菜、点菜');
      expect(state.knowledgeFile.content).toContain('小冷不吃香菜');
      expect(state.autoMemory.pendingTurns).toBe(0);
      expect(state.autoMemory.lastResult).toContain('饮食禁忌');
      const archive = join(
        scratchDir,
        'deployment',
        'data',
        'concierge-archive',
        `${new Date().toISOString().slice(0, 10)}.jsonl`,
      );
      expect(readFileSync(archive, 'utf8')).toContain('我不吃香菜，以后点菜别放香菜。');
    } finally {
      await world.stop();
      if (previousIdle === undefined) delete process.env.CONCIERGE_AUTO_MEMORY_IDLE_MS;
      else process.env.CONCIERGE_AUTO_MEMORY_IDLE_MS = previousIdle;
    }
  });

  it('上下文交接（压缩）后会立刻蒸馏待整理对话，不用等 30 分钟静默', async () => {
    const world = makeWorld();
    try {
      const host = new FakeHost();
      (host.store as unknown as { latestCursor: () => number }).latestCursor = () => 10;
      (host.store as unknown as { range: () => unknown[] }).range = () => [{
        cursor: 12,
        ts: new Date().toISOString(),
        type: 'desktop-pet.message',
        source: 'desktop-pet',
        origin: 'internal',
        text: '用户：我最喜欢的水果是芒果。',
        meta: { text: '我最喜欢的水果是芒果。', via: 'chat' },
      }];
      await world.start(host);
      await invoke(world, 'saveSettings', { autoMemory: true, autoRecall: false, voiceEnabled: false });
      let capturedTranscript = '';
      (world as unknown as { distillTranscript: (text: string) => Promise<unknown> }).distillTranscript =
        async (transcript: string) => {
          capturedTranscript = transcript;
          return {
            ok: true,
            worth: true,
            title: '喜欢的水果',
            summary: '小冷最喜欢的水果是芒果。',
            keywords: ['水果', '芒果'],
          };
        };
      world.onRunPhase({ state: 'delivering', running: [], enteredAt: new Date().toISOString() });
      const tap = world.outputTap();
      tap?.onEvent({
        type: 'response.output_item.done',
        item: {
          type: 'function_call',
          name: 'pet_say',
          arguments: JSON.stringify({ script: '【开心】芒果好吃！' }),
        },
      } as never);
      world.onTurnEnded();
      let state: any = await invoke(world, 'load');
      expect(state.autoMemory.pendingTurns).toBe(1);
      expect(state.memories).toEqual([]);
      world.onRunPhase({ state: 'handoff', running: [], enteredAt: new Date().toISOString() });
      world.onRunPhase({ state: 'idle', running: [], enteredAt: new Date().toISOString() });
      for (let i = 0; i < 100; i += 1) {
        if (state.memories.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 15));
        state = await invoke(world, 'load');
      }
      expect(capturedTranscript).toContain('我最喜欢的水果是芒果。');
      expect(state.memories.map((entry: { text: string }) => entry.text).join('\n')).toContain('小冷最喜欢的水果是芒果');
      expect(state.autoMemory.pendingTurns).toBe(0);
    } finally {
      await world.stop();
    }
  });

  it('自动蒸馏复用 Coopanion 当前模型端点，解析 JSON 结果', async () => {
    let capturedPath = '';
    let capturedAuth = '';
    let capturedBody: Record<string, unknown> = {};
    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        capturedPath = request.url ?? '';
        capturedAuth = String(request.headers.authorization ?? '');
        capturedBody = JSON.parse(raw) as Record<string, unknown>;
        const text = JSON.stringify({
          worth: true,
          title: '茶的偏好',
          summary: '小冷喜欢茉莉花茶。',
          keywords: ['茶', '茉莉花茶'],
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
        }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    try {
      const companionDir = join(scratchDir, 'probe', 'home', 'companion');
      const dataDir = join(companionDir, 'data');
      const providerDir = join(scratchDir, 'probe', 'home', 'providers', 'mag');
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(providerDir, { recursive: true });
      writeFileSync(
        join(companionDir, 'config.json'),
        JSON.stringify({ activeProvider: 'mag' }),
        'utf8',
      );
      writeFileSync(
        join(providerDir, 'config.json'),
        JSON.stringify({
          kind: 'openai-responses-compat',
          baseUrl: `http://127.0.0.1:${port}/v1`,
          spec: { model: 'stub-model' },
          secret: 'stub-key',
        }),
        'utf8',
      );
      const result = await distillTranscriptWithCoopanion(dataDir, '用户：我喜欢茉莉花茶。\n\n助手：记住了。');
      expect(result).toEqual({
        ok: true,
        worth: true,
        title: '茶的偏好',
        summary: '小冷喜欢茉莉花茶。',
        keywords: ['茶', '茉莉花茶'],
      });
      expect(capturedPath).toBe('/v1/responses');
      expect(capturedAuth).toBe('Bearer stub-key');
      expect(capturedBody.model).toBe('stub-model');
      expect(String(capturedBody.input)).toContain('用户：我喜欢茉莉花茶。');
      expect(capturedBody.store).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('自动蒸馏密钥：provider 配置里存的是环境变量名时，从端点 .env 解析出真实密钥', () => {
    const companionDir = join(scratchDir, 'probe2', 'home', 'companion');
    const dataDir = join(companionDir, 'data');
    const providerDir = join(scratchDir, 'probe2', 'home', 'providers', 'codeflow');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(providerDir, { recursive: true });
    writeFileSync(
      join(companionDir, 'config.json'),
      JSON.stringify({ activeProvider: 'codeflow' }),
      'utf8',
    );
    writeFileSync(
      join(providerDir, 'config.json'),
      JSON.stringify({
        kind: 'openai-responses-compat',
        baseUrl: 'https://codeflow.example/v1',
        spec: { model: 'test-model' },
        secret: 'CORTICO_TEST_PROVIDER_KEY',
      }),
      'utf8',
    );
    writeFileSync(
      join(providerDir, '.env'),
      '# provider key\nCORTICO_TEST_PROVIDER_KEY="resolved-real-secret"\n',
      'utf8',
    );
    const lookup = resolveAutoMemoryModel(dataDir);
    expect(lookup.ok).toBe(true);
    if (lookup.ok) {
      expect(lookup.config.secret).toBe('resolved-real-secret');
      expect(lookup.config.model).toBe('test-model');
    }
  });

  it('向量检索（可选）：测试连接、建向量索引，并能语义补到关键词没命中的资料', async () => {
    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const payload = JSON.parse(raw) as { input: string[] };
        const data = payload.input.map((text, index) => ({
          index,
          embedding: /海豚|海洋|鲸/.test(text) ? [1, 0, 0] : /雨/.test(text) ? [0, 0, 1] : [0, 1, 0],
        }));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/v1`;
    try {
      const world = makeWorld();
      await tool(world, 'concierge_add_knowledge').handler(
        { title: '海洋', content: '海豚在蓝色的大海里游泳。' },
        call,
      );
      await tool(world, 'concierge_remember').handler({ text: '我喜欢雨天' }, call);

      const tested = await invoke(world, 'embeddingTest', { embeddingUrl: url, embeddingModel: 'stub-embed' });
      expect(tested.dim).toBe(3);

      let state = await invoke(world, 'saveSettings', {
        embeddingEnabled: true,
        embeddingUrl: url,
        embeddingModel: 'stub-embed',
      });
      expect(state.settings.embeddingEnabled).toBe(true);

      state = await invoke(world, 'reindex');
      expect(state.embedding.count).toBeGreaterThanOrEqual(2);
      expect(state.embedding.dim).toBe(3);

      const hits = await invoke(world, 'search', { query: '鲸' });
      expect(hits.memories.some((hit: { text: string }) => hit.text.includes('海豚'))).toBe(true);
      } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('写入后自动索引：状态会从 indexing 回到 idle，向量自动补齐，改字会重算向量', async () => {
    const server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const payload = JSON.parse(raw) as { input: string[] };
        const data = payload.input.map((text, index) => ({
          index,
          embedding: /雨/.test(text) ? [0, 0, 1] : [0, 1, 0],
        }));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/v1/embeddings`;
    try {
      const world = makeWorld();
      await tool(world, 'concierge_add_knowledge').handler({ title: '自动索引', content: '测试资料。' }, call);
      await tool(world, 'concierge_remember').handler({ text: '自动索引测试记忆' }, call);
      await invoke(world, 'saveSettings', { embeddingEnabled: true, embeddingUrl: url, embeddingModel: 'stub-auto' });
      const waitState = async (predicate: (state: any) => boolean) => {
        for (let i = 0; i < 80; i += 1) {
          const current = await invoke(world, 'load');
          if (predicate(current)) return current;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        return invoke(world, 'load');
      };
      let state = await waitState((current) => current.index.autoStatus === 'idle' && current.embedding.count >= 2);
      expect(state.embedding.count).toBe(2);

      await tool(world, 'concierge_remember').handler({ text: '新增一条会自动补向量' }, call);
      state = await waitState((current) => current.index.autoStatus === 'idle' && current.embedding.count >= 3);
      expect(state.embedding.count).toBe(3);

      const memory = state.memories.find(
        (entry: { text: string }) => entry.text === '新增一条会自动补向量',
      ) as { id: string };
      const vectorsPath = join(scratchDir, 'deployment', 'data', 'concierge-vectors.json');
      const before = JSON.parse(readFileSync(vectorsPath, 'utf8')) as { hashes?: Record<string, string> };
      const oldHash = before.hashes?.[`m:${memory.id}`];
      expect(oldHash).toBeTruthy();
      await invoke(world, 'updateMemory', { id: memory.id, text: '改写后的记忆需要重新算向量' });
      for (let i = 0; i < 80; i += 1) {
        const after = JSON.parse(readFileSync(vectorsPath, 'utf8')) as { hashes?: Record<string, string> };
        if (after.hashes?.[`m:${memory.id}`] && after.hashes[`m:${memory.id}`] !== oldHash) break;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      state = await waitState((current) => current.index.autoStatus === 'idle');
      const after = JSON.parse(readFileSync(vectorsPath, 'utf8')) as {
        hashes?: Record<string, string>;
        vectors: Record<string, number[]>;
      };
      expect(after.hashes?.[`m:${memory.id}`]).not.toBe(oldHash);
      expect(after.vectors[`m:${memory.id}`]).toBeTruthy();
      expect(state.index.autoStatus).toBe('idle');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('面板推送：连接先收到当前状态，工具/面板/自动记忆写入后即时收到新状态，断开后不再推', async () => {
    const world = makeWorld();
    const frames: string[] = [];
    let onClose: (() => void) | undefined;
    let alive = true;
    const socket: WorldStreamSocket = {
      get open() {
        return alive;
      },
      send(data) {
        frames.push(data);
      },
      close() {
        alive = false;
      },
      onMessage() {},
      onClose(callback) {
        onClose = callback;
      },
    };
    const ui = world.webUi('zh');
    expect(ui.stream).toBeTypeOf('function');
    ui.stream?.('notebook', socket);
    expect(frames).toHaveLength(1);
    const initial = JSON.parse(frames[0]) as { type: string; state: { memories: unknown[] } };
    expect(initial.type).toBe('state');
    expect(initial.state.memories).toEqual([]);
    const latestState = () =>
      JSON.parse(frames[frames.length - 1]) as {
        state: {
          memories: { text: string }[];
          knowledgeFile: { content: string };
          index: { autoStatus: string; autoError: string };
        };
      };
    // 自动索引有 120ms 防抖：等它跑完 indexing → idle 再断言。
    const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

    await tool(world, 'concierge_remember').handler({ text: '从聊天写入' }, call);
    await settle();
    expect(latestState().state.memories.map((entry) => entry.text)).toContain('从聊天写入');
    expect(frames.some((frame) => JSON.parse(frame).state.index.autoStatus === 'indexing')).toBe(true);
    expect(latestState().state.index.autoStatus).toBe('idle');

    await tool(world, 'concierge_add_knowledge').handler({ title: '同步测试', content: '写入的知识资料。' }, call);
    await settle();
    expect(latestState().state.knowledgeFile.content).toContain('同步测试');
    expect(latestState().state.knowledgeFile.content).toContain('写入的知识资料');

    await invoke(world, 'addMemory', { text: '从面板写入' });
    await settle();
    expect(latestState().state.memories.map((entry) => entry.text)).toContain('从面板写入');

    await invoke(world, 'saveSettings', { autoRecall: false, autoMemory: true });
    await settle();
    frames.length = 0;
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 1,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'internal',
      text: '用户：记住：自动写入也要推送',
      meta: { text: '记住：自动写入也要推送', via: 'chat' },
    }];
    await world.start(host);
    world.onTurnEnded();
    await settle();
    expect(frames.length).toBeGreaterThan(0);
    expect(latestState().state.memories.map((entry) => entry.text)).toContain('自动写入也要推送');

    await settle();
    const countBeforeClose = frames.length;
    alive = false;
    onClose?.();
    await tool(world, 'concierge_remember').handler({ text: '断开后的写入' }, call);
    await settle();
    expect(frames).toHaveLength(countBeforeClose);
  });
});

describe('聊天顺序：自动回忆不晚到', () => {
  it('已不在 delivering 阶段就不补发回忆事件；在 delivering 时正常补进这一轮', async () => {
    const world = makeWorld();
    await tool(world, 'concierge_remember').handler({ text: '记住这条测试记忆' }, call);
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 11,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'external',
      text: '用户：你好',
      meta: { text: '你好' },
    }];
    const internals = world as unknown as {
      lastRecallCursor: number;
      runPhaseState: string;
      autoRecall(): Promise<void>;
    };
    await world.start(host);
    internals.runPhaseState = 'idle';
    await internals.autoRecall();
    expect(host.events.filter((event: any) => event.type === 'concierge.recall')).toHaveLength(0);
    expect(internals.lastRecallCursor).toBe(0);
    internals.runPhaseState = 'delivering';
    await internals.autoRecall();
    const recalls = host.events.filter((event: any) => event.type === 'concierge.recall');
    expect(recalls).toHaveLength(1);
    expect(recalls[0]?.text).toContain('记住这条测试记忆');
    await world.stop();
  });
});
