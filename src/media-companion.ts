/** media-companion：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { join } from 'node:path';

import type { BlobInput, ToolDef } from 'cortico/core/types.ts';

import { type ScreenFrame } from './desktop.ts';

import {
  currentLyricAt,
  fetchLyrics,
  findLyrics,
  formatClock,
  formatSong,
  getSongDetail,
  parseMusicLink,
  readNowPlaying,
  searchMusic,
  startNowPlayingWatch,
  stopNowPlayingWatch,
  type LyricData,
  type MusicPlatform,
  type NowPlaying,
  type SongInfo,
} from './music.ts';
import { formatVideo, getDanmaku, getLiveDanmaku, getVideoSubtitles, parseBilibiliLink, parseLiveRoomId, searchVideos, type DanmakuResult, type VideoInfo } from './video.ts';
import { interruptSpeech } from './tts.ts';

import {
  compareScreenSamples,
  isBlankScreenSample,
  isGameForeground,
  type ForegroundState,
  type ScreenSample,
} from './game.ts';
import { captureLoopbackWav16k } from './audio.ts';
import { recognizeSongFromWav, type RecognizedSong } from './recognize.ts';

import { MEDIA_RECOGNIZE_REFRESH_MS, VISION_MIN_PUSH_GAP_MS, VISION_SAMPLE_INTERVAL_MS, MEDIA_SCREENSHOT_INTERVAL_MS, MUSIC_APP_HINT, VIDEO_APP_HINT, SITE_MEDIA_TITLE, GENERIC_MUSIC_APP_TITLE, INSTRUMENTAL_TITLE_HINT, SELF_ON_SCREEN_RULE, SCENE_SWITCH_MEAN, SCENE_SWITCH_RATIO } from './constants.ts';
import { isVideoAppForeground } from './scene.ts';
import { recordOf, clip, mediaPollIntervalMs } from './util.ts';
import { TOOL_DECL_BY_NAME } from './tools.ts';

export function requireMediaImpl(self: ConciergeWorld): void {
    if (!self.settings.mediaEnabled) {
      throw new Error('「音视频」标签里的「音视频解析」开关还没打开。');
    }
  }

export function mediaStatusLabelImpl(self: ConciergeWorld, status: string): string {
    switch (status) {
      case 'Playing':
        return '播放中';
      case 'Paused':
        return '已暂停';
      case 'Stopped':
        return '已停止';
      default:
        return status || '状态未知';
    }
  }

export function nowPlayingLooksLikeSongImpl(self: ConciergeWorld, now: NowPlaying): boolean {
    const title = now.title.trim();
    const artist = now.artist.trim();
    const app = now.appId.trim();
    if (!title) return false;
    if (VIDEO_APP_HINT.test(app)) return false;
    if (SITE_MEDIA_TITLE.test(title)) return false;
    if (artist) return true;
    if (GENERIC_MUSIC_APP_TITLE.test(title)) return false;
    if (MUSIC_APP_HINT.test(app)) return true;
    if (now.album.trim()) return true;
    if (INSTRUMENTAL_TITLE_HINT.test(title)) return true;
    return false;
  }

export function nowPlayingKindImpl(self: ConciergeWorld, now: NowPlaying, recognizedSong?: RecognizedSong | null): 'live' | 'video' | 'song' {
    const title = now.title.trim();
    const haystack = `${title} ${now.artist} ${now.album} ${now.appId}`;
    const replay = /回放|重播|录播|录像|切片|精彩集锦|直播录屏|回看/i.test(title);
    const live = !replay && (
      /直播|直播间|正在直播|直播中|\blive\s*(?:room|stream|now)\b|\bon\s*air\b/i.test(haystack) ||
      /\bLIVE\b/.test(title)
    );
    if (live) return 'live';
    if (self.nowPlayingLooksLikeSong(now) || recognizedSong) return 'song';
    return 'video';
  }

export function mediaVideoLikeImpl(self: ConciergeWorld, mediaKind: 'live' | 'video' | 'song', foundLyric: boolean): boolean {
    return mediaKind === 'video' || (mediaKind === 'live' && !foundLyric);
  }

/** 系统媒体会话里正在放的是不是音乐（音乐软件，或非视频 App 的歌名/歌手会话）。 */
export function isMusicSessionImpl(self: ConciergeWorld, now: NowPlaying): boolean {
    const app = now.appId.trim();
    if (VIDEO_APP_HINT.test(app)) return false;
    if (MUSIC_APP_HINT.test(app)) return true;
    return self.nowPlayingLooksLikeSong(now);
  }

/** 前台是不是视频/直播应用；是的话返回应用名、进程和标题（优先用新鲜度 2.5 秒内的场景识别结果，否则读前台窗口）。 */
export async function foregroundVideoContextImpl(
  self: ConciergeWorld,
): Promise<{ video: boolean; label: string; process: string; title: string }> {
    if (self.settings.sceneAuto && self.currentScene && Date.now() - self.currentScene.at < 2_500) {
      const scene = self.currentScene;
      const kind = scene.kind;
      return {
        video: kind === 'video' || kind === 'live',
        label: scene.label || scene.process || '视频',
        process: scene.process,
        title: scene.title,
      };
    }
    try {
      const fg = await self.desktop.readForegroundState();
      if (isVideoAppForeground(fg)) {
        return { video: true, label: fg?.title || fg?.process || '视频', process: fg?.process || '', title: fg?.title || '' };
      }
    } catch {
      // 读不到前台就按不是视频处理。
    }
    return { video: false, label: '', process: '', title: '' };
  }

/**
 * 媒体会话是不是属于当前前台视频应用本身。不是的话（如抖音在前台看视频、沐语或别的播放器在后台放歌/放视频）
 * 就当成后台媒体忽略，免得把后台内容混进当前视频。
 */
export function sessionMatchesForegroundAppImpl(
  self: ConciergeWorld,
  now: NowPlaying,
  processName: string,
  title: string,
): boolean {
    const app = now.appId.trim().toLowerCase().replace(/\.exe$/, '');
    const proc = processName.trim().toLowerCase().replace(/\.exe$/, '');
    if (!app || !proc) return false;
    if (app.includes(proc) || proc.includes(app)) return true;
    if (/douyin|抖音/.test(proc) && /douyin|抖音/.test(app)) return true;
    if (/bilibili|哔哩哔哩/.test(proc) && /bilibili|哔哩哔哩/.test(app)) return true;
    const procBrowser = ['msedge', 'chrome', 'firefox', 'brave', 'opera'].find((name) => proc.startsWith(name));
    if (procBrowser) {
      const appBrowser = ['msedge', 'edge', 'chrome', 'firefox', 'brave', 'opera'].find((name) => app.includes(name));
      if (appBrowser) return true;
    }
    if (/iqiyi|爱奇艺/.test(proc) && /iqiyi|爱奇艺/.test(app)) return true;
    if (/youku|优酷/.test(proc) && /youku|优酷/.test(app)) return true;
    if (/mgtv|芒果/.test(proc) && /mgtv|芒果/.test(app)) return true;
    if (/qqlive|tencentvideo|腾讯视频/.test(proc) && /qqlive|tencentvideo|腾讯视频/.test(app)) return true;
    if (/kuaishou|快手/.test(proc) && /kuaishou|快手/.test(app)) return true;
    if (/youtube/.test(proc) && /youtube/.test(app)) return true;
    if (/vlc/.test(proc) && /vlc/.test(app)) return true;
    if (/mpv/.test(proc) && /mpv/.test(app)) return true;
    if (/potplayer/.test(proc) && /potplayer/.test(app)) return true;
    return false;
  }

