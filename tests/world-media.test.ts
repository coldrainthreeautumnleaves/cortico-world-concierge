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
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true, companionIntervalSeconds: 0 });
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

  it('自动轮已经开口后不再算在途：新画面不会再用 preempt 打断已说出的回复', async () => {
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
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true, companionIntervalSeconds: 0 });
    internals.clearMediaTimer();
    const screenFrame = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 960, height: 540, screenWidth: 1920, screenHeight: 1080, originX: 0, originY: 0 };
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'douyin', title: '抖音' }),
      captureSample: async () => ({ width: 4, height: 4, gray: [10, 200, 30, 180, 220, 40, 90, 150, 60, 170, 20, 230, 80, 120, 200, 50] }),
      captureScreen: async () => screenFrame,
      close: () => {},
    };
    internals.lastMediaFallbackKey = 'douyin\u0000抖音';
    internals.lastMediaFallbackSample = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 10) };
    internals.lastMediaFallbackSampleAt = 0;
    internals.lastMediaScreenshotAt = Date.now() - 20_000;
    internals.lastRemarkAt.media = 0;
    world.onRunPhase({ state: 'model', running: [], enteredAt: new Date().toISOString() });
    internals.pendingAutoRemarks.set('media', { pushedAt: Date.now(), spoke: true });
    await internals.pollMediaVisionFallback();
    internals.clearMediaTimer();
    expect(host.events.filter((entry: any) => entry.type === 'concierge.media')).toHaveLength(0);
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
    expect(events[0].text).toContain('之前聊过的视频、人物、情节和你说过的话都作废');
    expect(events[0].text).toContain('不要再提');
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

  it('听声转写设置：接口、模型和密钥独立配置，不沿用索引设置', async () => {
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
      const readConfig = () => (world as unknown as {
        audioTranscribeConfig: () => { url: string; model: string; key: string } | null;
      }).audioTranscribeConfig();
      // 索引设置里的地址和密钥不会被听声转写借用。
      await invoke(world, 'saveSettings', {
        embeddingUrl: 'https://api.example.com/v1/embeddings',
        embeddingModel: 'index-embedding-model',
      });
      expect(readConfig()).toBeNull();

      let state: any = await invoke(world, 'saveSettings', { asrKey: 'own-asr-key' });
      expect(state.settings.asrHasOwnKey).toBe(true);
      expect(readConfig()).toEqual({
        url: 'https://api.siliconflow.cn/v1/audio/transcriptions',
        model: 'Qwen/Qwen3-ASR-1.7B',
        key: 'own-asr-key',
      });

      state = await invoke(world, 'saveSettings', {
        asrUrl: 'https://api.example.com/v1/audio/transcriptions',
        asrModel: 'FunAudioLLM/SenseVoiceSmall',
        asrKey: 'own-asr-key',
      });
      expect(state.settings.asrUrl).toBe('https://api.example.com/v1/audio/transcriptions');
      expect(state.settings.asrModel).toBe('FunAudioLLM/SenseVoiceSmall');
      expect(state.settings.asrHasOwnKey).toBe(true);
      expect(readConfig()).toEqual({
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

  it('自动弹幕时效：待发弹幕按设定的自动搭话间隔调度，超过约 8 秒的旧候选不补回', () => {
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
});

describe('场景自动识别：自动切换陪聊模式', () => {
  it('识别游戏 / 视频 / 直播 / 音乐；切换时清旧状态、暂停无关模式、调度对应陪聊', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      desktop: Record<string, unknown>;
      currentScene: { kind: string; label: string; process: string } | null;
      pendingDanmaku: Array<{ text: string; source?: string }>;
      voicePending: Array<{ text: string; auto: boolean }>;
      liveWindowStatus: string;
      recentMediaKind: string;
      recentForegroundGame: unknown;
      lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number>;
      pendingAutoRemarks: Map<string, { pushedAt: number; spoke: boolean }>;
      readCurrentMediaForCompanion: () => Promise<unknown>;
      ensureLiveWorker: () => unknown;
      scheduleLiveWindowWatcher: (delayMs?: number) => void;
      scheduleMediaCompanion: (delayMs?: number) => void;
      scheduleDanmakuWatcher: (delayMs?: number) => void;
      scheduleGameCompanion: (delayMs?: number) => void;
      clearSceneTimer: () => void;
      clearMediaTimer: () => void;
      pollSceneWatcher: () => Promise<void>;
      pollLiveWindowWatcher: () => Promise<void>;
      pollMediaCompanion: () => Promise<void>;
    };
    let fg = {
      active: true,
      process: 'douyin_widget',
      title: '抖音-记录美好生活',
      fullscreen: false,
      state: 0,
      width: 1200,
      height: 800,
    };
    internals.desktop = {
      readForegroundState: async () => fg,
      captureSample: async () => null,
      captureScreen: async () => {
        throw new Error('test should not capture');
      },
      close: () => {},
    };
    await world.start(host);
    await invoke(world, 'saveSettings', {
      sceneAuto: true,
      mediaCompanion: true,
      gameCompanion: true,
      mediaEnabled: true,
      companionScreen: true,
      liveEnabled: true,
      liveAuto: true,
      companionIntervalSeconds: 0,
    });
    internals.clearSceneTimer();
    internals.clearMediaTimer();
    world.clearGameTimer();
    const scheduled: string[] = [];
    internals.scheduleLiveWindowWatcher = () => scheduled.push('live');
    internals.scheduleMediaCompanion = () => scheduled.push('media');
    internals.scheduleDanmakuWatcher = () => scheduled.push('danmaku');
    internals.scheduleGameCompanion = () => scheduled.push('game');
    let listWindowsCalls = 0;
    let mediaReads = 0;
    internals.ensureLiveWorker = () => ({
      listWindows: async () => {
        listWindowsCalls += 1;
        return [];
      },
      capture: async () => ({ ocr: { lines: [] } }),
      dispose: () => {},
    });
    internals.readCurrentMediaForCompanion = async () => {
      mediaReads += 1;
      return {
        title: '测试视频',
        artist: '',
        album: '',
        status: 'Playing',
        positionSeconds: 3,
        durationSeconds: 120,
        appId: 'test',
      };
    };
    try {
      // ① 抖音录播视频 → 视频场景，状态与工具都能查到
      internals.recentMediaKind = 'video';
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('video');
      let state = await invoke(world, 'load');
      expect(state.scene).toMatchObject({ auto: true, kind: 'video', process: 'douyin_widget' });
      const media = tool(world, 'concierge_media');
      expect(await media.handler({ action: 'scene' }, call)).toContain('当前场景：视频');
      // 首次识别时前台不是游戏：随下一批附一条「现在不是游戏」的背景提示（不单独叫醒）
      const startupNotes = host.deferred.filter((entry) => entry.type === 'concierge.scene' && entry.meta?.kind === 'startup');
      expect(startupNotes).toHaveLength(1);
      expect(startupNotes[0]?.trigger).toBe('piggyback');
      expect(String(startupNotes[0]?.render())).toContain('前台现在不是游戏');
      expect(String(startupNotes[0]?.render())).toContain('视频场景');
      // ② 切到抖音直播 → 直播场景，立刻调度直播窗口跟随 / 读评论
      internals.recentMediaKind = 'live';
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('live');
      expect(scheduled).toContain('live');
      // ③ 正在读直播评论时切去玩游戏 → 游戏场景：直播评论暂停、清掉待发窗口评论、调度游戏陪伴
      internals.liveWindowStatus = 'watching';
      internals.pendingDanmaku.push({ text: '旧直播评论', source: 'window' });
      fg = { ...fg, process: 'eldenring', title: 'ELDEN RING', fullscreen: true };
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('game');
      // 回到游戏后，之前那条「不是游戏」的提示在送达时自动作废
      expect(startupNotes[0]?.render()).toBeNull();
      expect(internals.liveWindowStatus).toBe('paused');
      expect(internals.pendingDanmaku.filter((item) => item.source === 'window')).toHaveLength(0);
      expect(scheduled).toContain('game');
      // 游戏场景下直播窗口读取直接让位：不列举窗口、不抓图
      internals.liveWindowStatus = 'watching';
      await internals.pollLiveWindowWatcher();
      expect(internals.liveWindowStatus).toBe('paused');
      expect(listWindowsCalls).toBe(0);
      // 游戏场景下陪听陪看暂停递送：连媒体会话都不读
      host.events.length = 0;
      await internals.pollMediaCompanion();
      expect(host.events.filter((entry) => entry.type === 'concierge.media')).toHaveLength(0);
      expect(mediaReads).toBe(0);
      // ④ 切到网易云音乐 → 音乐场景：调度陪听（歌词 / 识曲），直播窗口继续让位
      internals.recentForegroundGame = { title: 'ELDEN RING', process: 'eldenring', at: Date.now() };
      fg = { ...fg, process: 'cloudmusic', title: '网易云音乐', fullscreen: false };
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('music');
      expect(scheduled).toContain('media');
      // 离开游戏：清掉游戏上下文，并给下一批附一条「已经离开游戏」的背景提示（piggyback，不单独叫醒）
      expect(internals.recentForegroundGame).toBeNull();
      const leaveNotes = host.deferred.filter((entry) => entry.type === 'concierge.scene' && entry.meta?.kind === 'left-game');
      expect(leaveNotes).toHaveLength(1);
      expect(leaveNotes[0]?.trigger).toBe('piggyback');
      expect(String(leaveNotes[0]?.render())).toContain('前台现在不是游戏');
      expect(String(leaveNotes[0]?.render())).toContain('不要再说');
      // 送达时如果又回到了游戏里，这条提示自动作废（不会说「已经离开游戏」）
      fg = { ...fg, process: 'eldenring', title: 'ELDEN RING', fullscreen: true };
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('game');
      expect(leaveNotes[0]?.render()).toBeNull();
      fg = { ...fg, process: 'cloudmusic', title: '网易云音乐', fullscreen: false };
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('music');
      internals.liveWindowStatus = 'watching';
      await internals.pollLiveWindowWatcher();
      expect(internals.liveWindowStatus).toBe('paused');
      // ⑤ 换场景（音乐 → 视频）时，上个场景还在排队的自动气泡作废（用户自己的互动朗读保留）
      internals.voicePending = [
        { text: '音乐场景的旧自动气泡', auto: true },
        { text: '用户自己的互动回复', auto: false },
      ];
      internals.recentMediaKind = 'video';
      fg = { ...fg, process: 'douyin_widget', title: '抖音-记录美好生活', fullscreen: false };
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('video');
      expect(internals.voicePending.filter((item) => item.auto)).toHaveLength(0);
      expect(internals.voicePending.some((item) => !item.auto)).toBe(true);
      // 再切到桌面（其他场景）：已排队的自动气泡保留，不打断
      internals.voicePending = [{ text: '视频场景的旧自动气泡', auto: true }];
      fg = { ...fg, process: 'notepad', title: '记事本', fullscreen: false };
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('other');
      expect(internals.voicePending.filter((item) => item.auto)).toHaveLength(1);
      // 其他场景保持原来的后台行为：自动模式下直播窗口仍会去找窗口
      internals.liveWindowStatus = 'watching';
      await internals.pollLiveWindowWatcher();
      expect(listWindowsCalls).toBeGreaterThan(0);
      expect(internals.liveWindowStatus).toBe('idle');
      // ⑥ 关闭「自动识别当前场景」：清空场景，恢复原判定，工具说明已关闭
      await invoke(world, 'saveSettings', { sceneAuto: false });
      internals.clearSceneTimer();
      internals.clearMediaTimer();
      world.clearGameTimer();
      expect(internals.currentScene).toBeNull();
      const before = listWindowsCalls;
      internals.liveWindowStatus = 'watching';
      await internals.pollLiveWindowWatcher();
      expect(listWindowsCalls).toBe(before + 1);
      expect(await media.handler({ action: 'scene' }, call)).toContain('已关闭');
    } finally {
      internals.clearSceneTimer();
      internals.clearMediaTimer();
      world.clearGameTimer();
      await world.stop();
    }
  });

  it('首次识别到的场景是「其他」时也会附上启动提示（不因 key 为空被跳过）', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    const internals = world as unknown as {
      desktop: Record<string, unknown>;
      currentScene: { kind: string } | null;
      clearSceneTimer: () => void;
      clearMediaTimer: () => void;
      pollSceneWatcher: () => Promise<void>;
    };
    internals.desktop = {
      readForegroundState: async () => ({
        active: true,
        process: 'DeepSeek Harness',
        title: '某个会话 — DeepSeek Harness',
        fullscreen: false,
        state: 0,
        width: 1200,
        height: 800,
      }),
      captureSample: async () => null,
      captureScreen: async () => {
        throw new Error('test should not capture');
      },
      close: () => {},
    };
    await world.start(host);
    await invoke(world, 'saveSettings', { sceneAuto: true });
    internals.clearSceneTimer();
    internals.clearMediaTimer();
    world.clearGameTimer();
    try {
      await internals.pollSceneWatcher();
      expect(internals.currentScene?.kind).toBe('other');
      const notes = host.deferred.filter((entry) => entry.type === 'concierge.scene');
      expect(notes).toHaveLength(1);
      expect(notes[0]?.meta?.kind).toBe('startup');
      expect(notes[0]?.trigger).toBe('piggyback');
      expect(String(notes[0]?.render())).toContain('前台现在不是游戏');
      expect(String(notes[0]?.render())).toContain('DeepSeek Harness');
      // 同一个「其他」场景再轮询一次不会重复推送
      await internals.pollSceneWatcher();
      expect(host.deferred.filter((entry) => entry.type === 'concierge.scene')).toHaveLength(1);
    } finally {
      internals.clearSceneTimer();
      internals.clearMediaTimer();
      world.clearGameTimer();
      await world.stop();
    }
  });
});

describe('聊天顺序：用户消息先到，自动陪看让路', () => {
  it('用户消息已入库但宿主还没开始投递时，自动陪看不抢先递事件', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    (host.store as unknown as { range: () => unknown[] }).range = () => [{
      cursor: 7,
      ts: new Date().toISOString(),
      type: 'desktop-pet.message',
      source: 'desktop-pet',
      origin: 'external',
      text: '用户：你好',
      meta: { text: '你好' },
    }];
    await world.start(host);
    const internals = world as unknown as {
      desktop: Record<string, unknown>;
      lastMediaFallbackKey: string;
      lastMediaFallbackSample: unknown;
      lastMediaFallbackSampleAt: number;
      lastMediaScreenshotAt: number;
      pollMediaVisionFallback(): Promise<void>;
      isConversationBusy(): boolean;
      clearMediaTimer(): void;
    };
    internals.clearMediaTimer();
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true });
    internals.clearMediaTimer();
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'douyin', title: '抖音' }),
      captureSample: async () => ({ width: 4, height: 4, gray: [10, 200, 30, 180, 220, 40, 90, 150, 60, 170, 20, 230, 80, 120, 200, 50] }),
      captureScreen: async () => ({ bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 960, height: 540, screenWidth: 1920, screenHeight: 1080, originX: 0, originY: 0 }),
      close: () => {},
    };
    internals.lastMediaFallbackKey = 'douyin\u0000抖音';
    internals.lastMediaFallbackSample = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 10) };
    internals.lastMediaFallbackSampleAt = 0;
    internals.lastMediaScreenshotAt = Date.now() - 5_000;
    expect(internals.isConversationBusy()).toBe(true);
    await internals.pollMediaVisionFallback();
    expect(host.events.filter((event: any) => event.type === 'concierge.media')).toHaveLength(0);
    // 宿主开始投递这一批用户消息后，这一句就算正在处理；回到 idle 且没有新用户消息，才重新允许自动陪看。
    world.onRunPhase({ state: 'delivering', running: [], enteredAt: new Date().toISOString() });
    expect(internals.isConversationBusy()).toBe(true);
    world.onRunPhase({ state: 'idle', running: [], enteredAt: new Date().toISOString() });
    expect(internals.isConversationBusy()).toBe(false);
    await world.stop();
  });
});

