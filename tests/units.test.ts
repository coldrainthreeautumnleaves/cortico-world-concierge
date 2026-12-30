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
import { classifyForegroundScene, foregroundLiveKeyOf, sceneLabel, sceneModeName } from '../src/scene.ts';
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
  bondProgress,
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
  it('干装载通过，工具与契约声明齐全', async () => {
    const report = await dryMountWorld(CONCIERGE, { scratchDir });
    expect(report.failures).toEqual([]);
    const world = makeWorld();
    expect(world.tools().map((entry) => entry.name)).toEqual([
      'concierge_search',
      'concierge_remember',
      'concierge_add_knowledge',
      'concierge_look',
      'concierge_media',
      'concierge_web_search',
    ]);
    const promptVars = world.envPromptVars();
    expect(promptVars['live.window']).toBe('未选择');
    expect(promptVars['live.state']).toBe('未绑定直播窗口');
    // 直播评论记忆不再进系统提示词（避免第三方文字绕过外部事件框定）
    expect(promptVars['live.memory']).toBeUndefined();
    const ui = world.webUi('zh');
    expect(ui.label).toBe('聚合管理');
    expect(world.webUi('en').label).toBe('Concierge');
    expect(ui.panels?.map((panel) => panel.id)).toEqual(['notebook', 'media', 'voice', 'proactive']);
    expect(ui.promptDocs?.[0]?.role).toBe('envPrompt');
  });

  it('场景提示和自动回忆不算自动陪聊轮：用户消息带背景提示时仍算用户轮', () => {
    const world = makeWorld();
    (world as unknown as { host: unknown }).host = {
      store: {
        range: () => [
          { type: 'desktop-pet.message', ts: new Date().toISOString(), text: '你好' },
          { type: 'concierge.scene', ts: new Date().toISOString(), text: '场景提示' },
        ],
      },
    };
    expect(world.turnIsAuto()).toBe(false);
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
    expect(prompt?.content).toContain('concierge_media');
    expect(prompt?.content).toContain('concierge_web_search');
    // 键鼠控制、系统级文件操作、本地文件工具已移除（键鼠交给官方 CUA）
    expect(prompt?.content).not.toContain('concierge_control');
    expect(prompt?.content).not.toContain('concierge_system');
    expect(prompt?.content).not.toContain('concierge_files');
    expect(prompt?.content).not.toContain('concierge_review');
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
    expect(bondProgress(151)).toMatchObject({ level: '朋友', nextLevel: '老熟人', nextAt: 300, remaining: 149 });
    expect(bondProgress(300)).toMatchObject({ level: '老熟人', nextLevel: null, remaining: 0, percent: 100 });
    const formatted = formatRecentMoments([
      { at: now, text: '一起打游戏' },
      { at: now + 60_000, text: '用户摸了摸你的头' },
    ], 1);
    expect(formatted).toContain('用户摸了摸你的头');
    expect(formatted).not.toContain('一起打游戏');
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

  it('全英文听声复核：中文被误判成英文时改用复核出的中文，真英文仍保留英文', () => {
    expect(preferVerifiedTranscript("I'm not afraid to die.", '我松开时间的绳索。')).toBe('我松开时间的绳索。');
    expect(preferVerifiedTranscript('I am not afraid to die.', 'I am not afraid to die.')).toBe(
      'I am not afraid to die.',
    );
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

  it('直播评论：抖音视频页右侧的点赞/评论/收藏数字与按钮字不算评论', () => {
    const lines = [
      { text: '1 · 8 万', x: 80, y: 80, width: 100, height: 26 },
      { text: '31 · 3 万', x: 80, y: 120, width: 100, height: 26 },
      { text: '2375', x: 80, y: 160, width: 60, height: 26 },
      { text: '5 · 5 万', x: 80, y: 200, width: 100, height: 26 },
      { text: '1.8万', x: 80, y: 240, width: 80, height: 26 },
      { text: '在线人数 1.8万', x: 80, y: 270, width: 200, height: 26 },
      { text: '观众：5 · 5 万', x: 80, y: 300, width: 200, height: 26 },
      { text: '观众：1 · 3 万', x: 80, y: 330, width: 200, height: 26 },
      { text: '点赞', x: 80, y: 360, width: 60, height: 26 },
      { text: '收藏', x: 80, y: 390, width: 60, height: 26 },
      { text: '南筏：今天打本吗？', x: 80, y: 440, width: 400, height: 26 },
      { text: '666', x: 80, y: 480, width: 60, height: 26 },
    ];
    const comments = parseLiveComments(lines);
    expect(comments.map((c) => c.text)).toEqual(['今天打本吗?']);
    expect(comments.some((c) => /万|2375|点赞|收藏|666/.test(c.text))).toBe(false);
  });

  it('直播记忆：数字/按钮行不写入，旧记忆里的数字也不进提示词 digest', () => {
    writeFileSync(
      join(scratchDir, 'live-comments-memory.json'),
      JSON.stringify({
        version: 1,
        entries: [
          { id: 'a', sender: '观众', text: '31 · 3 万', kind: 'chat', at: Date.now() },
          { id: 'b', sender: '观众', text: '2375', kind: 'chat', at: Date.now() },
          { id: 'c', sender: '南筏', text: '今天打本吗？', kind: 'chat', at: Date.now() },
        ],
      }),
      'utf8',
    );
    const memory = new LiveCommentMemory({ dir: scratchDir });
    const digest = memory.digest(10);
    expect(digest).toContain('今天打本吗');
    expect(digest).not.toContain('31 · 3 万');
    expect(digest).not.toContain('2375');
    // 新来的数字/按钮行直接拒收，不写进直播记忆
    expect(memory.add({ sender: '观众', text: '1 · 8 万' })).toBeNull();
    expect(memory.add({ sender: '观众', text: '点赞' })).toBeNull();
    expect(memory.add({ sender: '观众', text: '1558' })).toBeNull();
    expect(memory.add({ sender: '小鹿', text: '来了' })).not.toBeNull();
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
    // 标题里带「抖音」的聊天/文档/编辑器窗口不是抖音观看端（防止把 DSH 会话标题误当直播窗口）。
    expect(pickLiveWindowCandidate([win('DeepSeek Harness', 'Coopanion扩展优化与抖音互动间隔 — DeepSeek Harness')])).toBeNull();
    expect(pickLiveWindowCandidate([win('notepad', '抖音运营笔记')])).toBeNull();
    expect(
      pickLiveWindowCandidate([
        win('DeepSeek Harness', '抖音互动间隔 — DeepSeek Harness'),
        win('douyin', '抖音'),
      ])?.processName,
    ).toBe('douyin');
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

  it('游戏陪伴：全屏 D3D 或未知全屏程序判定为游戏，浏览器/桌面不算', () => {
    const base = { active: true, process: '', title: '', fullscreen: false, state: 0, width: 0, height: 0 };
    expect(isGameForeground({ ...base, process: 'eldenring', state: 3 })).toBe(true);
    expect(isGameForeground({ ...base, process: 'eldenring', fullscreen: true })).toBe(true);
    expect(isGameForeground({ ...base, process: 'chrome', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'explorer', state: 3 })).toBe(false);
    expect(isGameForeground({ ...base, process: 'douyin', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'douyin_widget', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'DeepSeek Harness', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'bilibili', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, process: 'electron.app.douyin', fullscreen: true })).toBe(false);
    // 系统截图工具 / 启动器 / 覆盖层：即使报 D3D 全屏状态也不算游戏
    expect(isGameForeground({ ...base, process: 'SnippingTool', title: '截图工具覆盖', state: 3 })).toBe(false);
    expect(isGameForeground({ ...base, process: 'ScreenClippingHost', state: 3 })).toBe(false);
    expect(isGameForeground({ ...base, process: 'PlatformProcess', title: 'UIPlatform', state: 3 })).toBe(false);
    expect(isGameForeground({ ...base, process: 'SomeApp', title: '截图工具覆盖', fullscreen: true })).toBe(false);
    expect(isGameForeground({ ...base, active: false })).toBe(false);
  });

  it('场景自动识别：游戏 / 视频 / 直播 / 音乐 / 其他', () => {
    const base = { active: true, process: '', title: '', fullscreen: false, state: 0, width: 0, height: 0 };
    const scene = (
      fg: Partial<typeof base>,
      inputs?: { liveKey?: string; recentMediaKind?: 'live' | 'video' | 'song' | '' },
    ) => classifyForegroundScene({ ...base, ...fg }, inputs);
    // 全屏游戏
    const game = scene({ process: 'eldenring', title: 'ELDEN RING', fullscreen: true });
    expect(game.kind).toBe('game');
    expect(game.key).toContain('game');
    // 抖音观看端：最近确认是录播视频 → 视频；直播或还没确认 → 直播
    const douyinKey = foregroundLiveKeyOf('douyin_widget', '抖音-记录美好生活');
    expect(douyinKey).toBe('douyin');
    expect(
      scene({ process: 'douyin_widget', title: '抖音-记录美好生活' }, { liveKey: douyinKey, recentMediaKind: 'video' }).kind,
    ).toBe('video');
    expect(
      scene({ process: 'douyin_widget', title: '抖音-记录美好生活' }, { liveKey: douyinKey, recentMediaKind: '' }).kind,
    ).toBe('live');
    expect(
      scene({ process: 'douyin_widget', title: '抖音-记录美好生活' }, { liveKey: douyinKey, recentMediaKind: 'live' }).kind,
    ).toBe('live');
    // B站桌面端主窗口是视频；直播间窗口是直播
    expect(foregroundLiveKeyOf('哔哩哔哩', '哔哩哔哩 - 某个视频')).toBe('');
    expect(scene({ process: '哔哩哔哩', title: '哔哩哔哩 - 某个视频' }, { liveKey: '' }).kind).toBe('video');
    expect(
      scene(
        { process: '哔哩哔哩', title: '某直播间 - 哔哩哔哩直播' },
        { liveKey: foregroundLiveKeyOf('哔哩哔哩', '某直播间 - 哔哩哔哩直播') },
      ).kind,
    ).toBe('live');
    // 网易云音乐 / QQ音乐客户端、浏览器在线音乐页 → 音乐
    expect(scene({ process: 'cloudmusic', title: '网易云音乐' }).kind).toBe('music');
    expect(scene({ process: 'QQMusic', title: 'QQ音乐' }).kind).toBe('music');
    expect(scene({ process: 'Muyu', title: '沐语 Muyu' }).kind).toBe('music');
    expect(scene({ process: 'msedge', title: '网易云音乐 - 你的音乐' }).kind).toBe('music');
    expect(foregroundLiveKeyOf('msedge', '网易云音乐 - 你的音乐')).toBe('');
    // 浏览器视频页 / 直播页
    expect(scene({ process: 'msedge', title: '某视频_哔哩哔哩_bilibili' }).kind).toBe('video');
    const browserLive = '【直播】某主播 - 抖音直播';
    expect(
      scene({ process: 'chrome', title: browserLive }, { liveKey: foregroundLiveKeyOf('chrome', browserLive) }).kind,
    ).toBe('live');
    // B站里标题带「网易云音乐」的视频仍是视频，不是音乐
    expect(scene({ process: 'chrome', title: '【网易云音乐】宝藏歌单_哔哩哔哩_bilibili' }).kind).toBe('video');
    // DeepSeek Harness / 记事本 / 标题带抖音的文档 → 其他，不算直播或视频
    expect(scene({ process: 'DeepSeek Harness', title: 'Coopanion会话间隔与界面优化 — DeepSeek Harness' }).kind).toBe('other');
    expect(scene({ process: 'notepad', title: '抖音运营笔记' }).kind).toBe('other');
    expect(foregroundLiveKeyOf('DeepSeek Harness', '抖音运营笔记')).toBe('');
    // 非前台 / 空状态 → 其他
    expect(scene({ active: false, process: 'cloudmusic', title: '网易云音乐' }).kind).toBe('other');
    expect(classifyForegroundScene(null).kind).toBe('other');
    // 同一场景换了窗口：key 变了（会重新切换）；其他场景 key 固定空串，不来回切
    expect(scene({ process: 'cloudmusic', title: '歌 A' }).key).not.toBe(scene({ process: 'cloudmusic', title: '歌 B' }).key);
    expect(scene({ process: 'notepad', title: 'A' }).key).toBe(scene({ process: 'notepad', title: 'B' }).key);
    expect(sceneLabel('game')).toBe('游戏');
    expect(sceneModeName('live')).toContain('直播');
  });
});