export async function findNowPlayingLyricsImpl(self: ConciergeWorld, now: NowPlaying): Promise<{ song: SongInfo; lyric: LyricData } | null> {
    if (!self.nowPlayingLooksLikeSong(now)) return null;
    try {
      return await findLyrics([now.title, now.artist].filter(Boolean).join(' '));
    } catch {
      return null;
    }
  }

export async function recognizeSongFromAudioImpl(self: ConciergeWorld, durationMs = 5_000): Promise<RecognizedSong | null> {
    if (process.platform !== 'win32') return null;
    try {
      const wav = await captureLoopbackWav16k(durationMs);
      return await recognizeSongFromWav(wav);
    } catch {
      return null;
    }
  }

export function formatLyricResultImpl(self: ConciergeWorld, song: SongInfo, lyric: LyricData | null, now?: NowPlaying): string {
    if (!lyric || !lyric.plain.trim()) throw new Error('这首歌暂时没有歌词。');
    const lines = [`歌曲：${formatSong(song)}`];
    if (now) {
      lines.push(`当前播放：${formatClock(now.positionSeconds)} / ${formatClock(now.durationSeconds)}`);
      const at = currentLyricAt(lyric.raw, now.positionSeconds);
      if (at) lines.push(`当前唱到：${at.current || '（间奏）'}`);
    }
    lines.push('', clip(lyric.plain, 12_000));
    if (lyric.translation.trim()) {
      lines.push('', '翻译：', clip(lyric.translation, 6000));
    }
    return lines.join('\n');
  }

export async function mediaRecognizeSongImpl(self: ConciergeWorld): Promise<string> {
    const found = await self.recognizeSongFromAudio(8_000);
    if (!found) {
      return '没听出来。现在可能是说话、环境声，或者这首歌不在识曲库里；等音乐响一点再让我听一次也可以。';
    }
    const lines = [`听歌识曲（Shazam 音频指纹）：《${found.title}》${found.artist ? ` — ${found.artist}` : ''}`];
    try {
      const lyric = await findLyrics([found.title, found.artist].filter(Boolean).join(' '));
      if (lyric?.lyric?.plain?.trim()) {
        lines.push('', '歌词：', clip(lyric.lyric.plain.replace(/\s+/g, ' '), 900));
      }
    } catch {
      // Lyrics are optional; the recognized title alone is useful.
    }
    try {
      const now = await readNowPlaying();
      if (now?.title) {
        lines.push(
          '',
          `（媒体会话标题：${now.title}${now.artist ? ` — ${now.artist}` : ''}；媒体标题可能是直播/视频名，不一定是歌名。）`,
        );
      }
    } catch {
      // The media session is advisory only.
    }
    return lines.join('\n');
  }

