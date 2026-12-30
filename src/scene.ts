/** 前台场景自动识别：判断前台是游戏、视频、直播还是音乐，供各陪聊模块自动切换模式。 */
import { isGameForeground, type ForegroundState } from './game.ts';

export type SceneKind = 'game' | 'video' | 'live' | 'music' | 'other';

export interface SceneInfo {
  kind: SceneKind;
  /** 场景标识：只有种类 / 应用 / 窗口变了才触发切换；other 固定空串，避免在普通窗口之间切来切去。 */
  key: string;
  process: string;
  title: string;
  /** 给 Coo 和面板看的应用名：窗口标题优先，其次进程名。 */
  label: string;
  at: number;
}

export interface SceneInputs {
  /** 由 foregroundLiveKey() 算出的前台直播窗口标记；空串表示不是直播窗口。 */
  liveKey?: string;
  /** 最近一次陪看 / 媒体识别到的内容类型；抖音观看端据此区分录播视频与直播。 */
  recentMediaKind?: 'live' | 'video' | 'song' | '';
  now?: number;
}

const BROWSER_PROCESS = /^(msedge|chrome|firefox|brave|opera)/;

/** 音乐播放器进程名（Windows 上常见客户端的进程名）。 */
const MUSIC_PROCESS_NAMES = [
  'qqmusic',
  'cloudmusic',
  'spotify',
  'kugou',
  'kwmusic',
  'itunes',
  'applemusic',
  'foobar2000',
  'aimp',
  'lx-music',
  'lxmusic',
  'listen1',
  'yesplaymusic',
  'musicfree',
  'qishui',
  'sodamusic',
  'migu',
  'ttplayer',
  'muyu',
];

/** 音乐窗口标题特征（浏览器里的在线音乐页，或进程名认不出的音乐客户端）。 */
const MUSIC_TITLE =
  /QQ音乐|网易云音乐|酷狗音乐|酷我音乐|Spotify|Apple\s*Music|iTunes|汽水音乐|咪咕音乐|YouTube\s*Music|洛雪音乐|MusicFree|Listen1|YesPlayMusic|千千静听|沐语|Muyu/i;

/** 视频类客户端进程。 */
const VIDEO_PROCESS =
  /douyin|抖音|bilibili|哔哩哔哩|iqiyi|爱奇艺|youku|优酷|mgtv|芒果|tencentvideo|腾讯视频|qqlive|kuaishou|快手|ixigua|西瓜视频|youtube|netflix|twitch|vlc|mpv|potplayer|pptv|sohuvideo|搜狐视频/i;

/** 浏览器里视频 / 直播页的窗口标题特征（沿用陪看兜底的判定）。 */
const BROWSER_VIDEO_TITLE =
  /抖音|douyin|tiktok|bilibili|哔哩哔哩|直播|视频|youtube|netflix|爱奇艺|优酷|腾讯视频|芒果|twitch/i;

export function sceneLabel(kind: SceneKind): string {
  if (kind === 'game') return '游戏';
  if (kind === 'video') return '视频';
  if (kind === 'live') return '直播';
  if (kind === 'music') return '音乐';
  return '其他';
}

/** 该场景对应的陪聊模式说明（给 Coo 的工具结果用）。 */
export function sceneModeName(kind: SceneKind): string {
  if (kind === 'game') return '游戏陪伴（实时画面）';
  if (kind === 'video') return '陪看（视频画面 / 整屏弹幕）';
  if (kind === 'live') return '直播陪伴（直播窗口评论）';
  if (kind === 'music') return '听歌（歌词 / 识曲）';
  return '无自动陪聊';
}

export function isBrowserProcess(processName: string): boolean {
  return BROWSER_PROCESS.test(processName.trim().toLowerCase());
}

/** 前台是不是视频/直播类应用（抖音、B站、爱奇艺、播放器，或浏览器里的视频/直播页）。 */
export function isVideoAppForeground(fg: ForegroundState | null | undefined): boolean {
  if (!fg || !fg.active) return false;
  const proc = fg.process.trim().toLowerCase();
  const title = fg.title || '';
  if (VIDEO_PROCESS.test(proc)) return true;
  if (BROWSER_PROCESS.test(proc) && BROWSER_VIDEO_TITLE.test(title)) return true;
  return false;
}

export function isMusicProcess(processName: string): boolean {
  const proc = processName.trim().toLowerCase();
  return MUSIC_PROCESS_NAMES.some((name) => proc === name || proc.startsWith(name));
}

/**
 * 直播窗口标记：前台窗口若是「直播窗口」（直播伴侣 / 直播姬、抖音、B站桌面端直播间、浏览器直播页）返回对应标记，否则空串。
 * 抖音观看端只看进程（标题里带「抖音」的其它窗口不算）；直播 / 录播由 recentMediaKind 再分。
 */
export function foregroundLiveKeyOf(processName: string, title: string): string {
  const proc = processName.trim().toLowerCase();
  if (/直播伴侣|直播姬|直播助手|livehime/.test(proc)) return 'live-app';
  if (/douyin|抖音/.test(proc)) return 'douyin';
  if (/哔哩哔哩|bilibili/.test(proc) && /直播间|直播姬|直播伴侣|桌面端直播/.test(title)) return 'bili-live';
  if (BROWSER_PROCESS.test(proc) && /直播/.test(title) && /bilibili|哔哩哔哩|抖音|douyin/.test(title)) {
    return 'browser-live';
  }
  return '';
}

/** 根据前台窗口 + 最近媒体类型判断当前场景。 */
export function classifyForegroundScene(fg: ForegroundState | null, inputs: SceneInputs = {}): SceneInfo {
  const now = inputs.now ?? Date.now();
  if (!fg || !fg.active) {
    return { kind: 'other', key: '', process: '', title: '', label: '', at: now };
  }
  const process = (fg.process || '').trim();
  const proc = process.toLowerCase();
  const title = (fg.title || '').trim();
  const label = title || process || '未知应用';
  const make = (kind: SceneKind): SceneInfo => ({
    kind,
    key: kind === 'other' ? '' : `${kind}\u0000${proc}\u0000${title}`,
    process,
    title,
    label,
    at: now,
  });
  if (isGameForeground(fg)) return make('game');
  const browser = BROWSER_PROCESS.test(proc);
  if (!browser && isMusicProcess(proc)) return make('music');
  const liveKey = inputs.liveKey ?? '';
  if (liveKey) {
    // 抖音观看端：陪看 / 媒体已确认正在放录播视频 → 视频场景；直播、歌曲或尚未确认 → 直播场景（交给直播窗口评论）。
    if (liveKey === 'douyin' && inputs.recentMediaKind === 'video') return make('video');
    return make('live');
  }
  if (browser) {
    const videoPlatform = /抖音|douyin|tiktok|bilibili|哔哩哔哩|youtube|netflix|twitch/i.test(title);
    // B站等视频站里的音乐视频仍算视频；没有视频站特征的「网易云音乐 / QQ音乐」网页才算音乐。
    if (MUSIC_TITLE.test(title) && !videoPlatform) return make('music');
    if (BROWSER_VIDEO_TITLE.test(title)) return make('video');
    return make('other');
  }
  if (VIDEO_PROCESS.test(proc)) return make('video');
  if (MUSIC_TITLE.test(title)) return make('music');
  return make('other');
}