describe('新视频作废旧视频回复', () => {
  it('前台窗口判定：标题带「抖音」的 DSH 窗口不算抖音直播', async () => {
    const world = makeWorld();
    const internals = world as unknown as { foregroundLiveKey(proc: string, title: string): string };
    expect(internals.foregroundLiveKey('DeepSeek Harness', 'Coopanion扩展优化与抖音互动间隔 — DeepSeek Harness')).toBe('');
    expect(internals.foregroundLiveKey('douyin', '抖音')).toBe('douyin');
    await world.stop();
  });

  it('抖音兜底画面变化后，旧视频还没读的自动朗读立刻作废（旧轮已经结束也生效）', async () => {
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
      voicePending: Array<{ text: string; auto: boolean }>;
      voiceRunning: Promise<void> | null;
      voiceCurrentAuto: boolean;
      voiceStartedAt: number;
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
    internals.lastMediaScreenshotAt = Date.now() - 20_000;
    internals.lastRemarkAt.media = 0;
    // 旧视频的回复已经生成完、正在读；新的画面又来了
    internals.voiceRunning = new Promise<void>(() => {});
    internals.voiceCurrentAuto = true;
    internals.voiceStartedAt = Date.now() - 5_000;
    internals.voicePending = [{ text: '旧视频还没读的话', auto: true }];
    await internals.pollMediaVisionFallback();
    internals.clearMediaTimer();
    expect(host.events.filter((entry: any) => entry.type === 'concierge.media')).toHaveLength(1);
    expect(internals.voicePending.filter((item) => item.auto)).toHaveLength(0);
    // 新视频的新自动回复进来时，也不会把旧视频的话重新排到前面
    void world.enqueueVoice('新视频的回复', undefined, undefined, undefined, true);
    expect(internals.voicePending.map((item) => item.text)).toEqual(['新视频的回复']);
    await world.stop();
  });
});