export async function mediaNowPlayingImpl(self: ConciergeWorld, includeLyric = true): Promise<string> {
    let now: NowPlaying | null;
    try {
      now = await readNowPlaying();
    } catch (error) {
      throw new Error(`读取当前播放失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!now) return '现在没有检测到正在播放的音乐或视频。';
    const kind = self.nowPlayingKind(now);
    const kindLabel =
      kind === 'live'
        ? '媒体类型：直播（实时进行中，不是录播视频）'
        : kind === 'song'
          ? '媒体类型：音乐'
          : '媒体类型：视频（录播或短视频，不是直播）';
    const lines = [
      `${self.mediaStatusLabel(now.status)}：${now.title}${now.artist ? ` — ${now.artist}` : ''}${now.album ? `《${now.album}》` : ''}`,
      kindLabel,
      `进度：${formatClock(now.positionSeconds)} / ${formatClock(now.durationSeconds)}`,
    ];
    if (includeLyric) {
      if (!self.nowPlayingLooksLikeSong(now)) {
        if (kind === 'live') {
          lines.push(
            `这是直播：画面和声音是实时发生的，不是录播视频。别猜「接下来剧情会怎样」，也别提快进、换下一集或切换视频；想看画面/弹幕可以用 concierge_look。如果${self.userLabel()}问起正在放什么歌，可以用 action=recognize 听系统声音识曲（Shazam）。`,
          );
        } else {
          lines.push(
            `这是视频（录播或短视频，不是直播），没有可匹配的歌手和歌词；想看画面/弹幕可以用 concierge_look，或把视频链接给我。如果${self.userLabel()}问起正在放什么歌，可以用 action=recognize 直接听系统声音识曲（Shazam）。`,
          );
        }
      } else {
        const found = await self.findNowPlayingLyrics(now);
        if (found?.lyric) {
          const at = currentLyricAt(found.lyric.raw, now.positionSeconds);
          lines.push(`歌词来源：${formatSong(found.song)}`);
          if (at) {
            lines.push(`当前歌词：${at.current || '（间奏）'}`);
            if (at.next) lines.push(`下一句：${at.next}`);
          }
        } else {
          lines.push(`没有找到对应的歌词；如果是视频，可以让${self.userLabel()}分享链接，或用 concierge_look 看屏幕/弹幕。`);
        }
      }
    }
    return lines.join('\n');
  }

export async function mediaLyricsImpl(self: ConciergeWorld, arg: Record<string, unknown>): Promise<string> {
    const url = typeof arg.url === 'string' ? arg.url.trim() : '';
    if (url) {
      const song = await parseMusicLink(url);
      return self.formatLyricResult(song, await fetchLyrics(song));
    }
    const query = typeof arg.query === 'string' ? arg.query.trim() : '';
    const songId = typeof arg.songId === 'string' ? arg.songId.trim() : '';
    if (songId) {
      const platform: MusicPlatform =
        arg.platform === 'netease' || arg.platform === 'qq'
          ? arg.platform
          : /^\d+$/.test(songId)
            ? 'netease'
            : 'qq';
      const song = await getSongDetail(platform, songId);
      return self.formatLyricResult(song, await fetchLyrics(song));
    }
    if (query) {
      const found = await findLyrics(query);
      if (!found) throw new Error('没有找到这首歌的歌词。');
      return self.formatLyricResult(found.song, found.lyric);
    }
    let now: NowPlaying | null;
    try {
      now = await readNowPlaying();
    } catch (error) {
      throw new Error(`读取当前播放失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!now) throw new Error('现在没有检测到正在播放的歌曲；给我歌名也可以。');
    if (!self.nowPlayingLooksLikeSong(now)) {
      throw new Error('现在播放的看起来是视频或页面，没有可匹配的歌词；分享视频链接可以查弹幕。');
    }
    const found = await self.findNowPlayingLyrics(now);
    if (!found) throw new Error('没有找到当前这首歌的歌词。');
    return self.formatLyricResult(found.song, found.lyric, now);
  }

export function mediaToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_media,
      handler: async (args) => {
        self.requireMedia();
        const arg = recordOf(args);
        const action = String(arg.action ?? 'now_playing');
        switch (action) {
          case 'now_playing':
            return self.mediaNowPlaying(true);
          case 'scene':
            return self.sceneSummary();
          case 'recognize':
            return self.mediaRecognizeSong();
          case 'search_music': {
            const query = typeof arg.query === 'string' ? arg.query.trim() : '';
            if (!query) throw new Error('要搜什么歌？给我歌名或歌手。');
            const platform: MusicPlatform | undefined =
              arg.platform === 'netease' || arg.platform === 'qq' ? arg.platform : undefined;
            const limit = typeof arg.limit === 'number' && Number.isFinite(arg.limit) ? arg.limit : 6;
            const songs = await searchMusic(query, limit, platform);
            return [
              `搜索「${query}」：`,
              ...songs.map((song, index) => `${index + 1}. ${formatSong(song)}`),
              '',
              '要歌词可以用 action=lyrics，带 platform 和 songId（或直接给 query）。',
            ].join('\n');
          }
          case 'search_video': {
            const query = typeof arg.query === 'string' ? arg.query.trim() : '';
            if (!query) throw new Error('要搜什么视频？给我关键词。');
            const limit = typeof arg.limit === 'number' && Number.isFinite(arg.limit) ? arg.limit : 6;
            const videos = await searchVideos(query, limit);
            return [
              `视频搜索「${query}」：`,
              ...videos.map((video, index) => `${index + 1}. ${formatVideo(video)}`),
              '',
              '要看信息或弹幕，把视频链接发给我用 action=parse 或 action=danmaku。',
            ].join('\n');
          }
          case 'lyrics':
            return self.mediaLyrics(arg);
          case 'parse': {
            const url = typeof arg.url === 'string' ? arg.url.trim() : '';
            if (!url) throw new Error('把网易云音乐、QQ 音乐或 B 站视频的分享链接发给我。');
            if (self.looksLikeBilibili(url)) {
              const video = await parseBilibiliLink(url);
              const at = typeof arg.at === 'number' && Number.isFinite(arg.at) ? arg.at : undefined;
              const limit = typeof arg.limit === 'number' && Number.isFinite(arg.limit) ? arg.limit : 20;
              let danmaku: DanmakuResult | null = null;
              try {
                if (video.cid > 0) {
                  danmaku = await getDanmaku(video.cid, { around: at, limit });
                }
              } catch {
                danmaku = null;
              }
              return self.formatVideoResult(video, danmaku);
            }
            const song = await parseMusicLink(url);
            const lyric = await fetchLyrics(song);
            if (!lyric || !lyric.plain.trim()) return `歌曲：${formatSong(song)}\n这首歌暂时没有歌词。`;
            return self.formatLyricResult(song, lyric);
          }
          case 'danmaku': {
            const url = typeof arg.url === 'string' ? arg.url.trim() : '';
            if (!url) throw new Error('把 B 站视频链接或 BV 号发给我。');
            if (!self.looksLikeBilibili(url)) throw new Error('目前弹幕只支持 B 站视频。');
            const video = await parseBilibiliLink(url);
            if (!video.cid) throw new Error('这个视频没有可用的弹幕 cid。');
            const at = typeof arg.at === 'number' && Number.isFinite(arg.at) ? arg.at : undefined;
            const window = typeof arg.window === 'number' && Number.isFinite(arg.window) ? arg.window : undefined;
            const limit = typeof arg.limit === 'number' && Number.isFinite(arg.limit) ? arg.limit : 30;
            const result = await getDanmaku(video.cid, { around: at, window, limit });
            return self.formatVideoResult(video, result);
          }
          case 'subtitles': {
            const source =
              typeof arg.url === 'string' && arg.url.trim()
                ? arg.url.trim()
                : typeof arg.query === 'string'
                  ? arg.query.trim()
                  : '';
            if (!source) throw new Error('把 B 站视频链接或 BV 号发给我。');
            if (!self.looksLikeBilibili(source)) throw new Error('目前字幕只支持 B 站视频。');
            const video = await parseBilibiliLink(source);
            const subtitles = await getVideoSubtitles(video);
            const lines = [`视频：${formatVideo(video)}`];
            if (subtitles.lines.length === 0) {
              lines.push(
                subtitles.needLogin
                  ? '这个视频的字幕需要登录后才能读取，暂时拿不到；可以先看弹幕或屏幕画面。'
                  : '这个视频没有可用字幕。',
              );
              return lines.join('\n');
            }
            lines.push(`字幕（${subtitles.lang}）：`, ...subtitles.lines.slice(0, 240));
            return lines.join('\n');
          }
          case 'live_danmaku': {
            const source =
              typeof arg.url === 'string' && arg.url.trim()
                ? arg.url.trim()
                : typeof arg.query === 'string'
                  ? arg.query.trim()
                  : '';
            const roomId = parseLiveRoomId(source);
            if (!roomId) throw new Error('把 B 站直播间链接或房间号发给我。');
            const result = await getLiveDanmaku(roomId);
            const status =
              result.room.liveStatus === 1
                ? '直播中'
                : result.room.liveStatus === 2
                  ? '未开播'
                  : `状态 ${result.room.liveStatus}`;
            const lines = [
              `直播间：${result.room.title}（房间 ${result.room.roomId}，${status}${result.room.area ? `，${result.room.area}` : ''}${result.room.online > 0 ? `，人气 ${result.room.online}` : ''}）`,
            ];
            if (result.items.length === 0) {
              lines.push(result.room.liveStatus === 1 ? '暂时没读到最近的弹幕。' : '直播间现在没有开播或没有可读的弹幕。');
            } else {
              lines.push(`最近弹幕（共 ${result.total} 条，这里显示 ${result.items.length} 条）：`);
              for (const item of result.items) lines.push(`${item.user ? `${item.user}：` : ''}${item.text}`);
            }
            return lines.join('\n');
          }
          default:
            throw new Error(`未知音视频操作：${action}`);
        }
      },
    };
  }

export function looksLikeBilibiliImpl(self: ConciergeWorld, input: string): boolean {
    return /(?:bilibili\.com|b23\.tv|bili2233\.cn)/i.test(input) || /\bBV[0-9A-Za-z]{10}\b/.test(input) || /\bav\d+\b/i.test(input);
  }

export function formatDanmakuImpl(self: ConciergeWorld, result: DanmakuResult): string {
    const where =
      result.around !== null
        ? `第 ${formatClock(result.around)} 前后 ${result.window} 秒`
        : '全片均匀抽样';
    const lines = [`弹幕（共 ${result.total} 条，${where}）：`];
    if (result.items.length === 0) {
      lines.push(result.around !== null ? '这个时间附近没有采到弹幕。' : '没有读到弹幕。');
    } else {
      for (const item of result.items) lines.push(`[${formatClock(item.time)}] ${item.text}`);
    }
    return lines.join('\n');
  }

