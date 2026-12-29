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
});
