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
  it('自动陪聊间隔：默认 10 秒，听声/陪看/游戏/弹幕共用；主动搭话的间隔单独设置（默认 15 分钟）', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { companionIntervalSeconds: number; proactiveIntervalMinutes: number };
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      preparingKinds: Set<'audio' | 'media' | 'game' | 'danmaku'>;
      companionIntervalMs: () => number;
      proactiveIntervalMs: () => number;
      holdRemainingMs: (kind: 'audio' | 'media' | 'game' | 'danmaku', now?: number) => number;
      companionCooldownActive: (kind: 'audio' | 'media' | 'game' | 'danmaku') => boolean;
    };
    expect(internals.settings.companionIntervalSeconds).toBe(10);
    expect(internals.companionIntervalMs()).toBe(10_000);
    expect(internals.settings.proactiveIntervalMinutes).toBe(15);
    expect(internals.proactiveIntervalMs()).toBe(900_000);
    // 任意一个功能刚开口：所有自动陪聊都要等够这个共用间隔
    internals.lastRemarkAt.audio = Date.now();
    expect(internals.holdRemainingMs('audio')).toBeGreaterThan(0);
    expect(internals.holdRemainingMs('media')).toBeGreaterThan(0);
    expect(internals.companionCooldownActive('media')).toBe(true);
    expect(internals.companionCooldownActive('game')).toBe(true);
    expect(internals.companionCooldownActive('danmaku')).toBe(true);
    internals.lastRemarkAt.audio = Date.now() - 11_000;
    expect(internals.companionCooldownActive('media')).toBe(false);
    internals.lastRemarkAt.audio = 0;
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
    internals.lastRemarkAt.danmaku = 0;
    // 超出 0–86400 秒会被夹住。
    internals.settings.companionIntervalSeconds = -5;
    expect(internals.companionIntervalMs()).toBe(0);
    internals.settings.companionIntervalSeconds = 99_999;
    expect(internals.companionIntervalMs()).toBe(86_400_000);
  });

  it('自动陪聊间隔只算真的开口：只 end_turn 不占间隔，开口后从说话时算满（所有自动陪聊共用）', async () => {
    const world = makeWorld();
    await world.start(new FakeHost());
    const tap = world.outputTap();
    expect(tap).toBeTruthy();
    const internals = world as unknown as {
      settings: { companionIntervalSeconds: number };
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku' | 'self', number>;
      companionIntervalMs: () => number;
      companionCooldownActive: (kind: 'audio' | 'media' | 'game' | 'danmaku') => boolean;
      markCompanionEventPushed: (kind: 'audio' | 'media' | 'game' | 'danmaku') => void;
    };
    internals.settings.companionIntervalSeconds = 45;
    const remaining = (kind: 'audio' | 'media' | 'game' | 'danmaku') =>
      internals.companionIntervalMs() - (Date.now() - Math.max(0, ...Object.values(internals.lastRemarkAt)));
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

  it('每个功能各自独立执行：准备锁各自独立，自动搭话间隔共用', () => {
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
    // 听声刚开口：所有自动陪聊都要等够这个共用间隔。
    internals.lastRemarkAt.audio = Date.now();
    expect(internals.holdRemainingMs('audio')).toBeGreaterThan(19_000);
    expect(internals.companionCooldownActive('audio')).toBe(true);
    expect(internals.holdRemainingMs('media')).toBeGreaterThan(19_000);
    expect(internals.companionCooldownActive('media')).toBe(true);
    expect(internals.companionCooldownActive('game')).toBe(true);
    expect(internals.companionCooldownActive('danmaku')).toBe(true);
    // 陪看在准备中：只锁陪看自己，不阻塞听声/游戏/弹幕。
    internals.preparingKinds.add('media');
    expect(internals.companionCooldownActive('media')).toBe(true);
    internals.lastRemarkAt.audio = Date.now() - 21_000;
    expect(internals.companionCooldownActive('audio')).toBe(false);
    expect(internals.companionCooldownActive('game')).toBe(false);
    expect(internals.companionCooldownActive('danmaku')).toBe(false);
    internals.preparingKinds.delete('media');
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

  it('主动陪聊跟着桌宠回应模式：积极/默认按设定间隔，安静不再主动开口', async () => {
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
    // 默认：按设定间隔（不再 ×3）
    setWake('poke');
    expect(internals.proactivity()).toBe('default');
    expect(internals.effectiveCompanionIntervalMs()).toBe(5_000);
    internals.settings.companionIntervalSeconds = 0;
    expect(internals.effectiveCompanionIntervalMs()).toBe(0);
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

  it('主动陪伴：默认开启主动搭话/作息/情绪；保存设置会夹紧范围；环境提示词带主动与心情', async () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: Record<string, any>;
      life: any;
      store: { readLifeState(): any };
      envPromptVars: () => Record<string, string>;
    };
    expect(internals.settings.proactiveEnabled).toBe(true);
    expect(internals.settings.companionIntervalSeconds).toBe(10);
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
      companionIntervalSeconds: 99_999,
      proactiveIntervalMinutes: 999,
      proactiveProbability: 150,
      proactiveQuietStart: '25:00',
      proactivePrompt: 'hello {time}',
    });
    expect(saved.settings.companionIntervalSeconds).toBe(86400);
    expect(saved.settings.proactiveIntervalMinutes).toBe(240);
    expect(saved.settings.proactiveProbability).toBe(100);
    expect(saved.settings.proactiveQuietStart).toBe('23:00');
    expect(saved.settings.proactivePrompt).toBe('hello {time}');
    expect(saved.life).toBeTruthy();
    expect(saved.life.bondLevel).toBe('刚认识');
    expect(saved.life.bondProgress).toMatchObject({ level: '刚认识', nextLevel: '有点熟了' });
    expect(saved.life.activityCounts).toBeTruthy();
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
      lastRemarkAt: Record<string, number>;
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

  it('主动陪伴：一起做过的事、主动开口和分类活动会累计', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      life: any;
      store: { readLifeState(): any };
      noteInteraction(kind: 'drop', now?: number): void;
      markCompanionEventPushed(kind: 'audio'): void;
      settleProactiveResult(spoke: boolean, now: number): void;
    };
    internals.life = internals.store.readLifeState();
    const start = {
      shared: internals.life.sharedCount,
      audio: internals.life.activityCounts.audio,
      touch: internals.life.activityCounts.touch,
      spoke: internals.life.proactiveSpokeCount,
    };
    internals.noteInteraction('drop', Date.now());
    internals.markCompanionEventPushed('audio');
    internals.settleProactiveResult(true, Date.now());
    expect(internals.life.sharedCount).toBe(start.shared + 2);
    expect(internals.life.activityCounts.touch).toBe(start.touch + 1);
    expect(internals.life.activityCounts.audio).toBe(start.audio + 1);
    expect(internals.life.proactiveSpokeCount).toBe(start.spoke + 1);
  });

  it('主动陪伴：新成就解锁会记下并让 Coo 回应一次，已解锁不重复', () => {
    const world = makeWorld();
    const host = new FakeHost();
    const internals = world as unknown as {
      host: FakeHost;
      life: any;
      store: { readLifeState(): any };
      noteInteraction(kind: 'drop', now?: number): void;
    };
    internals.host = host;
    internals.life = internals.store.readLifeState();
    internals.life.bond = 9;
    internals.life.unlockedAchievements = [];
    internals.life.proactiveSpokeCount = 0;
    internals.life.sharedCount = 0;
    internals.life.activityCounts = { audio: 0, media: 0, game: 0, danmaku: 0, touch: 0 };
    internals.life.sleeping = false;
    internals.noteInteraction('drop', Date.now());
    const achievementEvents = () =>
      host.deferred.filter((event: any) => event.type === 'concierge.self' && event.meta?.kind === 'achievement');
    expect(achievementEvents()).toHaveLength(1);
    expect(achievementEvents()[0].trigger).toBe('flush');
    expect(String(achievementEvents()[0].render())).toContain('成就解锁');
    expect(internals.life.unlockedAchievements).toContain('bond10');
    const count = achievementEvents().length;
    internals.noteInteraction('drop', Date.now());
    expect(achievementEvents()).toHaveLength(count);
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

  it('自动陪聊间隔与主动搭话间隔保存：saveSettings 持久化并夹紧范围', async () => {
    const world = makeWorld();
    const initial = await invoke(world, 'load');
    expect(initial.settings.companionIntervalSeconds).toBe(10);
    expect(initial.settings.proactiveIntervalMinutes).toBe(15);
    const saved = await invoke(world, 'saveSettings', { companionIntervalSeconds: 30 });
    expect(saved.settings.companionIntervalSeconds).toBe(30);
    const clampedLow = await invoke(world, 'saveSettings', { companionIntervalSeconds: -5 });
    expect(clampedLow.settings.companionIntervalSeconds).toBe(0);
    const clampedHigh = await invoke(world, 'saveSettings', { companionIntervalSeconds: 99_999 });
    expect(clampedHigh.settings.companionIntervalSeconds).toBe(86400);
    const savedProactive = await invoke(world, 'saveSettings', { proactiveIntervalMinutes: 30 });
    expect(savedProactive.settings.proactiveIntervalMinutes).toBe(30);
    const clampedProactiveLow = await invoke(world, 'saveSettings', { proactiveIntervalMinutes: 0 });
    expect(clampedProactiveLow.settings.proactiveIntervalMinutes).toBe(1);
    const clampedProactiveHigh = await invoke(world, 'saveSettings', { proactiveIntervalMinutes: 999 });
    expect(clampedProactiveHigh.settings.proactiveIntervalMinutes).toBe(240);
    const reloaded = await invoke(world, 'load');
    expect(reloaded.settings.companionIntervalSeconds).toBe(86400);
    expect(reloaded.settings.proactiveIntervalMinutes).toBe(240);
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

  it('统一策略：游戏不再抢占听声，没有「游戏优先」开关；自动搭话只按统一间隔节流', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      settings: { gameCompanion: boolean };
      companionTurnGamePreferred?: () => boolean;
    };
    internals.settings.gameCompanion = true;
    expect(internals.companionTurnGamePreferred).toBeUndefined();
    const source = readFileSync(new URL('../src/world.ts', import.meta.url), 'utf8');
    const constants = readFileSync(new URL('../src/constants.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('companionTurnGamePreferred');
    expect(constants).toContain('MEDIA_SCREENSHOT_INTERVAL_MS = 60_000');
    expect(constants).toContain('GAME_SCREENSHOT_INTERVAL_MS = 60_000');
    expect(constants).toContain('GAME_ACTIVE_POLL_INTERVAL_MS = 800');
    expect(constants).toContain('VISION_MIN_PUSH_GAP_MS = 10_000');
    expect(constants).toContain('VISION_SAMPLE_INTERVAL_MS = 800');
    expect(constants).toContain('DEFAULT_COMPANION_INTERVAL_SECONDS = 10');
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
});

describe('聊天顺序：自动陪聊不混进用户这一轮', () => {
  it('用户轮里的 pet_say 不当成自动陪聊，也不结算之前挂着的自动事件', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      host: FakeHost;
      runPhaseState: string;
      pendingAutoRemarks: Map<string, { pushedAt: number; spoke: boolean }>;
      lastRemarkAt: Record<string, number>;
      speakBubbleFromTap(event: unknown): void;
      trackAutoRemarkFromTap(event: unknown): void;
      enqueueVoice: (text: string, voiceName?: string, volume?: number, speed?: number, auto?: boolean) => Promise<void>;
    };
    const host = new FakeHost();
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 9,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'external',
      text: '用户：你好',
      meta: { text: '你好' },
    }];
    internals.host = host;
    internals.runPhaseState = 'model';
    internals.pendingAutoRemarks.set('media', { pushedAt: Date.now(), spoke: false });
    internals.lastRemarkAt.media = 0;
    let autoFlag: boolean | null = null;
    internals.enqueueVoice = async (_text, _voiceName, _volume, _speed, auto = false) => {
      autoFlag = auto;
    };
    internals.speakBubbleFromTap({
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'pet_say', arguments: JSON.stringify({ script: '你好呀' }) },
    });
    expect(autoFlag).toBe(false);
    internals.trackAutoRemarkFromTap({
      type: 'response.output_item.done',
      item: { type: 'function_call', name: 'pet_say' },
    });
    expect(internals.lastRemarkAt.media).toBe(0);
    expect(internals.pendingAutoRemarks.has('media')).toBe(true);
  });

  it('正常回复到来时丢掉还没读的旧自动陪聊朗读，不会先读旧的', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      voicePending: Array<{ text: string; auto: boolean }>;
      voiceRunning: Promise<void> | null;
      voiceStartedAt: number;
      voiceCurrentAuto: boolean;
      enqueueVoice: (text: string, voiceName?: string, volume?: number, speed?: number, auto?: boolean) => Promise<void>;
    };
    internals.voiceRunning = new Promise<void>(() => {});
    internals.voiceStartedAt = Date.now() - 5_000;
    internals.voiceCurrentAuto = true;
    void internals.enqueueVoice('旧的自动陪聊', undefined, undefined, undefined, true);
    void internals.enqueueVoice('更旧的自动陪聊', undefined, undefined, undefined, true);
    void internals.enqueueVoice('正常回复', undefined, undefined, undefined, false);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['正常回复']);
  });

  it('自动陪聊之间：新视频的新朗读会打断旧视频的朗读，没读的旧自动朗读也作废', () => {
    const world = makeWorld();
    const internals = world as unknown as {
      voicePending: Array<{ text: string; auto: boolean }>;
      voiceRunning: Promise<void> | null;
      voiceStartedAt: number;
      voiceCurrentAuto: boolean;
      enqueueVoice: (text: string, voiceName?: string, volume?: number, speed?: number, auto?: boolean) => Promise<void>;
    };
    internals.voiceRunning = new Promise<void>(() => {});
    internals.voiceStartedAt = Date.now() - 5_000;
    internals.voiceCurrentAuto = true;
    void internals.enqueueVoice('旧视频的话', undefined, undefined, undefined, true);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['旧视频的话']);
    void internals.enqueueVoice('新视频的话', undefined, undefined, undefined, true);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['新视频的话']);
    // 正常互动还在读时，自动陪聊不能打断，只能排在后面
    internals.voiceCurrentAuto = false;
    internals.voicePending = [];
    void internals.enqueueVoice('正常互动', undefined, undefined, undefined, false);
    void internals.enqueueVoice('自动陪聊', undefined, undefined, undefined, true);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['正常互动', '自动陪聊']);
  });

  it('用户离开时不主动搭话，刚问候回来 1 分钟内也不接着发', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    const internals = world as unknown as {
      host: FakeHost;
      life: any;
      settings: Record<string, any>;
      store: { readLifeState(): any };
      awaySince: number;
      lastAwayGreetingAt: number;
      proactiveTick(): Promise<void>;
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
    const self = () => host.events.filter((event: any) => event.type === 'concierge.self');
    internals.awaySince = now - 60_000;
    internals.lastAwayGreetingAt = 0;
    await internals.proactiveTick();
    expect(self()).toHaveLength(0);
    internals.awaySince = 0;
    internals.lastAwayGreetingAt = Date.now() - 1_000;
    await internals.proactiveTick();
    expect(self()).toHaveLength(0);
    internals.lastAwayGreetingAt = 0;
    await internals.proactiveTick();
    expect(self()).toHaveLength(1);
  });
});