export function formatVideoResultImpl(self: ConciergeWorld, video: VideoInfo, danmaku: DanmakuResult | null): string {
    const lines = [
      `视频：${formatVideo(video)}`,
      `简介：${clip(video.description || '（没有简介）', 500)}`,
    ];
    if (danmaku) lines.push('', self.formatDanmaku(danmaku));
    return lines.join('\n');
  }

export function clearMediaTimerImpl(self: ConciergeWorld): void {
    if (self.mediaTimer) {
      clearTimeout(self.mediaTimer);
      self.mediaTimer = null;
    }
  }

export function scheduleMediaCompanionImpl(self: ConciergeWorld, delayMs = mediaPollIntervalMs()): void {
    self.clearMediaTimer();
    if (!self.host || !self.settings.mediaEnabled || !self.settings.mediaCompanion) return;
    const timer = setTimeout(() => {
      self.mediaTimer = null;
      void self.pollMediaCompanion();
    }, Math.max(100, delayMs));
    timer.unref?.();
    self.mediaTimer = timer;
  }

export function syncMediaWatcherImpl(self: ConciergeWorld): void {
    const wanted = Boolean(self.host && self.settings.mediaEnabled && self.settings.mediaCompanion);
    if (wanted) startNowPlayingWatch();
    else stopNowPlayingWatch();
  }

export function readCurrentMediaForCompanionImpl(self: ConciergeWorld): Promise<NowPlaying | null> {
    return readNowPlaying();
  }

export function inFlightAutoTurnImpl(self: ConciergeWorld): boolean {
    if (!self.isConversationBusy()) return false;
    self.prunePendingAutoRemarks();
    if (self.pendingAutoRemarks.size === 0) return false;
    // 这一轮已经开口（pet_say 已发出）就不再算“在途”：preempt 取消不了已外化的输出，别把它当还能打断的旧轮。
    if (![...self.pendingAutoRemarks.values()].some((pending) => !pending.spoke)) return false;
    return self.turnIsAuto();
  }

export function dropStaleSpeechForSwitchImpl(self: ConciergeWorld): void {
    // 只丢自动陪聊的旧朗读；正常互动（用户聊天、戳一戳等）的朗读不动。
    self.voicePending = self.voicePending.filter((item) => !item.auto);
    if (self.voiceCurrentAuto) interruptSpeech();
  }

