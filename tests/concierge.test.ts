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
  return CONCIERGE.create(fakeWorldContext(CONCIERGE, { scratchDir })) as ConciergeWorld;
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
  it('干装载通过，工具与契约声明齐全', async () => {
    const report = await dryMountWorld(CONCIERGE, { scratchDir });
    expect(report.failures).toEqual([]);
    const world = makeWorld();
    expect(world.tools().map((entry) => entry.name)).toEqual([
      'concierge_search',
      'concierge_remember',
      'concierge_add_knowledge',
      'concierge_look',
      'concierge_files',
      'concierge_control',
      'concierge_system',
      'concierge_media',
      'concierge_review',
      'concierge_web_search',
    ]);
    const promptVars = world.envPromptVars();
    expect(promptVars['live.window']).toBe('未选择');
    expect(promptVars['live.state']).toBe('未绑定直播窗口');
    expect(promptVars['live.memory']).toContain('还没有记住');
    const ui = world.webUi('zh');
    expect(ui.label).toBe('聚合管理');
    expect(world.webUi('en').label).toBe('Concierge');
    expect(ui.panels?.map((panel) => panel.id)).toEqual(['notebook', 'system', 'media', 'voice', 'game', 'proactive']);
    expect(ui.promptDocs?.[0]?.role).toBe('envPrompt');
  });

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
    expect(state.docs).toEqual([]);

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
    expect(state.docs).toHaveLength(1);
    expect(state.docs[0].title).toBe('记忆知识库');
    expect(state.knowledgeFile.path.endsWith('concierge-knowledge.md')).toBe(true);
    expect(state.knowledgeFile.content).toContain(`<!-- memory:${firstId} -->`);
    expect(state.knowledgeFile.content).toContain(`<!-- memory:${secondId} -->`);
    expect(state.knowledgeFile.content).toContain('第一段内容');
    expect(state.knowledgeFile.content).toContain('第二段内容');

    const hits = await invoke(world, 'search', { query: '鲸落' });
    expect(hits.memories).toHaveLength(1);
    expect(hits.memories[0].text).toContain('鲸落');
    expect(hits.docs).toEqual([]);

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
    expect(state.docs).toEqual([]);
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
    expect(state.docs).toHaveLength(1);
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

  it('describe.json 与定义一致', () => {
    const describeText = readFileSync(new URL('../describe.json', import.meta.url), 'utf8');
    const describe = JSON.parse(describeText) as {
      tools: Array<{ name: string; parameters: unknown }>;
      events: unknown[];
      prompts: Array<{ key: string; content: string; role?: string }>;
    };
    const declared = CONCIERGE.describe!;
    expect(describe.tools.map((entry) => entry.name)).toEqual(declared.tools.map((entry) => entry.name));
    expect(describe.tools.map((entry) => entry.parameters)).toEqual(declared.tools.map((entry) => entry.parameters));
    expect(describe.events).toEqual(declared.events);
    const prompt = describe.prompts.find((entry) => entry.key === 'worlds.concierge.envPrompt');
    expect(prompt?.role).toBe('envPrompt');
    expect(prompt?.content).toContain('concierge_search');
    expect(prompt?.content).toContain('concierge_remember');
    expect(prompt?.content).toContain('concierge_add_knowledge');
    expect(prompt?.content).toContain('concierge_look');
    expect(prompt?.content).toContain('concierge_files');
    expect(prompt?.content).toContain('concierge_control');
    expect(prompt?.content).toContain('concierge_system');
    expect(prompt?.content).toContain('concierge_media');
    expect(prompt?.content).toContain('concierge_review');
  });

  it('npm 简介是英文，扩展市场的中文简介在 cortico.locales.zh 里', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      description: string;
      cortico: { locales?: Record<string, { displayName?: string; description?: string }> };
    };
    expect(/[\u4e00-\u9fff]/.test(pkg.description)).toBe(false);
    expect(pkg.cortico.locales?.zh?.displayName).toBe('聚合管理');
    expect(pkg.cortico.locales?.zh?.description).toContain('聚合工具箱');
  });

  it('全部记忆都进索引；知识库是派生文件，不再单独当作文档切块', async () => {
    const world = makeWorld();
    const body = `${'第一段'.repeat(60)}\n\n雪豹住在高山岩石带。\n\n第三段也有内容。`;
    await tool(world, 'concierge_add_knowledge').handler({ title: '动物笔记', content: body }, call);
    let state = await invoke(world, 'load');
    expect(state.index.chunks).toBe(0);
    expect(state.index.terms).toBeGreaterThan(0);
    expect(state.knowledgeFile.content).toContain('雪豹住在高山岩石带');
    const hits = await invoke(world, 'search', { query: '雪豹' });
    expect(hits.memories).toHaveLength(1);
    expect(hits.memories[0].text).toContain('雪豹');
    expect(hits.docs).toEqual([]);
    expect(hits.terms).toContain('雪豹');
    state = await invoke(world, 'reindex');
    expect(state.index.chunks).toBe(0);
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
      return { memories: [], docs: [] };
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

  it('音乐解析：歌词时间轴与跨平台搜索结果排序（离线桩）', async () => {
    const timed = parseTimedLyrics(
      '[ti:晴天]\n[00:12.50]故事的小黄花\n[00:16.00][00:20.00]从出生那年就飘着\n',
    );
    expect(timed).toHaveLength(3);
    const first = currentLyricAt('[00:12.50]一\n[00:16.00]二\n[00:20.00]三', 17);
    expect(first?.current).toBe('二');
    expect(first?.next).toBe('三');
    const stub: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('music.163.com/api/cloudsearch')) {
        return new Response(JSON.stringify({
          result: {
            songs: [{
              id: 1,
              name: '晴天 (翻唱)',
              ar: [{ name: '路人' }],
              al: { name: '翻唱集' },
              dt: 200_000,
            }],
          },
        }), { status: 200 });
      }
      if (url.includes('client_search_cp')) {
        return new Response(JSON.stringify({
          data: {
            song: {
              list: [{
                mid: 'mid-1',
                name: '晴天',
                singer: [{ name: '周杰伦' }],
                album: { name: '叶惠美' },
                interval: 269,
              }],
            },
          },
        }), { status: 200 });
      }
      throw new Error(`unexpected url ${url}`);
    };
    const results = await searchMusic('晴天 周杰伦', 3, undefined, stub);
    expect(results[0]).toMatchObject({ platform: 'qq', id: 'mid-1', title: '晴天' });
    expect(formatSong(results[0]!)).toContain('周杰伦');
  });

  it('音视频工具：由「音视频」标签里的开关控制', async () => {
    const world = makeWorld();
    const media = tool(world, 'concierge_media');
    await invoke(world, 'saveSettings', { mediaEnabled: false });
    await expect(media.handler({ action: 'now_playing' }, call)).rejects.toThrow('音视频');
    await invoke(world, 'saveSettings', { mediaEnabled: true });
    await expect(media.handler({ action: 'search_music' }, call)).rejects.toThrow('搜什么歌');
    await expect(media.handler({ action: 'search_video' }, call)).rejects.toThrow('搜什么视频');
    const state = await invoke(world, 'load');
    expect(state.settings.mediaEnabled).toBe(true);
    expect(state.settings.mediaCompanion).toBe(false);
    expect(state.settings.audioListening).toBe(false);
    expect(state.settings.gameCompanion).toBe(false);
  });

  it('视频与弹幕：解析 B 站链接、抽弹幕、搜索标题（离线桩）', async () => {
    const stub: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/x/web-interface/view')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            bvid: 'BV1GJ411x7h7',
            aid: 80433022,
            title: '【官方 MV】Never Gonna Give You Up',
            desc: '测试视频',
            duration: 213,
            pic: '//i1.hdslb.com/test.jpg',
            owner: { name: '索尼音乐中国' },
            stat: { view: 1000, danmaku: 20 },
            cid: 137649199,
            pages: [{ cid: 137649199, part: '正片' }],
          },
        }), { status: 200 });
      }
      if (url.includes('/x/v1/dm/list.so')) {
        return new Response(
          '<i><d p="9.5,1,25,16777215,0,0,0,0">笑死</d><d p="11.0,1,25,0,0,0,0,0">太好听了 &amp; 泪目</d><d p="30.0,1,25,0,0,0,0,0">远处的弹幕</d></i>',
          { status: 200 },
        );
      }
      if (url.includes('/search/type')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            result: [{
              bvid: 'BV1GJ411x7h7',
              aid: 80433022,
              title: '【官方 <em class="keyword">MV</em>】测试',
              author: 'UP 主',
              duration: '3:33',
              description: '简介',
              pic: '//i1.hdslb.com/test.jpg',
              play: 1000,
              video_review: 20,
            }],
          },
        }), { status: 200 });
      }
      throw new Error(`unexpected url ${url}`);
    };
    const video = await parseBilibiliLink('https://www.bilibili.com/video/BV1GJ411x7h7', stub);
    expect(video).toMatchObject({ bvid: 'BV1GJ411x7h7', cid: 137649199, durationSeconds: 213 });
    expect(formatVideo(video)).toContain('索尼音乐中国');
    const danmaku = await getDanmaku(video.cid, { around: 10, window: 5, limit: 10, fetchImpl: stub });
    expect(danmaku.total).toBe(3);
    expect(danmaku.items.map((item) => item.text)).toEqual(['笑死', '太好听了 & 泪目']);
    const videos = await searchVideos('测试视频', 3, stub);
    expect(videos[0]).toMatchObject({ bvid: 'BV1GJ411x7h7', title: '【官方 MV】测试' });
  });

  it('听歌识曲：解析 Shazam 结果，用音频指纹请求识别接口', async () => {
    expect(
      parseShazamResponse({
        matches: [{ id: '1' }],
        track: { title: '给你一瓶魔法药水', subtitle: '告五人', url: 'https://www.shazam.com/track/1' },
      }),
    ).toEqual({
      title: '给你一瓶魔法药水',
      artist: '告五人',
      provider: 'shazam',
      url: 'https://www.shazam.com/track/1',
    });
    expect(parseShazamResponse({ matches: [] })).toBeNull();
    expect(parseShazamResponse({ matches: [{}], track: { title: '   ' } })).toBeNull();
    let requestedUrl = '';
    let requestedInit: RequestInit | undefined;
    const stub = (async (url: string | URL | Request, init?: RequestInit) => {
      requestedUrl = String(url);
      requestedInit = init;
      return new Response(
        JSON.stringify({
          matches: [{ id: '1' }],
          track: { title: '给你一瓶魔法药水', subtitle: '告五人' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;
    const result = await recognizeSignature('sig://abc', 9000, stub);
    expect(requestedUrl).toContain('amp.shazam.com/discovery/v5/zh-CN/CN');
    const body = JSON.parse(String(requestedInit?.body));
    expect(body.signature).toEqual({ uri: 'sig://abc', samplems: 9000 });
    expect(result).toMatchObject({ title: '给你一瓶魔法药水', artist: '告五人', provider: 'shazam' });
  });

  it('自动搭话最短间隔：默认 0 = 不等待；每个功能各自按间隔冷却（0–600 秒），互不共用', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { companionIntervalSeconds: number };
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      preparingKinds: Set<'audio' | 'media' | 'game' | 'danmaku'>;
      companionIntervalMs: () => number;
      companionCooldownActive: (kind: 'audio' | 'media' | 'game' | 'danmaku') => boolean;
    };
    expect(internals.settings.companionIntervalSeconds).toBe(0);
    expect(internals.companionIntervalMs()).toBe(0);
    internals.lastRemarkAt.audio = Date.now();
    expect(internals.companionCooldownActive('audio')).toBe(false);
    // 调成 45 秒后，每个功能各自按 45 秒冷却；media 冷却不影响其他功能。
    internals.settings.companionIntervalSeconds = 45;
    expect(internals.companionIntervalMs()).toBe(45_000);
    internals.lastRemarkAt.audio = 0;
    internals.lastRemarkAt.media = Date.now();
    expect(internals.companionCooldownActive('media')).toBe(true);
    expect(internals.companionCooldownActive('audio')).toBe(false);
    expect(internals.companionCooldownActive('game')).toBe(false);
    expect(internals.companionCooldownActive('danmaku')).toBe(false);
    internals.lastRemarkAt.media = Date.now() - 44_000;
    expect(internals.companionCooldownActive('media')).toBe(true);
    internals.lastRemarkAt.media = Date.now() - 46_000;
    expect(internals.companionCooldownActive('media')).toBe(false);
    // 某个功能在准备中（如陪看在转写/截图）只锁它自己，不阻塞其他功能。
    internals.preparingKinds.add('game');
    expect(internals.companionCooldownActive('game')).toBe(true);
    expect(internals.companionCooldownActive('media')).toBe(false);
    internals.preparingKinds.delete('game');
    // 改成 30 秒后按 30 秒生效。
    internals.settings.companionIntervalSeconds = 30;
    expect(internals.companionIntervalMs()).toBe(30_000);
    internals.lastRemarkAt.danmaku = Date.now() - 31_000;
    expect(internals.companionCooldownActive('danmaku')).toBe(false);
    internals.lastRemarkAt.danmaku = Date.now() - 29_000;
    expect(internals.companionCooldownActive('danmaku')).toBe(true);
    // 超出 0–600 秒会被夹住。
    internals.settings.companionIntervalSeconds = -5;
    expect(internals.companionIntervalMs()).toBe(0);
    internals.settings.companionIntervalSeconds = 9_999;
    expect(internals.companionIntervalMs()).toBe(600_000);
  });

  it('自动搭话间隔只算真的开口：只 end_turn 不占该功能的间隔，开口后从说话时算满间隔（各功能独立）', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const tap = world.outputTap();
    expect(tap).toBeTruthy();
    const internals = world as unknown as {
      settings: { companionIntervalSeconds: number };
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      companionIntervalMs: () => number;
      companionCooldownActive: (kind: 'audio' | 'media' | 'game' | 'danmaku') => boolean;
      markCompanionEventPushed: (kind: 'audio' | 'media' | 'game' | 'danmaku') => void;
    };
    internals.settings.companionIntervalSeconds = 45;
    const remaining = (kind: 'audio' | 'media' | 'game' | 'danmaku') =>
      internals.companionIntervalMs() - (Date.now() - internals.lastRemarkAt[kind]);
    // 游戏事件递出去、Coo 只调用 end_turn 没开口：不算一次自动搭话，不占游戏的间隔。
    internals.markCompanionEventPushed('game');
    expect(remaining('game')).toBeGreaterThan(44_000);
    tap?.onEvent({
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'end_turn', arguments: '{}' },
    } as never);
    expect(remaining('game')).toBeLessThanOrEqual(0);
    expect(internals.companionCooldownActive('game')).toBe(false);
    // 真的开口了（pet_say）：从说话时重新算满；同轮再 end_turn 也不会清掉它。
    internals.markCompanionEventPushed('game');
    tap?.onEvent({
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'pet_say', arguments: JSON.stringify({ script: '这段好看' }) },
    } as never);
    expect(remaining('game')).toBeGreaterThan(44_000);
    tap?.onEvent({
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'end_turn', arguments: '{}' },
    } as never);
    expect(remaining('game')).toBeGreaterThan(44_000);
    expect(internals.companionCooldownActive('game')).toBe(true);
    await world.stop();
  });

  it('每个功能各自独立执行：不共用间隔和锁，听声/陪看/游戏/弹幕互不阻塞', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { audioListening: boolean; companionIntervalSeconds: number };
      audioCapture: unknown;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      preparingKinds: Set<'audio' | 'media' | 'game' | 'danmaku'>;
      holdRemainingMs: (kind: 'audio' | 'media' | 'game' | 'danmaku', now?: number) => number;
      companionCooldownActive: (kind: 'audio' | 'media' | 'game' | 'danmaku') => boolean;
    };
    internals.settings.audioListening = true;
    internals.audioCapture = {};
    internals.settings.companionIntervalSeconds = 20;
    // 听声刚开口：听声自己在冷却，但陪看/游戏/弹幕完全不受影响。
    internals.lastRemarkAt.audio = Date.now();
    expect(internals.holdRemainingMs('audio')).toBeGreaterThan(19_000);
    expect(internals.companionCooldownActive('audio')).toBe(true);
    expect(internals.holdRemainingMs('media')).toBeLessThanOrEqual(0);
    expect(internals.holdRemainingMs('game')).toBeLessThanOrEqual(0);
    expect(internals.holdRemainingMs('danmaku')).toBeLessThanOrEqual(0);
    expect(internals.companionCooldownActive('media')).toBe(false);
    // 陪看在准备中：只锁陪看自己，不阻塞听声/游戏/弹幕。
    internals.preparingKinds.add('media');
    expect(internals.companionCooldownActive('media')).toBe(true);
    internals.lastRemarkAt.audio = Date.now() - 21_000;
    expect(internals.companionCooldownActive('audio')).toBe(false);
    expect(internals.companionCooldownActive('game')).toBe(false);
    expect(internals.companionCooldownActive('danmaku')).toBe(false);
    internals.preparingKinds.delete('media');
    // 游戏刚开口也不影响听声和其他功能。
    internals.lastRemarkAt.game = Date.now();
    expect(internals.companionCooldownActive('game')).toBe(true);
    expect(internals.companionCooldownActive('audio')).toBe(false);
    expect(internals.companionCooldownActive('media')).toBe(false);
  });

  it('智能切换思考：默认开启；复杂提问才打开思考，闲聊/短句不打开', async () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { smartThinking: boolean };
      looksLikeComplexRequest: (text: string) => boolean;
    };
    expect(internals.settings.smartThinking).toBe(true);
    expect(internals.looksLikeComplexRequest('帮我分析一下这段代码为什么报错')).toBe(true);
    expect(internals.looksLikeComplexRequest('为什么天空是蓝的')).toBe(true);
    expect(internals.looksLikeComplexRequest('哈哈哈哈')).toBe(false);
    expect(internals.looksLikeComplexRequest('今天天气怎么样')).toBe(false);
    const saved = await invoke(world, 'saveSettings', { smartThinking: false });
    expect(saved.settings.smartThinking).toBe(false);
    const reloaded = makeWorld();
    expect((await invoke(reloaded, 'load')).settings.smartThinking).toBe(false);
    await invoke(reloaded, 'saveSettings', { smartThinking: true });
    expect((await invoke(reloaded, 'load')).settings.smartThinking).toBe(true);
  });

  it('久别回来问候：离开超过约 10 分钟、回来动键鼠时递一条 welcome 事件；短时间离开不打扰', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    const internals = world as unknown as {
      host: FakeHost;
      settings: { awayGreeting: boolean };
      desktop: { idleSeconds(): Promise<number> };
      awaySince: number;
      pollAwayGreeting(): Promise<void>;
      clearAwayTimer(): void;
    };
    expect(internals.settings.awayGreeting).toBe(true);
    internals.host = host;
    let idle = 60;
    internals.desktop = { idleSeconds: async () => idle };
    const welcomes = () => host.events.filter((e) => e.type === 'concierge.welcome');
    try {
      // 一直在用（空闲 60 秒）：不问候
      await internals.pollAwayGreeting();
      internals.clearAwayTimer();
      expect(welcomes()).toHaveLength(0);
      // 离开 11 分钟（空闲 660 秒）：记下离开
      idle = 660;
      await internals.pollAwayGreeting();
      internals.clearAwayTimer();
      expect(welcomes()).toHaveLength(0);
      // 回来了（空闲 2 秒）：递一条问候
      idle = 2;
      await internals.pollAwayGreeting();
      internals.clearAwayTimer();
      expect(welcomes()).toHaveLength(1);
      expect(welcomes()[0]?.text).toContain('久别回来');
      expect(welcomes()[0]?.meta).toMatchObject({ awayMinutes: 11 });
      // 只离开 6 分钟：回来不问候
      idle = 360;
      await internals.pollAwayGreeting();
      internals.clearAwayTimer();
      idle = 1;
      await internals.pollAwayGreeting();
      internals.clearAwayTimer();
      expect(welcomes()).toHaveLength(1);
    } finally {
      internals.clearAwayTimer();
    }
  });

  it('戳一戳回应：默认开启；环境提示词带戳/摸桌宠时的抱怨/撒娇回应规则，关掉后为空', async () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { touchReply: boolean };
      envPromptVars: () => Record<string, string>;
    };
    expect(internals.settings.touchReply).toBe(true);
    expect(internals.envPromptVars()['touchReply']).toContain('desktop-pet.touch');
    expect(internals.envPromptVars()['touchReply']).toContain('pet_say');
    expect(internals.envPromptVars()['touchReply']).toContain('傲娇');
    expect(internals.envPromptVars()['touchReply']).toContain('摸头');
    expect(internals.envPromptVars()['touchReply']).toContain('抱抱');
    expect(internals.envPromptVars()['touchReply']).toContain('喂');
    expect(internals.envPromptVars()['touchReply']).toContain('蹭蹭');
    await invoke(world, 'saveSettings', { touchReply: false });
    expect(internals.envPromptVars()['touchReply']).toBe('');
    await invoke(world, 'saveSettings', { touchReply: true });
    expect(internals.envPromptVars()['touchReply']).toContain('戳');
  });

  it('主动搭话跟着桌宠回应模式：积极按设定间隔，默认拉长到 3 倍（至少 10 秒），安静不再主动开口', async () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { companionIntervalSeconds: number };
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      store: { dataDir: string };
      proactivity: () => 'eager' | 'default' | 'quiet';
      proactivityCache: unknown;
      effectiveCompanionIntervalMs: () => number;
      holdRemainingMs: (kind: 'audio' | 'media' | 'game' | 'danmaku', now?: number) => number;
      companionCooldownActive: (kind: 'audio' | 'media' | 'game' | 'danmaku') => boolean;
    };
    internals.settings.companionIntervalSeconds = 5;
    const hostConfig = join(internals.store.dataDir, '..', 'config.json');
    const setWake = (wakeOn: string) => {
      writeFileSync(hostConfig, JSON.stringify({ worlds: { 'desktop-pet': { touch: { enabled: true, wakeOn } } } }), 'utf8');
      internals.proactivityCache = null;
    };
    // 读不到宿主配置：保持原来的行为（按设定间隔）
    expect(internals.proactivity()).toBe('eager');
    expect(internals.effectiveCompanionIntervalMs()).toBe(5_000);
    // 积极：按设定间隔
    setWake('all');
    expect(internals.proactivity()).toBe('eager');
    expect(internals.effectiveCompanionIntervalMs()).toBe(5_000);
    // 默认：间隔 ×3（至少 10 秒）
    setWake('poke');
    expect(internals.proactivity()).toBe('default');
    expect(internals.effectiveCompanionIntervalMs()).toBe(15_000);
    internals.settings.companionIntervalSeconds = 0;
    expect(internals.effectiveCompanionIntervalMs()).toBe(10_000);
    internals.settings.companionIntervalSeconds = 5;
    // 自定义按默认算
    setWake('custom');
    expect(internals.proactivity()).toBe('default');
    // 安静：不再主动开口
    setWake('none');
    expect(internals.proactivity()).toBe('quiet');
    internals.lastRemarkAt.audio = 0;
    expect(internals.holdRemainingMs('audio')).toBeGreaterThan(0);
    expect(internals.companionCooldownActive('audio')).toBe(true);
    expect(internals.companionCooldownActive('media')).toBe(true);
    // 切回积极立刻恢复
    setWake('all');
    expect(internals.proactivity()).toBe('eager');
    expect(internals.effectiveCompanionIntervalMs()).toBe(5_000);
    internals.lastRemarkAt.audio = Date.now();
    expect(internals.companionCooldownActive('audio')).toBe(true);
    internals.lastRemarkAt.audio = Date.now() - 6_000;
    expect(internals.companionCooldownActive('audio')).toBe(false);
  });

  it('主动陪伴：情绪会随时间回落、随互动变化，摘要里有心情和精力', () => {
    const now = 1_800_000_000_000;
    const base = initialEmotion(now);
    expect(base.axes.anger).toBe(10);
    expect(base.energy).toBe(60);
    const poked = applyEmotionEvent(base, 'poke', now);
    expect(poked.axes.anger).toBeGreaterThan(base.axes.anger);
    expect(poked.axes.grievance).toBeGreaterThan(base.axes.grievance);
    expect(dominantMoods(poked).map((item) => item.axis)).toContain('grievance');
    expect(emotionSummary(poked)).toContain('委屈');
    expect(emotionSummary(poked)).toContain('精力 60/100');
    // 过很久以后回落到基线附近
    const later = decayEmotion(poked, now + 48 * 3_600_000);
    expect(later.axes.anger).toBeCloseTo(10, 0);
    expect(later.axes.grievance).toBeCloseTo(15, 0);
    const praised = applyEmotionEvent(base, 'praise', now);
    expect(praised.axes.joy).toBeGreaterThan(base.axes.joy);
    expect(praised.axes.pride).toBeGreaterThan(base.axes.pride);
    expect(emotionSummary(base)).toContain('精力');
  });

  it('主动陪伴：作息时段跨午夜、勿扰时段、主动搭话的退避和概率判断', () => {
    const at = (h: number, m: number) => new Date(2026, 11, 27, h, m, 0, 0).getTime();
    expect(inClockWindow(at(23, 30), '23:00', '08:00')).toBe(true);
    expect(inClockWindow(at(3, 0), '23:00', '08:00')).toBe(true);
    expect(inClockWindow(at(12, 0), '23:00', '08:00')).toBe(false);
    expect(inClockWindow(at(8, 0), '23:00', '08:00')).toBe(false);
    expect(inClockWindow(at(9, 30), '09:00', '17:00')).toBe(true);
    expect(inClockWindow(at(9, 30), '09:00', '09:00')).toBe(false);
    expect(normalizeClock('7:5', '23:00')).toBe('23:00');
    expect(normalizeClock('07:05', '23:00')).toBe('07:05');
    expect(clockLabel(at(7, 5))).toBe('07:05');
    expect(proactiveBackoffFactor(0)).toBe(1);
    expect(proactiveBackoffFactor(1)).toBe(2);
    expect(proactiveBackoffFactor(9)).toBe(5);
    const base = { now: 10_000_000, lastActivityAt: 0, intervalMs: 60_000, backoffRound: 0, quiet: false, sleeping: false, busy: false };
    expect(proactiveDue(base)).toBe(true);
    expect(proactiveDue({ ...base, now: 30_000 })).toBe(false);
    expect(proactiveDue({ ...base, backoffRound: 2, now: 170_000 })).toBe(false);
    expect(proactiveDue({ ...base, backoffRound: 2, now: 180_000 })).toBe(true);
    expect(proactiveDue({ ...base, quiet: true })).toBe(false);
    expect(proactiveDue({ ...base, sleeping: true })).toBe(false);
    expect(proactiveDue({ ...base, busy: true })).toBe(false);
  });

  it('主动陪伴：梦、交情等级、最近一起做的事', () => {
    const now = 1_800_000_000_000;
    expect(dreamLine(now, ['一起看了会儿视频'], 0)).toContain('梦里你还在和用户一起');
    expect(dreamLine(now, [], 0)).toContain('海');
    expect(bondLevel(0)).toBe('刚认识');
    expect(bondLevel(15)).toBe('有点熟了');
    expect(bondLevel(40)).toBe('眼熟');
    expect(bondLevel(120)).toBe('朋友');
    expect(bondLevel(400)).toBe('老熟人');
    const formatted = formatRecentMoments([
      { at: now, text: '一起打游戏' },
      { at: now + 60_000, text: '用户摸了摸你的头' },
    ], 1);
    expect(formatted).toContain('用户摸了摸你的头');
    expect(formatted).not.toContain('一起打游戏');
  });

  it('主动陪伴：默认开启主动搭话/作息/情绪；保存设置会夹紧范围；环境提示词带主动与心情', async () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: Record<string, any>;
      life: any;
      store: { readLifeState(): any };
      envPromptVars: () => Record<string, string>;
    };
    expect(internals.settings.proactiveEnabled).toBe(true);
    expect(internals.settings.proactiveIntervalMinutes).toBe(15);
    expect(internals.settings.proactiveProbability).toBe(60);
    expect(internals.settings.proactiveScreen).toBe(true);
    expect(internals.settings.proactiveQuietStart).toBe('23:00');
    expect(internals.settings.proactiveQuietEnd).toBe('08:00');
    expect(internals.settings.rhythmEnabled).toBe(true);
    expect(internals.settings.rhythmSleepStart).toBe('23:00');
    expect(internals.settings.rhythmSleepEnd).toBe('07:00');
    expect(internals.settings.emotionEnabled).toBe(true);
    internals.life = internals.store.readLifeState();
    expect(internals.envPromptVars()['proactive']).toContain('【自己待着】');
    expect(internals.envPromptVars()['proactive']).toContain('pet_say');
    expect(internals.envPromptVars()['mood']).toContain('精力');
    const saved = await invoke(world, 'saveSettings', {
      proactiveIntervalMinutes: 999,
      proactiveProbability: 150,
      proactiveQuietStart: '25:00',
      proactivePrompt: 'hello {time}',
    });
    expect(saved.settings.proactiveIntervalMinutes).toBe(240);
    expect(saved.settings.proactiveProbability).toBe(100);
    expect(saved.settings.proactiveQuietStart).toBe('23:00');
    expect(saved.settings.proactivePrompt).toBe('hello {time}');
    expect(saved.life).toBeTruthy();
    expect(saved.life.bondLevel).toBe('刚认识');
    await invoke(world, 'saveSettings', { proactiveEnabled: false, emotionEnabled: false });
    expect(internals.envPromptVars()['proactive']).toBe('');
    expect(internals.envPromptVars()['mood']).toBe('');
  });

  it('主动陪伴：安静够久会递一条自主发言事件（带心情与最近一起），没开口会退避', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    const internals = world as unknown as {
      host: FakeHost;
      life: any;
      settings: Record<string, any>;
      store: { readLifeState(): any };
      proactiveTick(): Promise<void>;
      trackAutoRemarkFromTap(event: unknown): void;
    };
    internals.host = host;
    internals.life = internals.store.readLifeState();
    const now = Date.now();
    Object.assign(internals.settings, {
      proactiveEnabled: true,
      proactiveIntervalMinutes: 15,
      proactiveProbability: 100,
      proactiveScreen: false,
      rhythmEnabled: false,
      proactiveQuietStart: '00:00',
      proactiveQuietEnd: '00:01',
      smartThinking: false,
    });
    internals.life.lastInteractionAt = now - 20 * 60_000;
    internals.life.firstSeenAt = now - 60 * 60_000;
    internals.life.sharedMoments = [{ at: now - 60_000, text: '一起看了会儿视频' }];
    await internals.proactiveTick();
    const self = () => host.events.filter((e: any) => e.type === 'concierge.self');
    expect(self()).toHaveLength(1);
    expect(self()[0].text).toContain('【自己待着】');
    expect(self()[0].text).toContain('安静了约 20 分钟');
    expect(self()[0].text).toContain('一起看了会儿视频');
    // 没开口 → 退避 +1
    internals.trackAutoRemarkFromTap({ type: 'response.output_item.done', item: { type: 'function_call', name: 'end_turn' } });
    expect(internals.life.backoffRound).toBe(1);
    // 刚叫醒过，短时间内不再叫
    await internals.proactiveTick();
    expect(self()).toHaveLength(1);
    // 开口了 → 退避归零、交情涨
    internals.life.lastProactiveAt = now - 40 * 60_000;
    internals.life.lastInteractionAt = now - 40 * 60_000;
    await internals.proactiveTick();
    expect(self()).toHaveLength(2);
    const bondBefore = internals.life.bond;
    internals.trackAutoRemarkFromTap({ type: 'response.output_item.done', item: { type: 'function_call', name: 'pet_say' } });
    internals.trackAutoRemarkFromTap({ type: 'response.output_item.done', item: { type: 'function_call', name: 'end_turn' } });
    expect(internals.life.backoffRound).toBe(0);
    expect(internals.life.bond).toBe(bondBefore + 1);
  });

  it('主动陪伴：作息睡觉时不主动搭话，睡醒后递一条作息事件', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    const internals = world as unknown as {
      host: FakeHost;
      life: any;
      settings: Record<string, any>;
      store: { readLifeState(): any };
      proactiveTick(): Promise<void>;
    };
    internals.host = host;
    internals.life = internals.store.readLifeState();
    const now = new Date();
    const fmt = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const sleepStart = new Date(now.getTime() - 60_000);
    const sleepEnd = new Date(now.getTime() + 2 * 60_000);
    Object.assign(internals.settings, {
      proactiveEnabled: true,
      proactiveIntervalMinutes: 1,
      proactiveProbability: 100,
      proactiveScreen: false,
      rhythmEnabled: true,
      rhythmSleepStart: fmt(sleepStart),
      rhythmSleepEnd: fmt(sleepEnd),
      smartThinking: false,
    });
    internals.life.lastInteractionAt = now.getTime() - 5 * 60_000;
    await internals.proactiveTick();
    expect(internals.life.sleeping).toBe(true);
    expect(host.events.filter((e: any) => e.type === 'concierge.self')).toHaveLength(0);
    // 改到 3 小时后的睡觉时段 → 不在睡觉了，应该醒来并递作息事件
    const laterStart = new Date(now.getTime() + 3 * 3_600_000);
    const laterEnd = new Date(now.getTime() + 4 * 3_600_000);
    internals.settings.rhythmSleepStart = fmt(laterStart);
    internals.settings.rhythmSleepEnd = fmt(laterEnd);
    await internals.proactiveTick();
    expect(internals.life.sleeping).toBe(false);
    const rhythm = host.events.filter((e: any) => e.type === 'concierge.rhythm');
    expect(rhythm).toHaveLength(1);
    expect(rhythm[0].text).toContain('【作息】');
  });

  it('切视频：白屏/纯色帧会被识别为空白画面，正常画面不会', () => {
    const blank = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 250) };
    const dark = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 3) };
    const normal = { width: 4, height: 4, gray: [10, 200, 30, 180, 220, 40, 90, 150, 60, 170, 20, 230, 80, 120, 200, 50] };
    expect(isBlankScreenSample(blank)).toBe(true);
    expect(isBlankScreenSample(dark)).toBe(true);
    expect(isBlankScreenSample(normal)).toBe(false);
    expect(isBlankScreenSample(null)).toBe(false);
  });

  it('切视频：媒体内容换了就立刻作废旧的识曲/歌词/旧画面/旧弹幕，即使这次没递媒体事件', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    let current = {
      title: '抖音-记录美好生活',
      artist: '',
      album: '',
      status: 'Playing',
      positionSeconds: 9,
      durationSeconds: 15,
      appId: 'electron.app.douyin',
    };
    const internals = world as unknown as {
      readCurrentMediaForCompanion: () => Promise<typeof current>;
      captureScreenFrame: () => Promise<unknown>;
      ocrScreenFrame: () => Promise<string>;
      recognizeSongFromAudio: () => Promise<null>;
      pollMediaCompanion: () => Promise<void>;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      lastMediaScreenshotAt: number;
      clearMediaTimer: () => void;
      recentMediaTitle: string;
      recentMediaKey: string;
      recentMediaVerifiedSong: string;
      recentMediaLyricHint: string;
      recentMediaCommentCount: number;
      recentVisionFrame: unknown;
      pendingDanmaku: unknown[];
      mediaSwitchedAt: number;
      previousMediaTitle: string;
      desktop: unknown;
    };
    internals.readCurrentMediaForCompanion = async () => current;
    internals.captureScreenFrame = async () => ({
      bytes: Buffer.from('fake-jpeg'),
      width: 960,
      height: 540,
      screenWidth: 1920,
      screenHeight: 1080,
      originX: 0,
      originY: 0,
    });
    internals.ocrScreenFrame = async () => '';
    internals.recognizeSongFromAudio = async () => null;
    internals.desktop = {
      captureSample: async () => ({ width: 4, height: 4, gray: Array.from({ length: 16 }, () => 128) }),
      readForegroundState: async () => null,
      close: () => {},
    };
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true });
    internals.clearMediaTimer();
    // 第一条事件：建立「旧视频」的上下文
    await internals.pollMediaCompanion();
    internals.clearMediaTimer();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(1);
    internals.recentMediaVerifiedSong = '旧歌 — 旧歌手';
    internals.recentMediaLyricHint = '旧歌词';
    internals.recentMediaCommentCount = 5;
    internals.recentVisionFrame = { bytes: Buffer.from('old'), at: Date.now(), seq: 1 };
    internals.pendingDanmaku = [{ text: '旧弹幕' }];
    internals.previousMediaTitle = '';
    internals.mediaSwitchedAt = 0;
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    // 同一个抖音标题，进度跳回开头（切到下一个视频），而且距上次截图不到 1 分钟 → 这次不递媒体事件
    internals.lastMediaScreenshotAt = Date.now();
    current = { ...current, positionSeconds: 0.3 };
    await internals.pollMediaCompanion();
    internals.clearMediaTimer();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(1);
    // 旧上下文已经作废
    expect(internals.recentMediaVerifiedSong).toBe('');
    expect(internals.recentMediaLyricHint).toBe('');
    expect(internals.recentMediaCommentCount).toBe(0);
    expect(internals.recentVisionFrame).toBeNull();
    expect(internals.pendingDanmaku).toEqual([]);
    // 新内容递出时，提示词明确要求只聊现在这段、别聊上一个视频
    internals.lastMediaScreenshotAt = Date.now() - 61_000;
    await internals.pollMediaCompanion();
    internals.clearMediaTimer();
    const events = host.events.filter((entry) => entry.type === 'concierge.media');
    expect(events).toHaveLength(2);
    expect(events[1].text).toContain('这是新换的内容');
    expect(events[1].text).toContain('不要提上一个视频');
    await world.stop();
  });

  it('换视频打断在途自动轮：自动轮里画面变了用 preempt 重发；用户轮不抢', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      desktop: Record<string, unknown>;
      lastMediaFallbackKey: string;
      lastMediaFallbackSample: unknown;
      lastMediaFallbackSampleAt: number;
      lastMediaScreenshotAt: number;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      pendingAutoRemarks: Map<string, { pushedAt: number; spoke: boolean }>;
      pollMediaVisionFallback: () => Promise<void>;
      clearMediaTimer: () => void;
    };
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true });
    internals.clearMediaTimer();
    const screenFrame = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 960, height: 540, screenWidth: 1920, screenHeight: 1080, originX: 0, originY: 0 };
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'douyin', title: '抖音' }),
      captureSample: async () => ({ width: 4, height: 4, gray: [10, 200, 30, 180, 220, 40, 90, 150, 60, 170, 20, 230, 80, 120, 200, 50] }),
      captureScreen: async () => screenFrame,
      close: () => {},
    };
    const oldSample = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 10) };
    internals.lastMediaFallbackKey = 'douyin\u0000抖音';
    internals.lastMediaFallbackSample = oldSample;
    internals.lastMediaFallbackSampleAt = 0;
    internals.lastMediaScreenshotAt = Date.now() - 5_000;
    // 自动轮在途：正在生成旧视频的回复
    world.onRunPhase({ state: 'model', running: [], enteredAt: new Date().toISOString() });
    internals.pendingAutoRemarks.set('media', { pushedAt: Date.now(), spoke: false });
    internals.lastRemarkAt.media = Date.now();
    await internals.pollMediaVisionFallback();
    internals.clearMediaTimer();
    const media = () => host.events.filter((entry: any) => entry.type === 'concierge.media');
    expect(media()).toHaveLength(1);
    expect(host.pushOpts[host.pushOpts.length - 1]).toMatchObject({ trigger: 'preempt' });
    // 用户自己的轮次：同样的画面变化也不抢
    world.onRunPhase({ state: 'idle', running: [], enteredAt: new Date().toISOString() });
    host.events.length = 0;
    host.pushOpts.length = 0;
    internals.lastMediaFallbackSample = oldSample;
    internals.lastMediaFallbackSampleAt = 0;
    internals.pendingAutoRemarks.clear();
    world.onRunPhase({ state: 'model', running: [], enteredAt: new Date().toISOString() });
    await internals.pollMediaVisionFallback();
    internals.clearMediaTimer();
    expect(media()).toHaveLength(0);
    await world.stop();
  });

  it('切视频：旧视频还在缓冲/转写的音频立刻作废，不再按旧内容接话', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      host: FakeHost;
      settings: Record<string, any>;
      audioChunks: Buffer[];
      audioBytes: number;
      audioSilenceBytes: number;
      audioContentEpoch: number;
      audioTask: Promise<void> | null;
      audioTranscribeConfig: () => unknown;
      transcribeAudio: (wav: Buffer, config: unknown) => Promise<string>;
      refreshMediaContextForHeard: () => Promise<void>;
      ensureVisionFrameForHeard: () => Promise<void>;
      flushAudioChunks: () => Promise<void>;
      dropAudioForContentSwitch: () => void;
      lastRemarkAt: Record<string, any>;
    };
    internals.host = host;
    internals.settings.audioListening = true;
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    internals.audioTranscribeConfig = () => ({ url: 'http://x', model: 'm', key: 'k' });
    internals.refreshMediaContextForHeard = async () => {};
    internals.ensureVisionFrameForHeard = async () => {};
    let release!: (value: string) => void;
    const gate = new Promise<string>((resolve) => { release = resolve; });
    internals.transcribeAudio = () => gate;
    const chunk = Buffer.alloc(48000, 100);
    internals.audioChunks = [chunk];
    internals.audioBytes = chunk.length;
    internals.audioSilenceBytes = 0;
    await internals.flushAudioChunks();
    const task = internals.audioTask;
    // 转写还没回来，用户已经切到了新视频
    internals.dropAudioForContentSwitch();
    release('旧视频里说的话');
    await task;
    expect(host.events.filter((entry) => entry.type === 'concierge.heard')).toHaveLength(0);
    // 切完之后新视频的音频正常转写并递出
    internals.audioChunks = [chunk];
    internals.audioBytes = chunk.length;
    internals.audioSilenceBytes = 0;
    internals.transcribeAudio = async () => '新视频里说的话';
    await internals.flushAudioChunks();
    await internals.audioTask;
    const heard = host.events.filter((entry) => entry.type === 'concierge.heard');
    expect(heard).toHaveLength(1);
    expect(heard[0].text).toContain('新视频里说的话');
    // 丢弃时缓冲和 preroll 也清空
    internals.audioChunks = [chunk];
    internals.audioBytes = chunk.length;
    const epochBefore = internals.audioContentEpoch;
    internals.dropAudioForContentSwitch();
    expect(internals.audioChunks).toEqual([]);
    expect(internals.audioBytes).toBe(0);
    expect(internals.audioContentEpoch).toBe(epochBefore + 1);
  });

  it('听声附图：缓存画面不到 8 秒但屏幕已经变了，也会重新抓一张；白屏不附', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      desktop: { captureSample: () => Promise<{ width: number; height: number; gray: number[] }>; close?: () => void };
      recentVisionFrame: { bytes: Buffer; at: number; seq: number } | null;
      lastHeardVisionSampleAt: number;
      lastHeardVisionSample: unknown;
      captureScreenFrame: () => Promise<unknown>;
      ensureVisionFrameForHeard: () => Promise<void>;
    };
    let captured = 0;
    internals.captureScreenFrame = async () => {
      captured += 1;
      return { bytes: Buffer.from('new-frame'), width: 960, height: 540 };
    };
    await world.start(host);
    internals.recentVisionFrame = { bytes: Buffer.from('old-frame'), at: Date.now(), seq: 1 };
    internals.lastHeardVisionSample = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 10) };
    // 屏幕变了（旧采样全黑 → 现在正常画面）
    internals.desktop = {
      captureSample: async () => ({ width: 4, height: 4, gray: [10, 200, 30, 180, 220, 40, 90, 150, 60, 170, 20, 230, 80, 120, 200, 50] }),
      close: () => {},
    };
    internals.lastHeardVisionSampleAt = 0;
    await internals.ensureVisionFrameForHeard();
    expect(captured).toBe(1);
    // 白屏：不抓新图，并把旧画面作废
    internals.recentVisionFrame = { bytes: Buffer.from('old-frame'), at: Date.now(), seq: 2 };
    internals.desktop = {
      captureSample: async () => ({ width: 4, height: 4, gray: Array.from({ length: 16 }, () => 250) }),
      close: () => {},
    };
    internals.lastHeardVisionSampleAt = 0;
    await internals.ensureVisionFrameForHeard();
    expect(captured).toBe(1);
    expect(internals.recentVisionFrame).toBeNull();
    await world.stop();
  });

  it('听声上下文：媒体会话没在播放但有新画面时，明确要求别聊上一个视频、别延续上一条', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      mediaSessionPlaying: boolean;
      mediaSessionLostAt: number;
      recentForegroundGame: unknown;
      heardMediaContextLines: (hasFreshVision?: boolean) => string[];
    };
    internals.mediaSessionPlaying = false;
    internals.mediaSessionLostAt = Date.now() - 5_000;
    internals.recentForegroundGame = null;
    const text = internals.heardMediaContextLines(true).join('\n');
    expect(text).toContain('不要提上一个视频');
    expect(text).toContain('不要延续上一条回复');
  });

  it('抖音兜底陪看：白屏帧不递出、旧画面作废；递出时要求只聊当前视频', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      desktop: {
        captureSample: () => Promise<{ width: number; height: number; gray: number[] }>;
        readForegroundState: () => Promise<{ active: boolean; process: string; title: string }>;
        captureScreen: () => Promise<unknown>;
        close: () => void;
      };
      recentVisionFrame: unknown;
      lastMediaFallbackSample: unknown;
      lastMediaFallbackKey: string;
      lastMediaFallbackSampleAt: number;
      lastMediaScreenshotAt: number;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      pollMediaVisionFallback: () => Promise<void>;
    };
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true });
    internals.recentVisionFrame = { bytes: Buffer.from('old'), at: Date.now(), seq: 1 };
    internals.lastMediaFallbackKey = 'douyin\u0000抖音';
    internals.lastMediaFallbackSample = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 10) };
    internals.lastMediaFallbackSampleAt = 0;
    internals.lastMediaScreenshotAt = Date.now() - 61_000;
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    const screenFrame = {
      bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9, 4, 5, 6]),
      width: 960,
      height: 540,
      screenWidth: 1920,
      screenHeight: 1080,
      originX: 0,
      originY: 0,
    };
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'douyin', title: '抖音' }),
      captureSample: async () => ({ width: 4, height: 4, gray: Array.from({ length: 16 }, () => 250) }),
      captureScreen: async () => screenFrame,
      close: () => {},
    };
    await internals.pollMediaVisionFallback();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(0);
    expect(internals.recentVisionFrame).toBeNull();
    // 画面正常（新视频）→ 递出，并要求只聊当前视频
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'douyin', title: '抖音' }),
      captureSample: async () => ({ width: 4, height: 4, gray: [10, 200, 30, 180, 220, 40, 90, 150, 60, 170, 20, 230, 80, 120, 200, 50] }),
      captureScreen: async () => screenFrame,
      close: () => {},
    };
    internals.lastMediaFallbackSampleAt = 0;
    internals.lastMediaScreenshotAt = Date.now() - 61_000;
    await internals.pollMediaVisionFallback();
    const events = host.events.filter((entry) => entry.type === 'concierge.media');
    expect(events).toHaveLength(1);
    expect(events[0].text).toContain('如果画面里已经换成了另一个视频');
    expect(events[0].text).toContain('不要提上一个视频');
    await world.stop();
  });

  it('听声优先：听声事件带当前媒体标题；换歌时清掉上次识曲与歌词参考', async () => {
    const world = makeWorld();
    const internals = world as unknown as {
      readCurrentMediaForCompanion: () => Promise<unknown>;
      recentMediaTitle: string;
      recentMediaKey: string;
      recentMediaVerifiedSong: string;
      recentMediaLyricHint: string;
      previousMediaTitle: string;
      refreshMediaContextForHeard: () => Promise<void>;
    };
    internals.readCurrentMediaForCompanion = async () => ({
      title: '新歌',
      artist: '歌手',
      album: '',
      status: 'Playing',
      positionSeconds: 10,
      durationSeconds: 200,
      appId: 'x',
    });
    internals.recentMediaTitle = '旧歌 — 旧歌手';
    internals.recentMediaKey = 'old-key';
    internals.recentMediaVerifiedSong = '旧歌 — 旧歌手';
    internals.recentMediaLyricHint = '旧歌词';
    await internals.refreshMediaContextForHeard();
    expect(internals.recentMediaTitle).toBe('新歌 — 歌手');
    expect(internals.recentMediaVerifiedSong).toBe('');
    expect(internals.recentMediaLyricHint).toBe('');
    expect(internals.previousMediaTitle).toBe('旧歌 — 旧歌手');
  });

  it('自动搭话最短间隔保存：saveSettings 持久化并夹在 0–600 秒（默认 0）', async () => {
    const world = makeWorld();
    const initial = await invoke(world, 'load');
    expect(initial.settings.companionIntervalSeconds).toBe(0);
    const saved = await invoke(world, 'saveSettings', { companionIntervalSeconds: 60 });
    expect(saved.settings.companionIntervalSeconds).toBe(60);
    const clampedLow = await invoke(world, 'saveSettings', { companionIntervalSeconds: -5 });
    expect(clampedLow.settings.companionIntervalSeconds).toBe(0);
    const clampedHigh = await invoke(world, 'saveSettings', { companionIntervalSeconds: 9_999 });
    expect(clampedHigh.settings.companionIntervalSeconds).toBe(600);
    const reloaded = await invoke(world, 'load');
    expect(reloaded.settings.companionIntervalSeconds).toBe(600);
  });

  it('自动陪聊回复语言：默认中文，可在设置里切换（中文 / English / 跟随内容）并持久化', async () => {
    const world = makeWorld();
    const initial = await invoke(world, 'load');
    expect(initial.settings.replyLanguage).toBe('zh');
    const savedEn = await invoke(world, 'saveSettings', { replyLanguage: 'en' });
    expect(savedEn.settings.replyLanguage).toBe('en');
    const savedAuto = await invoke(world, 'saveSettings', { replyLanguage: 'auto' });
    expect(savedAuto.settings.replyLanguage).toBe('auto');
    const reloaded = await invoke(world, 'load');
    expect(reloaded.settings.replyLanguage).toBe('auto');
    // 非法值不会写坏设置。
    const invalid = await invoke(world, 'saveSettings', { replyLanguage: 'xx' });
    expect(invalid.settings.replyLanguage).toBe('auto');
  });

  it('回复语言规则覆盖听声/陪看/游戏/自动弹幕：中文默认、English 一律英文、跟随内容按英文片段切换', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { replyLanguage: 'zh' | 'en' | 'auto' };
      replyLanguageRule: (source: 'audio' | 'media' | 'game' | 'danmaku', englishOnly?: boolean) => string;
    };
    internals.settings.replyLanguage = 'zh';
    expect(internals.replyLanguageRule('audio', true)).toContain('中文');
    expect(internals.replyLanguageRule('media')).toContain('中文');
    internals.settings.replyLanguage = 'en';
    for (const source of ['audio', 'media', 'game', 'danmaku'] as const) {
      expect(internals.replyLanguageRule(source)).toContain('英文');
    }
    internals.settings.replyLanguage = 'auto';
    expect(internals.replyLanguageRule('audio', true)).toContain('用简短、自然的英文接一句');
    expect(internals.replyLanguageRule('audio', false)).toContain('中文');
    expect(internals.replyLanguageRule('media')).toContain('跟随内容');
  });

  it('媒体类型：能分辨直播、视频和音乐，直播回放不算直播', () => {
    const world = makeWorld();
    const kind = (
      world as unknown as { nowPlayingKind: (now: Record<string, unknown>, recognized?: unknown) => string }
    ).nowPlayingKind.bind(world);
    const base = {
      title: '',
      artist: '',
      album: '',
      appId: '',
      status: 'Playing',
      positionSeconds: 0,
      durationSeconds: 0,
    };
    expect(kind({ ...base, title: '小群群（靓仔）明日之后的抖音直播间 - 抖音直播', appId: 'electron.app.douyin' })).toBe('live');
    expect(kind({ ...base, title: 'xxx的直播间 - 哔哩哔哩直播', appId: 'bilibili' })).toBe('live');
    expect(kind({ ...base, title: '直播回放：昨晚的比赛' })).toBe('video');
    expect(kind({ ...base, title: '抖音-记录美好生活', appId: 'electron.app.douyin' })).toBe('video');
    expect(kind({ ...base, title: '半生雪', artist: '七叔（叶泽浩）' })).toBe('song');
    // 纯音乐 / 没有歌手信息的器乐：标题或音乐播放器应用能认出来，不再当成视频
    expect(kind({ ...base, title: '钢琴曲：夜的第五章', appId: 'Muyu.exe' })).toBe('song');
    expect(kind({ ...base, title: '纯音乐 - 雨的印记' })).toBe('song');
    // 歌名里单独的 Live 不是直播
    expect(kind({ ...base, title: 'Live Forever', artist: 'Oasis', appId: 'Spotify.exe' })).toBe('song');
    // 视频平台即使把投稿人放进歌手字段，也还是视频
    expect(kind({ ...base, title: '某视频标题', artist: '某UP主', appId: 'com.bilibili.bilibiliPC' })).toBe('video');
    expect(kind({ ...base, title: '某主播直播间' }, { title: '给你一瓶魔法药水', artist: '告五人', provider: 'shazam' })).toBe('live');
  });

  it('媒体类型：纯音乐没有歌词也不算视频，直播识曲到歌且找到歌词仍按直播歌曲聊', () => {
    const world = makeWorld();
    const videoLike = (
      world as unknown as { mediaVideoLike: (kind: 'live' | 'video' | 'song', foundLyric: boolean) => boolean }
    ).mediaVideoLike.bind(world);
    expect(videoLike('song', false)).toBe(false);
    expect(videoLike('song', true)).toBe(false);
    expect(videoLike('video', false)).toBe(true);
    expect(videoLike('video', true)).toBe(true);
    expect(videoLike('live', false)).toBe(true);
    expect(videoLike('live', true)).toBe(false);
  });

  it('听声上下文：媒体会话没在播放且前台是游戏时，明确说听到的是游戏声音', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      mediaSessionPlaying: boolean;
      mediaSessionLostAt: number;
      recentForegroundGame: { title: string; process: string; at: number } | null;
      recentMediaAt: number;
      recentMediaTitle: string;
      recentMediaKind: string;
      heardMediaContextLines(): string[];
    };
    internals.mediaSessionPlaying = false;
    internals.mediaSessionLostAt = Date.now() - 5_000;
    internals.recentForegroundGame = { title: '原神', process: 'YuanShen', at: Date.now() };
    let text = internals.heardMediaContextLines().join('\n');
    expect(text).toContain('当前前台是游戏「原神」');
    expect(text).toContain('不是正在播放的歌曲、视频或直播');
    expect(text).not.toContain('当前视频/歌曲无法确认');
    // 游戏状态过期后，回到原来的“无法确认”提示
    internals.recentForegroundGame = { title: '原神', process: 'YuanShen', at: Date.now() - 20_000 };
    text = internals.heardMediaContextLines().join('\n');
    expect(text).toContain('现在媒体会话没有在播放或没报告内容');
    expect(text).not.toContain('当前前台是游戏');
    // 后台还在播放歌曲时，前台游戏不抢走媒体上下文
    internals.mediaSessionPlaying = true;
    internals.mediaSessionLostAt = 0;
    internals.recentMediaAt = Date.now();
    internals.recentMediaTitle = '半生雪 — 七叔（叶泽浩）';
    internals.recentMediaKind = 'song';
    internals.recentForegroundGame = { title: '原神', process: 'YuanShen', at: Date.now() };
    text = internals.heardMediaContextLines().join('\n');
    expect(text).toContain('最近识别到的媒体：半生雪');
    expect(text).not.toContain('当前前台是游戏');
  });

  it('联网搜索：从百度结果页解析标题、摘要和链接', () => {
    const html = [
      '<h3 class="t"><a href="http://www.baidu.com/link?url=abc">给你一瓶<em>魔法药水</em> - 百度百科</a></h3>',
      '<div><p class="_paragraph_x sc-paragraph">《给你一瓶魔法药水》是告五人演唱的歌曲&amp;由潘云安作词。</p></div>',
      '<h3 class="t"><a href="https://example.com/b">第二条结果</a></h3>',
      '<div><p class="content-right_x">第二段摘要内容足够长。</p></div>',
    ].join('');
    const results = parseBaiduResults(html, 5);
    expect(results).toHaveLength(2);
    expect(results[0]?.title).toBe('给你一瓶魔法药水 - 百度百科');
    expect(results[0]?.url).toContain('baidu.com/link');
    expect(results[0]?.snippet).toContain('告五人演唱的歌曲&由潘云安作词');
    expect(results[1]?.snippet).toBe('第二段摘要内容足够长。');
  });

  it('陪听陪看：视频事件会附带当前屏幕截图，不再只靠媒体标题', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    (world as unknown as { readCurrentMediaForCompanion: () => Promise<unknown> }).readCurrentMediaForCompanion =
      async () => ({
        title: '抖音-记录美好生活',
        artist: '',
        album: '',
        status: 'Playing',
        positionSeconds: 12,
        durationSeconds: 180,
        appId: 'test-player',
      });
    (world as unknown as {
      captureScreenFrame: () => Promise<unknown>;
    }).captureScreenFrame = async () => ({
      bytes: Buffer.from('fake-jpeg'),
      width: 1600,
      height: 900,
      screenWidth: 2560,
      screenHeight: 1600,
      originX: 0,
      originY: 0,
    });
    (world as unknown as { recognizeSongFromAudio: () => Promise<unknown> }).recognizeSongFromAudio = async () => null;
    (world as unknown as { ocrScreenFrame: () => Promise<string> }).ocrScreenFrame = async () =>
      '屏幕 OCR 文字（测试）：主播好厉害';
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true });
    await (world as unknown as { pollMediaCompanion: () => Promise<void> }).pollMediaCompanion();
    const event = host.events.find((entry) => entry.type === 'concierge.media');
    expect(event).toBeTruthy();
    expect(event?.text).toContain('已附当前屏幕截图');
    expect(event?.text).toContain('抖音-记录美好生活');
    expect(event?.text).toContain('媒体类型：视频（录播或短视频，不是直播）');
    expect(event?.text).toContain('屏幕 OCR 文字（测试）');
    expect(event?.text).not.toContain('歌词来源');
    expect(event?.blobs).toHaveLength(1);
    expect(event?.blobs?.[0]?.mime).toBe('image/jpeg');
    expect((event?.blobs?.[0] as unknown as { fallbackText?: string })?.fallbackText).toContain('当前屏幕截图');
    await world.stop();
  });

  it('媒体切换：听了新歌/新视频内容不干等；同一媒体不重复开口；视频画面兜底最多约每 1 分钟看一次', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    let current = {
      title: '抖音-记录美好生活',
      artist: '',
      album: '',
      status: 'Playing',
      positionSeconds: 9,
      durationSeconds: 15,
      appId: 'electron.app.douyin',
    };
    const internals = world as unknown as {
      readCurrentMediaForCompanion: () => Promise<typeof current>;
      captureScreenFrame: () => Promise<unknown>;
      ocrScreenFrame: () => Promise<string>;
      recognizeSongFromAudio: () => Promise<null>;
      pollMediaCompanion: () => Promise<void>;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      lastMediaScreenshotAt: number;
      lastMediaCommentAt: number;
    };
    internals.readCurrentMediaForCompanion = async () => current;
    internals.captureScreenFrame = async () => ({
      bytes: Buffer.from('fake-jpeg'),
      width: 960,
      height: 540,
      screenWidth: 1920,
      screenHeight: 1080,
      originX: 0,
      originY: 0,
    });
    internals.ocrScreenFrame = async () => '屏幕 OCR 文字（测试）';
    internals.recognizeSongFromAudio = async () => null;
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true });
    await internals.pollMediaCompanion();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(1);

    // Same title/artist/album/app, but the clip restarted (progress jumped back): new content.
    // 视频/直播要有画面截图才递事件；距上次兜底看屏不到 1 分钟就先不看，由听声陪着。
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    current = { ...current, positionSeconds: 0.3 };
    await internals.pollMediaCompanion();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(1);

    // Playing along the same clip: no extra trigger.
    current = { ...current, positionSeconds: 1.1 };
    await internals.pollMediaCompanion();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(1);

    // Same video 30 s later but the 1-minute fallback screenshot throttle has not elapsed: do NOT claim
    // a turn, and do NOT reset lastMediaCommentAt (otherwise the screenshot due time keeps slipping).
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    internals.lastMediaCommentAt = Date.now() - 31_000;
    internals.lastMediaScreenshotAt = Date.now();
    const commentAtBefore = internals.lastMediaCommentAt;
    current = { ...current, positionSeconds: 10 };
    await internals.pollMediaCompanion();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(1);
    expect(internals.lastMediaCommentAt).toBe(commentAtBefore);

    // Once 1 minute has passed since the last screenshot, the fallback look gives a new screenshot event.
    internals.lastMediaScreenshotAt = Date.now() - 61_000;
    await internals.pollMediaCompanion();
    expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(2);
    await world.stop();
  });

  it('朗读优先级：自动陪聊不会打断正常互动，换视频只清自动陪聊的旧朗读', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      voicePending: Array<{ text: string; auto: boolean }>;
      voiceRunning: Promise<void> | null;
      voiceStartedAt: number;
      voiceCurrentAuto: boolean;
      enqueueVoice: (text: string, voiceName?: string, volume?: number, speed?: number, auto?: boolean) => Promise<void>;
      dropStaleSpeechForSwitch: () => void;
    };
    // 正在读正常互动，自动陪聊的朗读只能排队
    internals.voiceRunning = new Promise<void>(() => {});
    internals.voiceStartedAt = Date.now() - 5_000;
    internals.voiceCurrentAuto = false;
    void internals.enqueueVoice('自动陪聊的话', undefined, undefined, undefined, true);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['自动陪聊的话']);
    void internals.enqueueVoice('正常回复', undefined, undefined, undefined, false);
    expect(internals.voicePending.some((item) => item.text === '正常回复')).toBe(true);
    // 换视频只丢自动陪聊的旧朗读，正常互动的不动
    internals.voicePending = [
      { text: 'a', auto: true } as never,
      { text: 'n', auto: false } as never,
    ];
    internals.voiceCurrentAuto = false;
    internals.dropStaleSpeechForSwitch();
    expect(internals.voicePending.map((item) => item.text)).toEqual(['n']);
    // 队列满 4 条且全是正常互动时，新来的自动陪聊条被丢掉，正常互动全部保留
    internals.voicePending = [];
    for (let i = 0; i < 4; i += 1) internals.voicePending.push({ text: `n${i}`, auto: false } as never);
    void internals.enqueueVoice('auto', undefined, undefined, undefined, true);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['n0', 'n1', 'n2', 'n3']);
  });

  it('气泡朗读：清理舞台说明，并由「朗读」开关控制', async () => {
    expect(cleanSpeechText('【微笑】你好呀！<look>今天也要开心。')).toBe('你好呀！ 今天也要开心。');
    const world = makeWorld();
    const host = new FakeHost();
    const spoken: Array<{ text: string; voice: string }> = [];
    (world as unknown as { enqueueVoice: (text: string, voiceName?: string) => Promise<void> }).enqueueVoice =
      async (text: string, voiceName?: string) => {
        spoken.push({ text, voice: voiceName ?? '' });
      };
    await world.start(host);
    await invoke(world, 'saveSettings', { voiceEnabled: true });
    const tap = world.outputTap();
    const event = {
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({ script: '【微笑】你好呀！<look>今天也要开心。' }),
      },
    } as never;
    tap?.onEvent(event);
    expect(spoken).toEqual([{ text: '你好呀！ 今天也要开心。', voice: 'zh-CN-XiaoxiaoNeural' }]);
    await invoke(world, 'saveSettings', { voiceEnabled: false });
    tap?.onEvent(event);
    expect(spoken).toHaveLength(1);
    const after = await invoke(world, 'load');
    expect(after.settings.voiceEnabled).toBe(false);
    expect(after.settings.voiceName).toBe('zh-CN-XiaoxiaoNeural');
    expect(after.settings.voiceVolume).toBe(100);
    await invoke(world, 'saveSettings', { voiceVolume: 35 });
    expect((await invoke(world, 'load')).settings.voiceVolume).toBe(35);
    await invoke(world, 'saveSettings', { voiceVolume: 250 });
    expect((await invoke(world, 'load')).settings.voiceVolume).toBe(100);
    await invoke(world, 'saveSettings', { voiceVolume: -10 });
    expect((await invoke(world, 'load')).settings.voiceVolume).toBe(0);
    expect(after.settings.voiceSpeed).toBe(1.5);
    await invoke(world, 'saveSettings', { voiceSpeed: 1.25 });
    expect((await invoke(world, 'load')).settings.voiceSpeed).toBe(1.25);
    await invoke(world, 'saveSettings', { voiceSpeed: 10 });
    expect((await invoke(world, 'load')).settings.voiceSpeed).toBe(2);
    await invoke(world, 'saveSettings', { voiceSpeed: 0.1 });
    expect((await invoke(world, 'load')).settings.voiceSpeed).toBe(0.5);
    await world.stop();
  });

  it('听声上下文：带出最近媒体和刚切换的提示，避免还按上一首/上一个视频接话', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      recentMediaTitle: string;
      recentMediaKind: string;
      recentMediaAt: number;
      previousMediaTitle: string;
      mediaSwitchedAt: number;
      mediaSessionPlaying: boolean;
      mediaSessionStale: boolean;
      mediaSessionLostAt: number;
      recentMediaVerifiedSong: string;
      recentMediaLyricHint: string;
      lastRecognizeAt: number;
      heardMediaContextLines: () => string[];
    };
    internals.recentMediaTitle = '抖音-记录美好生活';
    internals.recentMediaKind = 'video';
    internals.recentMediaAt = Date.now();
    internals.previousMediaTitle = '半生雪 — 七叔（叶泽浩）';
    internals.mediaSwitchedAt = Date.now();
    internals.mediaSessionPlaying = false;
    const text = internals.heardMediaContextLines().join('\n');
    expect(text).toContain('抖音-记录美好生活');
    expect(text).toContain('（视频）');
    expect(text).toContain('媒体会话没在播放或没报告标题');
    expect(text).toContain('刚换过内容');
    expect(text).toContain('半生雪 — 七叔（叶泽浩）');
    expect(text).toContain('如果上面的识曲/媒体名字和现在是同一个，就说明是同一首、不要说成新歌');

    // Douyin feed session freezes its title/timeline while the user keeps swiping videos:
    // do not present the old title as the current media.
    internals.mediaSessionStale = true;
    const stale = internals.heardMediaContextLines().join('\n');
    expect(stale).toContain('系统媒体会话信息已经停住没更新');
    expect(stale).toContain('旧的媒体记录（可能已经不对应当前内容）');
    expect(stale).toContain('只按这一条听到的回应');

    // A Shazam-verified song with lyrics wins over the frozen-session warning: the same
    // song's lyric fragments must not be treated as a new song.
    internals.recentMediaVerifiedSong = '刚好遇见你 — 李玉刚';
    internals.recentMediaLyricHint = '歌词来源：刚好遇见你 — 李玉刚\n当前歌词：因为不想分离';
    internals.lastRecognizeAt = Date.now();
    const verified = internals.heardMediaContextLines().join('\n');
    expect(verified).toContain('已经用听歌识曲和歌词核对到的当前歌曲：刚好遇见你 — 李玉刚');
    expect(verified).toContain('歌词参考：歌词来源：刚好遇见你 — 李玉刚');
    expect(verified).toContain('不要把它当成新歌');
    expect(verified).not.toContain('系统媒体会话信息已经停住没更新');

    // Older than the recognition refresh window: the old song's lyrics are not trusted
    // while the app could already be playing a different song.
    internals.lastRecognizeAt = Date.now() - 100_000;
    const outdated = internals.heardMediaContextLines().join('\n');
    expect(outdated).toContain('但已经超过半分钟没重新核对，可能已经换了歌');
    expect(outdated).toContain('先别拿这首歌的歌词硬套');
    expect(outdated).not.toContain('歌词参考：');

    // Media session disappeared for a while (common with Douyin): do not keep presenting
    // the old song/video as the current context.
    internals.recentMediaVerifiedSong = '';
    internals.mediaSessionPlaying = false;
    internals.mediaSessionLostAt = Date.now() - 10_000;
    const lost = internals.heardMediaContextLines().join('\n');
    expect(lost).toContain('现在媒体会话没有在播放或没报告内容');
    expect(lost).toContain('不要延续上一条回复');
    expect(lost).not.toContain('旧的媒体记录');
  });

  it('听声转写设置：可单独填接口、模型和密钥；密钥留空时沿用索引设置密钥', async () => {
    const secrets: Record<string, string> = { CONCIERGE_EMBEDDING_KEY: 'embedding-key' };
    const ctx = fakeWorldContext(CONCIERGE, { scratchDir }) as unknown as {
      secret: (name: string) => string;
      storeSecret: (name: string, value: string) => void;
    };
    ctx.secret = (name) => secrets[name] ?? '';
    ctx.storeSecret = (name, value) => {
      secrets[name] = value;
    };
    const world = CONCIERGE.create(ctx as never) as ConciergeWorld;
    await world.start(new FakeHost());
    try {
      const before = (world as unknown as {
        audioTranscribeConfig: () => { url: string; model: string; key: string } | null;
      }).audioTranscribeConfig();
      expect(before).toEqual({
        url: 'https://api.siliconflow.cn/v1/audio/transcriptions',
        model: 'Qwen/Qwen3-ASR-1.7B',
        key: 'embedding-key',
      });

      let state: any = await invoke(world, 'saveSettings', {
        asrUrl: 'https://api.example.com/v1/audio/transcriptions',
        asrModel: 'FunAudioLLM/SenseVoiceSmall',
        asrKey: 'own-asr-key',
      });
      expect(state.settings.asrUrl).toBe('https://api.example.com/v1/audio/transcriptions');
      expect(state.settings.asrModel).toBe('FunAudioLLM/SenseVoiceSmall');
      expect(state.settings.asrHasOwnKey).toBe(true);
      const after = (world as unknown as {
        audioTranscribeConfig: () => { url: string; model: string; key: string } | null;
      }).audioTranscribeConfig();
      expect(after).toEqual({
        url: 'https://api.example.com/v1/audio/transcriptions',
        model: 'FunAudioLLM/SenseVoiceSmall',
        key: 'own-asr-key',
      });
      // Saving unrelated settings keeps the ASR settings intact.
      state = await invoke(world, 'saveSettings', { mediaCompanion: true });
      expect(state.settings.asrModel).toBe('FunAudioLLM/SenseVoiceSmall');
      expect(secrets.CONCIERGE_ASR_KEY).toBe('own-asr-key');
    } finally {
      await world.stop();
    }
  });

  it('屏幕 OCR 文字：去掉中文之间的多余空格，并按位置标出偏右/偏左/上中部', () => {
    expect(cleanOcrText('搜 索 你 感 兴 趣 的 内 容')).toBe('搜索你感兴趣的内容');
    expect(cleanOcrText('deepseek 的 模 型 很 好 用')).toBe('deepseek 的模型很好用');
    const formatted = formatOcrForPrompt({
      text: '主 播 好 厉 害\n这 是 弹 幕',
      lines: [
        { text: '主播好厉害', x: 800, y: 300, width: 120, height: 30 },
        { text: '这是弹幕', x: 450, y: 120, width: 120, height: 30 },
      ],
    });
    expect(formatted).toContain('主播好厉害（偏右中部）');
    expect(formatted).toContain('这是弹幕（居中上部）');

    // 自动挑弹幕候选：右侧聊天/上方飘屏保留，底部字幕/常见界面词/过长句子过滤掉。
    expect(likelyDanmakuLine({ text: '主播好厉害', x: 800, y: 400, width: 150, height: 25 })).toBe(true);
    expect(likelyDanmakuLine({ text: '这歌声好轻啊，就像是要飘起来一样', x: 100, y: 150, width: 300, height: 25 })).toBe(true);
    expect(likelyDanmakuLine({ text: '精选', x: 100, y: 150, width: 60, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: '倍速', x: 800, y: 400, width: 40, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: '@星晚曦。 1 周前', x: 400, y: 300, width: 120, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: 'E-EI- 机一', x: 400, y: 300, width: 120, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: '哈哈哈哈', x: 100, y: 150, width: 80, height: 25 })).toBe(true);
    expect(likelyDanmakuLine({ text: 'what a good song', x: 800, y: 400, width: 150, height: 25 })).toBe(true);
    // 直播只取右侧聊天栏；上/中部的飘屏位置在直播里多是游戏公告/活动浮层。
    expect(likelyDanmakuLine({ text: '这歌声好轻啊，就像是要飘起来一样', x: 100, y: 150, width: 300, height: 25 })).toBe(true);
    expect(
      likelyDanmakuLine({ text: '这歌声好轻啊，就像是要飘起来一样', x: 100, y: 150, width: 300, height: 25 }, { live: true }),
    ).toBe(false);
    expect(
      likelyDanmakuLine({ text: '南筏：今天打本吗？', x: 732, y: 456, width: 103, height: 20 }, { live: true }),
    ).toBe(true);
    expect(
      likelyDanmakuLine({ text: '切勿私下交易，以防人身财产损失。谨防网络', x: 732, y: 300, width: 300, height: 20 }),
    ).toBe(false);
    expect(likelyDanmakuLine({ text: '有人送出了 1 个粉丝团灯牌', x: 732, y: 300, width: 200, height: 20 })).toBe(false);
    // B站视频页的界面字/误读也要挡掉：发消息、发个弹幕、进入直播间、bilibili 标、播放量。
    expect(likelyDanmakuLine({ text: '0 发消息', x: 663, y: 180, width: 83, height: 18 })).toBe(false);
    expect(likelyDanmakuLine({ text: '发个"坝、 @', x: 691, y: 788, width: 42, height: 18 })).toBe(false);
    expect(likelyDanmakuLine({ text: '灬 凱 灬 进入 0 播间', x: 600, y: 400, width: 120, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: 'LiIiLiIi', x: 219, y: 144, width: 83, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: '8 亿播放', x: 636, y: 567, width: 68, height: 18 })).toBe(false);
    expect(likelyDanmakuLine({ text: '底部的视频字幕', x: 300, y: 900, width: 300, height: 30 })).toBe(false);
    expect(likelyDanmakuLine({ text: '很长很长的一段视频标题或描述文字'.repeat(3), x: 100, y: 150, width: 500, height: 25 })).toBe(false);
    expect(likelyDanmakuLine({ text: '@星晚曦 1 "', x: 400, y: 300, width: 60, height: 20 })).toBe(false);
    expect(likelyDanmakuLine({ text: '听抖音', x: 800, y: 400, width: 50, height: 20 })).toBe(false);
    expect(
      likelyDanmakuLine({ text: '第 20 集： 深夜“治愈” 是治愈还是致郁 # 音于', x: 100, y: 150, width: 300, height: 25 }),
    ).toBe(false);
    expect(likelyDanmakuLine({ text: '戴上耳机一星晚曦一', x: 100, y: 150, width: 120, height: 25 })).toBe(true);
    // 作者水印 @星晚曦：同一帧里带这个名字的标题行也不是弹幕。
    const frameLines = [
      { text: '@星晚曦 1 "', x: 400, y: 300, width: 60, height: 20 },
      { text: '一戴上耳机一星晚曦一', x: 400, y: 300, width: 120, height: 20 },
      { text: '主播好厉害', x: 800, y: 400, width: 150, height: 25 },
    ];
    expect(danmakuAuthorNames(frameLines)).toEqual(['星晚曦']);
    expect(danmakuAuthorNames([{ text: '_@星晚 · 1 周', x: 400, y: 300, width: 80, height: 20 }])).toEqual(['星晚']);
  });

  it('视频飘屏弹幕运动判定：不动的字幕/界面字被丢掉，位置移动的（含 OCR 差一两个字的）才算弹幕', () => {
    const first = filterMovingScreenDanmaku(
      new Map(),
      [
        { text: '静态字幕停五分钟以上反转', x: 300, y: 480 },
        { text: '飘过的弹幕一号真在动', x: 100, y: 200 },
      ],
      1_000,
    );
    expect(first.moved).toHaveLength(0);
    const second = filterMovingScreenDanmaku(
      first.current,
      [
        { text: '静态字幕停五分钟以上反转', x: 302, y: 481 },
        { text: '飘过的弹幕一号真在动', x: 260, y: 200 },
        { text: '新出现的字幕六个模型', x: 480, y: 560 },
      ],
      3_000,
    );
    expect(second.moved.map((line) => line.text)).toEqual(['飘过的弹幕一号真在动']);
    const third = filterMovingScreenDanmaku(
      second.current,
      [
        { text: '静态字幕停五分钟以上反转', x: 300, y: 480 },
        { text: '新出现的字幕六个模型', x: 481, y: 561 },
      ],
      5_000,
    );
    expect(third.moved).toHaveLength(0);
    // OCR 差一个字但位置明显移动：仍按同一行弹幕确认。
    const prev = new Map([['飘过的弹幕一号真在动', { x: 100, y: 200, at: 6_000 }]]);
    const fuzzy = filterMovingScreenDanmaku(prev, [{ text: '飘过的弹幕一号真在劫', x: 280, y: 200 }], 8_000);
    expect(fuzzy.moved).toHaveLength(1);
    // 上一帧太久（超过 8 秒）不拿来比较，避免暂停后恢复把静止字幕误判为移动。
    const stale = filterMovingScreenDanmaku(prev, [{ text: '飘过的弹幕一号真在动', x: 800, y: 200 }], 30_000);
    expect(stale.moved).toHaveLength(0);
  });

  it('自动弹幕过滤：Coo 自己刚说的话被 OCR 读回来时不会当成弹幕再递给自己', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      recordSelfSpeechFromTap: (event: unknown) => void;
      isSelfSpeechFragment: (key: string) => boolean;
    };
    internals.recordSelfSpeechFromTap({
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({
          script: '【happy】「前方高能」刷得满屏都是，大家都憋着等那句高潮呢——我也坐直了喵。',
        }),
      },
    });
    expect(internals.isSelfSpeechFragment('前方高能刷得满屏都是大家都憨')).toBe(true);
    expect(internals.isSelfSpeechFragment('着等那句高潮呢一一我也坐直了喵')).toBe(true);
    // OCR 认错个别字 + 把「」读成 一一：仍能按二元字组重合度认出是 Coo 自己刚说的话。
    internals.recordSelfSpeechFromTap({
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({
          script: '【neutral】「我是因为什么」——这问得挺突然，像有人在那儿自言自语琢磨半天了喵。',
        }),
      },
    });
    internals.recordSelfSpeechFromTap({
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        name: 'pet_say',
        arguments: JSON.stringify({
          script: '【smug】「那衣服质量太高了」——这是在夸衣服还是在夸人呀，我怎么听着都像在夸人喵。',
        }),
      },
    });
    expect(internals.isSelfSpeechFragment('哦是因为什么一一这问得誕突然')).toBe(true);
    expect(internals.isSelfSpeechFragment('那衣服质0太高了这')).toBe(true);
    const keys = ['主播好厉害', '这歌真好听', 'what a good song'].map((text) =>
      text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase(),
    );
    for (const key of keys) expect(internals.isSelfSpeechFragment(key)).toBe(false);
  });

  it('全英文听声复核：中文被误判成英文时改用复核出的中文，真英文仍保留英文', () => {
    expect(preferVerifiedTranscript("I'm not afraid to die.", '我松开时间的绳索。')).toBe('我松开时间的绳索。');
    expect(preferVerifiedTranscript('I am not afraid to die.', 'I am not afraid to die.')).toBe(
      'I am not afraid to die.',
    );
  });

  it('自动弹幕时效：待发弹幕按设定的自动搭话最短间隔调度，超过约 8 秒的旧候选不补回', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { companionIntervalSeconds: number };
      pendingDanmaku: Array<{ text: string; zone: string; lastSeen: number }>;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      danmakuNextDelayMs: () => number;
    };
    internals.settings.companionIntervalSeconds = 45;
    internals.lastRemarkAt.danmaku = Date.now() - 2_000;
    internals.pendingDanmaku = [{ text: '主播好厉害', zone: '上部', lastSeen: Date.now() }];
    const wait = internals.danmakuNextDelayMs();
    expect(wait).toBeGreaterThanOrEqual(42_000);
    expect(wait).toBeLessThanOrEqual(43_600);
    internals.pendingDanmaku = [{ text: '旧弹幕', zone: '上部', lastSeen: Date.now() - 9_000 }];
    expect(internals.danmakuNextDelayMs()).toBe(5_000);
  });

  it('直播评论解析：合并昵称行与正文、续写行，过滤界面/公告，分类聊天/礼物/关注/进场', () => {
    const lines = [
      { text: '0j0 Ethan （ 伊 森 ） ： 我 是 李 峰', x: 84, y: 15, width: 801, height: 30 },
      { text: '（ - 芥 末 绿 ： 你 别 弄 啊 ， 你 把 它 合 J', x: 84, y: 82, width: 916, height: 28 },
      { text: '分 解 啊', x: 84, y: 125, width: 169, height: 26 },
      { text: '- 》 h ： 送 出 了 点 亮 粉 丝 团 ×', x: 104, y: 272, width: 895, height: 29 },
      { text: '全部评论', x: 80, y: 320, width: 120, height: 24 },
      { text: '说点什么', x: 80, y: 980, width: 120, height: 24 },
      { text: '观众A：关注了主播', x: 84, y: 360, width: 400, height: 26 },
      { text: '小鹿 来了', x: 84, y: 420, width: 200, height: 26 },
      { text: '欢迎来到直播间，抖音严禁未成年人直播或打赏，谨防网络诈骗', x: 80, y: 500, width: 700, height: 24 },
      { text: '观众B：这句在提示之后', x: 84, y: 560, width: 400, height: 26 },
      { text: '在安知酱：就是要买得有点久1 条新消息', x: 84, y: 620, width: 500, height: 26 },
    ];
    const comments = parseLiveComments(lines);
    const texts = comments.map((c) => `${c.sender}|${c.text}|${c.kind}`);
    expect(texts[0]).toBe('0j0 Ethan (伊森)|我是李峰|chat');
    expect(texts[1]).toBe('芥末绿|你别弄啊,你把它合 J分解啊|chat');
    expect(texts.some((t) => t.includes('全部评论'))).toBe(false);
    expect(texts.some((t) => t.includes('说点什么'))).toBe(false);
    expect(texts.some((t) => t.includes('欢迎来到直播间'))).toBe(false);
    expect(texts.some((t) => t.includes('提示之后'))).toBe(true);
    expect(comments.find((c) => c.sender === '在安知酱')?.text).toBe('就是要买得有点久');
    expect(comments.find((c) => c.sender === 'h')?.kind).toBe('gift');
    expect(comments.find((c) => c.sender === '观众A')?.kind).toBe('follow');
    expect(classifyLiveComment('小鹿 来了')).toBe('enter');
    expect(feedableLiveComments(comments).some((c) => c.kind === 'enter')).toBe(false);
    expect(formatLiveCommentLine({ sender: '南筏', text: '今天打本吗？', raw: '', kind: 'chat' })).toBe(
      '- 南筏：今天打本吗？（聊天）',
    );
  });

  it('直播评论跟踪：首帧只做基线，新评论连续两帧出现才确认，已确认的不重复投递', () => {
    const base = [
      { text: '南筏：今天打本吗？', x: 84, y: 80, width: 500, height: 28 },
      { text: '点心：我看到了', x: 84, y: 130, width: 500, height: 28 },
    ];
    const withNew = [...base, { text: '仲夏：去不去会员服？', x: 84, y: 180, width: 500, height: 28 }];
    const tracker = new LiveCommentTracker();
    const first = tracker.ingest(base, 1_000);
    expect(first.baseline).toBe(true);
    expect(first.fresh).toEqual([]);
    expect(tracker.ingest(base, 2_000).fresh).toEqual([]);
    expect(tracker.ingest(withNew, 3_000).fresh).toEqual([]);
    const confirmed = tracker.ingest(withNew, 4_000);
    expect(confirmed.fresh).toHaveLength(1);
    expect(confirmed.fresh[0]?.sender).toBe('仲夏');
    expect(confirmed.fresh[0]?.text).toBe('去不去会员服?');
    expect(tracker.ingest(withNew, 5_000).fresh).toEqual([]);
    // 昵称前缀 OCR 抖动（0 、仲夏 → 0j0 仲夏）也不应把同一句正文再投一次。
    const noisySender = [...base, { ...withNew[2]!, text: '0j0 仲夏：去不去会员服？' }];
    expect(tracker.ingest(noisySender, 5_500).fresh).toEqual([]);
    // 轻微 OCR 抖动（标点/单字）不应被当成一条新评论。
    expect(tracker.ingest([...base, { ...withNew[2]!, text: '仲夏：去不去会员服?' }], 6_000).fresh).toEqual([]);
  });

  it('直播窗口绑定：设置里保存的窗口身份与评论区按比例收拢在 0–1 内', () => {
    const normalized = normalizeLiveWindowBinding({
      hwnd: '1049750',
      pid: 7808,
      processName: 'douyin',
      title: '抖音',
      startTime: '639338868004745461',
      crop: { x: 0.99, y: -1, width: 0.5, height: 2 },
    });
    expect(normalized).toBeTruthy();
    expect(normalized?.crop.x).toBe(0.95);
    expect(normalized?.crop.y).toBe(0);
    expect(normalized?.crop.width).toBeCloseTo(0.05);
    expect(normalized?.crop.height).toBe(1);
    expect(normalizeLiveWindowBinding({ hwnd: '', pid: 1 })).toBeNull();
  });

  it('直播回复权重：礼物先于关注先于聊天，权重 0 只看不投喂，取值收拢到 0–10', () => {
    const weights = normalizeLiveWeights({ chat: 1, gift: 12, follow: -3, enter: 0.34 });
    expect(weights).toEqual({ chat: 1, gift: 10, follow: 0, enter: 0.3 });
    expect(weightOfLiveComment(LIVE_WEIGHT_DEFAULTS, 'gift')).toBe(3);
    const rows = [
      { kind: 'enter' as const, at: 1 },
      { kind: 'chat' as const, at: 2 },
      { kind: 'gift' as const, at: 3 },
      { kind: 'follow' as const, at: 4 },
    ];
    expect(byLiveWeight(LIVE_WEIGHT_DEFAULTS, rows).map((row) => row.kind)).toEqual(['gift', 'follow', 'chat']);
  });

  it('直播复盘/结束页识别：带「直播已结束」和复盘栏目名才算，普通聊天不算', () => {
    expect(detectLiveEndedPage([{ text: '直播已结束' }, { text: '直播复盘' }])).toBe(true);
    expect(detectLiveEndedPage([{ text: '直播已结束' }, { text: '数据汇总' }])).toBe(true);
    expect(detectLiveEndedPage([{ text: '直播已结束' }])).toBe(false);
    expect(detectLiveEndedPage([{ text: '〕 田凵口不' }, { text: '播复盘' }, { text: '艍汇总' }])).toBe(true);
    expect(detectLiveEndedPage([{ text: '南筏：今天打本吗？' }, { text: '直播复盘是什么意思' }])).toBe(false);
  });

  it('弹幕记忆：同人同句 10 分钟内去重、可改文字/备注/删除/清空，最近 10 条摘要', () => {
    const dir = mkdtempSync(join(tmpdir(), 'concierge-live-mem-'));
    try {
      const memory = new LiveCommentMemory({ dir });
      const first = memory.add({ sender: '南筏', text: '今天打本吗？', kind: 'chat', at: 1_000 });
      expect(first).toBeTruthy();
      memory.add({ sender: '南筏', text: '今天打本吗？', kind: 'chat', at: 2_000 });
      expect(memory.size).toBe(1);
      memory.add({ sender: '南筏', text: '今天打本吗？', kind: 'chat', at: 11 * 60 * 1000 });
      expect(memory.size).toBe(2);
      memory.update(first!.id, { text: '今天打本吗', note: '常客' });
      memory.attachReply({ id: first!.id }, '打呀');
      const digest = memory.digest(10);
      expect(digest).toContain('南筏（弹幕）：今天打本吗（备注：常客） → 你回过：打呀');
      expect(memory.remove(first!.id).removed).toBe(1);
      expect(memory.size).toBe(1);
      const reloaded = new LiveCommentMemory({ dir });
      expect(reloaded.size).toBe(1);
      expect(reloaded.clear().removed).toBe(1);
      expect(new LiveCommentMemory({ dir }).size).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('傻瓜式自动挑直播窗口：优先开播软件，其次抖音，再 B站/直播浏览器；忽略其它窗口和最小化', () => {
    const win = (processName: string, title: string, minimized = false) => ({ processName, title, minimized });
    expect(pickLiveWindowCandidate([win('explorer', 'Program Manager'), win('Coopanion', 'Cortico 桌宠')])).toBeNull();
    expect(
      pickLiveWindowCandidate([
        win('chrome', '抖音直播 - 浏览'),
        win('douyin', '抖音'),
        win('直播伴侣', '抖音直播伴侣'),
      ])?.processName,
    ).toBe('直播伴侣');
    expect(
      pickLiveWindowCandidate([win('msedge', 'B站直播 - 哔哩哔哩'), win('douyin', '抖音')])?.processName,
    ).toBe('douyin');
    expect(pickLiveWindowCandidate([win('douyin', '抖音', true)])).toBeNull();
    expect(pickLiveWindowCandidate([win('notepad', '无标题 - 记事本')])).toBeNull();
    // B站桌面端：主窗口（哔哩哔哩…bilibili）不是直播窗口；「桌面端直播间」才是。
    expect(
      pickLiveWindowCandidate([
        win('哔哩哔哩', '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili'),
        win('哔哩哔哩', '桌面端直播间'),
      ])?.title,
    ).toBe('桌面端直播间');
    expect(pickLiveWindowCandidate([win('哔哩哔哩', '哔哩哔哩 (゜-゜)つロ 干杯~-bilibili')])).toBeNull();
    expect(defaultLiveCropForWindow('哔哩哔哩', '桌面端直播间')).toEqual({ x: 0.7, y: 0.19, width: 0.3, height: 0.72 });
    expect(defaultLiveCropForWindow('douyin', '抖音')).toEqual({ x: 0.78, y: 0.3, width: 0.17, height: 0.63 });
  });

  it('统一策略：游戏不再抢占听声，没有「游戏优先」开关；自动搭话只按统一间隔节流', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { gameCompanion: boolean };
      companionTurnGamePreferred?: () => boolean;
    };
    internals.settings.gameCompanion = true;
    expect(internals.companionTurnGamePreferred).toBeUndefined();
    const source = readFileSync(new URL('../src/world.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('companionTurnGamePreferred');
    expect(source).toContain('MEDIA_SCREENSHOT_INTERVAL_MS = 60_000');
    expect(source).toContain('GAME_SCREENSHOT_INTERVAL_MS = 60_000');
    expect(source).toContain('GAME_ACTIVE_POLL_INTERVAL_MS = 800');
    expect(source).toContain('VISION_MIN_PUSH_GAP_MS = 10_000');
    expect(source).toContain('VISION_SAMPLE_INTERVAL_MS = 800');
    expect(source).toContain('DEFAULT_COMPANION_INTERVAL_SECONDS = 0');
  });

  it('实时画面分析：低分辨率灰度采样能判断画面有没有明显变化', () => {
    const sample = (width: number, height: number, value: number | number[]) => ({
      width,
      height,
      gray: Array.isArray(value) ? value : Array(width * height).fill(value),
    });
    const base = sample(4, 3, 80);
    expect(compareScreenSamples(null, base).changed).toBe(true);
    expect(compareScreenSamples(base, sample(4, 3, 80)).changed).toBe(false);
    // 整体只差 3 个灰度级：不算变化
    expect(compareScreenSamples(base, sample(4, 3, 83)).changed).toBe(false);
    // 整体差 10 个灰度级：算变化
    expect(compareScreenSamples(base, sample(4, 3, 90)).changed).toBe(true);
    // 只有约 8% 的采样格大幅变化：也能触发（弹窗/新敌人/对话切换）
    const oneCell = Array(12).fill(80);
    oneCell[0] = 160;
    const oneCellResult = compareScreenSamples(base, sample(4, 3, oneCell));
    expect(oneCellResult.changed).toBe(true);
    expect(oneCellResult.changedRatio).toBeGreaterThanOrEqual(0.08);
    // 尺寸变化或空采样
    expect(compareScreenSamples(base, sample(3, 4, 80)).changed).toBe(true);
    expect(compareScreenSamples(base, sample(4, 3, [])).changed).toBe(false);
  });

  it('实时画面分析陪玩：画面变化才抓图递事件，画面不变不重复看，静帧约每分钟兜底', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.modelFacts as unknown as { accepts: (mime: string) => boolean }).accepts = (mime) =>
      mime === 'image/jpeg';
    const internals = world as unknown as {
      host: FakeHost;
      settings: {
        gameCompanion: boolean;
        companionScreen: boolean;
        audioListening: boolean;
        companionIntervalSeconds: number;
      };
      desktop: {
        readForegroundState(): Promise<{
          active: boolean;
          process: string;
          title: string;
          fullscreen: boolean;
          state: number;
          width: number;
          height: number;
        }>;
        captureSample(width?: number): Promise<{ width: number; height: number; gray: number[] }>;
        captureScreen(maxWidth?: number): Promise<{
          bytes: Buffer;
          width: number;
          height: number;
          screenWidth: number;
          screenHeight: number;
          originX: number;
          originY: number;
        }>;
      };
      lastGameScreenshotAt: number;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      pollGameCompanion(): Promise<void>;
      clearGameTimer(): void;
    };
    internals.host = host;
    internals.settings.gameCompanion = true;
    internals.settings.companionScreen = true;
    internals.settings.audioListening = false;
    internals.settings.companionIntervalSeconds = 0;
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    let gray = Array(32 * 18).fill(80);
    let captures = 0;
    internals.desktop = {
      readForegroundState: async () => ({
        active: true,
        process: 'YuanShen',
        title: '原神',
        fullscreen: true,
        state: 2,
        width: 1600,
        height: 900,
      }),
      captureSample: async () => ({ width: 32, height: 18, gray: gray.slice() }),
      captureScreen: async () => {
        captures += 1;
        return {
          bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
          width: 960,
          height: 540,
          screenWidth: 1600,
          screenHeight: 900,
          originX: 0,
          originY: 0,
        };
      },
    };
    const games = () => host.events.filter((event) => event.type === 'concierge.game');
    try {
      // 首次看到游戏：抓一张图递事件
      await internals.pollGameCompanion();
      internals.clearGameTimer();
      expect(games()).toHaveLength(1);
      expect(games()[0]?.meta).toMatchObject({ trigger: 'change', screenshot: true, title: '原神' });
      expect(games()[0]?.text).toContain('实时画面分析');
      expect(captures).toBe(1);
      // 画面完全没变，也没到兜底时间：不抓图、不再递事件
      internals.lastGameScreenshotAt = Date.now() - 20_000;
      await internals.pollGameCompanion();
      internals.clearGameTimer();
      expect(games()).toHaveLength(1);
      expect(captures).toBe(1);
      // 画面明显变化：立即抓一张新图递给 Coo
      gray = Array(32 * 18).fill(160);
      internals.lastGameScreenshotAt = Date.now() - 20_000;
      await internals.pollGameCompanion();
      internals.clearGameTimer();
      expect(games()).toHaveLength(2);
      expect(games()[1]?.meta).toMatchObject({ trigger: 'change' });
      expect(captures).toBe(2);
      // 画面还是没变，但已到约 1 分钟：兜底看一眼
      internals.lastGameScreenshotAt = Date.now() - 61_000;
      await internals.pollGameCompanion();
      internals.clearGameTimer();
      expect(games()).toHaveLength(3);
      expect(games()[2]?.meta).toMatchObject({ trigger: 'fallback' });
      expect(captures).toBe(3);
    } finally {
      internals.clearGameTimer();
    }
  });

  it('实时画面分析：视频画面变化也抓拍递事件，弹幕事件共享最近的实时画面', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.modelFacts as unknown as { accepts: (mime: string) => boolean }).accepts = (mime) =>
      mime === 'image/jpeg';
    const internals = world as unknown as {
      host: FakeHost;
      settings: {
        mediaEnabled: boolean;
        mediaCompanion: boolean;
        companionScreen: boolean;
        audioListening: boolean;
        companionIntervalSeconds: number;
      };
      desktop: {
        captureSample(width?: number): Promise<{ width: number; height: number; gray: number[] }>;
        captureScreen(maxWidth?: number): Promise<{
          bytes: Buffer;
          width: number;
          height: number;
          screenWidth: number;
          screenHeight: number;
          originX: number;
          originY: number;
        }>;
      };
      readCurrentMediaForCompanion(): Promise<Record<string, unknown>>;
      recognizeSongFromAudio(): Promise<null>;
      lastRecognizeKey: string;
      lastRecognizeAt: number;
      lastRecognizedSong: unknown;
      lastMediaVisionSampleAt: number;
      lastMediaScreenshotAt: number;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      ocrScreenFrame(frame: unknown, maxLines: number): Promise<string>;
      pollMediaCompanion(): Promise<void>;
      clearMediaTimer(): void;
      pendingDanmaku: Array<Record<string, unknown>>;
      recentVisionFrame: { bytes: Buffer; at: number; seq: number } | null;
      deliverPendingDanmaku(source: 'screen' | 'window'): Promise<void>;
    };
    internals.host = host;
    internals.settings.mediaEnabled = true;
    internals.settings.mediaCompanion = true;
    internals.settings.companionScreen = true;
    internals.settings.audioListening = false;
    internals.settings.companionIntervalSeconds = 0;
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    const nowPlaying = {
      title: '测试视频',
      artist: '',
      album: '',
      appId: 'com.bilibili.bilibiliPC',
      status: 'Playing',
      positionSeconds: 1,
      durationSeconds: 120,
    };
    internals.lastRecognizeKey = `${nowPlaying.title}\u0000${nowPlaying.artist}\u0000${nowPlaying.album}\u0000${nowPlaying.appId}`;
    internals.lastRecognizeAt = Date.now();
    internals.lastRecognizedSong = null;
    internals.readCurrentMediaForCompanion = async () => ({ ...nowPlaying });
    internals.recognizeSongFromAudio = async () => null;
    internals.ocrScreenFrame = async () => '';
    let gray = Array(32 * 18).fill(40);
    let captures = 0;
    internals.desktop = {
      captureSample: async () => ({ width: 32, height: 18, gray: gray.slice() }),
      captureScreen: async () => {
        captures += 1;
        return {
          bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]),
          width: 960,
          height: 540,
          screenWidth: 1600,
          screenHeight: 900,
          originX: 0,
          originY: 0,
        };
      },
    };
    const mediaEvents = () => host.events.filter((event) => event.type === 'concierge.media');
    try {
      // 新视频内容：抓图递事件
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      expect(mediaEvents()).toHaveLength(1);
      expect(mediaEvents()[0]?.meta).toMatchObject({ kind: 'video', trigger: 'content', screenshot: true });
      expect(captures).toBe(1);
      // 同一段视频、画面没变：不再抓图、不再递事件
      internals.lastMediaVisionSampleAt = Date.now() - 2_000;
      internals.lastMediaScreenshotAt = Date.now() - 20_000;
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      expect(mediaEvents()).toHaveLength(1);
      expect(captures).toBe(1);
      // 同一段视频、画面明显变化：实时抓拍新画面递事件
      gray = Array(32 * 18).fill(150);
      internals.lastMediaVisionSampleAt = Date.now() - 2_000;
      internals.lastMediaScreenshotAt = Date.now() - 20_000;
      Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      expect(mediaEvents()).toHaveLength(2);
      expect(mediaEvents()[1]?.meta).toMatchObject({ kind: 'video', trigger: 'visual-change', screenshot: true });
      expect(mediaEvents()[1]?.text).toContain('同一段视频/直播里刚出现明显变化');
      expect(captures).toBe(2);
      // 弹幕事件也共享最近的实时画面
      internals.pendingDanmaku = [{ text: '测试弹幕', zone: '上部', lastSeen: Date.now(), source: 'screen' }];
      internals.recentVisionFrame = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), at: Date.now(), seq: 99 };
      await internals.deliverPendingDanmaku('screen');
      const danmaku = host.events.filter((event) => event.type === 'concierge.danmaku');
      expect(danmaku).toHaveLength(1);
      expect(danmaku[0]?.meta).toMatchObject({ screenshot: true });
      expect(danmaku[0]?.blobs).toHaveLength(1);
      expect(danmaku[0]?.text).toContain('实时画面分析');
    } finally {
      internals.clearMediaTimer();
    }
  });

  it('实时画面分析：媒体会话没报告播放时，前台是抖音视频窗口也能画面变化抓拍', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.modelFacts as unknown as { accepts: (mime: string) => boolean }).accepts = (mime) =>
      mime === 'image/jpeg';
    const internals = world as unknown as {
      host: FakeHost;
      settings: {
        mediaEnabled: boolean;
        mediaCompanion: boolean;
        companionScreen: boolean;
        audioListening: boolean;
        companionIntervalSeconds: number;
      };
      desktop: {
        readForegroundState(): Promise<{
          active: boolean;
          process: string;
          title: string;
          fullscreen: boolean;
          state: number;
          width: number;
          height: number;
        }>;
        captureSample(width?: number): Promise<{ width: number; height: number; gray: number[] }>;
        captureScreen(maxWidth?: number): Promise<{
          bytes: Buffer;
          width: number;
          height: number;
          screenWidth: number;
          screenHeight: number;
          originX: number;
          originY: number;
        }>;
      };
      readCurrentMediaForCompanion(): Promise<null>;
      lastMediaScreenshotAt: number;
      lastMediaFallbackSampleAt: number;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      recentMediaKind: string;
      pollMediaCompanion(): Promise<void>;
      clearMediaTimer(): void;
    };
    internals.host = host;
    internals.settings.mediaEnabled = true;
    internals.settings.mediaCompanion = true;
    internals.settings.companionScreen = true;
    internals.settings.audioListening = false;
    internals.settings.companionIntervalSeconds = 0;
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    internals.lastMediaScreenshotAt = 0;
    internals.readCurrentMediaForCompanion = async () => null;
    let gray = Array(32 * 18).fill(40);
    let captures = 0;
    internals.desktop = {
      readForegroundState: async () => ({
        active: true,
        process: 'douyin',
        title: 'douyin',
        fullscreen: false,
        state: 5,
        width: 1500,
        height: 880,
      }),
      captureSample: async () => ({ width: 32, height: 18, gray: gray.slice() }),
      captureScreen: async () => {
        captures += 1;
        return {
          bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9, 4, 5, 6]),
          width: 960,
          height: 540,
          screenWidth: 1600,
          screenHeight: 900,
          originX: 0,
          originY: 0,
        };
      },
    };
    const mediaEvents = () => host.events.filter((event) => event.type === 'concierge.media');
    try {
      // 首次看到抖音窗口：没有媒体会话也抓图递事件，并识别为视频类前台
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      expect(mediaEvents()).toHaveLength(1);
      expect(mediaEvents()[0]?.meta).toMatchObject({
        kind: 'video',
        trigger: 'visual-change',
        screenshot: true,
        source: 'vision-fallback',
      });
      expect(mediaEvents()[0]?.blobs).toHaveLength(1);
      expect(mediaEvents()[0]?.text).toContain('实时画面分析');
      expect(internals.recentMediaKind).toBe('video');
      expect(captures).toBe(1);
      // 画面没变、没到兜底时间：不重复抓
      internals.lastMediaScreenshotAt = Date.now() - 20_000;
      internals.lastMediaFallbackSampleAt = 0;
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      expect(mediaEvents()).toHaveLength(1);
      expect(captures).toBe(1);
      // 画面明显变化：再次抓拍
      gray = Array(32 * 18).fill(170);
      internals.lastMediaScreenshotAt = Date.now() - 20_000;
      internals.lastMediaFallbackSampleAt = 0;
      Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      expect(mediaEvents()).toHaveLength(2);
      expect(mediaEvents()[1]?.meta).toMatchObject({ trigger: 'visual-change', source: 'vision-fallback' });
      expect(captures).toBe(2);
    } finally {
      internals.clearMediaTimer();
    }
  });

  it('听声：48k 立体声 PCM 降成 16k 单声道 WAV，静音能量为 0', () => {
    const silent = Buffer.alloc(48_000 * 2 * 2);
    expect(pcmEnergy([silent])).toBe(0);
    const tone = Buffer.alloc(4 * 3 * 100);
    for (let frame = 0; frame < 300; frame += 1) {
      tone.writeInt16LE(1000, frame * 4);
      tone.writeInt16LE(1000, frame * 4 + 2);
    }
    expect(pcmEnergy([tone])).toBe(1000);
    const wav = pcmToWav16kMono([tone]);
    expect(wav.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(40)).toBe(200);
  });

  it('文档/剪辑检查：文档只读检查标题、TODO 与未闭合代码块', async () => {
    const file = join(scratchDir, 'review-note.md');
    writeFileSync(file, '# 标题\n\n正文\nTODO: 补完这一段\n```js\nconsole.log(1)\n', 'utf8');
    const world = makeWorld();
    const review = tool(world, 'concierge_review');
    const out = await review.handler({ action: 'document', path: file }, call);
    expect(out).toContain('文档检查');
    expect(out).toContain('标题结构');
    expect(out).toContain('TODO');
    expect(out).toContain('代码围栏数量是奇数');
  });

  it('游戏陪伴：全屏 D3D 或未知全屏程序判定为游戏，浏览器/桌面不算', () => {
    const base = { active: true, process: '', title: '', fullscreen: false, state: 0, width: 0, height: 0 };
    expect(isGameForeground({ ...base, process: 'eldenring', state: 3 })).toBe(true);
    expect(isGameForeground({ ...base, process: 'eldenring', fullscreen: true })).toBe(true);
    expect(isGameForeground({ ...base, process: 'chrome', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'explorer', state: 3 })).toBe(false);
    expect(isGameForeground({ ...base, process: 'douyin', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'electron.app.douyin', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, active: false })).toBe(false);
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
      expect(hits.docs).toEqual([]);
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

  it('陪看工具：看屏返回图片、控制坐标按截图换算、默认未允许操控', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.modelFacts as unknown as { accepts: (mime: string) => boolean }).accepts = () => true;
    await world.start(host);
    const calls: Array<{ x: number; y: number }> = [];
    const fakeDesktop = {
      captureScreen: async () => ({
        bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        width: 1600,
        height: 1000,
        screenWidth: 2560,
        screenHeight: 1600,
        originX: 0,
        originY: 0,
      }),
      moveMouse: async (x: number, y: number) => void calls.push({ x, y }),
      clickMouse: async (x: number, y: number) => void calls.push({ x, y }),
      dragMouse: async () => {},
      scrollMouse: async () => {},
      typeText: async () => {},
      sendKeys: async () => {},
      close: () => {},
    };
    (world as unknown as { desktop: unknown }).desktop = fakeDesktop;
    (world as unknown as { ocrScreenFrame: () => Promise<string> }).ocrScreenFrame = async () =>
      '屏幕 OCR 文字（测试）';
    await invoke(world, 'saveSettings', { companionScreen: false });
    await expect(tool(world, 'concierge_look').handler({ target: 'screen' }, call)).rejects.toThrow(/开关还没打开/);
    await invoke(world, 'saveSettings', { companionScreen: true });
    const look = (await tool(world, 'concierge_look').handler({ target: 'screen' }, call)) as {
      text: string;
      blobs?: Array<{ mime: string }>;
    };
    expect(look.text).toContain('1600×1000');
    expect(look.text).toContain('屏幕 OCR 文字（测试）');
    expect(look.blobs?.[0]?.mime).toBe('image/jpeg');

    await expect(
      tool(world, 'concierge_control').handler({ action: 'click', x: 800, y: 500 }, call),
    ).rejects.toThrow(/开关还没打开/);
    await invoke(world, 'saveSettings', { companionControl: true });
    const clicked = await tool(world, 'concierge_control').handler({ action: 'click', x: 800, y: 500 }, call);
    expect(clicked).toContain('左键单击');
    expect(calls[0]).toEqual({ x: 1280, y: 800 });
    await world.stop();
  });

  it('陪看文件工具：列目录、读文本，图片提示用 concierge_look 看', async () => {
    const folder = join(scratchDir, 'companion-files');
    mkdirSync(join(folder, 'sub'), { recursive: true });
    writeFileSync(join(folder, 'note.txt'), 'hello companion', 'utf8');
    writeFileSync(join(folder, 'pic.png'), Buffer.from([1, 2, 3]));
    const world = makeWorld();
    const listing = (await tool(world, 'concierge_files').handler({ action: 'list', path: folder }, call)) as string;
    expect(listing).toContain('[dir] sub');
    expect(listing).toContain('[image] pic.png');
    expect(listing).toContain('[file] note.txt');
    const text = (await tool(world, 'concierge_files').handler(
      { action: 'read', path: join(folder, 'note.txt') },
      call,
    )) as string;
    expect(text).toContain('hello companion');
    await invoke(world, 'saveSettings', { companionFiles: false });
    await expect(
      tool(world, 'concierge_files').handler({ action: 'list', path: folder }, call),
    ).rejects.toThrow(/开关还没打开/);
    await invoke(world, 'saveSettings', { companionFiles: true });
    const imageRead = (await tool(world, 'concierge_files').handler(
      { action: 'read', path: join(folder, 'pic.png') },
      call,
    )) as string;
    expect(imageRead).toContain('concierge_look');
    const looked = (await tool(world, 'concierge_look').handler(
      { target: 'file', path: join(folder, 'note.txt') },
      call,
    )) as { text: string };
    expect(looked.text).toContain('hello companion');
  });

  it('系统级工具默认关闭，开启后可写、追加、复制、移动和删除文件', async () => {
    const world = makeWorld();
    const folder = join(scratchDir, 'system-ops');
    mkdirSync(folder, { recursive: true });
    const target = join(folder, 'note.txt');
    await expect(
      tool(world, 'concierge_system').handler({ action: 'write', path: target, content: 'x' }, call),
    ).rejects.toThrow(/开关还没打开/);
    await invoke(world, 'saveSettings', { systemAdmin: true });
    const wrote = await tool(world, 'concierge_system').handler(
      { action: 'write', path: target, content: 'hello' },
      call,
    );
    expect(wrote).toContain('已写入');
    expect(readFileSync(target, 'utf8')).toBe('hello');
    await tool(world, 'concierge_system').handler({ action: 'append', path: target, content: ' world' }, call);
    expect(readFileSync(target, 'utf8')).toBe('hello world');
    const copied = join(folder, 'copy.txt');
    await tool(world, 'concierge_system').handler({ action: 'copy', path: target, to: copied }, call);
    expect(readFileSync(copied, 'utf8')).toBe('hello world');
    const moved = join(folder, 'nested', 'moved.txt');
    await tool(world, 'concierge_system').handler({ action: 'move', path: copied, to: moved }, call);
    expect(readFileSync(moved, 'utf8')).toBe('hello world');
    expect(() => readFileSync(copied, 'utf8')).toThrow();
    const deleted = await tool(world, 'concierge_system').handler({ action: 'delete', path: moved }, call);
    expect(deleted).toMatch(/回收站|已删除/);
    expect(() => readFileSync(moved, 'utf8')).toThrow();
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
          docs: { title: string }[];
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