describe('称呼与提示词', () => {
  it('提示词用桌宠设置里的名字称呼用户，并说明截图里的桌宠是自己', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      host: FakeHost;
      store: { dataDir: string };
      settings: Record<string, any>;
      desktop: Record<string, unknown>;
      lastRemarkAt: Record<string, number>;
      lastGameScreenshotAt: number;
      lastGameSample: unknown;
      lastGameSampleKey: string;
      userLabelCache: unknown;
      userLabel(): string;
      envPromptVars(): Record<string, string>;
      pollGameCompanion(): Promise<void>;
      clearGameTimer(): void;
    };
    expect(internals.userLabel()).toBe('用户');
    const configDir = join(internals.store.dataDir, '..');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({ worlds: { 'desktop-pet': { user: '小冷' } } }), 'utf8');
    internals.userLabelCache = null;
    expect(internals.userLabel()).toBe('小冷');
    expect(internals.envPromptVars()['user.name']).toBe('小冷');
    internals.host = host;
    Object.assign(internals.settings, { gameCompanion: true, companionScreen: true, companionIntervalSeconds: 0 });
    Object.assign(internals.lastRemarkAt, { audio: 0, media: 0, game: 0, danmaku: 0 });
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'YuanShen', title: '原神', fullscreen: true, state: 2, width: 1600, height: 900 }),
      captureSample: async () => ({ width: 32, height: 18, gray: Array(32 * 18).fill(80) }),
      captureScreen: async () => ({ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 960, height: 540, screenWidth: 1600, screenHeight: 900, originX: 0, originY: 0 }),
      close: () => {},
    };
    internals.lastGameScreenshotAt = Date.now() - 61_000;
    internals.lastGameSampleKey = '';
    internals.lastGameSample = null;
    await internals.pollGameCompanion();
    internals.clearGameTimer();
    const event = host.events.find((entry: any) => entry.type === 'concierge.game');
    expect(event?.text).toContain('前台全屏应用是「原神」');
    expect(event?.text).toContain('先看画面判断现在是不是真的在游戏里');
    expect(event?.text).toContain('那是你自己（Coo）');
    await world.stop();
  });
});