export async function pollMediaCompanionImpl(self: ConciergeWorld): Promise<void> {
    if (!self.host || !self.settings.mediaEnabled || !self.settings.mediaCompanion || self.mediaPolling) return;
    self.mediaPolling = true;
    let claimed = false;
    try {
      // 桌宠回应模式选「安静」：不主动搭话，也不采样/截屏（放在 try 里，finally 仍会重新排期，切回积极/默认能恢复）。
      if (self.proactivity() === 'quiet') return;
      // 场景自动识别：游戏场景下游戏陪伴优先，暂停陪听 / 陪看的事件递送（听声仍带着游戏上下文照常工作）。
      if (self.settings.sceneAuto && self.currentScene?.kind === 'game') return;
      const busy = self.isConversationBusy();
      const autoRound = busy && self.inFlightAutoTurn();
      if (busy && !autoRound) return;
      let now: NowPlaying | null = null;
      try {
        now = await self.readCurrentMediaForCompanion();
      } catch {
        // A transient media-session read failure should not cause the same song to be announced twice.
        return;
      }
      if (!self.host || !self.settings.mediaEnabled || !self.settings.mediaCompanion) return;
      if (!now || !now.title) {
        self.mediaSessionPlaying = false;
        self.backgroundMusicAt = 0;
        if (self.mediaSessionLostAt === 0) self.mediaSessionLostAt = Date.now();
        self.lastObservedMediaPositionAt = 0;
        self.mediaSessionStale = false;
        self.pendingMediaSwitch = false;
        self.lastMediaKey = '';
        self.lastMediaWasVideo = false;
        self.lastMediaCommentAt = 0;
        self.lastMediaPosition = 0;
        self.lastMediaDuration = 0;
        self.lastMediaStatus = '';
        // 抖音等不报告媒体会话时，仍然用前台窗口 + 实时画面变化来陪看。
        await self.pollMediaVisionFallback();
        return;
      }
      if (now.status !== 'Playing') {
        self.mediaSessionPlaying = false;
        self.backgroundMusicAt = 0;
        if (self.mediaSessionLostAt === 0) self.mediaSessionLostAt = Date.now();
        self.lastObservedMediaPositionAt = 0;
        self.mediaSessionStale = false;
        if (now.status === 'Stopped' || now.status === 'Closed') {
          self.lastMediaKey = '';
          self.pendingMediaSwitch = false;
        }
        self.lastMediaStatus = now.status;
        await self.pollMediaVisionFallback();
        return;
      }
      // 前台在看视频（抖音等），系统媒体会话却是另一个应用（沐语等音乐软件、后台播放器）在放歌/放视频：
      // 那是后台媒体，不是当前视频的内容。不按它陪聊/识曲，改由前台画面兜底；听声上下文也会据此忽略后台媒体。
      const sceneIsVideo =
        self.settings.sceneAuto && self.currentScene && (self.currentScene.kind === 'video' || self.currentScene.kind === 'live');
      if (sceneIsVideo || self.isMusicSession(now)) {
        const fgVideo = await self.foregroundVideoContext();
        if (fgVideo.video && !self.sessionMatchesForegroundApp(now, fgVideo.process, fgVideo.title)) {
          self.backgroundMusicAt = Date.now();
          self.mediaSessionPlaying = false;
          self.mediaSessionLostAt = 0;
          self.recentMediaKind = 'video';
          self.recentMediaTitle = fgVideo.label;
          self.recentMediaKey = '';
          self.recentMediaVerifiedSong = '';
          self.recentMediaLyricHint = '';
          self.lastRecognizedSong = null;
          self.lastRecognizeKey = '';
          self.lastRecognizeAt = 0;
          self.mediaSwitchedAt = 0;
          self.previousMediaTitle = '';
          self.recentMediaAt = Date.now();
          await self.pollMediaVisionFallback();
          return;
        }
      }
      self.backgroundMusicAt = 0;
      self.mediaSessionPlaying = true;
      self.mediaSessionLostAt = 0;
      const roughKind = self.nowPlayingKind(now);
      if (roughKind === 'live' || now.durationSeconds <= 0) {
        self.lastObservedMediaPositionAt = 0;
        self.lastObservedMediaPosition = now.positionSeconds;
        self.mediaSessionStale = false;
      } else {
        if (
          self.lastObservedMediaPositionAt === 0 ||
          Math.abs(now.positionSeconds - self.lastObservedMediaPosition) > 0.05
        ) {
          self.lastObservedMediaPositionAt = Date.now();
        }
        self.lastObservedMediaPosition = now.positionSeconds;
        // 8 秒内进度完全不动而会话仍报 Playing、声音也还在响：抖音等 App 的会话信息已经卡住。
        self.mediaSessionStale = Date.now() - self.lastObservedMediaPositionAt > 8_000;
      }
      const previousPosition = self.lastMediaPosition;
      const previousDuration = self.lastMediaDuration;
      const previousStatus = self.lastMediaStatus;
      const durationChanged =
        roughKind !== 'live' && previousDuration > 0 && Math.abs(now.durationSeconds - previousDuration) > 2;
      const positionReset =
        roughKind !== 'live' && previousPosition > 0 && now.positionSeconds + 3 < previousPosition;
      const playbackRestarted = previousStatus !== '' && previousStatus !== 'Playing';
      const mediaSwitched = durationChanged || positionReset || playbackRestarted;
      self.lastMediaPosition = now.positionSeconds;
      self.lastMediaDuration = now.durationSeconds;
      self.lastMediaStatus = now.status;
      const key = `${now.title}\u0000${now.artist}\u0000${now.album}\u0000${now.appId}`;
      if (mediaSwitched) self.pendingMediaSwitch = true;
      const contentSwitched = mediaSwitched || self.pendingMediaSwitch;
      const isNew = key !== self.lastMediaKey || contentSwitched;
      if (key !== self.lastMediaKey || mediaSwitched) {
        self.lastObservedMediaPositionAt = Date.now();
        self.mediaSessionStale = false;
      }
      if (mediaSwitched) {
        // Same generic title (e.g. a Douyin feed video) but a new clip/song started within it:
        // treat it as new media and don't reuse the previous recognition result.
        self.lastMediaKey = '';
      }
      // 换了内容（换歌/换视频/同标题的下一个片段）：旧的识曲、歌词、重复计数、旧画面缓存、待发弹幕都立刻作废，
      // 不能等到下一次成功递出媒体事件才更新——否则中途的听声事件还会带着旧视频/旧歌的上下文去接话。
      if (mediaSwitched || key !== self.recentMediaKey) {
        self.resetMediaContentContext(Date.now(), key, `${now.title}${now.artist ? ` — ${now.artist}` : ''}`, roughKind);
      }
      // 实时画面分析：视频/直播即使没换内容，画面明显变化（换场景、转场、弹幕大爆发等）也抓一张递给 Coo；
      // 纯音乐不做画面采样（听歌为主，最多每分钟兜底看一眼播放器）。
      let visualChanged = false;
      let visualChange: { changed: boolean; score: number; changedRatio: number } | null = null;
      let visualSample: ScreenSample | null = null;
      const visionNow = Date.now();
      if (
        roughKind !== 'song' &&
        self.settings.companionScreen &&
        self.host.modelFacts.accepts('image/jpeg') &&
        visionNow - self.lastMediaVisionSampleAt >= VISION_SAMPLE_INTERVAL_MS
      ) {
        self.lastMediaVisionSampleAt = visionNow;
        try {
          visualSample = await self.desktop.captureSample(32);
        } catch {
          visualSample = null;
        }
        if (self.lastMediaVisionKey !== key) {
          self.lastMediaVisionKey = key;
          self.lastMediaVisionSample = null;
        }
        if (visualSample) {
          visualChange = compareScreenSamples(self.lastMediaVisionSample, visualSample);
          visualChanged = visualChange.changed;
        }
      }
      // 换视频的转场/加载白屏：别把它当当前画面递出去，等真正的画面出现再算变化。
      if (visualChanged && isBlankScreenSample(visualSample)) return;
      if (!isNew && !visualChanged) return;
      // 画面变化够大（换了一个视频/场景）：不管在不在自动陪聊间隔内，都立刻停掉旧自动朗读；
      // 新歌/新视频/换内容则直接允许打断在途自动轮，别等 10 秒冷却（等的话旧一轮会把上一个视频的回复说完）。
      const majorVisual = Boolean(
        visualChange?.changed &&
          (visualChange.score >= SCENE_SWITCH_MEAN || visualChange.changedRatio >= SCENE_SWITCH_RATIO),
      );
      const contentSwitch = isNew || majorVisual;
      if (contentSwitch) self.dropStaleSpeechForSwitch();
      const preempt =
        autoRound &&
        Date.now() - self.lastMediaPreemptAt >= 4_000 &&
        (contentSwitch || (visualChanged && self.holdRemainingMs('media') <= 0));
      if (busy && !preempt) return;
      if (!preempt) {
        if (self.companionCooldownActive('media')) return;
        if (self.holdRemainingMs('media') > 0) return;
      }
      self.setCompanionPreparing('media', true);
      claimed = true;
      const looksLikeSong = self.nowPlayingLooksLikeSong(now);
      let recognizedSong: RecognizedSong | null = null;
      if (isNew && !looksLikeSong && !preempt) {
        const sameRecognizeKey = self.lastRecognizeKey === key;
        const recognizeStale = Date.now() - self.lastRecognizeAt >= MEDIA_RECOGNIZE_REFRESH_MS;
        if (sameRecognizeKey && self.lastRecognizedSong && !recognizeStale) {
          recognizedSong = self.lastRecognizedSong;
        } else if (!sameRecognizeKey || recognizeStale) {
          // 播放器标题不是歌名（直播、抖音页面等）：听一段系统声音，用 Shazam 指纹识别真实歌名。
          self.lastRecognizeKey = key;
          self.lastRecognizeAt = Date.now();
          if (self.isConversationBusy()) return;
          const found = await self.recognizeSongFromAudio();
          if (!self.host || !self.settings.mediaEnabled || !self.settings.mediaCompanion) return;
          if (self.isConversationBusy()) return;
          self.lastRecognizedSong = found;
          recognizedSong = found;
        } else {
          recognizedSong = self.lastRecognizedSong;
        }
      } else if (looksLikeSong) {
        self.lastRecognizeKey = key;
        self.lastRecognizedSong = null;
      } else {
        // 同一段视频/直播的画面变化事件：不为了每次画面变化都重新识曲，沿用还在有效期内的识曲结果。
        recognizedSong =
          self.lastRecognizeKey === key && Date.now() - self.lastRecognizeAt < MEDIA_RECOGNIZE_REFRESH_MS
            ? self.lastRecognizedSong
            : null;
      }
      const songLike = looksLikeSong || Boolean(recognizedSong);
      const mediaKind = self.nowPlayingKind(now, recognizedSong);
      const kindLine =
        mediaKind === 'live'
          ? '媒体类型：直播（实时进行中，不是录播视频）'
          : mediaKind === 'song'
            ? '媒体类型：音乐'
            : '媒体类型：视频（录播或短视频，不是直播）';
      const effectiveNow: NowPlaying = recognizedSong
        ? { ...now, title: recognizedSong.title, artist: recognizedSong.artist, album: '', positionSeconds: 0 }
        : now;
      let lyricBlock = '';
      let foundLyric = false;
      if (songLike) {
        const found = await self.findNowPlayingLyrics(effectiveNow);
        if (found?.lyric) {
          foundLyric = true;
          if (recognizedSong) {
            lyricBlock = `歌词来源：${formatSong(found.song)}\n歌词节选：${clip(found.lyric.plain.replace(/\s+/g, ' '), 500)}`;
          } else {
            const at = currentLyricAt(found.lyric.raw, now.positionSeconds);
            lyricBlock = at
              ? `歌词来源：${formatSong(found.song)}\n当前歌词：${at.current || '（间奏）'}${at.next ? `\n下一句：${at.next}` : ''}`
              : `找到了这首歌的歌词（暂时没有时间轴）。`;
          }
        }
      }
      if (songLike && !foundLyric) {
        lyricBlock = '没有查到这首歌的歌词（可能是纯音乐/伴奏，或者歌词库没收录）：别因此当成视频，也别硬编歌词。';
      }
    const videoLike = self.mediaVideoLike(mediaKind, foundLyric);
    const visualTrigger = visualChanged && videoLike;
    const sinceMediaShot = Date.now() - self.lastMediaScreenshotAt;
    if (videoLike && !visualTrigger && !preempt && sinceMediaShot < MEDIA_SCREENSHOT_INTERVAL_MS) {
      // 视频/直播没有画面变化、也没到兜底看屏时间：中间由听声照常陪着。
      return;
    }
    if (videoLike && visualTrigger && !preempt && sinceMediaShot < VISION_MIN_PUSH_GAP_MS) {
      // 画面变化抓拍至少隔约 10 秒，避免画面一直动时连续刷屏。
      return;
    }
    let videoBlobs: BlobInput[] | undefined;
    let screenshotTaken = false;
    let screenshotOcrText = '';
    if (
      self.settings.companionScreen &&
      (preempt || visualTrigger || Date.now() - self.lastMediaScreenshotAt >= MEDIA_SCREENSHOT_INTERVAL_MS)
    ) {
      try {
        const frame = await self.captureScreenFrame(1600);
        if (self.host.modelFacts.accepts('image/jpeg')) {
          videoBlobs = [{
            bytes: frame.bytes,
              mime: 'image/jpeg',
              name: 'concierge-media-screen.jpg',
              fallbackText: '当前屏幕截图（可能是播放器、桌面、视频或直播画面，可能包含字幕和弹幕）。',
            }];
          screenshotTaken = true;
          self.lastMediaScreenshotAt = Date.now();
          screenshotOcrText = await self.ocrScreenFrame(frame, 60);
        }
        } catch {
          // Screen capture is best-effort; fall back to the text/lyric context.
        }
      }
      const liveVideoPrompt =
        '已附当前屏幕截图。这是直播（实时进行中，不是录播视频）。开口前先看清楚画面、想清楚就接（不用反复推演；需要就查一查），再把结论随口说出来；同一次输出里把 pet_say（说一两句）和 end_turn 两个工具调用一起给出，别等 pet_say 返回后再单独调 end_turn。像跟熟人一起看直播：聊此刻真正注意到的一点、你的感受或小吐槽（十几到几十个字）就够；别猜接下来剧情、别当录播解说、别说换下一集/快进，不要复述弹幕字幕、不要报在线人数或进度、不总结；截图里没有的别编。开头用贴合语气的【happy】/【smug】等表情，不要写【thinking】。';
      const recordedVideoPrompt =
        '已附当前屏幕截图。这是视频（录播或短视频，不是直播）。开口前先看清楚画面、想清楚就接（不用反复推演；需要就查一查），再把结论随口说出来；同一次输出里把 pet_say（说一两句）和 end_turn 两个工具调用一起给出，别等 pet_say 返回后再单独调 end_turn。像跟熟人一起看视频：说自己的感受、联想或一个小吐槽（十几到几十个字），偶尔带一个真注意到的小细节；别当解说、不要复述弹幕/字幕、不要报进度或总结，也别每次都科普或发问；截图里没有的别编，别把它说成直播。开头用贴合语气的【happy】/【smug】等表情，不要写【thinking】。';
      const liveOrVideo = mediaKind === 'live' ? '直播（实时进行中，不是录播视频）' : '视频（录播或短视频，不是直播）';
      const mediaStaleLine =
        self.mediaSessionStale && videoLike
          ? screenshotTaken
            ? '系统媒体会话的标题/进度停住没更新，可能已经换了内容；这是刚拍的当前屏幕截图，请以截图里真正的画面和当前听到的内容为准，别按旧标题或刚才聊的话题接。'
            : '系统媒体会话的标题/进度停住没更新，可能已经换了内容；请以当前听到的内容为准，别按旧标题或刚才聊的话题接。'
          : '';
    const mediaRepeatLine =
        self.recentMediaCommentCount >= 2
          ? `这同一首/同一个视频已经陪聊过 ${self.recentMediaCommentCount - 1} 次：别重复之前说过的句式、歌词解读或感叹，这次换个新角度，或只轻轻补一句；别每次都先念一句歌词再解释；「喵呜」只是偶尔用，别每句结尾都加。`
        : '';
    const ocrMediaHint = screenshotOcrText && videoLike
      ? '下面附了本机屏幕 OCR 文字（可能有错字）：直播右侧聊天栏、或画面上飘过的短句可能是弹幕，可以从中挑一两条自然接话；界面按钮、设置项、视频字幕不要当成弹幕；读不通/看不清就别念，也别编。'
      : '';
      const prompt = videoLike
        ? screenshotTaken
          ? mediaKind === 'live'
            ? liveVideoPrompt
            : recordedVideoPrompt
          : `没附上可用截图，别假装看见；可以想一下，需要就查一查；这是${liveOrVideo}；同一次输出里把 pet_say（随口问或聊一两句）和 end_turn 两个工具调用一起给出，别分两轮。不要写【thinking】。`
        : recognizedSong
          ? mediaKind === 'live'
            ? '这是直播里正在放的一首歌（从系统声音识曲听到，媒体标题可能不是歌名）。可以想一下，需要就查一查；同一次输出里把 pet_say（随口聊一两句）和 end_turn 两个工具调用一起给出，别分两轮：像旁边一起听歌的熟人，说说自己的感觉、联想或一个小吐槽；别每次都先念一句歌词再解释，别写乐评/科普、别念歌词清单、别每句都发问；这是直播，别当录播视频猜剧情/说换下一集。开头用【happy】等自然表情，不要写【thinking】。'
            : '这是从系统声音识曲听到的歌（媒体标题可能不是歌名）。可以想一下，需要就查一查；同一次输出里把 pet_say（随口聊一两句）和 end_turn 两个工具调用一起给出，别分两轮：像旁边一起听歌的熟人，说说自己的感觉、联想或一个小吐槽；别每次都先念一句歌词再解释，别写乐评/科普、别念歌词清单、别每句都发问。开头用【happy】等自然表情，不要写【thinking】。'
          : '可以想一下，需要就查一查；同一次输出里把 pet_say（随口接一两句）和 end_turn 两个工具调用一起给出，别分两轮：像听歌时坐旁边的朋友，说说自己的感觉或小吐槽；别每次都先念一句歌词再解释，别复述整句歌词、别报歌名歌手、别写乐评科普，也别每句都问问题。开头用【happy】等自然表情，不要写【thinking】。';
    const lines = [
        `【陪听陪看】${self.userLabel()}正在播放音乐或视频。`,
        `正在播放：${now.title}${now.artist ? ` — ${now.artist}` : ''}${now.album ? `《${now.album}》` : ''}`,
        kindLine,
        isNew
          ? '这是新换的内容（不是同一段视频里的画面变化）：只聊现在这段，不要提上一个视频/上一首歌的人物、画面或情节，也不要延续上一条回复；之前聊过的视频、歌曲和你说过的话都作废，不要再提，也不要接着上一句说。'
          : '',
        visualTrigger && !isNew
          ? '这是同一段视频/直播里刚出现明显变化的画面（实时画面分析抓拍，不是换了内容）：根据当前画面和听到的声音自然反应，别当新视频重头介绍，也别重复刚才说过的。'
          : '',
        mediaStaleLine,
        mediaRepeatLine,
        ocrMediaHint,
        screenshotOcrText,
        screenshotTaken ? SELF_ON_SCREEN_RULE : '',
        recognizedSong
          ? `听歌识曲：系统声音识别到《${recognizedSong.title}》${recognizedSong.artist ? ` — ${recognizedSong.artist}` : ''}（Shazam 音频指纹，歌名可能和媒体会话标题不同）`
          : '',
        `进度：${formatClock(now.positionSeconds)} / ${formatClock(now.durationSeconds)}`,
      lyricBlock,
      self.replyLanguageRule('media'),
      screenshotTaken && !videoLike
        ? '已附一张当前屏幕截图（兜底看一眼，可能只是播放器或桌面）：只作参考，仍以听到的声音/歌词为主，别做画面解说。'
        : '',
      prompt,
        '不要提这条提醒，也不要说“检测到你在听/看”。',
      ].filter(Boolean);
      // 截图/OCR/识曲期间用户可能已经开始聊天：即使用了 preempt，也只允许打断仍在进行的自动轮，绝不抢用户这一轮。
      if (self.isConversationBusy() && !(preempt && self.inFlightAutoTurn())) return;
      // 新内容（换歌/换视频）：旧内容的音频还在缓冲或转写就作废，别按旧内容接话。
      if (isNew) self.dropAudioForContentSwitch();
      try {
        await self.host.pushEvent(
          {
            type: 'concierge.media',
            ts: new Date().toISOString(),
            source: self.id,
            origin: 'external',
            ephemeral: true,
            senderKey: 'concierge.media-companion',
            text: lines.join('\n'),
            ...(videoBlobs ? { blobs: videoBlobs } : {}),
            meta: {
              title: now.title,
              artist: now.artist,
              album: now.album,
              positionSeconds: now.positionSeconds,
              screenshot: screenshotTaken,
              kind: mediaKind,
              trigger: isNew ? 'content' : 'visual-change',
              ...(recognizedSong
                ? { recognized: { title: recognizedSong.title, artist: recognizedSong.artist, provider: recognizedSong.provider } }
                : {}),
            },
          },
    { trigger: preempt ? 'preempt' : 'flush' },
  );
  if (preempt) self.lastMediaPreemptAt = Date.now();
  // 不管旧轮是否已经结束，只要递出了新内容/新画面，旧视频还在排队或正在读的自动陪聊就作废。
  self.dropStaleSpeechForSwitch();
  self.markCompanionEventPushed('media');
  const mediaLabel = `${effectiveNow.title}${effectiveNow.artist ? ` — ${effectiveNow.artist}` : ''}`;
  self.recordScreen(mediaLabel);
        const switchedFromPrevious =
          self.recentMediaTitle !== '' && self.recentMediaTitle !== mediaLabel;
        if (switchedFromPrevious) {
          self.previousMediaTitle = self.recentMediaTitle;
          self.mediaSwitchedAt = Date.now();
          self.recentAudioTexts = [];
          self.recentMediaCommentCount = 0;
        }
        self.recentMediaCommentCount += 1;
        self.recentMediaKey = key;
        self.recentMediaTitle = mediaLabel;
        self.recentMediaKind = mediaKind;
        self.recentMediaAt = Date.now();
        self.recentMediaVerifiedSong = recognizedSong
          ? `${recognizedSong.title}${recognizedSong.artist ? ` — ${recognizedSong.artist}` : ''}`
          : '';
        self.recentMediaLyricHint = lyricBlock ? clip(lyricBlock, 260) : '';
        self.lastMediaKey = key;
        if (visualSample && screenshotTaken) self.lastMediaVisionSample = visualSample;
        self.pendingMediaSwitch = false;
        self.lastMediaWasVideo = videoLike;
        self.lastMediaCommentAt = Date.now();
      } catch {
        self.lastMediaKey = '';
        self.lastMediaWasVideo = false;
        self.lastMediaCommentAt = 0;
      }
    } finally {
      if (claimed) self.setCompanionPreparing('media', false);
      self.mediaPolling = false;
      if (self.host && self.settings.mediaEnabled && self.settings.mediaCompanion && !self.isConversationBusy()) {
        self.scheduleMediaCompanion();
      }
    }
  }