describe('观看抖音：换视频 / 后台音乐老毛病回归', () => {
  it('后台音乐软件在放歌、前台是抖音视频：不把歌当当前媒体，也不让旧歌名进听声上下文', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    host.modelFacts.accepts = () => true;
    const internals = world as unknown as {
      desktop: Record<string, unknown>;
      readCurrentMediaForCompanion: () => Promise<unknown>;
      pollMediaCompanion: () => Promise<void>;
      clearMediaTimer: () => void;
      refreshMediaContextForHeard: () => Promise<void>;
      heardMediaContextLines: (fresh?: boolean) => string[];
      backgroundMusicAt: number;
      recentMediaKind: string;
      recentMediaTitle: string;
      currentScene: Record<string, unknown> | null;
      pollMediaVisionFallback: () => Promise<void>;
    };
    const song = {
      title: '下个，路口，见',
      artist: '李宇春',
      album: '李宇春',
      status: 'Playing',
      positionSeconds: 10,
      durationSeconds: 200,
      appId: 'Muyu.exe',
    };
    internals.desktop = {
      readForegroundState: async () => ({
        active: true,
        process: 'douyin_widget',
        title: '抖音-记录美好生活',
        fullscreen: false,
        state: 0,
        width: 1200,
        height: 800,
      }),
      captureSample: async () => {
        throw new Error('no capture');
      },
      captureScreen: async () => {
        throw new Error('no capture');
      },
      close: () => {},
    };
    internals.readCurrentMediaForCompanion = async () => song;
    internals.currentScene = {
      kind: 'video',
      label: '抖音-记录美好生活',
      process: 'douyin_widget',
      title: '抖音-记录美好生活',
      key: 'video\u0000douyin_widget\u0000抖音-记录美好生活',
      at: Date.now(),
    };
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true, companionIntervalSeconds: 0 });
    internals.clearMediaTimer();
    try {
      await internals.pollMediaCompanion();
      internals.clearMediaTimer();
      // 没有为后台歌曲递媒体事件；记录为后台音乐
      expect(host.events.filter((e: any) => e.type === 'concierge.media')).toHaveLength(0);
      expect(internals.backgroundMusicAt).toBeGreaterThan(0);
      expect(internals.recentMediaKind).not.toBe('song');
      expect(internals.recentMediaKind).toBe('video');
      // 媒体会话归属：沐语的歌不属于抖音前台，属于沐语自己前台
      expect(world.sessionMatchesForegroundApp(song as never, 'douyin_widget', '抖音-记录美好生活')).toBe(false);
      expect(world.sessionMatchesForegroundApp(song as never, 'Muyu', '沐语 Muyu')).toBe(true);
      expect(
        world.sessionMatchesForegroundApp({ ...song, appId: 'electron.app.douyin' } as never, 'douyin_widget', '抖音-记录美好生活'),
      ).toBe(true);
      // 听声上下文不出现歌名/歌手，改为提示后台音乐、按视频画面回应
      await internals.refreshMediaContextForHeard();
      const text = internals.heardMediaContextLines(true).join('\n');
      expect(text).toContain('后台媒体');
      expect(text).not.toContain('下个，路口，见');
      expect(text).not.toContain('李宇春');
      // 离开视频应用（前台不再是视频应用、也没有媒体会话）：旧的视频上下文立刻清掉
      internals.readCurrentMediaForCompanion = async () => null;
      internals.desktop = {
        ...internals.desktop,
        readForegroundState: async () => ({
          active: true,
          process: 'notepad',
          title: '记事本',
          fullscreen: false,
          state: 0,
          width: 800,
          height: 600,
        }),
      };
      await internals.pollMediaVisionFallback();
      expect(internals.recentMediaKind).toBe('');
      expect(internals.recentMediaTitle).toBe('');
    } finally {
      internals.clearMediaTimer();
      await world.stop();
    }
  });

  it('换视频：默认 10 秒间隔内、旧自动轮还在途，也立刻停旧朗读并用 preempt 递新画面', async () => {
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
      voicePending: Array<{ text: string; auto: boolean }>;
      voiceRunning: Promise<void> | null;
      voiceCurrentAuto: boolean;
      voiceStartedAt: number;
      pollMediaVisionFallback: () => Promise<void>;
      clearMediaTimer: () => void;
    };
    await world.start(host);
    await invoke(world, 'saveSettings', { mediaCompanion: true, companionScreen: true, companionIntervalSeconds: 10 });
    internals.clearMediaTimer();
    const screenFrame = {
      bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      width: 960,
      height: 540,
      screenWidth: 1920,
      screenHeight: 1080,
      originX: 0,
      originY: 0,
    };
    internals.desktop = {
      readForegroundState: async () => ({ active: true, process: 'douyin', title: '抖音' }),
      captureSample: async () => ({ width: 4, height: 4, gray: Array.from({ length: 16 }, () => 200) }),
      captureScreen: async () => screenFrame,
      close: () => {},
    };
    internals.lastMediaFallbackKey = 'douyin\u0000抖音';
    internals.lastMediaFallbackSample = { width: 4, height: 4, gray: Array.from({ length: 16 }, () => 10) };
    internals.lastMediaFallbackSampleAt = 0;
    internals.lastMediaScreenshotAt = Date.now() - 5_000;
    // 刚递过上一条媒体事件（默认 10 秒间隔还没到）
    internals.lastRemarkAt.media = Date.now();
    world.onRunPhase({ state: 'model', running: [], enteredAt: new Date().toISOString() });
    internals.pendingAutoRemarks.set('media', { pushedAt: Date.now(), spoke: false });
    internals.voiceRunning = new Promise<void>(() => {});
    internals.voiceCurrentAuto = true;
    internals.voiceStartedAt = Date.now() - 5_000;
    internals.voicePending = [{ text: '旧视频还没读的话', auto: true }];
    await internals.pollMediaVisionFallback();
    internals.clearMediaTimer();
    const media = host.events.filter((e: any) => e.type === 'concierge.media');
    expect(media).toHaveLength(1);
    expect(host.pushOpts[host.pushOpts.length - 1]).toMatchObject({ trigger: 'preempt' });
    expect(internals.voicePending.filter((item) => item.auto)).toHaveLength(0);
    await world.stop();
  });
});