export function dropAudioForContentSwitchImpl(self: ConciergeWorld): void {
    self.audioContentEpoch += 1;
    self.audioChunks = [];
    self.audioBytes = 0;
    self.audioSilenceBytes = 0;
    self.clearAudioPreroll();
  }

export function resetMediaContentContextImpl(self: ConciergeWorld, now: number, key: string, label: string, kind: 'live' | 'video' | 'song' | ''): void {
    self.lastRecognizeKey = '';
    self.lastRecognizedSong = null;
    self.lastRecognizeAt = 0;
    self.recentAudioTexts = [];
    self.recentMediaCommentCount = 0;
    self.recentMediaVerifiedSong = '';
    self.recentMediaLyricHint = '';
    if (self.recentMediaTitle && self.recentMediaTitle !== label) {
      self.previousMediaTitle = self.recentMediaTitle;
      self.mediaSwitchedAt = now;
    }
    self.recentMediaKey = key;
    self.recentMediaTitle = label;
    self.recentMediaKind = kind;
    self.recentMediaAt = now;
    // 旧画面可能还是上一个视频的：作废缓存的实时画面，下一次听声/弹幕需要时再抓新的。
    self.recentVisionFrame = null;
    // 还没递出去的旧弹幕候选也别再递了，免得新视频开口还在接旧弹幕。
    self.pendingDanmaku = [];
  // 旧视频/旧歌最后几秒的音频还在缓冲或转写：立刻作废，别等它转写完再按旧内容接话。
  self.dropAudioForContentSwitch();
  // 旧视频/旧歌还在排队或正在读的自动朗读也立刻作废，别让旧内容的声音在新内容里继续说。
  self.dropStaleSpeechForSwitch();
  }

export async function pollMediaVisionFallbackImpl(self: ConciergeWorld): Promise<void> {
    if (!self.host || !self.settings.companionScreen || !self.host.modelFacts.accepts('image/jpeg')) return;
    if (self.proactivity() === 'quiet') return;
    const busy = self.isConversationBusy();
    // 用户在聊天：不打扰。自动陪聊轮在途时仍继续采样——换视频要能打断旧回复。
    const autoRound = busy && self.inFlightAutoTurn();
    if (busy && !autoRound) return;
    let fg: ForegroundState | null = null;
    try {
      fg = await self.desktop.readForegroundState();
    } catch {
      return;
    }
  if (!fg || !fg.active || isGameForeground(fg)) return;
  const proc = fg.process.trim().toLowerCase();
  const title = fg.title || '';
  if (!isVideoAppForeground(fg)) {
  self.lastMediaFallbackKey = '';
  self.lastMediaFallbackSample = null;
  // 离开视频应用：旧视频的媒体上下文（最近识别到的媒体、是否视频场景）立刻作废，别再拿旧视频当当前内容；
  // 下次打开抖音等应用时重新从视频开始判断（不会因为旧的 video 标记把直播窗口评论一直挡住）。
  if (self.recentMediaKind === 'video') {
    self.recentMediaKind = '';
    self.recentMediaTitle = '';
    self.recentMediaKey = '';
    self.recentMediaAt = 0;
    self.previousMediaTitle = '';
    self.mediaSwitchedAt = 0;
    self.recentMediaVerifiedSong = '';
    self.recentMediaLyricHint = '';
    self.backgroundMusicAt = 0;
  }
  return;
  }
  const key = `${proc}\u0000${title}`;
  if (key !== self.lastMediaFallbackKey) {
  self.lastMediaFallbackKey = key;
  self.lastMediaFallbackSample = null;
  self.lastMediaFallbackSampleAt = 0;
  }
  // 抖音等不报告媒体会话的视频应用在前台：尽快标记为视频场景（不必等第一次递出画面事件），
  // 这样直播窗口评论会马上暂停，不会在这十几秒里把视频界面当直播评论读。
  if (self.recentMediaKind !== 'video' || self.recentMediaTitle !== (title || fg.process || '前台窗口')) {
    self.recentMediaKind = 'video';
    self.recentMediaTitle = title || fg.process || '前台窗口';
    self.recentMediaKey = '';
    self.recentMediaAt = Date.now();
    self.recentMediaVerifiedSong = '';
    self.recentMediaLyricHint = '';
    self.lastRecognizedSong = null;
    self.lastRecognizeKey = '';
    self.lastRecognizeAt = 0;
    self.mediaSwitchedAt = 0;
    self.previousMediaTitle = '';
  }
  const now = Date.now();
    if (now - self.lastMediaFallbackSampleAt < VISION_SAMPLE_INTERVAL_MS) return;
    self.lastMediaFallbackSampleAt = now;
    let sample: ScreenSample;
    try {
      sample = await self.desktop.captureSample(32);
    } catch {
      return;
    }
    const change = compareScreenSamples(self.lastMediaFallbackSample, sample);
    if (isBlankScreenSample(sample)) {
      // 白屏/黑屏/加载占位（换视频的转场）：不当作当前画面递出去，也把旧画面作废，免得被当成"当前屏幕"。
      self.recentVisionFrame = null;
      return;
    }
    const fallbackDue = now - self.lastMediaScreenshotAt >= MEDIA_SCREENSHOT_INTERVAL_MS;
    if (!change.changed && !fallbackDue) return;
    if (busy && !change.changed) return;
    // 画面变化够大（换了一个视频/场景）：不管在不在自动陪聊间隔内，都立刻停掉旧自动朗读；
    // 自动轮在途时也允许打断旧一轮（不受自动陪聊间隔限制），带着新画面重新问，避免旧视频的回复冒出来。
    const majorChange = change.changed && (change.score >= SCENE_SWITCH_MEAN || change.changedRatio >= SCENE_SWITCH_RATIO);
    if (majorChange) self.dropStaleSpeechForSwitch();
    const preempt =
      autoRound &&
      change.changed &&
      now - self.lastMediaPreemptAt >= 4_000 &&
      (majorChange || self.holdRemainingMs('media') <= 0);
    if (!preempt) {
      if (now - self.lastMediaScreenshotAt < VISION_MIN_PUSH_GAP_MS) return;
      if (self.preparingKinds.has('media')) return;
      if (self.companionCooldownActive('media') || self.holdRemainingMs('media') > 0) return;
    }
    self.setCompanionPreparing('media', true);
    try {
      let frame: ScreenFrame;
      try {
        frame = await self.captureScreenFrame(1600);
      } catch {
        return;
      }
      // 抓图期间用户可能已经开始聊天：自动陪聊让路（仍在进行的自动轮才允许被 preempt 重问）。
      if (self.isConversationBusy() && !(preempt && self.inFlightAutoTurn())) return;
      const trigger = change.changed ? 'visual-change' : 'fallback';
      const appLabel = title || fg.process || '前台窗口';
      const lines = [
        `【陪看 · 实时画面分析】前台是「${appLabel}」（视频/直播类应用），系统媒体会话没有报告正在播放什么，但已附刚抓的屏幕画面。`,
        '先看画面判断现在放的是什么：是视频、直播、游戏、音乐播放器/歌曲封面，还是别的桌面内容；再想一下（需要就查一查）。同一次输出里把 pet_say（随口说一两句）和 end_turn 两个工具调用一起给出，别分两轮。像坐在旁边一起看的朋友：说说你注意到的画面、感受或小吐槽；别做逐帧解说、别播报进度、别编画面里没有的东西，也别猜歌名或把画面里的内容硬说成正在播放的歌曲。',
        '这是刚抓的新画面（可能已经换到下一个视频）：只根据这一张图和下面的文字回应；之前聊过的视频、人物、情节和你说过的话都作废，不要再提，也不要接着上一句说。',
        SELF_ON_SCREEN_RULE,
        self.replyLanguageRule('media'),
        '不要提这条提醒，也不要说“检测到你在看”。',
      ];
      await self.host.pushEvent(
        {
            type: 'concierge.media',
            ts: new Date().toISOString(),
            source: self.id,
            origin: 'external',
          ephemeral: true,
          senderKey: 'concierge.media-companion',
          text: lines.join('\n'),
          blobs: [
            {
              bytes: frame.bytes,
              mime: 'image/jpeg',
              name: 'concierge-media-screen.jpg',
              fallbackText: '当前屏幕截图（实时画面分析）。',
            },
          ],
          meta: {
            title: appLabel,
            kind: 'video',
            trigger,
            screenshot: true,
            source: 'vision-fallback',
          },
        },
        { trigger: preempt ? 'preempt' : 'flush' },
      );
      if (preempt) self.lastMediaPreemptAt = Date.now();
      // 新画面递出后，旧视频还在排队或正在读的自动陪聊作废。
      self.dropStaleSpeechForSwitch();
      self.markCompanionEventPushed('media');
      self.lastMediaFallbackSample = sample;
      self.lastMediaScreenshotAt = Date.now();
      // 前台是视频/直播类应用且没有媒体会话时按视频处理：让屏幕弹幕恢复工作、直播窗口评论暂停，避免把视频右侧画面误读成直播评论。
      self.recentMediaKind = 'video';
      self.recentMediaTitle = appLabel;
      self.recentMediaAt = Date.now();
    } finally {
      self.setCompanionPreparing('media', false);
    }
  }
