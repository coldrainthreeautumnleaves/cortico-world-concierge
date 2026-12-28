/** Concierge：一份全局记忆 + 一个知识库，整个 Coopanion 共用；本地索引 + 自动回忆。 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { appendFile, cp, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import type { Language } from 'cortico/core/language.ts';
import type {
  BlobInput,
  OutputTap,
  RunPhase,
  ToolDef,
  ToolOutcome,
  World,
  WorldHost,
  WorldStreamSocket,
  WorldWebUiDecl,
} from 'cortico/core/types.ts';
import {
  ConciergeStore,
  DOC_CONTENT_MAX_CHARS,
  DOC_TITLE_MAX_CHARS,
  MEMORY_MAX_CHARS,
  splitForMemory,
  type AutoMemoryState,
  type ConciergeSettings,
  type LifeState,
  type LiveWindowBinding,
  type MemoryEntry,
  type PendingMemoryTurn,
  type VectorIndexData,
} from './store.ts';
import {
  applyEmotionEvent,
  bondLevel,
  clockLabel as lifeClock,
  decayEmotion,
  dominantMoods,
  dreamLine,
  emotionSummary,
  formatRecentMoments,
  inClockWindow,
  proactiveBackoffFactor,
  proactiveDue,
} from './proactive.ts';
import {
  buildIndex,
  formatSearchResults,
  highlightTerms,
  searchIndex,
  type ConciergeIndex,
  type SearchHits,
} from './search.ts';
import { cosineSimilarity, embedTexts, type EmbeddingConfig } from './embeddings.ts';
import { DesktopController, keysToSendKeys, type ScreenFrame } from './desktop.ts';
import {
  buildDistillPrompt,
  distillTranscriptWithCoopanion,
  parseDistillOutput,
  type DistillResult,
} from './auto-distill.ts';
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
import {
  formatVideo,
  getDanmaku,
  getLiveDanmaku,
  getVideoInfo,
  getVideoSubtitles,
  parseBilibiliLink,
  parseLiveRoomId,
  searchVideos,
  type DanmakuResult,
  type VideoInfo,
} from './video.ts';
import { cleanSpeechText, interruptSpeech, speakText } from './tts.ts';
import { reviewDocument, reviewMedia } from './review.ts';
import {
  compareScreenSamples,
  isBlankScreenSample,
  isGameForeground,
  type ForegroundState,
  type ScreenSample,
} from './game.ts';
import {
  captureLoopbackWav16k,
  loadLoopbackCapture,
  pcmEnergy,
  pcmToWav16kMono,
  preferVerifiedTranscript,
  transcribeWav,
  type LoopbackHandle,
} from './audio.ts';
import { recognizeSongFromWav, type RecognizedSong } from './recognize.ts';
import { webSearch } from './web-search.ts';
import {
  danmakuAuthorNames,
  filterMovingScreenDanmaku,
  formatOcrForPrompt,
  likelyDanmakuLine,
  ocrImageBytes,
} from './ocr.ts';
import {
  DEFAULT_LIVE_CROP,
  LiveWindowWorker,
  type LiveCrop,
  type LiveWindowInfo,
  type LiveWindowTarget,
} from './live-capture.ts';
import {
  LiveCommentTracker,
  defaultLiveCropForWindow,
  detectLiveEndedPage,
  formatLiveCommentLine,
  liveKindLabel,
  normalizeLiveText,
  parseLiveComments,
  pickLiveWindowCandidate,
  weightOfLiveComment,
  type LiveCommentKind,
  type LiveWeights,
} from './live-comments.ts';
import { LiveCommentMemory } from './live-memory.ts';

const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
const PANEL_ID = 'notebook';
const COMPANION_PANEL_ID = 'companion';
const SYSTEM_PANEL_ID = 'system';
const MEDIA_PANEL_ID = 'media';
const VOICE_PANEL_ID = 'voice';
const GAME_PANEL_ID = 'game';
const PROACTIVE_PANEL_ID = 'proactive';
/** 主动陪伴（主动搭话 / 作息）的检查节奏（毫秒）。 */
const PROACTIVE_TICK_MS = 30_000;
const SEARCH_LIMIT = 5;
const EMBEDDING_KEY_NAME = 'CONCIERGE_EMBEDDING_KEY';
const ASR_KEY_NAME = 'CONCIERGE_ASR_KEY';
const SEMANTIC_MIN = 0.25;
const EMBEDDING_BATCH = 32;
const AUTO_MEMORY_MAX_TURNS = 40;
const AUTO_MEMORY_MAX_CHARS = 24_000;
const AUTO_MEMORY_IDLE_MINUTES = 30;
/** 记忆写入后的自动索引防抖：连续写入合并成一轮重建。 */
const AUTO_INDEX_DEBOUNCE_MS = 120;
const MEDIA_POLL_INTERVAL_MS = 800;
/** 抖音等标题固定的媒体：识曲结果每隔多久重新核对一次，避免换歌后还拿旧歌词套。 */
const MEDIA_RECOGNIZE_REFRESH_MS = 25_000;
/** 抖音直播/视频飘屏弹幕：在前台时约每 5 秒本地 OCR 一次，收集新出现的弹幕候选。 */
const DANMAKU_POLL_INTERVAL_MS = 5_000;
const DANMAKU_SEEN_TTL_MS = 45_000;
const DANMAKU_PENDING_MAX = 12;
const DANMAKU_PUSH_MAX = 6;
/** 弹幕要刚出现/还在屏幕上才接：最后一次在屏幕上看到超过 8 秒的旧候选直接丢掉，不事后补回。 */
const DANMAKU_FRESH_MS = 8_000;
/** 每个自动陪聊功能各自的最短间隔默认 0（不等待，有新的动静就马上递）；可在音视频面板调大当“安静模式”。 */
const DEFAULT_COMPANION_INTERVAL_SECONDS = 0;
/** 视频飘屏弹幕必须连续两帧间位置明显移动才算（字幕/PPT/界面字不动，会被丢掉）。 */
const DANMAKU_MOTION_STEP = 15;
const DANMAKU_MOTION_PREV_TTL_MS = 8_000;
/** 视频飘屏弹幕期间用更短间隔抓屏，才能在两帧内看到弹幕移动。 */
const DANMAKU_VIDEO_POLL_INTERVAL_MS = 1_200;
/** 绑定直播窗口读到的评论在互动栏里会停留一会儿：确认后最多等 15 秒就投递，保留“刚出现”的感觉。 */
const LIVE_WINDOW_PENDING_FRESH_MS = 15_000;
/** 听声按自然停顿收句：最长窗口；遇到静音可提前收（避免 2 秒窗口把句子从中间切断）。 */
const AUDIO_WINDOW_MS = 3_000;
const AUDIO_MIN_CAPTURE_MS = 800;
const AUDIO_SILENCE_GAP_MS = 350;
const AUDIO_SILENCE_CHUNK_ENERGY = 120;
const AUDIO_BYTES_PER_MS = (48_000 * 2 * 2) / 1000;
/** 冷却期间保留最近 2 秒作为前导，冷却一结束能接上正在说的句子；中间有 0.5 秒停顿就不带旧声音。 */
const AUDIO_PREROLL_MS = 2_000;
const AUDIO_PREROLL_SILENCE_MS = 500;
const GAME_POLL_INTERVAL_MS = 2_000;
/** 游戏在前台时更快轮询：约每 0.8 秒采一次低分辨率灰度画面，看画面有没有明显变化。 */
const GAME_ACTIVE_POLL_INTERVAL_MS = 800;
/** 所有陪聊功能共用：两次画面变化抓拍之间至少隔这么久，画面一直动也不会连续刷屏。 */
const VISION_MIN_PUSH_GAP_MS = 10_000;
/** 低分辨率画面采样间隔：约每 0.8 秒看一次画面有没有明显变化。 */
const VISION_SAMPLE_INTERVAL_MS = 800;
/** 视频/直播/音乐兜底看屏幕：自动最多约每 1 分钟看一次（用户叫它看时用 concierge_look）。 */
const MEDIA_SCREENSHOT_INTERVAL_MS = 60_000;
/** 游戏画面一直没有明显变化（或灰度采样失败）时，最多约每 1 分钟兜底看一眼。 */
const GAME_SCREENSHOT_INTERVAL_MS = 60_000;
/** 久别回来问候：键鼠空闲超过 5 分钟算离开；离开超过 10 分钟才在回来时主动问候（短时间离开不打扰）。 */
const AWAY_AFTER_MS = 5 * 60_000;
const AWAY_GREET_AFTER_MS = 10 * 60_000;
const AWAY_POLL_INTERVAL_MS = 15_000;
/** 桌宠「回应模式」→ 主动搭话积极程度：积极(all)=按面板间隔；默认(poke/自定义)=间隔×3（至少 10 秒）；安静(none)=完全不主动搭话。 */
const PROACTIVITY_DEFAULT_MULTIPLIER = 3;
const PROACTIVITY_DEFAULT_MIN_MS = 10_000;
const PROACTIVITY_QUIET_MS = 24 * 60 * 60 * 1000;
const PROACTIVITY_CACHE_MS = 3_000;
/** 前台游戏状态在这段时间内算新鲜：听声时用它判断听到的是不是游戏声音。 */
const GAME_CONTEXT_FRESH_MS = 10_000;
/** 常见音乐播放器 / 视频平台的媒体会话应用标识（只是辅助线索，因机器和安装方式而异）。 */
const MUSIC_APP_HINT =
  /muyu|qqmusic|qq\s*music|cloudmusic|netease|music\.163|网易云音乐|spotify|apple\s*music|applemusic|itunes|zunemusic|groove\s*music|kugou|酷狗|kuwo|酷我|sodamusic|汽水音乐|lx\s*music|lxmusic|listen1|foobar|aimp|winamp|musicbee|clementine|strawberry|deadbeef|dopamine|mediamonkey|wmplayer|music\b/i;
const VIDEO_APP_HINT =
  /bilibili|哔哩哔哩|douyin|抖音|tiktok|iqiyi|爱奇艺|qiyi|youku|优酷|mgtv|芒果|tencentvideo|腾讯视频|qqlive|kuaishou|快手|ixigua|西瓜视频|youtube|netflix|disney\+?|hulu|twitch|dailymotion|video\b/i;
/** 媒体会话标题只是视频站点 / 平台名，不是具体歌曲标题。 */
const SITE_MEDIA_TITLE =
  /^(抖音|哔哩哔哩|bilibili|youtube|腾讯视频|爱奇艺|优酷|芒果\s*tv|西瓜视频|微信)/i;
/** 标题只是音乐播放器 / 应用自己的名字（没有具体曲目）时，不能当歌名去搜歌词。 */
const GENERIC_MUSIC_APP_TITLE =
  /^(qq\s*music|qq音乐|网易云音乐|cloudmusic|酷狗音乐?|酷我音乐?|汽水音乐|apple\s*music|spotify|muyu|木鱼音乐?|音乐播放器)(\.exe)?(?:\s*[-—–·|｜].*)?$/i;
/** 没有歌手时，标题像纯音乐 / 器乐 / 原声，也更可能是音乐而不是视频。 */
const INSTRUMENTAL_TITLE_HINT =
  /纯音乐|纯音乐|instrumental|钢琴曲|钢琴版|轻音乐|伴奏|纯享|原声带|\bost\b|\bbgm\b|交响|协奏|奏鸣|萧邦|肖邦|贝多芬|莫扎特|巴赫|久石让|班得瑞/i;
const execFileAsync = promisify(execFile);

function sanitizeLiveCrop(input: unknown, fallback: LiveCrop = DEFAULT_LIVE_CROP): LiveCrop {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const x = Math.max(0, Math.min(0.95, num(raw.x, fallback.x)));
  const y = Math.max(0, Math.min(0.95, num(raw.y, fallback.y)));
  const width = Math.max(0.02, Math.min(1 - x, num(raw.width, fallback.width)));
  const height = Math.max(0.02, Math.min(1 - y, num(raw.height, fallback.height)));
  return { x, y, width, height };
}

const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};
const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv',
  '.wmv': 'video/x-ms-wmv',
};
const AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
};

export const CONCIERGE_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'concierge_search',
    description:
      '在用户的记忆和知识库里按关键词查一查。用户问起你以前知道的事、他的偏好，或者他让你存过的资料时，先用它查；查不到就照实说没记住，不要编。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '要查的关键词或那句话。' },
      },
      required: ['query'],
    },
  },
  {
    name: 'concierge_remember',
    description:
      '记下一条关于用户的事实或偏好。只记用户明确告诉你、值得长期记住的一句话；寒暄、一次性的请求和你自己的猜测不要记。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: `要记的一句话，最多 ${MEMORY_MAX_CHARS} 字。` },
      },
      required: ['text'],
    },
  },
  {
    name: 'concierge_add_knowledge',
    description:
      '把一份完整资料存进用户的记忆（知识库由全部记忆自动索引生成，不单独存资料）。内容要整份给出，不要先摘要；太长会按段落拆成多条记忆；title 可选，会作为第一条的开头。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: `资料标题，可不填；最多 ${DOC_TITLE_MAX_CHARS} 字。` },
        content: { type: 'string', description: `资料正文，整份原文；最多 ${DOC_CONTENT_MAX_CHARS} 个字符。` },
      },
      required: ['content'],
    },
  },
  {
    name: 'concierge_look',
    description:
      '看当前电脑屏幕，或看本地的一张图片、本地视频某一秒的画面。看屏幕时会同时返回本机 OCR 识别出的屏幕文字（含偏左/偏中/偏右的位置），可用来读直播聊天栏/弹幕、字幕和界面文字；如果附了截图也一起看，OCR 有错字时以画面为准。用户说“看看我的屏幕 / 这张图是什么意思 / 这个视频 / 弹幕在说什么 / 帮我看看哪里有问题”时用它。按实际看到的内容回答；看不清就说不清，不要编。',
    tags: ['read', 'snapshot'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        target: {
          type: 'string',
          enum: ['screen', 'file'],
          description: 'screen=当前整个屏幕（默认）；file=本地文件（图片或视频）',
        },
        path: { type: 'string', description: 'target=file 时的本地文件路径。' },
        at: { type: 'number', minimum: 0, description: '视频取第几秒的画面，默认 0。' },
      },
    },
  },
  {
    name: 'concierge_files',
    description:
      '查看这台电脑的本地文件：列目录，或读一个文本文件。用户让你找文件、看本机文档、看图片/视频在哪时用。图片和视频的内容用 concierge_look 看；这里只列目录和读文本。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'read'], description: 'list=列目录（默认）；read=读文本文件' },
        path: { type: 'string', description: '目录或文件路径；list 不填时列出用户主目录。' },
        limit: { type: 'integer', minimum: 1, maximum: 300, description: 'list 最多返回多少项，默认 200。' },
        maxChars: { type: 'integer', minimum: 100, maximum: 30000, description: 'read 最多返回多少字符，默认 12000。' },
      },
    },
  },
  {
    name: 'concierge_control',
    description:
      '操控这台电脑的鼠标和键盘：移动/点击/拖拽鼠标、滚动、输入文字、按快捷键。只有用户明确让你操作电脑时才用；必须先在「系统」标签打开「操控鼠标键盘」开关。坐标使用最近一次 concierge_look 屏幕截图的像素坐标。删除、发送、付款、登录/验证码等先让用户自己来或先征得同意。',
    tags: ['act'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['move', 'click', 'double_click', 'right_click', 'drag', 'scroll', 'type', 'key'],
        },
        x: { type: 'integer', minimum: 0, description: '截图里的横坐标' },
        y: { type: 'integer', minimum: 0, description: '截图里的纵坐标' },
        toX: { type: 'integer', minimum: 0, description: 'drag 的终点横坐标' },
        toY: { type: 'integer', minimum: 0, description: 'drag 的终点纵坐标' },
        text: { type: 'string', maxLength: 4000, description: 'action=type 时输入的文字' },
        keys: { type: 'string', description: 'action=key 时的按键，例如 ctrl+s、enter、ctrl+a delete' },
        amount: { type: 'integer', minimum: -30, maximum: 30, description: 'action=scroll 的格数，正数向下' },
      },
      required: ['action'],
    },
  },
  {
    name: 'concierge_system',
    description:
      '系统级操作：写入/追加/复制/移动/删除文件和文件夹、卸载应用、清理临时文件。必须先在「系统」标签用红色确认弹窗开启「系统级操作」，默认关闭。只在用户明确要求时使用；每次删除、覆盖、移动、卸载或清理前先在对话里说明具体对象和后果并得到用户确认。',
    tags: ['act'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['write', 'append', 'make_dir', 'copy', 'move', 'delete', 'uninstall_app', 'clean_temp'],
        },
        path: { type: 'string', description: '目标文件或文件夹的路径；copy/move 时为源路径' },
        to: { type: 'string', description: 'copy/move 的目标路径' },
        content: { type: 'string', maxLength: 2000000, description: 'write/append 的文本内容' },
        app: { type: 'string', description: 'uninstall_app 时要卸载的应用名' },
        id: { type: 'string', description: 'uninstall_app 时可选：winget 的精确应用 id' },
        olderThanDays: {
          type: 'number',
          minimum: 0,
          maximum: 365,
          description: 'clean_temp 时只清理超过多少天的临时文件，默认 7',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'concierge_media',
    description:
      '音视频陪听陪看：搜歌/搜视频、取歌词、解析网易云音乐 / QQ音乐 / B站视频链接、读取视频信息/字幕/弹幕或B站直播间弹幕，读取这台电脑当前正在播放什么（音乐/视频/直播，now_playing 会标明媒体类型）、播到第几秒，也可以直接听系统声音识别正在放的歌（Shazam 音频指纹，不依赖播放器标题）。用户说“现在放的什么歌/视频 / 陪我听歌 / 陪我看看这个视频 / 这首歌好听吗 / 这歌词、字幕或弹幕什么意思 / 这个直播在聊什么 / 搜一下某首歌或视频”时用它；媒体标题只是抖音/直播站点名、用户问真实歌名时用 recognize。拿到歌曲、歌词、视频画面、字幕或弹幕之后，要像真人朋友一样有情绪地回应：觉得好听/好看就真心夸，不对味就吐槽，也可以接歌词/字幕/弹幕聊、开玩笑或安慰；不要只报工具结果，不要机械念清单。直播是实时的，别当录播猜剧情或说快进；视频不是直播，别叫错。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['now_playing', 'search_music', 'lyrics', 'search_video', 'parse', 'danmaku', 'subtitles', 'live_danmaku', 'recognize'],
          description: 'now_playing=当前播放和歌词进度；search_music=搜歌；lyrics=取歌词；search_video=搜B站视频；parse=解析网易云/QQ音乐/B站分享链接；danmaku=读B站视频弹幕；subtitles=读B站视频字幕；live_danmaku=读B站直播间弹幕；recognize=听系统声音识曲（Shazam，不依赖媒体标题，约 8 秒）',
        },
        query: { type: 'string', description: '歌名、歌手、视频关键词或歌词片段；lyrics 不填时取当前正在播放歌曲的歌词' },
        url: { type: 'string', description: '网易云音乐、QQ 音乐、B站视频链接 / BV 号、B站直播间链接或房间号（parse / lyrics / danmaku / subtitles / live_danmaku 时用）' },
        platform: { type: 'string', enum: ['netease', 'qq'], description: '可选：只搜某个平台' },
        songId: { type: 'string', description: '可选：搜索结果的 id（网易云）或 mid（QQ）' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '搜索返回多少条（默认 6）；danmaku 返回多少条（默认 30）' },
        at: { type: 'number', minimum: 0, description: 'danmaku 用：要读视频第几秒附近的弹幕；不填就均匀抽样全片弹幕' },
        window: { type: 'number', minimum: 1, maximum: 120, description: 'danmaku 用：at 前后多少秒，默认 8 秒' },
      },
      required: ['action'],
    },
  },
  {
    name: 'concierge_review',
    description:
      '只读检查本地文档或音视频剪辑素材：action=document 看 Markdown/文本的结构、标题和待办/未闭合代码块；action=media 用 ffprobe 检查时长、分辨率、音轨和字幕轨。用户让你检查文档/视频、看看哪里要注意时用它。要修改或整理文件必须先把建议说清楚并得到用户同意，再用 concierge_system 动手。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['document', 'media'], description: 'document=文本/Markdown 文档；media=音视频文件' },
        path: { type: 'string', description: '要检查的本地文件路径' },
      },
      required: ['action', 'path'],
    },
  },
  {
    name: 'concierge_web_search',
    description:
      '联网搜一下网页（百度搜索结果摘要）。聊到不熟的歌/歌手/影视/游戏/梗/常识，想补一句来龙去脉或核对信息时用它查一下，再用一两句口语自然聊，别把整页念出来；搜不准或没查到就照实说没查到，别编。搜索结果可能不完整，引用前先核对。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '要搜的关键词或问题；具体一点，比如「告五人 给你一瓶魔法药水 创作背景」' },
        limit: { type: 'integer', minimum: 1, maximum: 8, description: '返回几条摘要，默认 5' },
      },
      required: ['query'],
    },
  },
];

/** 按工具名取声明，避免依赖数组下标（改顺序就不会错位）。 */
const TOOL_DECL_BY_NAME: Readonly<Record<string, Omit<ToolDef, 'handler'>>> = Object.fromEntries(
  CONCIERGE_TOOL_DECLS.map((decl) => [decl.name, decl]),
);

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function isChinese(language?: Language): boolean {
  return !language || language === 'zh' || language === 'zh-Hant';
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function textDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function autoMemoryIdleMs(): number {
  const override = Number(process.env.CONCIERGE_AUTO_MEMORY_IDLE_MS);
  return Number.isFinite(override) && override > 0 ? override : AUTO_MEMORY_IDLE_MINUTES * 60 * 1000;
}

function mediaPollIntervalMs(): number {
  const override = Number(process.env.CONCIERGE_MEDIA_POLL_MS);
  return Number.isFinite(override) && override > 0 ? override : MEDIA_POLL_INTERVAL_MS;
}

function audioWindowMs(): number {
  const override = Number(process.env.CONCIERGE_AUDIO_WINDOW_MS);
  return Number.isFinite(override) && override > 0 ? override : AUDIO_WINDOW_MS;
}

/** 一段待蒸对话按插件的方式拼成文本：从新到旧塞进预算；单轮过大时保留最新的部分。 */
function renderAutoMemoryTurns(turns: PendingMemoryTurn[]): { text: string; count: number } {
  let text = '';
  let count = 0;
  for (const turn of turns) {
    const parts: string[] = [];
    if (turn.user.trim()) parts.push(`用户：${turn.user.trim()}`);
    if (turn.assistant.trim()) parts.push(`助手：${turn.assistant.trim()}`);
    const part = parts.join('\n\n');
    if (!part) continue;
    const next = text ? `${text}\n\n${part}` : part;
    if (next.length <= AUTO_MEMORY_MAX_CHARS) {
      text = next;
      count += 1;
      continue;
    }
    if (count === 0) {
      const marker = '（前文省略）\n';
      return { text: marker + part.slice(-(AUTO_MEMORY_MAX_CHARS - marker.length)), count: 1 };
    }
    break;
  }
  return { text, count };
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function resolveFfmpeg(): string {
  const configured = process.env.FFMPEG_PATH?.trim();
  if (configured && existsSync(configured)) return configured;
  if (process.platform === 'win32') {
    for (const candidate of ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe']) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'ffmpeg';
}

function looksLikeText(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, 4096);
  for (let i = 0; i < end; i += 1) {
    if (bytes[i] === 0) return false;
  }
  return true;
}

export interface ConciergeWorldOptions {
  dataDir: string;
  secret?: (name: string) => string;
  storeSecret?: (name: string, value: string) => void;
}

export class ConciergeWorld implements World {
  readonly id = 'concierge';
  private readonly store: ConciergeStore;
  private host?: WorldHost;
  private settings: ConciergeSettings;
  private index: ConciergeIndex | null = null;
  private indexDirty = true;
  private readonly opts: ConciergeWorldOptions;
  /** 自动回忆 / 自动记忆各自处理到的最新用户消息 cursor。 */
  private lastRecallCursor = -1;
  private lastMemoryCursor = -1;
  /** 会话结束后的自动记忆：待蒸轮次、静默计时和当前正在聊的这一轮。 */
  private autoMemoryState: AutoMemoryState;
private autoMemoryTimer: ReturnType<typeof setTimeout> | null = null;
private autoMemoryDigesting = false;
private autoMemoryFlushAfterHandoff = false;
private autoMemoryFlushQueued = false;
private currentMemoryTurn: { user: string; assistant: string[]; at: string } | null = null;
  /** 音乐陪听：当前歌只自动开口一次，换歌才重新触发。 */
  private mediaTimer: ReturnType<typeof setTimeout> | null = null;
  private mediaPolling = false;
  private danmakuTimer: ReturnType<typeof setTimeout> | null = null;
  private danmakuPolling = false;
  private danmakuPrimed = false;
  /** 用户短暂切走（比如切到聊天窗口）时暂停，30 秒内切回不丢已收集的弹幕和基线。 */
  private danmakuPausedAt = 0;
  private readonly danmakuSeen = new Map<string, number>();
  /** 同一帧里认出的作者水印名；OCR 不一定每帧都读到 @ 行，记住约 3 分钟，含这个名字的水印/标题行都不是弹幕。 */
  private readonly recentDanmakuAuthors = new Map<string, number>();
  /** 视频飘屏弹幕的运动判定：上一帧候选文字的位置；不动的是字幕/画面内容，动起来的才算飘屏弹幕。 */
  private floatingPrev = new Map<string, { x: number; y: number; at: number }>();
  private floatingSourceKey = '';
  private danmakuFastPoll = false;
  private pendingDanmaku: Array<{
    text: string;
    zone: string;
    lastSeen: number;
    source?: 'screen' | 'window';
    weight?: number;
    kind?: LiveCommentKind;
    id?: string;
    sender?: string;
    body?: string;
    at?: number;
  }> = [];
  /** 最近 Coo 自己说过的气泡内容；屏幕 OCR 会把这些字再读回来，不能当成弹幕递回给自己。 */
  private readonly recentSelfSpeech: Array<{ key: string; at: number }> = [];
  /** 绑定的直播窗口（WGC 抓窗口 + 评论区 OCR）；窗口被遮挡也能读，不要求在前台。 */
  private liveWorker: LiveWindowWorker | null = null;
  private liveCommentTracker = new LiveCommentTracker();
  private liveWindowTimer: ReturnType<typeof setTimeout> | null = null;
  private liveWindowPolling = false;
  private liveWindowStatus: 'idle' | 'baseline' | 'watching' | 'noText' | 'filtered' | 'ended' | 'paused' | 'error' = 'idle';
  private liveWindowError = '';
  private liveWindowLastAt = 0;
  private liveWindowLastVisible: string[] = [];
  private liveWindowRawLines: string[] = [];
  /** 直播评论记忆（本机 JSON，可改可删；最近 10 条进 Coo 上下文）。 */
  private readonly liveMemory: LiveCommentMemory;
  /** 本次直播里识别到的新评论（面板用，含权重和是否已交给 Coo）。 */
  private liveRows: Array<{
    id: string;
    sender: string;
    text: string;
    kind: LiveCommentKind;
    at: number;
    weight: number;
    delivered?: boolean;
  }> = [];
  /** 刚交给 Coo 回复的评论：等 Coo 下一次 pet_say 后把它写回记忆里的「你回过」。 */
  private liveReplyTargets: Array<{ id?: string; sender: string; text: string; at: number }> = [];
  private liveEmptyPolls = 0;
  private liveEnded = false;
  /** 傻瓜式自动模式：窗口失效（抖音重开等）时强制下一次重新挑窗口。 */
  private liveAutoForceBind = false;
  /** 记住上一次用户/自动模式下同一窗口类型的评论区，窗口重开后沿用。 */
  private lastLiveCrop: LiveCrop | null = null;
  private lastLiveKey = '';
  private lastMediaKey = '';
  private lastMediaWasVideo = false;
  private lastMediaCommentAt = 0;
  private lastMediaPosition = 0;
  private lastMediaDuration = 0;
  private lastMediaStatus = '';
  private lastMediaScreenshotAt = 0;
  /** 最近一次真正推给 Coo 的媒体信息；听声事件会带上它，避免还按上一首/上一个视频接话。 */
  private recentMediaTitle = '';
  private recentMediaKind: 'live' | 'video' | 'song' | '' = '';
  private recentMediaKey = '';
  private recentMediaAt = 0;
  private previousMediaTitle = '';
  private mediaSwitchedAt = 0;
  /** 最近一次媒体事件里真正经 Shazam 核对到的歌名（而不是仅凭碎片猜的）。 */
  private recentMediaVerifiedSong = '';
  private recentMediaLyricHint = '';
  private recentMediaCommentCount = 0;
  /** 已经检测到切换，但当时正在冷却/忙碌没推出去；保留到下一次机会，别让新内容被当成旧的。 */
  private pendingMediaSwitch = false;
  /** 系统媒体会话现在是否报告正在播放；抖音等 App 常常不报告，音频却在响。 */
  private mediaSessionPlaying = false;
  /** 媒体会话从什么时候开始不再报告播放；消失几秒后就不再拿旧标题/歌词当当前内容。 */
  private mediaSessionLostAt = 0;
  /** 非直播媒体的进度是否真的在走；抖音推荐流常常一直停在 0:00，标题也固定不变。 */
  private lastObservedMediaPosition = 0;
  private lastObservedMediaPositionAt = 0;
  private mediaSessionStale = false;
  private lastRecognizeKey = '';
  private lastRecognizeAt = 0;
  private lastRecognizedSong: RecognizedSong | null = null;
  private audioCapture: LoopbackHandle | null = null;
  private audioChunks: Buffer[] = [];
  private audioBytes = 0;
  /** 当前缓冲末尾连续安静了多少字节（10ms 小块，用于在自然停顿处收句）。 */
  private audioSilenceBytes = 0;
  private audioPrerollChunks: Buffer[] = [];
  private audioPrerollBytes = 0;
  private audioPrerollSilenceBytes = 0;
  private audioTask: Promise<void> | null = null;
  private recentAudioTexts: string[] = [];
  private voiceSpeaking = false;
  private audioCaptureError = '';
  private gameTimer: ReturnType<typeof setTimeout> | null = null;
  private gamePolling = false;
  private lastGameKey = '';
  private lastGameCommentAt = 0;
  /** 最近一次确认到的前台全屏游戏；媒体会话没在播放时，听声用它区分“游戏声音”与歌曲 / 视频。 */
  private recentForegroundGame: { title: string; process: string; at: number } | null = null;
  /** 游戏画面兜底最多约每 1 分钟看一次（用户叫它看屏幕时另用 concierge_look）。 */
  private lastGameScreenshotAt = 0;
  /** 上一次真正递给 Coo 的游戏画面灰度采样；用来判断之后的画面有没有明显变化。 */
  private lastGameSample: ScreenSample | null = null;
  /** 当前跟踪的游戏标识（进程 + 标题）；切游戏或离开游戏时重置画面采样基准。 */
  private lastGameSampleKey = '';
  /** 视频/直播实时画面：上一次递给 Coo 的画面采样和所属媒体，用来判断画面有没有明显变化。 */
  private lastMediaVisionSample: ScreenSample | null = null;
  private lastMediaVisionKey = '';
  private lastMediaVisionSampleAt = 0;
  /** 媒体会话没报告播放时，用前台视频/直播窗口做实时画面分析的基准与节流。 */
  private lastMediaFallbackKey = '';
  private lastMediaFallbackSample: ScreenSample | null = null;
  private lastMediaFallbackSampleAt = 0;
  /** 最近一次抓到的屏幕画面（任何功能抓拍都会更新），供听声/弹幕等自动事件共享实时画面。 */
  private recentVisionFrame: { bytes: Buffer; at: number; seq: number } | null = null;
  private visionFrameSeq = 0;
  /** 听声时若没有新鲜画面，用低分辨率采样决定要不要补抓一张。 */
  private lastHeardVisionSample: ScreenSample | null = null;
  private lastHeardVisionSampleAt = 0;
  /** 上次附着给听声/弹幕事件的画面序号，避免同一张图重复发。 */
  private lastVisionSeqForHeard = 0;
  private lastVisionSeqForDanmaku = 0;
  /** 当前主循环阶段；非 idle 时自动陪聊让路，先把用户这一轮聊完。 */
  private runPhaseState: RunPhase['state'] = 'idle';
  /** 朗读队列：按气泡出现顺序念，最多排 4 条；积压超过 4 条才丢掉最旧的待播条目，正常气泡不再被覆盖。 */
  private voicePending: Array<{ text: string; voiceName: string; volume: number; speed: number; auto: boolean }> = [];
  private voiceRunning: Promise<void> | null = null;
  private voiceStartedAt = 0;
  /** 当前正在读的是不是自动陪聊（音视频/游戏/听声/弹幕）的回复：自动陪聊不能打断正常互动的朗读。 */
  private voiceCurrentAuto = false;
  /** 每个自动陪聊功能各自上次开口的时间：听声 / 陪看(含实时画面) / 游戏 / 自动弹幕各管各的冷却，互不共用。 */
  private lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number> = { audio: 0, media: 0, game: 0, danmaku: 0 };
  /** 每个功能正在准备/推送中的标记（各自一把锁，互不阻塞）。 */
  private preparingKinds = new Set<'audio' | 'media' | 'game' | 'danmaku'>();
  /** 刚推送、等 Coo 这一轮 pet_say / end_turn 判定的自动事件，按功能记录，可多个并行。 */
  private pendingAutoRemarks = new Map<'audio' | 'media' | 'game' | 'danmaku' | 'self', { pushedAt: number; spoke: boolean }>();
  /** 智能切换思考：当前是否已把宿主的当前供应商 thinking 切成开/关（null = 未知，需读一次）。 */
  private smartThinkingApplied: boolean | null = null;
  private smartThinkingBusy = false;
  /** 宿主 web 端口缓存：不用每次切换思考都读 config.json。 */
  private smartThinkingPortCache: { port: number | null; at: number } | null = null;
  /** 最近一次拿到的当前供应商名，省掉一次 /api/providers 列表请求。 */
  private smartThinkingProvider: string | null = null;
  /** 上次已判断过的用户消息游标，避免同一批重复判断。 */
  private smartThinkingLastUserCursor = 0;
  private smartThinkingOffTimer: ReturnType<typeof setTimeout> | null = null;
  /** 桌宠「回应模式」缓存：从宿主 config.json 的 worlds.desktop-pet.touch.wakeOn 读（all=积极/poke=默认/none=安静）。 */
  private proactivityCache: { at: number; level: 'eager' | 'default' | 'quiet' } | null = null;
  /** 音频内容代次：换视频/换歌时 +1，缓冲里的旧音频和正在转写的旧结果都作废，别再按旧视频的内容接话。 */
  private audioContentEpoch = 0;
  /** 上次「换内容时打断在途的旧自动轮」的时间，避免画面快速变化时反复打断。 */
  private lastMediaPreemptAt = 0;
  /** 主动陪伴的持久状态（情绪、作息、主动搭话退避、最近一起做的事/看过的画面、交情）。 */
  private life: LifeState | null = null;
  private proactiveTimer: ReturnType<typeof setTimeout> | null = null;
  /** 久别回来问候：离开检测定时器、这次离开的开始时间（最后一次键鼠输入的時刻）、上次问候时间。 */
  private awayTimer: ReturnType<typeof setTimeout> | null = null;
  private awaySince = 0;
  private lastAwayGreetingAt = 0;
  private gameActiveSeenAt = 0;
  /** 打开着面板页的推送连接；写入后向它们广播最新状态，避免必须切换页面才刷新。 */
  private readonly streamClients = new Set<WorldStreamSocket>();
  private autoIndexStatus: 'idle' | 'indexing' | 'error' = 'idle';
  private autoIndexError = '';
  private autoIndexTask: Promise<void> | null = null;
  private autoIndexQueued = false;
  private autoIndexTimer: ReturnType<typeof setTimeout> | null = null;
  private autoIndexTimerDone: Promise<void> | null = null;
  private autoIndexTimerResolve: (() => void) | null = null;
  /** 上次写入派生知识库时的记忆签名；记忆没变就不重写整个文件。 */
  private knowledgeSignature = '';
  /** 面板状态广播合并：同一轮事件循环里多次写入只推一次最新状态。 */
  private broadcastQueued: Record<string, unknown> | null | undefined = undefined;
  private broadcastScheduled = false;
  private recallTask: Promise<void> | null = null;
  private recallQueued = false;
  /** 模型调用 pet_say 时拿到的气泡脚本；用来兜底它口头说“记小本本/记下了”却没调用记忆工具的情况。 */
  private readonly spokenTap: OutputTap = {
      onEvent: (event) => {
        this.captureSpokenMemoryFromTap(event);
        this.captureAutoMemoryAssistantFromTap(event);
        this.recordSelfSpeechFromTap(event);
        this.trackAutoRemarkFromTap(event);
        this.speakBubbleFromTap(event);
      },
  };
  /** 陪看：桌面截图/鼠标键盘桥；最近一次屏幕截图用来换算控制坐标。 */
  private readonly desktop = new DesktopController();
  private lastScreen: ScreenFrame | null = null;

  constructor(options: ConciergeWorldOptions) {
    this.opts = options;
    this.store = new ConciergeStore(options.dataDir);
    this.liveMemory = new LiveCommentMemory({ dir: options.dataDir });
    this.settings = this.store.readSettings();
    this.autoMemoryState = this.store.readAutoMemoryState();
  }

  /** 环境提示词里的直播占位符：当前绑定窗口、采集/回复状态、最近 10 条弹幕记忆。 */
  envPromptVars(): Record<string, string> {
    const binding = this.settings.liveWindow;
    const state = !binding
      ? '未绑定直播窗口'
      : !this.settings.liveEnabled
        ? '已暂停采集'
        : this.settings.liveReplyEnabled
          ? '读取并交给 Coo 回复'
          : '仅识别（不交给 Coo 回复）';
    const proactive = this.settings.proactiveEnabled
      ? [
          '- 如果收到「【自己待着】…」事件：你已经安静了一阵，想不想开口、想说什么由你自己决定。想说就用 pet_say 说一两句（像自己突然想到什么、想找对方说句话），不想说就只调用 end_turn 保持安静；别为了说而说，别说“检测到/系统”。',
          '- 如果收到「【作息】…」事件：按你自己的作息刚睡醒，可以自然地说一句（打个招呼、说说梦、带点起床气都行）；不想说就只调用 end_turn。',
        ].join('\n')
      : '';
    const mood = this.settings.emotionEnabled && this.life ? emotionSummary(this.life.emotion) : '';
    const touchReply = this.settings.touchReply
      ? [
          '- 如果收到 `desktop-pet.touch` 事件（用户戳你、摸你的头、把你扔出去或拎起放下，文字类似「小冷戳了你 3 下」）：用 pet_say 回一两句带情绪的话，像被烦到、被欺负的桌宠那样抱怨、傲娇、嘴硬，不要只做动作不说话，也别长篇大论：',
          '  - 被戳：嫌烦、炸毛、傲娇地抗议（「哎哟别戳啦！」「再戳要生气了喵」「哼，你手怎么这么欠呀」）。',
          '  - 被摸头：嘴硬心软、害羞傲娇（「哼，谁准你摸头了……就、就这一次哦」）。',
          '  - 被扔出去/摔疼：叫疼、真生气（「摔死我了！你是不是故意的！」）。',
          '  - 被拎起放下：慌张、嫌弃（「喂喂喂，放我下来！我头晕了！」）。',
          '  可以顺带配一个 pet_act 动作（以当前形象的词表为准，没有对应动作就只用语言和表情，别假装做了）。',
          '- 用户在对话里说摸你、抱抱、喂你吃、蹭蹭、揉脸、举高高、让你睡觉等互动时，也像桌宠一样用 pet_say 回一句：开心、害羞或傲娇地嘴硬都可以，并可用 pet_act 或表情标记配合（以当前形象的词表为准，没有的动作别硬写，别假装做了）。',
        ].join('\n')
      : '';
    return {
      'live.window': binding ? `${binding.title || binding.processName}（${binding.processName}）` : '未选择',
      'live.state': state,
      'live.memory': this.liveMemory.digest(10),
      touchReply,
      proactive,
      mood,
    };
  }

  tools(): ToolDef[] {
    return [
      this.searchTool(),
      this.rememberTool(),
      this.addKnowledgeTool(),
      this.lookTool(),
      this.filesTool(),
      this.controlTool(),
      this.systemTool(),
      this.mediaTool(),
      this.reviewTool(),
      this.webSearchTool(),
    ];
  }

  private webSearchTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_web_search,
      handler: async (args) => {
        const arg = recordOf(args);
        const query = typeof arg.query === 'string' ? arg.query.trim() : '';
        if (!query) throw new Error('要搜什么？给我关键词或一句话。');
        const limit =
          typeof arg.limit === 'number' && Number.isFinite(arg.limit)
            ? Math.max(1, Math.min(8, Math.round(arg.limit)))
            : 5;
        let results: Awaited<ReturnType<typeof webSearch>> = [];
        try {
          results = await webSearch(query, limit);
        } catch {
          results = [];
        }
        if (results.length === 0) {
          return `没有搜到「${query}」的相关结果。可以换个关键词再搜，或者直接说你知道的/不知道的；别编。`;
        }
        const lines = [`网页搜索「${query}」：`];
        results.forEach((item, index) => {
          lines.push(`${index + 1}. ${item.title}`);
          if (item.snippet) lines.push(`   ${item.snippet}`);
          if (item.url) lines.push(`   ${item.url}`);
        });
        lines.push('', '这是搜索摘要，可能不完整或有错；引用前先核对。回答时像聊天一样说重点，别把整页念出来。');
        return lines.join('\n');
      },
    };
  }

  webUi(language?: Language): WorldWebUiDecl {
    const zh = isChinese(language);
    return {
      label: zh ? '聚合管理' : 'Concierge',
      panels: [
        {
          id: PANEL_ID,
          title: zh ? '记忆' : 'Memory',
          description: zh
            ? '一份全局记忆：逐条记住的事；知识库由索引自动从全部记忆生成。'
            : 'One shared memory: per-entry facts; the knowledge base is derived from all memories by the index.',
        },
        {
          id: SYSTEM_PANEL_ID,
          title: zh ? '系统' : 'System',
          description: zh
            ? '陪看与系统级操作开关：看屏幕/图片视频/本地文件、操控鼠标键盘，以及修改/移动/删除文件、卸载应用、清理。高风险操作默认关闭，开启需红色确认。'
            : 'Switches for companion viewing and system-level operations: screen/images/videos/files, mouse and keyboard, plus editing/moving/deleting files, uninstalling apps and cleanup. High-risk operations are off by default and require red confirmation.',
        },
        {
          id: MEDIA_PANEL_ID,
          title: zh ? '音视频' : 'Audio & Video',
          description: zh
            ? '陪听陪看：搜歌/视频、歌词和弹幕、解析链接、读取正在播放；视频会直接看当前屏幕画面，让 Coo 像朋友一样有情绪地陪你听和看。'
            : 'Listen and watch together: music/video search, lyrics and danmaku, link parsing, now playing — videos come with a screenshot of the screen so Coo can react like an emotional friend.',
        },
        {
          id: VOICE_PANEL_ID,
          title: zh ? '朗读' : 'Voice',
          description: zh
            ? '气泡朗读：把 Coo 回复气泡里的文字用本机中文语音实时读出来。'
            : 'Bubble voice: read Coo\'s reply bubbles aloud with the local Chinese speech voice.',
        },
        {
          id: GAME_PANEL_ID,
          title: zh ? '游戏' : 'Games',
          description: zh
            ? '打游戏陪伴：检测到全屏游戏时定时看当前画面，像朋友一样夸操作、吐槽失误、提醒支招、聊剧情。'
            : 'Game companion: while a fullscreen game is in the foreground, look at the screen and react like a friend.',
        },
        {
          id: PROACTIVE_PANEL_ID,
          title: zh ? '主动' : 'Proactive',
          description: zh
            ? '主动陪伴：安静一阵自己开口、主动看一眼屏幕、自己的作息与情绪、记得最近一起做过的事。'
            : 'Proactive companionship: speaks up after quiet time, glances at the screen, has its own rhythm and moods, and remembers what you did together recently.',
        },
      ],
      invoke: (panel, method, args) => this.panelInvoke(panel, method, args),
      stream: (panel, socket) => this.stream(panel, socket),
      promptDocs: [
        {
          key: 'worlds.concierge.envPrompt',
          title: zh ? 'Concierge · 环境提示词' : 'Concierge · Environment prompt',
          description: zh
            ? '告诉 Coo 什么时候查、记，以及怎么陪看、陪听陪看和有情绪地回应。'
            : 'Tells Coo when to search and remember, and how to watch, listen and react with feeling.',
      path: ENV_PROMPT_FILE,
      role: 'envPrompt',
      vars: [
        { name: 'live.window', description: zh ? '绑定的直播窗口' : 'Bound live window' },
        { name: 'live.state', description: zh ? '直播评论采集/回复状态' : 'Live comment capture/reply state' },
        { name: 'live.memory', description: zh ? '最近 10 条直播评论记忆（可改可删）' : 'Last 10 live comment memories (editable)' },
        { name: 'touchReply', description: zh ? '戳/摸/扔/拎起桌宠时的回应规则（开关关闭时为空）' : 'Rule for responding to pokes/pat/throw/pick-up (empty when the switch is off)' },
        { name: 'proactive', description: zh ? '主动搭话 / 作息事件的回应规则（关闭时为空）' : 'Rules for proactive and rhythm events (empty when disabled)' },
        { name: 'mood', description: zh ? 'Coo 当前的心情与精力（关闭情绪时为空）' : "Coo's current mood and energy (empty when moods are off)" },
      ],
    },
      ],
      storage: [
        {
          key: 'concierge-memory',
          label: zh ? '记忆' : 'Memories',
          kind: 'disk',
          location: this.store.memoryFile,
          stat: () => (zh ? `${this.store.listMemories().length} 条` : `${this.store.listMemories().length} entries`),
          clear: () => {
            this.store.clearMemories();
            this.invalidateIndex();
            this.scheduleAutoIndex();
            this.broadcastState();
            return zh ? '已清空记忆。' : 'Memories cleared.';
          },
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    this.autoMemoryState = this.store.readAutoMemoryState();
    let head = -1;
    try {
      head = host.store.latestCursor();
      this.lastRecallCursor = head;
      this.lastMemoryCursor = head;
    } catch {
      // A missing event store just means automatic recall cannot run.
    }
    if (this.autoMemoryState.lastUserCursor < 0 && head >= 0) {
      this.autoMemoryState.lastUserCursor = head;
      this.persistAutoMemoryState();
    }
    this.scheduleAutoIndex();
    if (this.settings.autoMemory) this.scheduleAutoMemoryIdle();
    this.scheduleMediaCompanion(500);
    this.scheduleDanmakuWatcher(3_000);
    this.scheduleLiveWindowWatcher(1_500);
    this.syncAudioListening();
    this.syncMediaWatcher();
    this.scheduleGameCompanion(500);
    // 智能切换思考：默认关闭思考（回复更快）；复杂提问时再临时打开。
    if (this.settings.smartThinking) void this.applyHostThinking(false);
    this.scheduleAwayWatcher(5_000);
    // 主动陪伴：主动搭话、作息、情绪、最近一起做的事。
    this.life = this.store.readLifeState();
    if (this.life.lastUserCursor < 0 && head >= 0) {
      this.life.lastUserCursor = head;
      this.persistLife();
    }
    this.scheduleProactiveTick(15_000);
  }

  async stop(): Promise<void> {
    this.finishAutoMemoryTurn();
    this.clearAutoMemoryTimer();
    this.clearAutoIndexTimer();
    this.voicePending = [];
    interruptSpeech();
    this.clearMediaTimer();
    this.clearDanmakuTimer();
    this.clearLiveWindowTimer();
    this.liveWorker?.dispose();
    this.liveWorker = null;
    this.stopAudioListening();
    this.clearGameTimer();
    this.clearThinkingTimer();
    this.clearAwayTimer();
    this.clearProactiveTimer();
    stopNowPlayingWatch();
    this.host = undefined;
    this.lastScreen = null;
    this.desktop.close();
  }

  /** 一轮结束：明确要求记住的话立刻入记忆；整段对话进入待蒸队列，静默后自动蒸馏。 */
  onTurnEnded(): void {
    if (this.settings.autoMemory) {
      void this.autoRemember().catch(() => {});
      this.finishAutoMemoryTurn();
    } else {
      this.currentMemoryTurn = null;
    }
  }

  /**
   * 新一批用户消息开始投递时，用这一句立刻查记忆/资料并抢占式补进当前这一轮。
   * 不能等这一轮结束再查：那时带上的会是上一句的内容，救不了眼前的问题。
   */
  onRunPhase(phase: RunPhase): void {
    this.runPhaseState = phase.state;
    if (phase.state !== 'idle') {
      // Let the user's turn finish first: pause ambient polling and side chats while the model is busy.
      this.clearMediaTimer();
      this.clearGameTimer();
    } else {
      if (this.settings.mediaEnabled && this.settings.mediaCompanion) this.scheduleMediaCompanion(250);
      if (this.settings.gameCompanion) this.scheduleGameCompanion(250);
      if (this.autoMemoryFlushAfterHandoff) {
        this.autoMemoryFlushAfterHandoff = false;
        this.flushAutoMemorySoon();
      }
    }
    if (phase.state === 'handoff') this.autoMemoryFlushAfterHandoff = true;
    if (phase.state === 'delivering' && phase.round === undefined) {
      this.scheduleTurnRecall();
      this.beginAutoMemoryTurn();
      this.maybeSwitchThinkingForTurn();
    }
    if (phase.state === 'idle') this.scheduleThinkingOff();
  }

  private isConversationBusy(): boolean {
    return this.runPhaseState !== 'idle';
  }

  private scheduleTurnRecall(): void {
    if (!this.settings.autoRecall) return;
    if (this.recallTask) {
      this.recallQueued = true;
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        do {
          this.recallQueued = false;
          await this.autoRecall();
        } while (this.recallQueued);
      } catch {
        // Recall is best-effort and must never break the conversation turn.
      } finally {
        if (this.recallTask === task) this.recallTask = null;
        if (this.recallQueued) this.scheduleTurnRecall();
      }
    });
    this.recallTask = task;
  }

  outputTap(): OutputTap | undefined {
    return this.host ? this.spokenTap : undefined;
  }

  private persistAutoMemoryState(): void {
    try {
      this.store.writeAutoMemoryState(this.autoMemoryState);
    } catch (error) {
      this.autoMemoryState.lastError = error instanceof Error ? error.message : String(error);
    }
  }

  private clearAutoMemoryTimer(): void {
    if (this.autoMemoryTimer) {
      clearTimeout(this.autoMemoryTimer);
      this.autoMemoryTimer = null;
    }
  }

  /** 按「最后一次对话活动」重新排静默计时；新消息会重置。 */
  private scheduleAutoMemoryIdle(extraDelayMs = 0): void {
    this.clearAutoMemoryTimer();
    if (!this.host || !this.settings.autoMemory || this.autoMemoryDigesting) return;
    if (this.autoMemoryState.pendingTurns.length === 0) return;
    const idle = autoMemoryIdleMs();
    const last = Date.parse(this.autoMemoryState.lastActivityAt) || Date.now();
    const wait = Math.max(10, extraDelayMs, idle - (Date.now() - last));
    const timer = setTimeout(() => {
      this.autoMemoryTimer = null;
      void this.runAutoMemoryDigest();
    }, wait);
    timer.unref?.();
    this.autoMemoryTimer = timer;
  }

  /** 新用户消息到达：开始记录这一轮；旧的静默计时作废。 */
  private beginAutoMemoryTurn(): void {
    if (!this.settings.autoMemory || !this.host) return;
    const message = this.latestUserMessage(this.autoMemoryState.lastUserCursor);
    if (!message) return;
    if (this.currentMemoryTurn) this.finishAutoMemoryTurn();
    this.autoMemoryState.lastUserCursor = message.cursor;
    const now = new Date().toISOString();
    this.currentMemoryTurn = { user: message.text, assistant: [], at: now };
    this.autoMemoryState.lastActivityAt = now;
    this.clearAutoMemoryTimer();
    this.persistAutoMemoryState();
    this.broadcastState();
  }

  /** 一轮结束：把用户这句和 Coo 这一轮说的话放进待蒸队列。 */
  private finishAutoMemoryTurn(): void {
    const turn = this.currentMemoryTurn;
    this.currentMemoryTurn = null;
    if (!turn || !this.settings.autoMemory) return;
    const user = turn.user.trim();
    const assistant = turn.assistant.join('\n').trim();
    if (!user && !assistant) return;
    this.autoMemoryState.pendingTurns.push({ user, assistant, at: turn.at });
    this.autoMemoryState.lastActivityAt = new Date().toISOString();
    this.persistAutoMemoryState();
    this.scheduleAutoMemoryIdle();
    this.broadcastState();
  }

  /** 从模型输出流里取 Coo 这一轮说的话（pet_say / pet_ask）。 */
  private captureAutoMemoryAssistantFromTap(event: unknown): void {
    if (!this.settings.autoMemory) return;
    const text = this.assistantTextFromTap(event);
    if (text && this.currentMemoryTurn) this.currentMemoryTurn.assistant.push(text);
  }

  private assistantTextFromTap(event: unknown): string {
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string; arguments?: unknown; content?: unknown };
    };
    if (streamEvent.type !== 'response.output_item.done' || !streamEvent.item) return '';
    const item = streamEvent.item;
    if (item.type === 'function_call') {
      let args: Record<string, unknown> = {};
      try {
        args =
          typeof item.arguments === 'string'
            ? (JSON.parse(item.arguments) as Record<string, unknown>)
            : {};
      } catch {
        return '';
      }
      if (item.name === 'pet_say') return this.cleanAssistantText(String(args.script ?? ''));
      if (item.name === 'pet_ask') {
        const question = String(args.question ?? '').trim();
        const options = Array.isArray(args.options)
          ? args.options.filter((one): one is string => typeof one === 'string').slice(0, 6)
          : [];
        return this.cleanAssistantText(
          `${question}${options.length > 0 ? `（选项：${options.join(' / ')}）` : ''}`,
        );
      }
      return '';
    }
    if (item.type === 'message' && Array.isArray(item.content)) {
      const parts: string[] = [];
      for (const block of item.content) {
        if (!block || typeof block !== 'object') continue;
        const row = block as { type?: unknown; text?: unknown };
        if ((row.type === 'output_text' || row.type === 'text') && typeof row.text === 'string') {
          parts.push(row.text);
        }
      }
      return this.cleanAssistantText(parts.join('\n'));
    }
    return '';
  }

  private cleanAssistantText(text: string): string {
    return text
      .replace(/<[^>]*>/g, '')
      .replace(/【[^】]*】/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  private isDuplicateAutoMemory(summary: string, text: string): boolean {
    const normalize = (value: string) =>
      value
        .replace(/\s+/g, '')
        .replace(/[，。！？!?,.;；:："'“”‘’（）()【】\[\]<>《》#*`~\-]/g, '')
        .toLowerCase();
    const candidate = normalize(text);
    const short = normalize(summary);
    if (!short) return false;
    return this.store.listMemories().some((memory) => {
      const existing = normalize(memory.text);
      if (!existing) return false;
      if (existing === candidate || existing.includes(short)) return true;
      return short.includes(existing) && Math.min(existing.length, short.length) >= 4;
    });
  }

  private async distillTranscript(transcript: string): Promise<DistillResult> {
    const host = this.host;
    if (host?.cognition) {
      try {
        const result = await host.cognition.request({
          brief: buildDistillPrompt(transcript),
          hint: { rounds: 0 },
        });
        if ('text' in result) return parseDistillOutput(result.text);
      } catch {
        // Fall back to the active provider below.
      }
    }
    return distillTranscriptWithCoopanion(this.store.dataDir, transcript);
  }

  /** 静默到期：归档原文 → 让当前模型判断值不值得记 → 值得就蒸馏成一条记忆并重新索引。 */
  private async runAutoMemoryDigest(): Promise<void> {
    if (!this.host || !this.settings.autoMemory || this.autoMemoryDigesting) return;
    if (this.autoMemoryState.pendingTurns.length === 0) return;
    const slice = this.autoMemoryState.pendingTurns.slice(0, AUTO_MEMORY_MAX_TURNS);
    const rendered = renderAutoMemoryTurns(slice);
    if (!rendered.text.trim() || rendered.count < 1) {
      this.autoMemoryState.pendingTurns = this.autoMemoryState.pendingTurns.slice(slice.length);
      this.persistAutoMemoryState();
      this.scheduleAutoMemoryIdle();
      return;
    }
    this.clearAutoMemoryTimer();
    this.autoMemoryDigesting = true;
    this.broadcastState();
    try {
      const at = new Date().toISOString();
      try {
        this.store.appendAutoMemoryArchive({ at, turns: rendered.count, transcript: rendered.text });
      } catch {
        // The archive is a safety copy; failing to write it must not lose the pending conversation.
      }
      const result = await this.distillTranscript(rendered.text);
      const now = new Date().toISOString();
      this.autoMemoryState.lastRunAt = now;
      if (!result.ok) {
        this.autoMemoryState.lastResult = `失败：${result.error}`;
        this.autoMemoryState.lastError = result.error;
        this.autoMemoryState.lastActivityAt = now;
        this.persistAutoMemoryState();
        return;
      }
      this.autoMemoryState.pendingTurns = this.autoMemoryState.pendingTurns.slice(rendered.count);
      this.autoMemoryState.lastError = '';
      if (!result.worth) {
        this.autoMemoryState.lastResult = '这段对话没有值得长期保留的内容';
      } else {
        const text = `## ${result.title}\n\n${result.summary}${result.keywords.length > 0 ? `\n\n关键词：${result.keywords.join('、')}` : ''}`;
        if (this.isDuplicateAutoMemory(result.summary, text)) {
          this.autoMemoryState.lastResult = '这段内容和已有记忆重复，没有重复入库';
        } else {
          const added = this.store.addMemory(text);
          if (added.duplicate) {
            this.autoMemoryState.lastResult = '这段内容和已有记忆重复，没有重复入库';
          } else {
            this.autoMemoryState.lastResult = `已入记忆：${result.title}`;
            this.invalidateIndex();
            this.scheduleAutoIndex();
          }
        }
      }
      this.persistAutoMemoryState();
      this.broadcastState();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.autoMemoryState.lastRunAt = new Date().toISOString();
      this.autoMemoryState.lastResult = `失败：${message}`;
      this.autoMemoryState.lastError = message;
      this.autoMemoryState.lastActivityAt = new Date().toISOString();
      this.persistAutoMemoryState();
    } finally {
      this.autoMemoryDigesting = false;
      this.broadcastState();
      if (this.host && this.settings.autoMemory && this.autoMemoryState.pendingTurns.length > 0) {
        this.scheduleAutoMemoryIdle(this.autoMemoryState.lastError ? 0 : 50);
      }
      if (this.autoMemoryFlushQueued) {
        this.autoMemoryFlushQueued = false;
        this.flushAutoMemorySoon();
      }
    }
  }

  /** 上下文压缩（交接）后，立刻把待蒸对话蒸馏进长期记忆，别等 30 分钟静默把细节忘掉。 */
  private flushAutoMemorySoon(): void {
    if (!this.host || !this.settings.autoMemory) return;
    this.finishAutoMemoryTurn();
    if (this.autoMemoryState.pendingTurns.length === 0) return;
    if (this.autoMemoryDigesting) {
      this.autoMemoryFlushQueued = true;
      return;
    }
    this.clearAutoMemoryTimer();
    const timer = setTimeout(() => {
      this.autoMemoryTimer = null;
      void this.runAutoMemoryDigest();
    }, 150);
    timer.unref?.();
    this.autoMemoryTimer = timer;
  }

  private autoMemoryStatus(): Record<string, unknown> {
    return {
      pendingTurns: this.autoMemoryState.pendingTurns.length,
      idleMinutes: Math.round(autoMemoryIdleMs() / 60000),
      digesting: this.autoMemoryDigesting,
      lastRunAt: this.autoMemoryState.lastRunAt,
      lastResult: this.autoMemoryState.lastResult,
      lastError: this.autoMemoryState.lastError,
    };
  }

  private requireMedia(): void {
    if (!this.settings.mediaEnabled) {
      throw new Error('「音视频」标签里的「音视频解析」开关还没打开。');
    }
  }

  private mediaStatusLabel(status: string): string {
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

  /**
   * 判断当前播放的媒体是不是歌曲：
   * - 视频 / 短视频平台的窗口（即使带了“歌手/作者”字段）不算歌；
   * - 有歌手、标题不是站点名时算歌；
   * - 没有歌手时，音乐播放器、带专辑信息、或标题像纯音乐/器乐/原声带的也算歌，
   *   这样纯音乐、没有歌手信息的器乐不会被误判成视频。
   */
  private nowPlayingLooksLikeSong(now: NowPlaying): boolean {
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

  /**
   * 判定当前媒体是直播、视频还是音乐。
   * 标题/歌手/应用里带「直播/直播间」、live room/stream/now、on air 或醒目的「LIVE」，
   * 且不是回放/录播/切片才算直播（单独的英文单词 Live 可能是歌名，不算直播）；
   * 像歌曲（或识歌成功）算音乐；剩下的都算视频（录播/短视频）。
   */
  private nowPlayingKind(
    now: NowPlaying,
    recognizedSong?: RecognizedSong | null,
  ): 'live' | 'video' | 'song' {
    const title = now.title.trim();
    const haystack = `${title} ${now.artist} ${now.album} ${now.appId}`;
    const replay = /回放|重播|录播|录像|切片|精彩集锦|直播录屏|回看/i.test(title);
    const live = !replay && (
      /直播|直播间|正在直播|直播中|\blive\s*(?:room|stream|now)\b|\bon\s*air\b/i.test(haystack) ||
      /\bLIVE\b/.test(title)
    );
    if (live) return 'live';
    if (this.nowPlayingLooksLikeSong(now) || recognizedSong) return 'song';
    return 'video';
  }

  /**
   * 只有视频、以及“没找到歌词的直播”才走看画面/视频提示词。
   * 纯音乐 / 没有歌词的歌仍然是音乐——不能因为没歌词就改口说成视频。
   */
  private mediaVideoLike(mediaKind: 'live' | 'video' | 'song', foundLyric: boolean): boolean {
    return mediaKind === 'video' || (mediaKind === 'live' && !foundLyric);
  }

  private async findNowPlayingLyrics(
    now: NowPlaying,
  ): Promise<{ song: SongInfo; lyric: LyricData } | null> {
    if (!this.nowPlayingLooksLikeSong(now)) return null;
    try {
      return await findLyrics([now.title, now.artist].filter(Boolean).join(' '));
    } catch {
      return null;
    }
  }

  /** 录一小段电脑正在播放的声音，用 Shazam 音频指纹识别真实歌名（自动陪聊默认 5 秒，手动识曲 8 秒）。 */
  private async recognizeSongFromAudio(durationMs = 5_000): Promise<RecognizedSong | null> {
    if (process.platform !== 'win32') return null;
    try {
      const wav = await captureLoopbackWav16k(durationMs);
      return await recognizeSongFromWav(wav);
    } catch {
      return null;
    }
  }

  private formatLyricResult(song: SongInfo, lyric: LyricData | null, now?: NowPlaying): string {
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

  private async mediaRecognizeSong(): Promise<string> {
    const found = await this.recognizeSongFromAudio(8_000);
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

  private async mediaNowPlaying(includeLyric = true): Promise<string> {
    let now: NowPlaying | null;
    try {
      now = await readNowPlaying();
    } catch (error) {
      throw new Error(`读取当前播放失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!now) return '现在没有检测到正在播放的音乐或视频。';
    const kind = this.nowPlayingKind(now);
    const kindLabel =
      kind === 'live'
        ? '媒体类型：直播（实时进行中，不是录播视频）'
        : kind === 'song'
          ? '媒体类型：音乐'
          : '媒体类型：视频（录播或短视频，不是直播）';
    const lines = [
      `${this.mediaStatusLabel(now.status)}：${now.title}${now.artist ? ` — ${now.artist}` : ''}${now.album ? `《${now.album}》` : ''}`,
      kindLabel,
      `进度：${formatClock(now.positionSeconds)} / ${formatClock(now.durationSeconds)}`,
    ];
    if (includeLyric) {
      if (!this.nowPlayingLooksLikeSong(now)) {
        if (kind === 'live') {
          lines.push(
            '这是直播：画面和声音是实时发生的，不是录播视频。别猜「接下来剧情会怎样」，也别提快进、换下一集或切换视频；想看画面/弹幕可以用 concierge_look。如果用户问正在放什么歌，可以用 action=recognize 听系统声音识曲（Shazam）。',
          );
        } else {
          lines.push(
            '这是视频（录播或短视频，不是直播），没有可匹配的歌手和歌词；想看画面/弹幕可以用 concierge_look，或把视频链接给我。如果用户问正在放什么歌，可以用 action=recognize 直接听系统声音识曲（Shazam）。',
          );
        }
      } else {
        const found = await this.findNowPlayingLyrics(now);
        if (found?.lyric) {
          const at = currentLyricAt(found.lyric.raw, now.positionSeconds);
          lines.push(`歌词来源：${formatSong(found.song)}`);
          if (at) {
            lines.push(`当前歌词：${at.current || '（间奏）'}`);
            if (at.next) lines.push(`下一句：${at.next}`);
          }
        } else {
          lines.push('没有找到对应的歌词；如果是视频，可以让用户分享链接，或用 concierge_look 看屏幕/弹幕。');
        }
      }
    }
    return lines.join('\n');
  }

  private async mediaLyrics(arg: Record<string, unknown>): Promise<string> {
    const url = typeof arg.url === 'string' ? arg.url.trim() : '';
    if (url) {
      const song = await parseMusicLink(url);
      return this.formatLyricResult(song, await fetchLyrics(song));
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
      return this.formatLyricResult(song, await fetchLyrics(song));
    }
    if (query) {
      const found = await findLyrics(query);
      if (!found) throw new Error('没有找到这首歌的歌词。');
      return this.formatLyricResult(found.song, found.lyric);
    }
    let now: NowPlaying | null;
    try {
      now = await readNowPlaying();
    } catch (error) {
      throw new Error(`读取当前播放失败：${error instanceof Error ? error.message : String(error)}`);
    }
    if (!now) throw new Error('现在没有检测到正在播放的歌曲；给我歌名也可以。');
    if (!this.nowPlayingLooksLikeSong(now)) {
      throw new Error('现在播放的看起来是视频或页面，没有可匹配的歌词；分享视频链接可以查弹幕。');
    }
    const found = await this.findNowPlayingLyrics(now);
    if (!found) throw new Error('没有找到当前这首歌的歌词。');
    return this.formatLyricResult(found.song, found.lyric, now);
  }

  private mediaTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_media,
      handler: async (args) => {
        this.requireMedia();
        const arg = recordOf(args);
        const action = String(arg.action ?? 'now_playing');
        switch (action) {
          case 'now_playing':
            return this.mediaNowPlaying(true);
          case 'recognize':
            return this.mediaRecognizeSong();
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
            return this.mediaLyrics(arg);
          case 'parse': {
            const url = typeof arg.url === 'string' ? arg.url.trim() : '';
            if (!url) throw new Error('把网易云音乐、QQ 音乐或 B 站视频的分享链接发给我。');
            if (this.looksLikeBilibili(url)) {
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
              return this.formatVideoResult(video, danmaku);
            }
            const song = await parseMusicLink(url);
            const lyric = await fetchLyrics(song);
            if (!lyric || !lyric.plain.trim()) return `歌曲：${formatSong(song)}\n这首歌暂时没有歌词。`;
            return this.formatLyricResult(song, lyric);
          }
          case 'danmaku': {
            const url = typeof arg.url === 'string' ? arg.url.trim() : '';
            if (!url) throw new Error('把 B 站视频链接或 BV 号发给我。');
            if (!this.looksLikeBilibili(url)) throw new Error('目前弹幕只支持 B 站视频。');
            const video = await parseBilibiliLink(url);
            if (!video.cid) throw new Error('这个视频没有可用的弹幕 cid。');
            const at = typeof arg.at === 'number' && Number.isFinite(arg.at) ? arg.at : undefined;
            const window = typeof arg.window === 'number' && Number.isFinite(arg.window) ? arg.window : undefined;
            const limit = typeof arg.limit === 'number' && Number.isFinite(arg.limit) ? arg.limit : 30;
            const result = await getDanmaku(video.cid, { around: at, window, limit });
            return this.formatVideoResult(video, result);
          }
          case 'subtitles': {
            const source =
              typeof arg.url === 'string' && arg.url.trim()
                ? arg.url.trim()
                : typeof arg.query === 'string'
                  ? arg.query.trim()
                  : '';
            if (!source) throw new Error('把 B 站视频链接或 BV 号发给我。');
            if (!this.looksLikeBilibili(source)) throw new Error('目前字幕只支持 B 站视频。');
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

  private looksLikeBilibili(input: string): boolean {
    return /(?:bilibili\.com|b23\.tv|bili2233\.cn)/i.test(input) || /\bBV[0-9A-Za-z]{10}\b/.test(input) || /\bav\d+\b/i.test(input);
  }

  private formatDanmaku(result: DanmakuResult): string {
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

  private formatVideoResult(video: VideoInfo, danmaku: DanmakuResult | null): string {
    const lines = [
      `视频：${formatVideo(video)}`,
      `简介：${clip(video.description || '（没有简介）', 500)}`,
    ];
    if (danmaku) lines.push('', this.formatDanmaku(danmaku));
    return lines.join('\n');
  }

  private reviewTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_review,
      handler: async (args) => {
        this.requireCompanion('files');
        const arg = recordOf(args);
        const path = typeof arg.path === 'string' ? arg.path.trim() : '';
        if (!path) throw new Error('给我一个要检查的本地文件路径。');
        if (arg.action === 'media') return reviewMedia(path);
        if (arg.action === 'document') return reviewDocument(path);
        throw new Error(`未知检查操作：${String(arg.action ?? '')}`);
      },
    };
  }

  private clearMediaTimer(): void {
    if (this.mediaTimer) {
      clearTimeout(this.mediaTimer);
      this.mediaTimer = null;
    }
  }

  private scheduleMediaCompanion(delayMs = mediaPollIntervalMs()): void {
    this.clearMediaTimer();
    if (!this.host || !this.settings.mediaEnabled || !this.settings.mediaCompanion) return;
    const timer = setTimeout(() => {
      this.mediaTimer = null;
      void this.pollMediaCompanion();
    }, Math.max(100, delayMs));
    timer.unref?.();
    this.mediaTimer = timer;
  }

  private clearDanmakuTimer(): void {
    if (this.danmakuTimer) {
      clearTimeout(this.danmakuTimer);
      this.danmakuTimer = null;
    }
  }

  private scheduleDanmakuWatcher(delayMs = DANMAKU_POLL_INTERVAL_MS): void {
    this.clearDanmakuTimer();
    if (!this.host) return;
    const timer = setTimeout(() => {
      this.danmakuTimer = null;
      void this.pollDanmakuWatcher().finally(() => {
        if (this.host) this.scheduleDanmakuWatcher(this.danmakuNextDelayMs());
      });
    }, Math.max(1_000, delayMs));
    timer.unref?.();
    this.danmakuTimer = timer;
  }

  /** 有弹幕候选在等冷却时，冷却一结束就尽快递，不要和自动搭话最短间隔相位锁死。 */
  private danmakuNextDelayMs(): number {
    if (this.proactivity() === 'quiet') {
      return this.danmakuFastPoll ? DANMAKU_VIDEO_POLL_INTERVAL_MS : DANMAKU_POLL_INTERVAL_MS;
    }
    if (this.pendingDanmaku.length > 0) {
      const now = Date.now();
      const hasFresh = this.pendingDanmaku.some((item) => now - item.lastSeen <= DANMAKU_FRESH_MS);
      if (!hasFresh) return DANMAKU_POLL_INTERVAL_MS;
      if (this.isConversationBusy()) return 2_000;
      if (this.preparingKinds.has('danmaku')) return 1_500;
      const remaining = this.holdRemainingMs('danmaku', now);
      if (remaining > 0) return Math.max(1_000, remaining + 250);
      return 1_500;
    }
    return this.danmakuFastPoll ? DANMAKU_VIDEO_POLL_INTERVAL_MS : DANMAKU_POLL_INTERVAL_MS;
  }

  private resetDanmakuWatcherState(): void {
    this.danmakuPrimed = false;
    this.danmakuPausedAt = 0;
    this.danmakuFastPoll = false;
    this.floatingPrev.clear();
    this.floatingSourceKey = '';
    this.danmakuSeen.clear();
    this.recentDanmakuAuthors.clear();
    this.pendingDanmaku = this.pendingDanmaku.filter((item) => item.source === 'window');
  }

  /** 记录 Coo 刚说出的气泡（去掉表情/标记/标点），用于把屏幕 OCR 读回来的自己的话过滤掉。 */
  private recordSelfSpeechFromTap(event: unknown): void {
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string; arguments?: unknown };
    };
    if (streamEvent.type !== 'response.output_item.done') return;
    const item = streamEvent.item;
    if (!item || item.type !== 'function_call' || item.name !== 'pet_say') return;
    let args: { script?: unknown };
    try {
      args =
        typeof item.arguments === 'string' ? (JSON.parse(item.arguments) as { script?: unknown }) : {};
    } catch {
      return;
    }
    if (typeof args.script !== 'string') return;
    const cleaned = this.cleanAssistantText(args.script);
    const key = cleaned.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase();
    if (key.length < 4) return;
    this.recentSelfSpeech.push({ key, at: Date.now() });
    while (this.recentSelfSpeech.length > 14) this.recentSelfSpeech.shift();
    // Coo 刚回完直播间评论：把这句话写回对应弹幕记忆的「你回过」。
    const replyNow = Date.now();
    this.liveReplyTargets = this.liveReplyTargets.filter((entry) => replyNow - entry.at < 120_000);
    if (this.liveReplyTargets.length > 0 && cleaned) {
      for (const target of this.liveReplyTargets) {
        if (target.id) {
          this.liveMemory.attachReply({ id: target.id, sender: target.sender, text: target.text }, cleaned);
        }
      }
      this.liveReplyTargets = [];
    }
  }

  /**
   * 每个功能各自算“真的开口”：自动事件递出去后，Coo 调了 pet_say/pet_ask 才把该功能的冷却从说话时算起；
   * 只 end_turn 沉默的兜底看屏不占该功能的间隔。多个功能同时递事件时各自独立结算，互不影响。
   */
  /** 自动事件等待回应的记录：超过 45 秒还没结算（报错/被打断/没输出）就作废，避免影响后续正常轮次。 */
  private prunePendingAutoRemarks(now = Date.now()): void {
    for (const [kind, pending] of [...this.pendingAutoRemarks]) {
      if (now - pending.pushedAt > 45_000) this.pendingAutoRemarks.delete(kind);
    }
  }

  private trackAutoRemarkFromTap(event: unknown): void {
    if (this.pendingAutoRemarks.size === 0) return;
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string };
    };
    if (streamEvent.type !== 'response.output_item.done') return;
    const item = streamEvent.item;
    if (!item || item.type !== 'function_call') return;
    const now = Date.now();
    this.prunePendingAutoRemarks(now);
    if (this.pendingAutoRemarks.size === 0) return;
    if (item.name === 'pet_say' || item.name === 'pet_ask') {
      for (const [kind, pending] of this.pendingAutoRemarks) {
        pending.spoke = true;
        if (kind !== 'self') this.lastRemarkAt[kind] = now;
      }
      return;
    }
    if (item.name !== 'end_turn') return;
    for (const [kind, pending] of [...this.pendingAutoRemarks]) {
      if (kind === 'self') {
        this.settleProactiveResult(pending.spoke, now);
      } else if (!pending.spoke) {
        this.lastRemarkAt[kind] = 0;
      }
      this.pendingAutoRemarks.delete(kind);
    }
  }

  private isSelfSpeechFragment(key: string): boolean {
    if (key.length < 5) return false;
    const now = Date.now();
    while (this.recentSelfSpeech.length > 0 && now - this.recentSelfSpeech[0]!.at > 5 * 60_000) {
      this.recentSelfSpeech.shift();
    }
    for (const entry of this.recentSelfSpeech) {
      if (entry.key.includes(key)) return true;
      if (entry.key.length >= 8 && key.includes(entry.key)) return true;
      if (key.length >= 8) {
        // OCR 可能把个别字认错、把标点读成汉字（如 「」→ 一一、量→0）：按相邻两字的字组重合度判断。
        const bigrams: string[] = [];
        for (let i = 0; i + 1 < key.length; i += 1) bigrams.push(key.slice(i, i + 2));
        let matched = 0;
        for (const gram of bigrams) if (entry.key.includes(gram)) matched += 1;
        if (matched >= 4 && matched / bigrams.length >= 0.45) return true;
      }
    }
    return false;
  }

  /**
   * 自动挑弹幕：抖音/抖音网页在前台且陪看开着时，约每 5 秒截屏做一次本地 OCR，
   * 把新出现的右侧直播聊天或上/中部飘屏弹幕收集起来；只递还在屏幕上/刚飘走的，尽快让 Coo 自己挑着说。
   */
  private async pollDanmakuWatcher(): Promise<void> {
    if (this.danmakuPolling) return;
    if (!this.host) return;
    this.danmakuFastPoll = false;
    // 桌宠回应模式选「安静」：不主动搭话，也不截屏 OCR，等切回积极/默认再继续。
    if (this.proactivity() === 'quiet') return;
    if (!this.settings.companionScreen || !this.settings.mediaEnabled || !this.settings.mediaCompanion) {
      this.resetDanmakuWatcherState();
      return;
    }
    if (this.isConversationBusy()) {
      return;
    }
    let fg: ForegroundState | null = null;
    try {
      fg = await this.desktop.readForegroundState();
    } catch {
      return;
    }
    if (!fg || !fg.active) {
      if (this.danmakuPausedAt === 0) this.danmakuPausedAt = Date.now();
      return;
    }
    const proc = fg.process.trim().toLowerCase();
    const title = fg.title || '';
    const isDouyin = proc === 'douyin' || proc.includes('douyin');
    const isBrowser = ['msedge', 'chrome', 'firefox', 'brave', 'opera'].some(
      (name) => proc === name || proc.startsWith(`${name}.`) || proc.startsWith(name),
    );
    // B 站桌面端（进程 哔哩哔哩/bilibili）：看视频时前台飘屏弹幕走这里；「直播间」窗口交给绑定窗口那条路。
    const isBiliApp =
      /哔哩哔哩|bilibili/.test(proc) && !/直播间|直播姬|直播伴侣|桌面端直播/.test(title);
    const browserVideo = isBrowser && /抖音|douyin|tiktok|bilibili|哔哩哔哩|直播|视频/i.test(title);
    // 浏览器里的 B站视频页（标题含 哔哩哔哩/bilibili 且没有「直播」）：按视频飘屏弹幕处理，哪怕媒体会话误报 live。
    const isBiliBrowserVideo = isBrowser && /哔哩哔哩|bilibili/i.test(title) && !/直播/.test(title);
    const browserLive =
      isBrowser && /直播/.test(title) && /bilibili|哔哩哔哩|抖音|douyin/.test(title);
    // 视频飘屏模式（B站桌面端主窗口 / B站浏览器视频页 / 抖音录播等）：弹幕必须“动起来”才算，字幕和画面文字不接。
    const liveMode = !isBiliApp && !isBiliBrowserVideo && (this.recentMediaKind === 'live' || browserLive);
    const videoMotionMode =
      isBiliApp ||
      isBiliBrowserVideo ||
      (isDouyin && this.recentMediaKind === 'video') ||
      (browserVideo && !browserLive && this.recentMediaKind !== 'live' && !isDouyin);
    if (!isDouyin && !browserVideo && !isBiliApp) {
      if (this.danmakuPausedAt === 0) this.danmakuPausedAt = Date.now();
      return;
    }
    // 绑定了直播窗口时：前台是视频内容（B站主窗口看视频 / 抖音录播 / 浏览器视频）仍允许前台飘屏弹幕；
    // 前台是直播窗口（正在看直播）时交给绑定窗口的评论区，避免同一段直播读两遍。
    const isVideoForeground =
      isBiliApp ||
      isBiliBrowserVideo ||
      (isDouyin && this.recentMediaKind === 'video') ||
      (browserVideo && this.recentMediaKind !== 'live' && !isDouyin);
    if (this.liveWindowActive() && !isVideoForeground) return;
    if (this.danmakuPausedAt > 0) {
      if (Date.now() - this.danmakuPausedAt > 30_000) this.resetDanmakuWatcherState();
      this.danmakuPausedAt = 0;
    }
    this.danmakuPolling = true;
    try {
      const frame = await this.captureScreenFrame(1600);
      let ocr;
      try {
        ocr = await ocrImageBytes(frame.bytes, 'jpg');
      } catch {
        return;
      }
      const now = Date.now();
      for (const [key, at] of this.danmakuSeen) {
        if (now - at > DANMAKU_SEEN_TTL_MS) this.danmakuSeen.delete(key);
      }
      for (const [name, at] of this.recentDanmakuAuthors) {
        if (now - at > 180_000) this.recentDanmakuAuthors.delete(name);
      }
      for (const name of danmakuAuthorNames(ocr.lines)) this.recentDanmakuAuthors.set(name, now);
      const keyOf = (text: string) => text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase();
      const authorNames = [...this.recentDanmakuAuthors.keys()];
      const rawCandidates = ocr.lines
        .filter((line) =>
          likelyDanmakuLine(line, { live: liveMode }),
        )
        .filter((line) => !authorNames.some((name) => line.text.includes(name)))
        .filter((line) => !this.isSelfSpeechFragment(keyOf(line.text)));
      let candidates = rawCandidates;
      if (videoMotionMode) {
        const sourceKey = `${proc}|${title}`;
        if (this.floatingSourceKey !== sourceKey) {
          this.floatingSourceKey = sourceKey;
          this.floatingPrev.clear();
          this.danmakuSeen.clear();
          this.danmakuPrimed = false;
        }
        this.danmakuFastPoll = true;
        const tracked = filterMovingScreenDanmaku(this.floatingPrev, rawCandidates, now, {
          step: DANMAKU_MOTION_STEP,
          ttlMs: DANMAKU_MOTION_PREV_TTL_MS,
        });
        this.floatingPrev = tracked.current;
        candidates = tracked.moved;
      } else {
        this.floatingPrev.clear();
        this.floatingSourceKey = '';
      }
      if (!this.danmakuPrimed) {
        // 第一次扫描只建立当前屏幕的基线，避免把已有的界面字/视频标题当新弹幕。
        for (const line of candidates) this.danmakuSeen.set(keyOf(line.text), now);
        this.danmakuPrimed = true;
        return;
      }
      for (const line of candidates) {
        const key = keyOf(line.text);
        if (this.danmakuSeen.has(key)) {
          this.danmakuSeen.set(key, now);
          const existing = this.pendingDanmaku.find((item) => keyOf(item.text) === key);
          if (existing) existing.lastSeen = now;
          continue;
        }
        this.danmakuSeen.set(key, now);
        if (!this.pendingDanmaku.some((item) => keyOf(item.text) === key)) {
          this.pendingDanmaku.push({
            text: line.text,
            zone: line.x >= 600 ? '偏右' : line.y <= 220 ? '上部' : '中部',
            lastSeen: now,
          });
        }
      }
      this.pendingDanmaku = this.pendingDanmaku.filter(
        (item) =>
          item.source === 'window'
            ? now - item.lastSeen <= LIVE_WINDOW_PENDING_FRESH_MS
            : now - item.lastSeen <= DANMAKU_FRESH_MS && !this.isSelfSpeechFragment(keyOf(item.text)),
      );
      while (this.pendingDanmaku.length > DANMAKU_PENDING_MAX) this.pendingDanmaku.shift();
      if (this.pendingDanmaku.length === 0) return;
      await this.deliverPendingDanmaku('screen');
    } catch {
      // Screen/OCR failures are best-effort; the next poll will try again.
    } finally {
      this.danmakuPolling = false;
    }
  }

  /** 把待发弹幕/评论按冷却和忙碌状态递一轮给 Coo；屏幕弹幕与绑定窗口评论共用。 */
  private async deliverPendingDanmaku(source: 'screen' | 'window'): Promise<void> {
    if (this.pendingDanmaku.length === 0) return;
    if (
      this.proactivity() === 'quiet' ||
      this.isConversationBusy() ||
      this.preparingKinds.has('danmaku') ||
      this.holdRemainingMs('danmaku') > 0 ||
      !this.host ||
      !this.settings.mediaCompanion
    ) {
      return;
    }
    const windowMode = source === 'window';
    // 窗口评论按权重大的先答、同权先出现的先说；屏幕弹幕保持原来的最新几条。
    const picks = windowMode
      ? [...this.pendingDanmaku]
          .sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1) || a.lastSeen - b.lastSeen)
          .slice(0, DANMAKU_PUSH_MAX)
      : this.pendingDanmaku.slice(-DANMAKU_PUSH_MAX);
    if (picks.length === 0) return;
    const picked = new Set(picks);
    this.pendingDanmaku = this.pendingDanmaku.filter((item) => !picked.has(item));
    const visionFrame =
      this.settings.companionScreen &&
      this.host.modelFacts.accepts('image/jpeg') &&
      this.recentVisionFrame &&
      this.recentVisionFrame.seq !== this.lastVisionSeqForDanmaku &&
      Date.now() - this.recentVisionFrame.at < 30_000
        ? this.recentVisionFrame
        : null;
    this.setCompanionPreparing('danmaku', true);
    try {
      await this.host.pushEvent(
        {
          type: 'concierge.danmaku',
          ts: new Date().toISOString(),
          source: this.id,
          origin: 'internal',
          ephemeral: true,
          senderKey: 'concierge.danmaku-watch',
          text: [
            windowMode ? '【陪看 · 直播间评论】' : '【陪看 · 屏幕弹幕（OCR）】',
            windowMode
              ? '刚刚直播间评论区新出现的评论（从绑定的直播窗口读取，本机 OCR，可能有错字；括号里是类型和回复权重，权重大的先说，权重 0 的已过滤）：'
              : '刚刚还在屏幕上的新弹幕候选（本机 OCR，可能有错，也可能混有界面文字/字幕）：',
            ...picks.map(
              (item) =>
                `- ${item.text}（${item.zone}${windowMode && item.weight !== undefined ? `，权重 ${item.weight}` : ''}）`,
            ),
            windowMode
              ? '自己从里面挑 1–2 条像真评论、有意思的接一句、吐槽或回一下，不要全念；礼物/关注通知不是普通聊天，按内容决定要不要提一句；读不通就别念、别编。同一次输出里同时给出 pet_say 和 end_turn；别每句都用固定句式，「喵呜」只是偶尔用。不要说“OCR/检测到弹幕/屏幕上有弹幕”。'
              : '自己从里面挑 1–2 条像真弹幕、有意思的接一句、吐槽或回一下，不要全念；界面按钮、设置项、系统提示、视频字幕不要当弹幕；如果都不像弹幕或读不通（只调用 end_turn）。同一次输出里同时给出 pet_say 和 end_turn；别每句都用固定句式，「喵呜」只是偶尔用。不要说“OCR/检测到弹幕/屏幕上有弹幕”。',
            this.replyLanguageRule('danmaku'),
            visionFrame
              ? '已附当前屏幕画面（实时画面分析抓拍）：可结合画面理解弹幕/评论里的语境，但别做画面解说，也别把画面里的字幕/界面文字当成弹幕。'
              : '',
          ].join('\n'),
          ...(visionFrame
            ? {
                blobs: [
                  {
                    bytes: visionFrame.bytes,
                    mime: 'image/jpeg',
                    name: 'concierge-danmaku-screen.jpg',
                    fallbackText: '当前屏幕截图（实时画面分析）。',
                  },
                ],
              }
            : {}),
          meta: {
            lines: picks.map((item) => item.text),
            source,
            ...(visionFrame ? { screenshot: true } : {}),
            ...(windowMode
              ? {
                  items: picks.map((item) => ({
                    id: item.id,
                    sender: item.sender,
                    text: item.body,
                    kind: item.kind,
                    weight: item.weight,
                  })),
                }
              : {}),
          },
        },
    { trigger: 'flush' },
  );
  this.markCompanionEventPushed('danmaku');
  if (visionFrame) this.lastVisionSeqForDanmaku = visionFrame.seq;
  if (windowMode) {
        const now = Date.now();
        for (const item of picks) {
          if (item.id && item.sender) {
            this.liveReplyTargets.push({ id: item.id, sender: item.sender, text: item.body ?? '', at: now });
          }
          if (item.id) {
            const row = this.liveRows.find((entry) => entry.id === item.id);
            if (row) row.delivered = true;
          }
        }
        this.liveReplyTargets = this.liveReplyTargets.filter((entry) => now - entry.at < 120_000).slice(-12);
      }
    } finally {
      this.setCompanionPreparing('danmaku', false);
    }
  }

  private ensureLiveWorker(): LiveWindowWorker {
    if (!this.liveWorker) this.liveWorker = new LiveWindowWorker();
    return this.liveWorker;
  }

  /** 傻瓜式自动挑直播窗口并绑定：优先开播软件 / 直播间窗口，沿用上次同一窗口类型的评论区，否则用该窗口类型的默认评论区。 */
  private async autoBindLiveWindow(previous: LiveWindowBinding | null): Promise<LiveWindowBinding | null> {
    this.liveAutoForceBind = false;
    let windows: LiveWindowInfo[] = [];
    try {
      windows = await this.ensureLiveWorker().listWindows();
    } catch {
      windows = [];
    }
    const picked = pickLiveWindowCandidate(windows);
    if (!picked) {
      if (this.settings.liveWindow) {
        this.lastLiveCrop = this.settings.liveWindow.crop;
        this.lastLiveKey = `${this.settings.liveWindow.processName}|${this.settings.liveWindow.title}`;
        this.settings = this.store.writeSettings({ liveWindow: null });
      }
      return null;
    }
    return this.saveAutoLiveBinding(picked, previous);
  }

  /** 自动模式下写入绑定：同一窗口类型沿用已有/上次评论区，否则按窗口类型给默认评论区（B站直播间与抖音不同）。 */
  private saveAutoLiveBinding(match: LiveWindowInfo, previous: LiveWindowBinding | null): LiveWindowBinding | null {
    const key = `${match.processName}|${match.title}`;
    const sameAsPrevious = Boolean(previous && `${previous.processName}|${previous.title}` === key);
    const crop = sameAsPrevious
      ? previous!.crop
      : this.lastLiveCrop && this.lastLiveKey === key
        ? this.lastLiveCrop
        : defaultLiveCropForWindow(match.processName, match.title);
    const binding: LiveWindowBinding = {
      hwnd: match.hwnd,
      pid: match.pid,
      processName: match.processName,
      title: match.title,
      startTime: match.startTime,
      crop,
    };
    this.lastLiveCrop = crop;
    this.lastLiveKey = key;
    this.settings = this.store.writeSettings({ liveWindow: binding });
    this.resetLiveCaptureState();
    this.liveWindowStatus = 'baseline';
    return this.settings.liveWindow;
  }

  /** 前台窗口若是「直播窗口」（直播伴侣/直播姬、抖音、B站桌面端直播间、浏览器直播页）返回对应标记，否则空串。 */
  private foregroundLiveKey(processName: string, title: string): string {
    const proc = processName.toLowerCase();
    const text = `${proc} ${title}`.toLowerCase();
    if (/直播伴侣|直播姬|直播助手|livehime/.test(text)) return 'live-app';
    if (/douyin/.test(proc) || /抖音/.test(title)) return 'douyin';
    if (/哔哩哔哩|bilibili/.test(proc) && /直播间|直播姬|直播伴侣|桌面端直播/.test(title)) return 'bili-live';
    if (
      /chrome|msedge|firefox|brave|opera/.test(proc) &&
      /直播/.test(title) &&
      /bilibili|哔哩哔哩|抖音|douyin/.test(title)
    ) {
      return 'browser-live';
    }
    return '';
  }

  /** 前台是视频内容（B站主窗口看视频 / 浏览器视频 / 抖音录播）时，直播间窗口评论让位给前台视频飘屏弹幕。 */
  private foregroundIsVideoContent(fg: ForegroundState): boolean {
    const proc = fg.process.trim().toLowerCase();
    const title = fg.title || '';
    if (this.foregroundLiveKey(fg.process, title)) return false;
    if (/哔哩哔哩|bilibili/.test(proc)) return true;
    const isBrowser = ['msedge', 'chrome', 'firefox', 'brave', 'opera'].some(
      (name) => proc === name || proc.startsWith(`${name}.`) || proc.startsWith(name),
    );
    if (isBrowser && /哔哩哔哩|bilibili|抖音|douyin|视频|video/i.test(title)) return true;
    if (/douyin/.test(proc) && this.recentMediaKind === 'video') return true;
    return false;
  }

  /** 傻瓜式跟随：用户切到另一个直播窗口（比如从抖音切到B站直播间）时自动换绑到那个窗口；不是直播窗口就不动。 */
  private async followForegroundLiveWindow(
    fg: ForegroundState | null,
    current: LiveWindowBinding | null,
  ): Promise<LiveWindowBinding | null> {
    if (!fg || !fg.active) return null;
    const title = fg.title || '';
    if (!this.foregroundLiveKey(fg.process, title)) return null;
    const proc = fg.process.trim().toLowerCase();
    if (current && current.processName.toLowerCase() === proc && current.title === title) return null;
    let windows: LiveWindowInfo[] = [];
    try {
      windows = await this.ensureLiveWorker().listWindows();
    } catch {
      return null;
    }
    const match = windows.find(
      (win) =>
        !win.minimized &&
        win.processName.toLowerCase() === proc &&
        (win.title === title || (Boolean(win.title) && (win.title.includes(title) || title.includes(win.title)))),
    );
    if (!match) return null;
    return this.saveAutoLiveBinding(match, null);
  }

  /** 绑定窗口/改评论区/解绑时清掉旧的抓取状态（评论跟踪基线、待发评论、结束页标记）。 */
  private resetLiveCaptureState(): void {
    this.liveCommentTracker.reset();
    this.pendingDanmaku = this.pendingDanmaku.filter((item) => item.source !== 'window');
    this.liveWindowError = '';
    this.liveWindowLastVisible = [];
    this.liveWindowRawLines = [];
    this.liveEmptyPolls = 0;
    this.liveEnded = false;
    this.liveReplyTargets = [];
    this.liveRows = [];
  }

  private rememberLiveCrop(binding: LiveWindowBinding | null): void {
    if (!binding) return;
    this.lastLiveCrop = binding.crop;
    this.lastLiveKey = `${binding.processName}|${binding.title}`;
  }

  private clearLiveWindowTimer(): void {
    if (this.liveWindowTimer) {
      clearTimeout(this.liveWindowTimer);
      this.liveWindowTimer = null;
    }
  }

  private scheduleLiveWindowWatcher(delayMs = 1_500): void {
    this.clearLiveWindowTimer();
    if (!this.host) return;
    const timer = setTimeout(() => {
      this.liveWindowTimer = null;
      void this.pollLiveWindowWatcher().finally(() => {
        if (this.host) this.scheduleLiveWindowWatcher(this.liveWindowNextDelayMs());
      });
    }, Math.max(300, delayMs));
    timer.unref?.();
    this.liveWindowTimer = timer;
  }

  private liveWindowNextDelayMs(): number {
    if (!this.settings.liveWindow) return 5_000;
    if (
      this.liveWindowStatus === 'error' ||
      this.liveWindowStatus === 'paused' ||
      this.liveWindowStatus === 'ended' ||
      this.liveWindowStatus === 'idle'
    ) {
      return this.settings.liveAuto && this.liveWindowStatus === 'idle' ? 3_000 : 5_000;
    }
    return 1_500;
  }

  /** 抖音观看端窗口（不是直播伴侣/直播姬）：检测到在放录播视频时让前台整屏弹幕继续工作；直播（或没报媒体）时用窗口评论。 */
  private isDouyinViewerWindow(binding: { processName: string; title: string }): boolean {
    const proc = binding.processName.toLowerCase();
    return (proc === 'douyin' || proc.startsWith('douyin')) && !/直播伴侣|直播姬|livehime|bilibili/i.test(binding.title);
  }

  private liveWindowActive(): boolean {
    const binding = this.settings.liveWindow;
    if (!binding) return false;
    if (!this.settings.companionScreen || !this.settings.mediaEnabled || !this.settings.mediaCompanion) return false;
    if (this.isDouyinViewerWindow(binding) && this.recentMediaKind === 'video') return false;
    return true;
  }

  /**
   * 绑定窗口的直播评论观察：约 1.5 秒抓一次该窗口的评论区（WGC，窗口被遮挡也能读）做 OCR，
   * 首帧做基线、新评论连续两帧出现才确认，再把新鲜评论交给 Coo 自己挑着接话。
   */
  private async pollLiveWindowWatcher(): Promise<void> {
    if (this.liveWindowPolling) return;
    if (!this.host) return;
    // 桌宠回应模式选「安静」：不主动搭话，也不读取直播窗口评论。
    if (this.proactivity() === 'quiet') {
      this.liveWindowStatus = 'paused';
      return;
    }
    if (
      !this.settings.companionScreen ||
      !this.settings.mediaEnabled ||
      !this.settings.mediaCompanion ||
      !this.settings.liveEnabled
    ) {
      this.liveWindowStatus = 'paused';
      return;
    }
    if (this.isConversationBusy()) return;
    this.liveWindowPolling = true;
    try {
      let binding = this.settings.liveWindow;
      let fg: ForegroundState | null = null;
      if (this.settings.liveAuto) {
        try {
          fg = await this.desktop.readForegroundState();
        } catch {
          fg = null;
        }
        if (fg && fg.active && this.foregroundIsVideoContent(fg)) {
          this.liveWindowStatus = 'paused';
          return;
        }
        // 傻瓜式跟随：切到另一个直播窗口（如从抖音切到B站直播间）时自动换绑。
        if (fg && fg.active) {
          const followed = await this.followForegroundLiveWindow(fg, binding);
          if (followed) binding = followed;
        }
      }
      // 自动模式下当前绑定如果不是直播窗口（例如之前误绑的 B站主窗口），重新自动挑。
      if (this.settings.liveAuto && binding && !this.liveAutoForceBind && !pickLiveWindowCandidate([binding])) {
        this.liveAutoForceBind = true;
      }
      // 傻瓜式：没绑定、或者绑定的窗口重开/最小化失效时，自动重新找直播窗口并绑定。
      if (this.settings.liveAuto && (!binding || this.liveAutoForceBind)) {
        binding = await this.autoBindLiveWindow(binding);
        if (!binding) {
          this.liveWindowStatus = 'idle';
          this.liveWindowError = '';
          return;
        }
      }
      if (!binding) {
        this.liveWindowStatus = 'idle';
        return;
      }
      if (this.isDouyinViewerWindow(binding) && this.recentMediaKind === 'video') {
        this.liveWindowStatus = 'paused';
        return;
      }
      const target: LiveWindowTarget = {
        hwnd: binding.hwnd,
        pid: binding.pid,
        processName: binding.processName,
        startTime: binding.startTime,
      };
      const shot = await this.ensureLiveWorker().capture(target, binding.crop, { ocr: true });
      const now = Date.now();
      const ocrLines = shot.ocr?.lines ?? [];
      const tracked = this.liveCommentTracker.ingest(ocrLines, now);
      this.liveWindowError = '';
      this.liveWindowLastAt = now;
      this.liveWindowLastVisible = tracked.visible.map(formatLiveCommentLine).slice(-14);
      this.liveWindowRawLines = ocrLines.map((line) => normalizeLiveText(line.text)).slice(0, 40);

      // 评论区没有文字/只有界面字时连续两次后做一次整窗 OCR：若是直播结束后的复盘页就暂停并标成 ended。
      const rawEmpty = ocrLines.length === 0;
      const looksEnded = detectLiveEndedPage(ocrLines);
      if (!rawEmpty && !looksEnded) {
        this.liveEmptyPolls = 0;
        this.liveEnded = false;
      } else {
        this.liveEmptyPolls += 1;
        if (looksEnded) this.liveEnded = true;
        if (this.liveEmptyPolls >= 2 && !this.liveEnded) {
          this.liveEmptyPolls = 0;
          try {
            const full = await this.ensureLiveWorker().capture(target, binding.crop, { full: true, ocr: true });
            if (detectLiveEndedPage(full.ocr?.lines ?? [])) this.liveEnded = true;
          } catch {
            // 整窗检查只是辅助判断，失败不影响评论区本身的读取。
          }
        }
      }
      if (this.liveEnded) {
        this.liveWindowStatus = 'ended';
        this.liveCommentTracker.reset();
        this.pendingDanmaku = this.pendingDanmaku.filter((item) => item.source !== 'window');
        return;
      }
      if (tracked.baseline) this.liveWindowStatus = 'baseline';
      else if (rawEmpty) this.liveWindowStatus = 'noText';
      else if (tracked.visible.length === 0) this.liveWindowStatus = 'filtered';
      else this.liveWindowStatus = 'watching';

      this.pendingDanmaku = this.pendingDanmaku.filter(
        (item) =>
          now - item.lastSeen <= (item.source === 'window' ? LIVE_WINDOW_PENDING_FRESH_MS : DANMAKU_FRESH_MS) &&
          !(item.source !== 'window' && this.isSelfSpeechFragment(item.text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase())),
      );
      const selfNames = this.settings.liveSelfNames
        .split(/[,，\n]/)
        .map((name) => name.trim())
        .filter(Boolean);
      const weights = this.settings.liveWeights;
      for (const comment of tracked.fresh) {
        // 自己的直播间昵称（开播时自己发的评论）不投喂、不记记忆，避免接自己的话。
        if (selfNames.some((name) => name === comment.sender)) continue;
        const weight = weightOfLiveComment(weights, comment.kind);
        const row = {
          id: comment.id ?? `lc-${now}-${this.liveRows.length}`,
          sender: comment.sender,
          text: comment.text,
          kind: comment.kind,
          at: now,
          weight,
        };
        this.liveMemory.add({ id: row.id, sender: row.sender, text: row.text, kind: row.kind, at: now });
        this.liveRows.push(row);
        // 权重 0 的类型（默认是进场）只显示、只记记忆，不交给 Coo。
        if (weight <= 0) continue;
        const text = `${comment.sender}：${comment.text}`;
        if (!this.pendingDanmaku.some((item) => item.source === 'window' && item.id === row.id)) {
          this.pendingDanmaku.push({
            text,
            zone: liveKindLabel(comment.kind),
            lastSeen: now,
            source: 'window',
            weight,
            kind: comment.kind,
            id: row.id,
            sender: comment.sender,
            body: comment.text,
            at: now,
          });
        }
      }
      if (this.liveRows.length > 100) this.liveRows = this.liveRows.slice(-100);
      while (this.pendingDanmaku.length > DANMAKU_PENDING_MAX) this.pendingDanmaku.shift();
      if (this.settings.liveReplyEnabled) await this.deliverPendingDanmaku('window');
    } catch (error) {
      this.liveWindowError = error instanceof Error ? error.message : String(error);
      if (
        this.settings.liveAuto &&
        /WINDOW_STALE|WINDOW_MINIMIZED|WINDOW_IDENTITY|WINDOW_SIZE|invalid window handle/i.test(this.liveWindowError)
      ) {
        // 自动模式下窗口失效不是错误：下次轮询自动找新窗口重新绑定。
        this.liveAutoForceBind = true;
        this.liveWindowStatus = 'idle';
      } else {
        this.liveWindowStatus = 'error';
      }
    } finally {
      this.liveWindowPolling = false;
    }
  }

  /** 陪听陪看开着时用常驻 PowerShell 探测媒体会话，读取从约 1 秒降到几乎瞬时。 */
  private syncMediaWatcher(): void {
    const wanted = Boolean(this.host && this.settings.mediaEnabled && this.settings.mediaCompanion);
    if (wanted) startNowPlayingWatch();
    else stopNowPlayingWatch();
  }

  private readCurrentMediaForCompanion(): Promise<NowPlaying | null> {
    return readNowPlaying();
  }

  /**
   * 这一轮是不是我们自己推的自动陪聊轮（而不是用户在聊天）：
   * 只有自动轮才允许在换视频时被打断，用户自己的轮次绝不抢。
   */
  private inFlightAutoTurn(): boolean {
    if (!this.isConversationBusy()) return false;
    this.prunePendingAutoRemarks();
    if (this.pendingAutoRemarks.size === 0) return false;
    try {
      const events = this.host?.store.range({ limit: 20 }) ?? [];
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const type = String(events[i]?.type ?? '');
        if (type === 'desktop-pet.message' || type === 'desktop-pet.speech' || type === 'console.message') return false;
        if (type.startsWith('concierge.')) return true;
      }
    } catch {
      // 读不到事件库就按保守处理：当作自动轮（pendingAutoRemarks 里有记录）。
    }
    return true;
  }

  /** 换视频时把旧回复的朗读清掉（队列 + 正在播的），别让旧内容的声音在新视频里继续冒出来。 */
  private dropStaleSpeechForSwitch(): void {
    // 只丢自动陪聊的旧朗读；正常互动（用户聊天、戳一戳等）的朗读不动。
    this.voicePending = this.voicePending.filter((item) => !item.auto);
    if (this.voiceCurrentAuto) interruptSpeech();
  }

  /** 换歌/换视频时主动把标题、进度和当前歌词递给 Coo，让它像有情绪的朋友一样开口。 */
  private async pollMediaCompanion(): Promise<void> {
    if (!this.host || !this.settings.mediaEnabled || !this.settings.mediaCompanion || this.mediaPolling) return;
    this.mediaPolling = true;
    let claimed = false;
    try {
      // 桌宠回应模式选「安静」：不主动搭话，也不采样/截屏（放在 try 里，finally 仍会重新排期，切回积极/默认能恢复）。
      if (this.proactivity() === 'quiet') return;
      const busy = this.isConversationBusy();
      const autoRound = busy && this.inFlightAutoTurn();
      if (busy && !autoRound) return;
      let now: NowPlaying | null = null;
      try {
        now = await this.readCurrentMediaForCompanion();
      } catch {
        // A transient media-session read failure should not cause the same song to be announced twice.
        return;
      }
      if (!this.host || !this.settings.mediaEnabled || !this.settings.mediaCompanion) return;
      if (!now || !now.title) {
        this.mediaSessionPlaying = false;
        if (this.mediaSessionLostAt === 0) this.mediaSessionLostAt = Date.now();
        this.lastObservedMediaPositionAt = 0;
        this.mediaSessionStale = false;
        this.pendingMediaSwitch = false;
        this.lastMediaKey = '';
        this.lastMediaWasVideo = false;
        this.lastMediaCommentAt = 0;
        this.lastMediaPosition = 0;
        this.lastMediaDuration = 0;
        this.lastMediaStatus = '';
        // 抖音等不报告媒体会话时，仍然用前台窗口 + 实时画面变化来陪看。
        await this.pollMediaVisionFallback();
        return;
      }
      if (now.status !== 'Playing') {
        this.mediaSessionPlaying = false;
        if (this.mediaSessionLostAt === 0) this.mediaSessionLostAt = Date.now();
        this.lastObservedMediaPositionAt = 0;
        this.mediaSessionStale = false;
        if (now.status === 'Stopped' || now.status === 'Closed') {
          this.lastMediaKey = '';
          this.pendingMediaSwitch = false;
        }
        this.lastMediaStatus = now.status;
        await this.pollMediaVisionFallback();
        return;
      }
      this.mediaSessionPlaying = true;
      this.mediaSessionLostAt = 0;
      const roughKind = this.nowPlayingKind(now);
      if (roughKind === 'live' || now.durationSeconds <= 0) {
        this.lastObservedMediaPositionAt = 0;
        this.lastObservedMediaPosition = now.positionSeconds;
        this.mediaSessionStale = false;
      } else {
        if (
          this.lastObservedMediaPositionAt === 0 ||
          Math.abs(now.positionSeconds - this.lastObservedMediaPosition) > 0.05
        ) {
          this.lastObservedMediaPositionAt = Date.now();
        }
        this.lastObservedMediaPosition = now.positionSeconds;
        // 8 秒内进度完全不动而会话仍报 Playing、声音也还在响：抖音等 App 的会话信息已经卡住。
        this.mediaSessionStale = Date.now() - this.lastObservedMediaPositionAt > 8_000;
      }
      const previousPosition = this.lastMediaPosition;
      const previousDuration = this.lastMediaDuration;
      const previousStatus = this.lastMediaStatus;
      const durationChanged =
        roughKind !== 'live' && previousDuration > 0 && Math.abs(now.durationSeconds - previousDuration) > 2;
      const positionReset =
        roughKind !== 'live' && previousPosition > 0 && now.positionSeconds + 3 < previousPosition;
      const playbackRestarted = previousStatus !== '' && previousStatus !== 'Playing';
      const mediaSwitched = durationChanged || positionReset || playbackRestarted;
      this.lastMediaPosition = now.positionSeconds;
      this.lastMediaDuration = now.durationSeconds;
      this.lastMediaStatus = now.status;
      const key = `${now.title}\u0000${now.artist}\u0000${now.album}\u0000${now.appId}`;
      if (mediaSwitched) this.pendingMediaSwitch = true;
      const contentSwitched = mediaSwitched || this.pendingMediaSwitch;
      const isNew = key !== this.lastMediaKey || contentSwitched;
      if (key !== this.lastMediaKey || mediaSwitched) {
        this.lastObservedMediaPositionAt = Date.now();
        this.mediaSessionStale = false;
      }
      if (mediaSwitched) {
        // Same generic title (e.g. a Douyin feed video) but a new clip/song started within it:
        // treat it as new media and don't reuse the previous recognition result.
        this.lastMediaKey = '';
      }
      // 换了内容（换歌/换视频/同标题的下一个片段）：旧的识曲、歌词、重复计数、旧画面缓存、待发弹幕都立刻作废，
      // 不能等到下一次成功递出媒体事件才更新——否则中途的听声事件还会带着旧视频/旧歌的上下文去接话。
      if (mediaSwitched || key !== this.recentMediaKey) {
        this.resetMediaContentContext(Date.now(), key, `${now.title}${now.artist ? ` — ${now.artist}` : ''}`, roughKind);
      }
      // 实时画面分析：视频/直播即使没换内容，画面明显变化（换场景、转场、弹幕大爆发等）也抓一张递给 Coo；
      // 纯音乐不做画面采样（听歌为主，最多每分钟兜底看一眼播放器）。
      let visualChanged = false;
      let visualSample: ScreenSample | null = null;
      const visionNow = Date.now();
      if (
        roughKind !== 'song' &&
        this.settings.companionScreen &&
        this.host.modelFacts.accepts('image/jpeg') &&
        visionNow - this.lastMediaVisionSampleAt >= VISION_SAMPLE_INTERVAL_MS
      ) {
        this.lastMediaVisionSampleAt = visionNow;
        try {
          visualSample = await this.desktop.captureSample(32);
        } catch {
          visualSample = null;
        }
        if (this.lastMediaVisionKey !== key) {
          this.lastMediaVisionKey = key;
          this.lastMediaVisionSample = null;
        }
        if (visualSample) {
          visualChanged = compareScreenSamples(this.lastMediaVisionSample, visualSample).changed;
        }
      }
      // 换视频的转场/加载白屏：别把它当当前画面递出去，等真正的画面出现再算变化。
      if (visualChanged && isBlankScreenSample(visualSample)) return;
      if (!isNew && !visualChanged) return;
      // 自动轮在途 + 换内容（新歌/新视频）：打断旧一轮，带着新内容重新问，别让旧视频的回复冒出来。
      const preempt = autoRound && isNew && Date.now() - this.lastMediaPreemptAt >= 4_000;
      if (busy && !preempt) return;
      if (!preempt) {
        if (this.companionCooldownActive('media')) return;
        if (this.holdRemainingMs('media') > 0) return;
      }
      this.setCompanionPreparing('media', true);
      claimed = true;
      const looksLikeSong = this.nowPlayingLooksLikeSong(now);
      let recognizedSong: RecognizedSong | null = null;
      if (isNew && !looksLikeSong && !preempt) {
        const sameRecognizeKey = this.lastRecognizeKey === key;
        const recognizeStale = Date.now() - this.lastRecognizeAt >= MEDIA_RECOGNIZE_REFRESH_MS;
        if (sameRecognizeKey && this.lastRecognizedSong && !recognizeStale) {
          recognizedSong = this.lastRecognizedSong;
        } else if (!sameRecognizeKey || recognizeStale) {
          // 播放器标题不是歌名（直播、抖音页面等）：听一段系统声音，用 Shazam 指纹识别真实歌名。
          this.lastRecognizeKey = key;
          this.lastRecognizeAt = Date.now();
          if (this.isConversationBusy()) return;
          const found = await this.recognizeSongFromAudio();
          if (!this.host || !this.settings.mediaEnabled || !this.settings.mediaCompanion) return;
          if (this.isConversationBusy()) return;
          this.lastRecognizedSong = found;
          recognizedSong = found;
        } else {
          recognizedSong = this.lastRecognizedSong;
        }
      } else if (looksLikeSong) {
        this.lastRecognizeKey = key;
        this.lastRecognizedSong = null;
      } else {
        // 同一段视频/直播的画面变化事件：不为了每次画面变化都重新识曲，沿用还在有效期内的识曲结果。
        recognizedSong =
          this.lastRecognizeKey === key && Date.now() - this.lastRecognizeAt < MEDIA_RECOGNIZE_REFRESH_MS
            ? this.lastRecognizedSong
            : null;
      }
      const songLike = looksLikeSong || Boolean(recognizedSong);
      const mediaKind = this.nowPlayingKind(now, recognizedSong);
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
        const found = await this.findNowPlayingLyrics(effectiveNow);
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
    const videoLike = this.mediaVideoLike(mediaKind, foundLyric);
    const visualTrigger = visualChanged && videoLike;
    const sinceMediaShot = Date.now() - this.lastMediaScreenshotAt;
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
      this.settings.companionScreen &&
      (preempt || visualTrigger || Date.now() - this.lastMediaScreenshotAt >= MEDIA_SCREENSHOT_INTERVAL_MS)
    ) {
      try {
        const frame = await this.captureScreenFrame(1600);
        if (this.host.modelFacts.accepts('image/jpeg')) {
          videoBlobs = [{
            bytes: frame.bytes,
              mime: 'image/jpeg',
              name: 'concierge-media-screen.jpg',
              fallbackText: '当前屏幕截图（可能是播放器、桌面、视频或直播画面，可能包含字幕和弹幕）。',
            }];
          screenshotTaken = true;
          this.lastMediaScreenshotAt = Date.now();
          screenshotOcrText = await this.ocrScreenFrame(frame, 60);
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
        this.mediaSessionStale && videoLike
          ? screenshotTaken
            ? '系统媒体会话的标题/进度停住没更新，可能已经换了内容；这是刚拍的当前屏幕截图，请以截图里真正的画面和当前听到的内容为准，别按旧标题或刚才聊的话题接。'
            : '系统媒体会话的标题/进度停住没更新，可能已经换了内容；请以当前听到的内容为准，别按旧标题或刚才聊的话题接。'
          : '';
    const mediaRepeatLine =
        this.recentMediaCommentCount >= 2
          ? `这同一首/同一个视频已经陪聊过 ${this.recentMediaCommentCount - 1} 次：别重复之前说过的句式、歌词解读或感叹，这次换个新角度，或只轻轻补一句；别每次都先念一句歌词再解释；「喵呜」只是偶尔用，别每句结尾都加。`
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
      '【陪听陪看】用户正在播放音乐或视频。',
        `正在播放：${now.title}${now.artist ? ` — ${now.artist}` : ''}${now.album ? `《${now.album}》` : ''}`,
        kindLine,
        isNew
          ? '这是新换的内容（不是同一段视频里的画面变化）：只聊现在这段，不要提上一个视频/上一首歌的人物、画面或情节，也不要延续上一条回复。'
          : '',
        visualTrigger && !isNew
          ? '这是同一段视频/直播里刚出现明显变化的画面（实时画面分析抓拍，不是换了内容）：根据当前画面和听到的声音自然反应，别当新视频重头介绍，也别重复刚才说过的。'
          : '',
        mediaStaleLine,
        mediaRepeatLine,
        ocrMediaHint,
        screenshotOcrText,
        recognizedSong
          ? `听歌识曲：系统声音识别到《${recognizedSong.title}》${recognizedSong.artist ? ` — ${recognizedSong.artist}` : ''}（Shazam 音频指纹，歌名可能和媒体会话标题不同）`
          : '',
        `进度：${formatClock(now.positionSeconds)} / ${formatClock(now.durationSeconds)}`,
      lyricBlock,
      this.replyLanguageRule('media'),
      screenshotTaken && !videoLike
        ? '已附一张当前屏幕截图（兜底看一眼，可能只是播放器或桌面）：只作参考，仍以听到的声音/歌词为主，别做画面解说。'
        : '',
      prompt,
        '不要提这条提醒，也不要说“检测到你在听/看”。',
      ].filter(Boolean);
      if (this.isConversationBusy() && !preempt) return;
      // 新内容（换歌/换视频）：旧内容的音频还在缓冲或转写就作废，别按旧内容接话。
      if (isNew) this.dropAudioForContentSwitch();
      try {
        await this.host.pushEvent(
          {
            type: 'concierge.media',
            ts: new Date().toISOString(),
            source: this.id,
            origin: 'internal',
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
  if (preempt) {
    this.lastMediaPreemptAt = Date.now();
    this.dropStaleSpeechForSwitch();
  }
  this.markCompanionEventPushed('media');
  const mediaLabel = `${effectiveNow.title}${effectiveNow.artist ? ` — ${effectiveNow.artist}` : ''}`;
  this.recordScreen(mediaLabel);
        const switchedFromPrevious =
          this.recentMediaTitle !== '' && this.recentMediaTitle !== mediaLabel;
        if (switchedFromPrevious) {
          this.previousMediaTitle = this.recentMediaTitle;
          this.mediaSwitchedAt = Date.now();
          this.recentAudioTexts = [];
          this.recentMediaCommentCount = 0;
        }
        this.recentMediaCommentCount += 1;
        this.recentMediaKey = key;
        this.recentMediaTitle = mediaLabel;
        this.recentMediaKind = mediaKind;
        this.recentMediaAt = Date.now();
        this.recentMediaVerifiedSong = recognizedSong
          ? `${recognizedSong.title}${recognizedSong.artist ? ` — ${recognizedSong.artist}` : ''}`
          : '';
        this.recentMediaLyricHint = lyricBlock ? clip(lyricBlock, 260) : '';
        this.lastMediaKey = key;
        if (visualSample && screenshotTaken) this.lastMediaVisionSample = visualSample;
        this.pendingMediaSwitch = false;
        this.lastMediaWasVideo = videoLike;
        this.lastMediaCommentAt = Date.now();
      } catch {
        this.lastMediaKey = '';
        this.lastMediaWasVideo = false;
        this.lastMediaCommentAt = 0;
      }
    } finally {
      if (claimed) this.setCompanionPreparing('media', false);
      this.mediaPolling = false;
      if (this.host && this.settings.mediaEnabled && this.settings.mediaCompanion && !this.isConversationBusy()) {
        this.scheduleMediaCompanion();
      }
    }
  }

  /** 换内容时把缓冲里还没转写的旧音频丢掉，并让正在转写的旧结果作废（转写完发现代次变了就丢弃）。 */
  private dropAudioForContentSwitch(): void {
    this.audioContentEpoch += 1;
    this.audioChunks = [];
    this.audioBytes = 0;
    this.audioSilenceBytes = 0;
    this.clearAudioPreroll();
  }

  /** 换了内容（换歌/换视频/同标题的下一个片段）：旧识曲、旧歌词、重复计数和缓存的旧画面都作废。 */
  private resetMediaContentContext(now: number, key: string, label: string, kind: 'live' | 'video' | 'song' | ''): void {
    this.lastRecognizeKey = '';
    this.lastRecognizedSong = null;
    this.lastRecognizeAt = 0;
    this.recentAudioTexts = [];
    this.recentMediaCommentCount = 0;
    this.recentMediaVerifiedSong = '';
    this.recentMediaLyricHint = '';
    if (this.recentMediaTitle && this.recentMediaTitle !== label) {
      this.previousMediaTitle = this.recentMediaTitle;
      this.mediaSwitchedAt = now;
    }
    this.recentMediaKey = key;
    this.recentMediaTitle = label;
    this.recentMediaKind = kind;
    this.recentMediaAt = now;
    // 旧画面可能还是上一个视频的：作废缓存的实时画面，下一次听声/弹幕需要时再抓新的。
    this.recentVisionFrame = null;
    // 还没递出去的旧弹幕候选也别再递了，免得新视频开口还在接旧弹幕。
    this.pendingDanmaku = [];
    // 旧视频/旧歌最后几秒的音频还在缓冲或转写：立刻作废，别等它转写完再按旧内容接话。
    this.dropAudioForContentSwitch();
  }

  /**
   * 媒体会话没报告播放（抖音等 App 常见）时，仍对前台的视频/直播窗口做实时画面分析：
   * 低分辨率采样画面，明显变化就抓图递给 Coo（两次至少隔约 10 秒）；画面不动约每分钟兜底看一眼。
   * 只在前台是视频/直播类应用（含浏览器视频页）时生效；游戏由游戏陪伴负责，纯音乐/桌面不打扰。
   */
  private async pollMediaVisionFallback(): Promise<void> {
    if (!this.host || !this.settings.companionScreen || !this.host.modelFacts.accepts('image/jpeg')) return;
    if (this.proactivity() === 'quiet') return;
    const busy = this.isConversationBusy();
    // 用户在聊天：不打扰。自动陪聊轮在途时仍继续采样——换视频要能打断旧回复。
    const autoRound = busy && this.inFlightAutoTurn();
    if (busy && !autoRound) return;
    let fg: ForegroundState | null = null;
    try {
      fg = await this.desktop.readForegroundState();
    } catch {
      return;
    }
    if (!fg || !fg.active || isGameForeground(fg)) return;
    const proc = fg.process.trim().toLowerCase();
    const title = fg.title || '';
    const isBrowser = ['msedge', 'chrome', 'firefox', 'brave', 'opera'].some(
      (name) => proc === name || proc.startsWith(`${name}.`) || proc.startsWith(name),
    );
    const isVideoApp =
      /douyin|抖音|bilibili|哔哩哔哩|iqiyi|爱奇艺|youku|优酷|mgtv|芒果|tencentvideo|腾讯视频|qqlive|kuaishou|快手|ixigua|西瓜视频|youtube|netflix|twitch|vlc|mpv|potplayer/.test(proc) ||
      (isBrowser && /抖音|douyin|tiktok|bilibili|哔哩哔哩|直播|视频|youtube/i.test(title));
    if (!isVideoApp) {
      this.lastMediaFallbackKey = '';
      this.lastMediaFallbackSample = null;
      return;
    }
    const key = `${proc}\u0000${title}`;
    if (key !== this.lastMediaFallbackKey) {
      this.lastMediaFallbackKey = key;
      this.lastMediaFallbackSample = null;
      this.lastMediaFallbackSampleAt = 0;
    }
    const now = Date.now();
    if (now - this.lastMediaFallbackSampleAt < VISION_SAMPLE_INTERVAL_MS) return;
    this.lastMediaFallbackSampleAt = now;
    let sample: ScreenSample;
    try {
      sample = await this.desktop.captureSample(32);
    } catch {
      return;
    }
    const change = compareScreenSamples(this.lastMediaFallbackSample, sample);
    if (isBlankScreenSample(sample)) {
      // 白屏/黑屏/加载占位（换视频的转场）：不当作当前画面递出去，也把旧画面作废，免得被当成"当前屏幕"。
      this.recentVisionFrame = null;
      return;
    }
    const fallbackDue = now - this.lastMediaScreenshotAt >= MEDIA_SCREENSHOT_INTERVAL_MS;
    if (!change.changed && !fallbackDue) return;
    if (busy && !change.changed) return;
    // 自动轮在途 + 画面明显变化（换视频/换场景）：打断旧一轮，带着新画面重新问，避免旧视频的回复冒出来。
    const preempt = autoRound && change.changed && now - this.lastMediaPreemptAt >= 4_000;
    if (!preempt) {
      if (now - this.lastMediaScreenshotAt < VISION_MIN_PUSH_GAP_MS) return;
      if (this.preparingKinds.has('media')) return;
      if (this.companionCooldownActive('media') || this.holdRemainingMs('media') > 0) return;
    }
    this.setCompanionPreparing('media', true);
    try {
      let frame: ScreenFrame;
      try {
        frame = await this.captureScreenFrame(1600);
      } catch {
        return;
      }
      const trigger = change.changed ? 'visual-change' : 'fallback';
      const appLabel = title || fg.process || '前台窗口';
      const lines = [
        `【陪看 · 实时画面分析】前台是「${appLabel}」（视频/直播类应用），系统媒体会话没有报告正在播放什么，但已附刚抓的当前屏幕画面。`,
        '先看画面判断现在放的是什么：是视频、直播、游戏、音乐播放器/歌曲封面，还是别的桌面内容；再想一下（需要就查一查）。同一次输出里把 pet_say（随口说一两句）和 end_turn 两个工具调用一起给出，别分两轮。像坐在旁边一起看的朋友：说说你注意到的画面、感受或小吐槽；别做逐帧解说、别播报进度、别编画面里没有的东西，也别猜歌名或把画面里的内容硬说成正在播放的歌曲。',
        '如果画面里已经换成了另一个视频，只聊现在这个；不要提上一个视频的人物、画面或情节，也不要延续上一条回复。',
        this.replyLanguageRule('media'),
        '不要提这条提醒，也不要说“检测到你在看”。',
      ];
      await this.host.pushEvent(
        {
          type: 'concierge.media',
          ts: new Date().toISOString(),
          source: this.id,
          origin: 'internal',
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
      if (preempt) {
        this.lastMediaPreemptAt = Date.now();
        this.dropStaleSpeechForSwitch();
      }
      this.markCompanionEventPushed('media');
      this.lastMediaFallbackSample = sample;
      this.lastMediaScreenshotAt = Date.now();
      // 前台是视频/直播类应用且没有媒体会话时按视频处理：让屏幕弹幕恢复工作、直播窗口评论暂停，避免把视频右侧画面误读成直播评论。
      this.recentMediaKind = 'video';
      this.recentMediaTitle = appLabel;
      this.recentMediaAt = Date.now();
    } finally {
      this.setCompanionPreparing('media', false);
    }
  }

  private clearGameTimer(): void {
    if (this.gameTimer) {
      clearTimeout(this.gameTimer);
      this.gameTimer = null;
    }
  }

  private scheduleGameCompanion(delayMs = GAME_POLL_INTERVAL_MS): void {
    this.clearGameTimer();
    if (!this.host || !this.settings.gameCompanion) return;
    const timer = setTimeout(() => {
      this.gameTimer = null;
      void this.pollGameCompanion();
    }, Math.max(100, delayMs));
    timer.unref?.();
    this.gameTimer = timer;
  }

  private resetGameVision(): void {
    this.lastGameSample = null;
    this.lastGameSampleKey = '';
    this.lastGameScreenshotAt = 0;
  }

  /**
   * 实时画面分析陪玩：全屏游戏在前台时，约每 1.2 秒采一次低分辨率灰度画面；
   * 画面明显变化就抓一张当前画面递给 Coo 分析（受自动搭话间隔和听声优先约束），
   * 画面一直不动（或采样失败）时最多约每 1 分钟兜底看一眼。窗口游戏不触发，避免工作/普通窗口被误判。
   */
  private async pollGameCompanion(): Promise<void> {
    if (!this.host || !this.settings.gameCompanion || this.gamePolling) return;
    this.gamePolling = true;
    let claimed = false;
    let activeGame = false;
    try {
      // 桌宠回应模式选「安静」：不主动搭话，也不采样/截屏（放在 try 里，finally 仍会重新排期，切回积极/默认能恢复）。
      if (this.proactivity() === 'quiet') return;
      if (this.isConversationBusy()) return;
      let fg: ForegroundState | null = null;
      try {
        fg = await this.desktop.readForegroundState();
      } catch {
        return;
      }
      if (!this.host || !this.settings.gameCompanion) return;
      if (!fg || !isGameForeground(fg)) {
        this.lastGameKey = '';
        this.gameActiveSeenAt = 0;
        this.recentForegroundGame = null;
        this.resetGameVision();
        return;
      }
      activeGame = true;
      this.gameActiveSeenAt = Date.now();
      this.recentForegroundGame = {
        title: fg.title || fg.process || '游戏',
        process: fg.process,
        at: Date.now(),
      };
      // 用户关了“看屏幕”就不看画面（听声陪伴仍照常）。
      if (!this.settings.companionScreen) return;
      if (!this.host.modelFacts.accepts('image/jpeg')) return;
      const gameKey = `${fg.process}\u0000${fg.title}`;
      if (gameKey !== this.lastGameSampleKey) {
        this.lastGameSampleKey = gameKey;
        this.lastGameSample = null;
        this.lastGameScreenshotAt = 0;
      }
      // 低分辨率灰度采样只看画面有没有变；真正要递给 Coo 时再抓清晰截图。
      let sample: ScreenSample | null = null;
      try {
        sample = await this.desktop.captureSample(32);
      } catch {
        sample = null;
      }
      if (!this.host || !this.settings.gameCompanion) return;
      const now = Date.now();
      const change = sample ? compareScreenSamples(this.lastGameSample, sample) : null;
      const changed = Boolean(change?.changed);
      const fallbackDue = now - this.lastGameScreenshotAt >= GAME_SCREENSHOT_INTERVAL_MS;
      if (!changed && !fallbackDue) return;
      if (now - this.lastGameScreenshotAt < VISION_MIN_PUSH_GAP_MS) return;
      if (this.isConversationBusy()) return;
      if (this.preparingKinds.has('game')) return;
      if (this.holdRemainingMs('game') > 0) return;
      this.setCompanionPreparing('game', true);
      claimed = true;
      // 无论这次截图/递话成不成功都记下触发时间，避免失败时每个采样周期都重试；画面基准只在成功递出后更新。
      this.lastGameScreenshotAt = now;
      const trigger = changed ? 'change' : 'fallback';
      let blobs: BlobInput[] | undefined;
      let screenshotTaken = false;
      try {
        const frame = await this.captureScreenFrame(960);
        blobs = [{
          bytes: frame.bytes,
          mime: 'image/jpeg',
          name: 'concierge-game-screen.jpg',
          fallbackText: '当前游戏画面截图（可能包含游戏 UI、字幕或聊天）。',
        }];
        screenshotTaken = true;
      } catch {
        // Best-effort screenshot; without a picture we stay quiet instead of pretending to see.
      }
      if (!screenshotTaken) return;
      const title = fg.title || fg.process || '游戏';
      const captureNote =
        trigger === 'change'
          ? '已附刚抓拍的当前游戏画面（画面出现明显变化时自动抓拍，不是定时截图）。'
          : '已附当前游戏画面（画面一直没有明显变化，约每 1 分钟兜底看一眼）。';
      const lines = [
        `【打游戏中 · 实时画面分析】用户正在玩「${title}」${fg.process ? `（程序 ${fg.process}）` : ''}。`,
        `${captureNote}先看清画面里正在发生什么，再想一下（需要就查一查）；同一次输出里把 pet_say（随口说一两句）和 end_turn 两个工具调用一起给出，别分两轮。像坐旁边一起玩的朋友：看到帅的、险的、好笑的、剧情/任务变化就随口评一句、吐槽或给一句提醒；别做画面解说、别念 UI/每步指挥、别长篇科普，也别每次都问问题；截图里没有的别编。**不是每张截图都要开口**：如果画面和刚才差不多、或没什么值得说的，就只调用 end_turn 保持安静，别连续刷屏。开头用贴合语气的【happy】/【smug】等表情，不要写【thinking】。`,
        this.replyLanguageRule('game'),
        '这是当前游戏画面，不是视频、直播或歌曲封面；不要提这条提醒，也不要说“检测到你在玩游戏”。',
      ];
      if (this.isConversationBusy()) return;
      try {
        await this.host.pushEvent(
          {
            type: 'concierge.game',
            ts: new Date().toISOString(),
            source: this.id,
            origin: 'internal',
            ephemeral: true,
            senderKey: 'concierge.game-companion',
            text: lines.join('\n'),
            ...(blobs ? { blobs } : {}),
            meta: { process: fg.process, title: fg.title, screenshot: screenshotTaken, trigger },
          },
          { trigger: 'flush' },
        );
        this.markCompanionEventPushed('game');
        this.recordScreen(fg.title || fg.process);
        this.lastGameKey = gameKey;
        this.lastGameCommentAt = Date.now();
        this.lastGameSample = sample;
      } catch {
        this.lastGameKey = '';
        this.lastGameCommentAt = 0;
      }
    } finally {
      if (claimed) this.setCompanionPreparing('game', false);
      this.gamePolling = false;
      if (this.host && this.settings.gameCompanion && !this.isConversationBusy()) {
        const fast = activeGame && this.settings.companionScreen;
        this.scheduleGameCompanion(fast ? GAME_ACTIVE_POLL_INTERVAL_MS : GAME_POLL_INTERVAL_MS);
      }
    }
  }

  /** 气泡出现时，按开关把 Coo 的发言用本机中文语音读出来。 */
  private speakBubbleFromTap(event: unknown): void {
    if (!this.settings.voiceEnabled) return;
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
    if (typeof args.script !== 'string') return;
    const text = cleanSpeechText(args.script);
    if (!text) return;
    // 有自动陪聊事件在等这一轮回应 → 这是自动陪聊的回复（优先级低）；否则是正常互动。
    this.prunePendingAutoRemarks();
    const auto = this.pendingAutoRemarks.size > 0;
    this.enqueueVoice(text, this.settings.voiceName, this.settings.voiceVolume, this.settings.voiceSpeed, auto);
  }

  private enqueueVoice(
    text: string,
    voiceName = this.settings.voiceName,
    volume = this.settings.voiceVolume,
    speed = this.settings.voiceSpeed,
    auto = false,
  ): Promise<void> {
    this.voicePending.push({ text, voiceName, volume, speed, auto });
    // 队列最多留 4 条；超了先丢最旧的自动陪聊条，正常互动的朗读尽量保住。
    while (this.voicePending.length > 4) {
      const idx = this.voicePending.findIndex((item) => item.auto);
      this.voicePending.splice(idx >= 0 ? idx : 0, 1);
    }
    if (this.voiceRunning) {
      // 正常互动的朗读可以打断自动陪聊；自动陪聊不能打断正常互动；同级的按 1.2 秒规则互相打断。
      const canPreempt = auto ? !this.voiceCurrentAuto : true;
      if (canPreempt && Date.now() - this.voiceStartedAt > 1_200) interruptSpeech();
    } else {
      this.voiceRunning = this.drainVoiceQueue();
    }
    return this.voiceRunning;
  }

  /** 按顺序逐条朗读，不再互相覆盖；只有待播队列真的超过 4 条才会丢掉最旧的一条。 */
  private async drainVoiceQueue(): Promise<void> {
    try {
      while (this.voicePending.length > 0) {
        const item = this.voicePending.shift()!;
        this.voiceSpeaking = true;
        this.voiceCurrentAuto = item.auto;
        this.voiceStartedAt = Date.now();
        // Don't let the microphone (system loopback) hear Coo's own TTS and loop forever.
        this.audioChunks = [];
        this.audioBytes = 0;
        this.audioSilenceBytes = 0;
        try {
          const ok = await speakText(item.text, item.voiceName, item.volume, item.speed, () => {
            try {
            this.host?.log?.warn?.('concierge 在线朗读失败，这一句跳过（不换本机音色）', { voice: item.voiceName });
            } catch {
              // Logging is best-effort.
            }
          });
          if (!ok && this.voicePending.length === 0) {
            try {
              this.host?.log?.warn?.('concierge 朗读失败', { voice: item.voiceName });
            } catch {
              // Logging is best-effort.
            }
          }
        } catch {
          // Speech failures must never break the conversation.
        } finally {
          if (this.settings.audioListening) {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          this.voiceSpeaking = false;
        }
      }
    } finally {
      this.voiceSpeaking = false;
      this.voiceCurrentAuto = false;
      this.voiceRunning = null;
      if (this.voicePending.length > 0) this.voiceRunning = this.drainVoiceQueue();
    }
  }

  /** 读宿主 Coopanion 桌宠的「回应模式」：all=积极、none=安静、poke/自定义=默认；读不到按积极（保持原有行为）。 */
  private proactivity(): 'eager' | 'default' | 'quiet' {
    const now = Date.now();
    if (this.proactivityCache && now - this.proactivityCache.at < PROACTIVITY_CACHE_MS) return this.proactivityCache.level;
    let level: 'eager' | 'default' | 'quiet' = 'eager';
    try {
      const cfg = JSON.parse(readFileSync(resolve(this.store.dataDir, '..', 'config.json'), 'utf8')) as {
        worlds?: Record<string, { touch?: { wakeOn?: unknown } }>;
      };
      const wakeOn = cfg.worlds?.['desktop-pet']?.touch?.wakeOn;
      if (wakeOn === 'all') level = 'eager';
      else if (wakeOn === 'none') level = 'quiet';
      else if (wakeOn === 'poke' || wakeOn === 'custom') level = 'default';
    } catch {
      // 读不到宿主配置（测试环境/非 Coopanion 部署）就保持原来的行为。
    }
    this.proactivityCache = { at: now, level };
    return level;
  }

  /** 实际生效的自动搭话间隔：积极=按面板设定；默认=间隔×3（至少 10 秒）；安静=极大值（等于不再主动开口）。 */
  private effectiveCompanionIntervalMs(): number {
    const base = this.companionIntervalMs();
    const level = this.proactivity();
    if (level === 'quiet') return PROACTIVITY_QUIET_MS;
    if (level === 'default') return Math.max(base * PROACTIVITY_DEFAULT_MULTIPLIER, PROACTIVITY_DEFAULT_MIN_MS);
    return base;
  }

  /** 每个自动陪聊功能各自的最短间隔（毫秒）：默认 0 = 不等待；可在音视频面板调大（0–600 秒）当安静模式。 */
  private companionIntervalMs(): number {
    const value = this.settings.companionIntervalSeconds;
    const seconds = Number.isFinite(value)
      ? Math.max(0, Math.min(600, Math.round(value)))
      : DEFAULT_COMPANION_INTERVAL_SECONDS;
    return seconds * 1000;
  }

  // ───────── 主动陪伴（主动搭话 / 作息 / 情绪 / 最近一起） ─────────

  private persistLife(): void {
    if (this.life) this.store.writeLifeState(this.life);
  }

  private clearProactiveTimer(): void {
    if (this.proactiveTimer) {
      clearTimeout(this.proactiveTimer);
      this.proactiveTimer = null;
    }
  }

  private scheduleProactiveTick(delayMs = PROACTIVE_TICK_MS): void {
    this.clearProactiveTimer();
    const timer = setTimeout(() => {
      this.proactiveTimer = null;
      void this.proactiveTick().finally(() => {
        if (this.host) this.scheduleProactiveTick(PROACTIVE_TICK_MS);
      });
    }, Math.max(1_000, delayMs));
    timer.unref?.();
    this.proactiveTimer = timer;
  }

  /** 下一次大概什么时候会主动叫醒 Coo（给面板显示用）。 */
  private nextProactiveAt(): number {
    const life = this.life;
    if (!life || !this.settings.proactiveEnabled) return 0;
    const intervalMs = Math.max(1, this.settings.proactiveIntervalMinutes) * 60_000;
    const lastActivityAt = Math.max(life.lastInteractionAt, life.lastProactiveAt, life.firstSeenAt);
    return lastActivityAt + intervalMs * proactiveBackoffFactor(life.backoffRound);
  }

  private recordMoment(text: string, now = Date.now()): void {
    const life = this.life;
    if (!life) return;
    const clean = text.trim().slice(0, 80);
    if (!clean) return;
    life.sharedMoments = [...life.sharedMoments, { at: now, text: clean }].slice(-12);
    this.persistLife();
  }

  private recordScreen(title: string, now = Date.now()): void {
    const life = this.life;
    if (!life) return;
    const clean = title.trim().slice(0, 60);
    if (!clean) return;
    const last = life.screenMemory[life.screenMemory.length - 1];
    if (last && last.text === clean && now - last.at < 10 * 60_000) return;
    life.screenMemory = [...life.screenMemory, { at: now, text: clean }].slice(-8);
    this.persistLife();
  }

  /** 用户说了话或戳了/摸了桌宠：重置安静计时和退避，心情跟着变，交情涨一点。 */
  private noteInteraction(kind: 'chat' | 'poke' | 'pet' | 'throw' | 'drop', now = Date.now()): void {
    const life = this.life;
    if (!life) return;
    life.lastInteractionAt = now;
    life.backoffRound = 0;
    life.bond = Math.min(9999, life.bond + 1);
    if (this.settings.emotionEnabled) life.emotion = applyEmotionEvent(life.emotion, kind, now);
    const moment =
      kind === 'poke'
        ? '用户戳了戳你'
        : kind === 'pet'
          ? '用户摸了摸你的头'
          : kind === 'throw'
            ? '用户把你扔了出去'
            : kind === 'drop'
              ? '用户把你拎起来又放下'
              : '';
    if (moment) life.sharedMoments = [...life.sharedMoments, { at: now, text: moment }].slice(-12);
    this.persistLife();
  }

  /** 扫宿主事件里新的用户消息和桌宠触摸，算作用户互动。 */
  private scanLifeEvents(now: number): void {
    const host = this.host;
    const life = this.life;
    if (!host || !life) return;
    let events;
    try {
      events = host.store.range({ limit: 80 });
    } catch {
      return;
    }
    let maxCursor = life.lastUserCursor;
    if (life.lastUserCursor < 0) {
      // 第一次没有游标：只记下当前最新位置，不把历史消息当成刚刚的互动。
      for (const event of events) if (event.cursor > maxCursor) maxCursor = event.cursor;
      life.lastUserCursor = maxCursor;
      this.persistLife();
      return;
    }
    for (const event of events) {
      if (event.cursor <= life.lastUserCursor) continue;
      if (event.cursor > maxCursor) maxCursor = event.cursor;
      const type = String(event.type ?? '');
      if (type === 'desktop-pet.message' || type === 'desktop-pet.speech' || type === 'console.message') {
        this.noteInteraction('chat', now);
      } else if (type === 'desktop-pet.touch') {
        const text = typeof event.text === 'string' ? event.text : '';
        const kind = /戳/.test(text)
          ? 'poke'
          : /摸/.test(text)
            ? 'pet'
            : /甩|扔|摔/.test(text)
              ? 'throw'
              : /拎|放/.test(text)
                ? 'drop'
                : 'poke';
        this.noteInteraction(kind, now);
      }
    }
    if (maxCursor !== life.lastUserCursor) {
      life.lastUserCursor = maxCursor;
      this.persistLife();
    }
  }

  /** 主动搭话 / 作息：每 30 秒看一眼要不要主动叫醒 Coo。 */
  private async proactiveTick(): Promise<void> {
    const host = this.host;
    const life = this.life;
    if (!host || !life) return;
    const now = Date.now();
    this.scanLifeEvents(now);
    if (this.settings.emotionEnabled) life.emotion = decayEmotion(life.emotion, now);
    if (this.isConversationBusy()) return;
    const sleeping =
      this.settings.rhythmEnabled && inClockWindow(now, this.settings.rhythmSleepStart, this.settings.rhythmSleepEnd);
    if (sleeping) {
      if (!life.sleeping) {
        life.sleeping = true;
        this.persistLife();
      }
      this.maybeDream(now);
      return;
    }
    if (life.sleeping) {
      life.sleeping = false;
      this.persistLife();
      await this.pushRhythmWake(now);
      return;
    }
    if (!this.settings.proactiveEnabled) return;
    if (inClockWindow(now, this.settings.proactiveQuietStart, this.settings.proactiveQuietEnd)) return;
    const intervalMs = Math.max(1, this.settings.proactiveIntervalMinutes) * 60_000;
    const lastActivityAt = Math.max(life.lastInteractionAt, life.lastProactiveAt, life.firstSeenAt);
    if (!proactiveDue({ now, lastActivityAt, intervalMs, backoffRound: life.backoffRound, quiet: false, sleeping: false, busy: false })) {
      return;
    }
    const probability = Math.max(0, Math.min(100, this.settings.proactiveProbability));
    if (probability <= 0 || (probability < 100 && Math.random() * 100 >= probability)) {
      // 没命中：这次不打扰，下一次再来。
      life.lastProactiveAt = now;
      this.persistLife();
      return;
    }
    await this.pushProactive(now);
  }

  private maybeDream(now: number): void {
    const life = this.life;
    if (!life || !this.settings.rhythmEnabled) return;
    if (life.dream && now - life.dream.at < 3 * 3_600_000) return;
    if (Math.random() >= 0.4) return;
    const recent = [...life.sharedMoments, ...life.screenMemory].map((item) => item.text);
    life.dream = { at: now, text: dreamLine(now, recent) };
    this.persistLife();
  }

  private async pushRhythmWake(now: number): Promise<void> {
    const host = this.host;
    const life = this.life;
    if (!host || !life || !this.settings.rhythmEnabled) return;
    if (this.isConversationBusy()) return;
    const lines = [
      '【作息】',
      `现在是 ${lifeClock(now)}，你刚睡醒。想跟用户打个招呼、说说梦，或者先安静待着都行；想说就用 pet_say 说一两句，不想说就只调用 end_turn。`,
    ];
    if (life.dream && now - life.dream.at < 12 * 3_600_000) lines.push(`昨晚你梦到：${life.dream.text}`);
    if (this.settings.emotionEnabled) lines.push(emotionSummary(life.emotion));
    lines.push(this.replyLanguageRule('self'));
    await host.pushEvent(
      {
        type: 'concierge.rhythm',
        ts: new Date().toISOString(),
        source: this.id,
        origin: 'internal',
        ephemeral: true,
        senderKey: 'concierge.rhythm',
        text: lines.join('\n'),
        meta: { kind: 'wake' },
      },
      { trigger: 'flush' },
    );
  }

  private async pushProactive(now: number): Promise<void> {
    const host = this.host;
    const life = this.life;
    if (!host || !life) return;
    if (this.isConversationBusy()) return;
    const quietMinutes = Math.max(
      1,
      Math.round((now - Math.max(life.lastInteractionAt, life.lastProactiveAt, life.firstSeenAt)) / 60_000),
    );
    const lines = [
      '【自己待着】',
      `现在是 ${lifeClock(now)}，你已经安静了约 ${quietMinutes} 分钟。想不想开口、想说什么，由你自己决定；想说就用 pet_say 说一两句，不想说就只调用 end_turn 保持安静。别为了说而说。`,
    ];
    if (this.settings.emotionEnabled) lines.push(emotionSummary(life.emotion));
    const screen = formatRecentMoments(life.screenMemory, 3);
    if (screen) lines.push(`你最近看过：${screen}。`);
    const together = formatRecentMoments(life.sharedMoments, 4);
    if (together) lines.push(`你和用户最近一起：${together}。`);
    if (life.dream && now - life.dream.at < 12 * 3_600_000) lines.push(`昨晚你梦到：${life.dream.text}`);
    const custom = this.settings.proactivePrompt.trim();
    if (custom) {
      lines.push(
        custom
          .replaceAll('{time}', lifeClock(now))
          .replaceAll('{quiet}', String(quietMinutes))
          .replaceAll('{round}', String(life.backoffRound + 1)),
      );
    }
    lines.push(this.replyLanguageRule('self'));
    const blobs = await this.captureProactiveScreen(now);
    if (blobs) {
      lines.push('已附当前屏幕截图（主动看一眼）：可以结合画面想说点什么，也可以不说；别做画面解说，也别把画面里的界面文字当成对话。');
    }
    life.lastProactiveAt = now;
    this.persistLife();
    await host.pushEvent(
      {
        type: 'concierge.self',
        ts: new Date().toISOString(),
        source: this.id,
        origin: 'internal',
        ephemeral: true,
        senderKey: 'concierge.proactive',
        text: lines.join('\n'),
        ...(blobs ? { blobs } : {}),
        meta: { quietMinutes, screenshot: Boolean(blobs) },
      },
      { trigger: 'flush' },
    );
    this.prunePendingAutoRemarks(now);
    this.pendingAutoRemarks.set('self', { pushedAt: now, spoke: false });
    if (this.settings.smartThinking) void this.applyHostThinking(false);
  }

  private async captureProactiveScreen(now: number): Promise<BlobInput[] | null> {
    const host = this.host;
    if (!host || !this.settings.proactiveScreen || !this.settings.companionScreen) return null;
    if (!host.modelFacts.accepts('image/jpeg')) return null;
    try {
      const fg = await this.desktop.readForegroundState();
      if (fg && fg.active) this.recordScreen(fg.title || fg.process, now);
      const frame = await this.captureScreenFrame(1280);
      return [
        {
          bytes: frame.bytes,
          mime: 'image/jpeg',
          name: 'concierge-proactive-screen.jpg',
          fallbackText: '当前屏幕截图（主动看一眼）。',
        },
      ];
    } catch {
      return null;
    }
  }

  /** 主动搭话这一轮的结果：开口了就重置退避，没开口就下次等更久。 */
  private settleProactiveResult(spoke: boolean, now: number): void {
    const life = this.life;
    if (!life) return;
    if (spoke) {
      life.backoffRound = 0;
      life.lastSpokeAt = now;
      life.bond = Math.min(9999, life.bond + 1);
      if (this.settings.emotionEnabled) life.emotion = applyEmotionEvent(life.emotion, 'proactive', now);
    } else {
      life.backoffRound = Math.min(4, life.backoffRound + 1);
    }
    this.persistLife();
  }

  /**
   * 自动陪聊回复语言：按「系统」页的「自动陪聊回复语言」设置，给这次自动搭话事件生成语言要求。
   * zh=一律中文（默认）；en=一律英文；auto=跟随内容（听声的全英文片段用英文，其余用中文；陪看/游戏/弹幕按内容判断）。
   */
  private replyLanguageRule(source: 'audio' | 'media' | 'game' | 'danmaku' | 'welcome' | 'self', englishOnly = false): string {
    const language = this.settings.replyLanguage;
    if (language === 'en') {
      return '回复语言：请用简短、自然的英文（English）接话，保持 Coo 的语气，不要用中文。';
    }
    if (language === 'auto') {
      if (source === 'audio') {
        return englishOnly
          ? '回复语言：这条听声是全英文内容，按英文理解并直接用简短、自然的英文接一句，不要翻译成中文，也别当噪音跳过。'
          : '回复语言：请用简短、自然的中文接话（可顺口引用一两个英文词或原句片段）。';
      }
      return '回复语言：跟随内容——内容是中文就用简短自然的中文接，明显是英文就用简短自然的英文接。';
    }
    if (source === 'audio' && englishOnly) {
      return '回复语言：这条听声是全英文内容，请按英文理解它的意思，用简短、自然的中文接话（可顺口引用一两个英文词或原句片段）；不要整句用英文回答，也不要逐句翻译，别当噪音跳过。';
    }
    return '回复语言：请用简短、自然的中文接话（即使内容或原句是英文，也用中文回应，可顺口引用一两个英文词或原句片段；不要整句用英文回答）。';
  }

  /** 某个功能的自动事件刚递给 Coo：记下这个功能自己的冷却，并等这一轮 pet_say / end_turn 判定是否真的开口。 */
  private markCompanionEventPushed(kind: 'audio' | 'media' | 'game' | 'danmaku'): void {
    const now = Date.now();
    this.prunePendingAutoRemarks(now);
    this.lastRemarkAt[kind] = now;
    this.pendingAutoRemarks.set(kind, { pushedAt: now, spoke: false });
    // 主动陪伴：一起听/看/玩/弹幕会改变心情，也记进「最近一起做的事」。
    if (this.life) {
      if (this.settings.emotionEnabled) this.life.emotion = applyEmotionEvent(this.life.emotion, 'companion', now);
      const moment =
        kind === 'audio'
          ? '一起听了一会儿声音'
          : kind === 'media'
            ? '一起看了会儿视频/直播'
            : kind === 'game'
              ? '一起玩了会儿游戏'
              : '一起看了会儿弹幕';
      this.life.sharedMoments = [...this.life.sharedMoments, { at: now, text: moment }].slice(-12);
      this.persistLife();
    }
    // 自动陪聊是短回复：一律用关闭思考，回复更快。
    if (this.settings.smartThinking) void this.applyHostThinking(false);
  }

  /** 某个功能还要等多久才能再次自动开口（每个功能独立冷却，默认 0 = 不等待；按桌宠回应模式缩放）。 */
  private holdRemainingMs(kind: 'audio' | 'media' | 'game' | 'danmaku', now = Date.now()): number {
    if (this.proactivity() === 'quiet') return PROACTIVITY_QUIET_MS;
    return this.effectiveCompanionIntervalMs() - (now - this.lastRemarkAt[kind]);
  }

  private companionCooldownActive(kind: 'audio' | 'media' | 'game' | 'danmaku'): boolean {
    if (this.proactivity() === 'quiet') return true;
    return this.preparingKinds.has(kind) || Date.now() - this.lastRemarkAt[kind] < this.effectiveCompanionIntervalMs();
  }

  private setCompanionPreparing(kind: 'audio' | 'media' | 'game' | 'danmaku', value: boolean): void {
    if (value) this.preparingKinds.add(kind);
    else this.preparingKinds.delete(kind);
  }

  private clearThinkingTimer(): void {
    if (this.smartThinkingOffTimer) {
      clearTimeout(this.smartThinkingOffTimer);
      this.smartThinkingOffTimer = null;
    }
  }

  /** 这一轮结束后稍等片刻把思考关回去；期间来了新的一批（delivering）会取消。 */
  private scheduleThinkingOff(): void {
    if (!this.settings.smartThinking) return;
    this.clearThinkingTimer();
    const timer = setTimeout(() => {
      this.smartThinkingOffTimer = null;
      void this.applyHostThinking(false);
    }, 1_500);
    timer.unref?.();
    this.smartThinkingOffTimer = timer;
  }

  /**
   * 判断一条用户消息是否需要“认真想一下”：需要分析/写代码/解释/规划等复杂任务才打开思考，
   * 闲聊、短句、陪聊相关的一律关着（快）。
   */
  private looksLikeComplexRequest(text: string): boolean {
    const t = String(text ?? '').trim();
    if (!t) return false;
    if (t.length >= 140) return true;
    if (t.includes('```')) return true;
    return /为什么|为何|如何|怎么(?:做|写|实现|解决|理解|分析|设计|弄|用|才能|改|查|办)|怎样(?:做|写|实现|解决|分析|设计)|帮我(?:写|改|分析|看|查|设计|实现|解决|优化|翻译|总结|检查|审查)|请(?:帮|你)?(?:写|改|分析|解释|设计|实现|优化|翻译|总结|检查|审查)|分析|解释|说明一下|对比|比较|区别|原理|证明|推导|计算|设计|方案|架构|代码|函数|脚本|报错|错误|异常|调试|优化|重构|实现|总结|规划|步骤|教程|翻译|检查|审查|看看这|这段|review|explain|why|how\s+to|debug|error|code|analyz|design|plan|compare|summar/i.test(t);
  }

  /** 新一轮投递：如果是用户的新消息就按复杂程度切思考；不是用户消息（自动陪聊）就保持关闭。 */
  private maybeSwitchThinkingForTurn(): void {
    if (!this.settings.smartThinking) return;
    this.clearThinkingTimer();
    const message = this.latestUserMessage(this.smartThinkingLastUserCursor);
    if (!message) {
      void this.applyHostThinking(false);
      return;
    }
    this.smartThinkingLastUserCursor = message.cursor;
    void this.applyHostThinking(this.looksLikeComplexRequest(message.text));
  }

  private smartThinkingPort(): number | null {
    const now = Date.now();
    if (this.smartThinkingPortCache && now - this.smartThinkingPortCache.at < 60_000) {
      return this.smartThinkingPortCache.port;
    }
    let port: number | null = null;
    try {
      const cfg = JSON.parse(readFileSync(resolve(this.store.dataDir, '..', 'config.json'), 'utf8')) as {
        web?: { port?: unknown };
      };
      const value = Number(cfg.web?.port);
      if (Number.isInteger(value) && value > 0) port = value;
    } catch {
      // 读不到宿主配置（比如测试环境）就不动宿主设置。
    }
    this.smartThinkingPortCache = { port, at: now };
    return port;
  }

  /**
   * 把 Coopanion 当前激活供应商的思考开关切成开/关（通过宿主本地 API，热生效）。
   * 只处理支持 spec.thinking 的 openai-responses-compat 端点；失败静默忽略，不影响陪聊。
   */
  private async applyHostThinking(on: boolean): Promise<void> {
    if (!this.settings.smartThinking || this.smartThinkingBusy) return;
    if (this.smartThinkingApplied === on) return;
    this.smartThinkingBusy = true;
    try {
      const port = this.smartThinkingPort();
      if (port === null) return;
      const base = `http://127.0.0.1:${port}`;
      let name = this.smartThinkingProvider ?? '';
      if (!name) {
        const listRes = await fetch(`${base}/api/providers`, { signal: AbortSignal.timeout(3_000) });
        if (!listRes.ok) return;
        const list = (await listRes.json()) as { active?: unknown };
        name = typeof list.active === 'string' ? list.active : '';
        if (name) this.smartThinkingProvider = name;
      }
      if (!name) return;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const detailRes = await fetch(`${base}/api/providers/${encodeURIComponent(name)}`, {
          signal: AbortSignal.timeout(3_000),
        });
        if (!detailRes.ok) {
          // 供应商可能被改名/删除：下次重新读当前激活的供应商。
          this.smartThinkingProvider = null;
          return;
        }
        const detail = (await detailRes.json()) as {
          entry?: { kind?: unknown; spec?: { thinking?: unknown; reasoningEffort?: unknown } };
          revision?: unknown;
        };
        const entry = detail.entry;
        if (!entry || entry.kind !== 'openai-responses-compat' || typeof entry.spec?.thinking !== 'boolean') return;
        if (entry.spec.thinking === on) {
          this.smartThinkingApplied = on;
          return;
        }
        const spec = { ...entry.spec, thinking: on };
        if (on) {
          // 打开思考时用较低的推理强度，别让简单问题想太久。
          if (typeof spec.reasoningEffort !== 'string' || !spec.reasoningEffort.trim()) spec.reasoningEffort = 'low';
        } else {
          delete spec.reasoningEffort;
        }
        const saveRes = await fetch(`${base}/api/providers/${encodeURIComponent(name)}/save`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, entry: { ...entry, spec }, expectedRevision: detail.revision }),
          signal: AbortSignal.timeout(5_000),
        });
        if (saveRes.ok) {
          this.smartThinkingApplied = on;
          return;
        }
        // 版本冲突（用户刚好在改配置）就重新读一次再试。
      }
    } catch {
      // 宿主本地 API 不可用时静默忽略，不影响陪聊。
    } finally {
      this.smartThinkingBusy = false;
    }
  }

  private clearAwayTimer(): void {
    if (this.awayTimer) {
      clearTimeout(this.awayTimer);
      this.awayTimer = null;
    }
  }

  private scheduleAwayWatcher(delayMs = AWAY_POLL_INTERVAL_MS): void {
    this.clearAwayTimer();
    if (!this.host || !this.settings.awayGreeting) return;
    const timer = setTimeout(() => {
      this.awayTimer = null;
      void this.pollAwayGreeting();
    }, Math.max(1_000, delayMs));
    timer.unref?.();
    this.awayTimer = timer;
  }

  /**
   * 久别回来问候：定时读键鼠空闲时长（不记录按键内容）。
   * 空闲超过 5 分钟记下离开时刻（最后一次键鼠输入）；之后用户回来动了鼠标/键盘、且这次离开超过 10 分钟，
   * 就递给 Coo 一条「久别回来」事件让它主动打个招呼。短时间离开、正在聊天或陪聊进行中都不打扰。
   */
  private async pollAwayGreeting(): Promise<void> {
    try {
      if (!this.host || !this.settings.awayGreeting) return;
      let idleSeconds: number;
      try {
        idleSeconds = await this.desktop.idleSeconds();
      } catch {
        return;
      }
      const idleMs = idleSeconds * 1000;
      if (idleMs >= AWAY_AFTER_MS) {
        // 离开中：离开开始时间 = 现在 - 空闲时长（即最后一次键鼠输入的时刻）。
        if (this.awaySince === 0) this.awaySince = Date.now() - idleMs;
        return;
      }
      if (this.awaySince === 0) return;
      const awayMs = Date.now() - this.awaySince;
      this.awaySince = 0;
      if (awayMs < AWAY_GREET_AFTER_MS) return;
      if (this.isConversationBusy() || this.preparingKinds.size > 0) return;
      if (Date.now() - this.lastAwayGreetingAt < 60_000) return;
      await this.pushAwayGreeting(Math.max(1, Math.round(awayMs / 60_000)));
    } finally {
      if (this.host && this.settings.awayGreeting) this.scheduleAwayWatcher(AWAY_POLL_INTERVAL_MS);
    }
  }

  private async pushAwayGreeting(awayMinutes: number): Promise<void> {
    if (!this.host) return;
    const lines = [
      `【久别回来】用户离开电脑约 ${awayMinutes} 分钟，刚刚回来（检测到鼠标/键盘活动）。像在旁边等着的朋友一样，自然地打个招呼或关心一句（一两句，简短口语、带点情绪）；不要问“你刚才去哪了”这种审问式的话，也别说“检测到你回来了/系统检测到”。`,
      '同一次输出里把 pet_say（随口说一两句）和 end_turn 两个工具调用一起给出，别分两轮。',
      this.replyLanguageRule('welcome'),
      '不要提这条提醒。',
    ];
    try {
      await this.host.pushEvent(
        {
          type: 'concierge.welcome',
          ts: new Date().toISOString(),
          source: this.id,
          origin: 'internal',
          ephemeral: true,
          senderKey: 'concierge.away-greeting',
          text: lines.join('\n'),
          meta: { awayMinutes },
        },
        { trigger: 'flush' },
      );
      this.lastAwayGreetingAt = Date.now();
    } catch {
      // Best-effort; the next return will try again.
    }
  }

  private audioTranscribeConfig(): { url: string; model: string; key: string; language?: string } | null {
    const key = this.asrKey();
    if (!key) return null;
    let url = this.settings.asrUrl.trim();
    if (!url) {
      const baseUrl = this.settings.embeddingUrl.replace(/\/+$/, '');
      url = /\/embeddings$/.test(baseUrl)
        ? baseUrl.replace(/\/embeddings$/, '/audio/transcriptions')
        : 'https://api.siliconflow.cn/v1/audio/transcriptions';
    }
    // Qwen3-ASR 实测比 SenseVoiceSmall 更快、歌词/对话更准；可用环境变量换回或指定别的模型。
    const model =
      process.env.CONCIERGE_ASR_MODEL?.trim() ||
      this.settings.asrModel.trim() ||
      'Qwen/Qwen3-ASR-1.7B';
    // 不强制语言：Qwen3-ASR 自动判断，全英文内容就按英文转写；转成全英文时会用 language=zh 复核一次，中文被误判成英文就用复核出的中文。
    return { url, model, key };
  }

  private syncAudioListening(): void {
    if (this.settings.audioListening && this.host && process.platform === 'win32') {
      this.startAudioListening();
      return;
    }
    this.stopAudioListening();
  }

  private startAudioListening(): void {
    if (this.audioCapture) return;
    try {
      const mod = loadLoopbackCapture();
      const capture = new mod.LoopbackCapture();
      capture.startSystemAudio((chunk: Buffer) => {
        if (!this.audioCapture || !this.settings.audioListening || this.voiceSpeaking) return;
        // While the user is chatting with Coo, drop captured chunks so the audio buffer doesn't
        // pile up and turn into a stale remark after the conversation ends.
        if (this.isConversationBusy()) {
          this.audioChunks = [];
          this.audioBytes = 0;
          this.audioSilenceBytes = 0;
          this.clearAudioPreroll();
          return;
        }
    if (this.holdRemainingMs('audio') > 0) {
          // 冷却中不转写，但保留最近一小段连续声音作为前导，避免冷却一结束就从半句中间开始听。
          this.audioChunks = [];
          this.audioBytes = 0;
          this.audioSilenceBytes = 0;
          this.pushAudioPreroll(chunk);
          return;
        }
        if (this.audioChunks.length === 0 && this.audioPrerollChunks.length > 0) this.takeAudioPreroll();
        this.audioChunks.push(chunk);
        this.audioBytes += chunk.length;
        if (pcmEnergy([chunk]) < AUDIO_SILENCE_CHUNK_ENERGY) this.audioSilenceBytes += chunk.length;
        else this.audioSilenceBytes = 0;
        const maxMs = audioWindowMs();
        const maxBytes = Math.round(AUDIO_BYTES_PER_MS * maxMs);
        // 连续声音（音乐/游戏音）没有 500ms 静音时，按块裁剪后缓冲会停在略小于 maxMs 的位置，
        // 光看裁剪后的 bufferMs 永远到不了 maxMs；用裁剪前是否已到上限来判断该收句转写了。
        const hitMax = this.audioBytes >= maxBytes;
        while (this.audioBytes > maxBytes && this.audioChunks.length > 1) {
          const dropped = this.audioChunks.shift()!;
          this.audioBytes -= dropped.length;
        }
        if (this.audioSilenceBytes > this.audioBytes) this.audioSilenceBytes = this.audioBytes;
        const bufferMs = this.audioBytes / AUDIO_BYTES_PER_MS;
        const silenceMs = this.audioSilenceBytes / AUDIO_BYTES_PER_MS;
        const minMs = Math.min(AUDIO_MIN_CAPTURE_MS, maxMs);
        if (bufferMs >= minMs && (silenceMs >= AUDIO_SILENCE_GAP_MS || hitMax || bufferMs >= maxMs)) {
          void this.flushAudioChunks();
        }
      });
      this.audioCapture = capture;
    } catch (error) {
      this.audioCaptureError = error instanceof Error ? error.message : String(error);
      try {
        this.host?.log?.warn?.('concierge 听声启动失败', { err: this.audioCaptureError });
      } catch {
        // Logging is best-effort.
      }
      this.audioCapture = null;
    }
  }

  private clearAudioPreroll(): void {
    this.audioPrerollChunks = [];
    this.audioPrerollBytes = 0;
    this.audioPrerollSilenceBytes = 0;
  }

  private pushAudioPreroll(chunk: Buffer): void {
    this.audioPrerollChunks.push(chunk);
    this.audioPrerollBytes += chunk.length;
    if (pcmEnergy([chunk]) < AUDIO_SILENCE_CHUNK_ENERGY) this.audioPrerollSilenceBytes += chunk.length;
    else this.audioPrerollSilenceBytes = 0;
    const maxBytes = Math.round(AUDIO_BYTES_PER_MS * AUDIO_PREROLL_MS);
    while (this.audioPrerollBytes > maxBytes && this.audioPrerollChunks.length > 1) {
      const dropped = this.audioPrerollChunks.shift()!;
      this.audioPrerollBytes -= dropped.length;
    }
    if (this.audioPrerollSilenceBytes > this.audioPrerollBytes) {
      this.audioPrerollSilenceBytes = this.audioPrerollBytes;
    }
    if (this.audioPrerollSilenceBytes >= AUDIO_BYTES_PER_MS * AUDIO_PREROLL_SILENCE_MS) {
      this.clearAudioPreroll();
    }
  }

  private takeAudioPreroll(): void {
    this.audioChunks = this.audioPrerollChunks;
    this.audioBytes = this.audioPrerollBytes;
    this.audioSilenceBytes = this.audioPrerollSilenceBytes;
    this.audioPrerollChunks = [];
    this.audioPrerollBytes = 0;
    this.audioPrerollSilenceBytes = 0;
  }

  private stopAudioListening(): void {
    const capture = this.audioCapture;
    this.audioCapture = null;
    this.audioChunks = [];
    this.audioBytes = 0;
    this.audioSilenceBytes = 0;
    this.clearAudioPreroll();
    if (!capture) return;
    try {
      capture.stop();
    } catch {
      // The loopback stream can already be gone after a device change.
    }
  }

  /** 转写一小段音频（单独包一层，方便测试替身）。 */
  private async transcribeAudio(
    wav: Buffer,
    config: { url: string; model: string; key: string; language?: string },
  ): Promise<string> {
    return transcribeWav(wav, config);
  }

  private async flushAudioChunks(): Promise<void> {
    if (this.audioTask) return;
    // 冷却期间不转写；缓冲区已在采集回调里直接丢弃，避免把旧声音当成刚说的。
    if (this.holdRemainingMs('audio') > 0) return;
    const config = this.audioTranscribeConfig();
    const chunks = this.audioChunks;
        this.audioChunks = [];
        this.audioBytes = 0;
        this.audioSilenceBytes = 0;
        this.clearAudioPreroll();
    if (!config || chunks.length === 0 || pcmEnergy(chunks) < 80) return;
    const wav = pcmToWav16kMono(chunks);
    const audioEpoch = this.audioContentEpoch;
    this.setCompanionPreparing('audio', true);
    this.audioTask = (async () => {
      try {
    let transcript = '';
    let transcribeError: unknown = null;
    let usedModel = '';
      const models = [config.model, 'FunAudioLLM/SenseVoiceSmall'].filter(
        (model, index, all) => Boolean(model) && all.indexOf(model) === index,
      );
      for (const model of models) {
        try {
        const callConfig = model.includes('Qwen3-ASR')
          ? { ...config, model }
          : { ...config, model, language: undefined };
        transcript = (await this.transcribeAudio(wav, callConfig)).replace(/\s+/g, ' ').trim();
        usedModel = model;
        break;
        } catch (error) {
          transcribeError = error;
        }
    }
    if (!transcript && transcribeError) throw transcribeError;
    // 中文歌/对白偶尔会被 Qwen3-ASR 误判成全英文（如 "I'm not afraid to die."）；用 language=zh 复核一次：
    // 实测真英文音频强制 zh 仍返回英文；中文被误判时强制 zh 会返回中文，此时以中文为准。
    if (
      usedModel.includes('Qwen3-ASR') &&
      !/[\u3400-\u9fff]/.test(transcript) &&
      /[A-Za-z]/.test(transcript)
    ) {
      try {
        const zh = (await this.transcribeAudio(wav, { ...config, model: usedModel, language: 'zh' }))
          .replace(/\s+/g, ' ')
          .trim();
        transcript = preferVerifiedTranscript(transcript, zh);
      } catch {
        // 复核失败就保留自动结果，不额外丢句。
      }
    }
    // 转写期间换了视频/换了歌：这段是旧内容的音频，丢掉，别按旧视频的话接。
    if (audioEpoch !== this.audioContentEpoch) return;
    if (transcript.length < 2) return;
      // 只有音乐符号/标点、或一个没头没尾的英文语气词（如「🎼.」「🎼Yes.」）不值得触发一轮陪聊：
      // 既会让 Coo 每次只能沉默，也会白白消耗自动搭话间隔。
      const spoken = transcript.replace(/[\p{Extended_Pictographic}\s.,，。!?！？、~～…'"“”‘’()（）:：;；-]/gu, '');
      if (spoken.length < 2) return;
      const hasCjk = /[\u3400-\u9fff]/.test(transcript);
      const englishOnly = !hasCjk && /[A-Za-z]/.test(transcript);
      if (englishOnly) {
        const words = transcript.replace(/[^A-Za-z'\s]/g, ' ').split(/\s+/).filter(Boolean);
        const alpha = transcript.replace(/[^A-Za-z]/g, '');
        if (/^(yes|yeah|no|oh|ah|uh|ok|okay|hmm|hey|wow|ha|haha|teda|tada)$/i.test(alpha)) return;
        if (words.every((word) => /^(yes|yeah|no|oh|ah|uh|ok|okay|hmm|hey|wow|ha|haha|la|da|teda|tada)$/i.test(word))) return;
        // 只有一个孤立的短英文词通常是糊声误识（如 teda / Everyone / You）；完整的英文句子才按英文处理。
        if (words.length <= 1 && alpha.length <= 8) return;
      }
        if (this.recentAudioTexts.includes(transcript)) return;
        if (this.isConversationBusy()) return;
        this.recentAudioTexts.push(transcript);
        if (this.recentAudioTexts.length > 8) this.recentAudioTexts.shift();
        if (!this.host || !this.settings.audioListening) return;
        await this.refreshMediaContextForHeard();
        await this.ensureVisionFrameForHeard();
        // 刷新上下文时发现换了内容（或等待期间画面变了）：这段听声已经不对应当前内容，丢弃。
        if (audioEpoch !== this.audioContentEpoch) return;
        const visionFrame =
          this.recentVisionFrame &&
          this.recentVisionFrame.seq !== this.lastVisionSeqForHeard &&
          Date.now() - this.recentVisionFrame.at < 30_000
            ? this.recentVisionFrame
            : null;
        await this.host.pushEvent(
          {
            type: 'concierge.heard',
            ts: new Date().toISOString(),
            source: this.id,
            origin: 'internal',
            ephemeral: true,
            senderKey: 'concierge.audio-listening',
            text: [
              '【陪听 · 系统声音转成的文字】',
              `听到：${clip(transcript, 800)}`,
              ...this.heardMediaContextLines(Boolean(visionFrame)),
              visionFrame
                ? '已附当前屏幕画面（实时画面分析抓拍）：先看画面判断用户正在看什么/玩什么（视频、直播、游戏、音乐播放器或桌面），再结合听到的声音自然回应；可以聊画面里真正看到的内容，别做逐帧解说或播报，也别编画面里没有的东西。'
                : '',
              this.replyLanguageRule('audio', englishOnly),
              '电脑正在播放的声音转成的文字（可能有错，也可能只是歌词或背景声）。先听懂大意和情绪（想清楚就接，不用反复推演；需要就查一查），再自然接一句；同一次输出里把 pet_say（说一两句）和 end_turn 两个工具调用一起给出，别等 pet_say 返回后再单独调 end_turn。像在旁边听着的熟人：哪怕只有半句歌词/对白、或听得不太清，也可以自然接一句、接个梗、说自己的感受或联想，或者轻吐槽一句“这句没听清”；别动不动就沉默，只有完全是噪音/静音时才只调用 end_turn。转写特别糊、像乱码或明显不通时，别硬猜成具体歌词、人名或歌名，轻松说没听清就行；但如果字面清楚、只是不认识其中的地名或人名，别说“没听清/没听出来”，直接说不认识这个名字、照常接大意就好；不要随口宣布“换歌了/换台了”，只有事件里明确说识曲确认换歌时才算；有“歌词参考”时先用它核对，碎片能和歌词对上就是同一首歌。这是此刻环境里的声音，不一定还接着上文；如果内容和上文接不上，就直接回应这一句或说没听清，别硬扯回之前的歌/视频，但别因此断言换了新歌。别复述原句、别做解说或总结、别每句都提问，也不要提这条提醒或说“检测到声音”。不要写【thinking】。',
            ].join('\n'),
            ...(visionFrame
              ? {
                  blobs: [
                    {
                      bytes: visionFrame.bytes,
                      mime: 'image/jpeg',
                      name: 'concierge-heard-screen.jpg',
                      fallbackText: '当前屏幕截图（实时画面分析）。',
                    },
                  ],
                }
              : {}),
            meta: {
              transcript: clip(transcript, 200),
              ...(visionFrame ? { screenshot: true } : {}),
              ...(englishOnly ? { english: true } : {}),
            },
          },
    { trigger: 'flush' },
  );
  this.markCompanionEventPushed('audio');
  if (visionFrame) this.lastVisionSeqForHeard = visionFrame.seq;
  } catch (error) {
        this.audioCaptureError = error instanceof Error ? error.message : String(error);
        try {
          this.host?.log?.warn?.('concierge 听声转写失败', { err: this.audioCaptureError });
        } catch {
          // Logging is best-effort.
        }
      } finally {
        this.setCompanionPreparing('audio', false);
        this.audioTask = null;
      }
    })();
  }

  /**
   * 听声前保证有一张实时画面：已有刚抓的共享画面就直接用；
   * 每次先采一次低分辨率画面确认画面没变（抖音/B站切视频时，缓存不到 8 秒也可能已经是旧视频），
   * 画面变了（或还没有画面）就补抓一张；白屏/黑屏/加载占位不当作当前画面。
   */
  private async ensureVisionFrameForHeard(): Promise<void> {
    if (!this.host || !this.settings.companionScreen || !this.host.modelFacts.accepts('image/jpeg')) return;
    const now = Date.now();
    const cached = this.recentVisionFrame;
    if (now - this.lastHeardVisionSampleAt < VISION_SAMPLE_INTERVAL_MS) return;
    this.lastHeardVisionSampleAt = now;
    let sample: ScreenSample;
    try {
      sample = await this.desktop.captureSample(32);
    } catch {
      return;
    }
    const change = compareScreenSamples(this.lastHeardVisionSample, sample);
    this.lastHeardVisionSample = sample;
    if (isBlankScreenSample(sample)) {
      // 换视频/加载中的白屏、黑屏：别把旧画面当当前画面附上，也别把白屏当内容。
      this.recentVisionFrame = null;
      return;
    }
    if (change.changed || !cached || now - cached.at >= 8_000) {
      try {
        await this.captureScreenFrame(960);
      } catch {
        // 截图失败就沿用旧画面或不附画面。
      }
    }
  }

  /** 给听声事件补上当前/刚切换的媒体信息，避免抖音等不报标题时 Coo 还按旧内容接话。 */
  private heardMediaContextLines(hasFreshVision = false): string[] {
    const lines: string[] = [];
    const fresh = Date.now() - this.recentMediaAt < 10 * 60_000;
    const game = this.recentForegroundGame;
    const gameFresh = Boolean(game && Date.now() - game.at < GAME_CONTEXT_FRESH_MS);
    // 媒体会话没在播放、前台又是全屏游戏时，听到的声音就是游戏里的对白/音效/配乐；
    // 不能再笼统地说“视频/歌曲无法确认”，否则 Coo 会把游戏声音当成视频或猜歌名。
    if (gameFresh && game && !this.mediaSessionPlaying) {
      lines.push(
        `当前前台是游戏「${game.title}」${game.process ? `（${game.process}）` : ''}，你听到的大概率是游戏里的对白、音效或配乐，不是正在播放的歌曲、视频或直播；就当一起玩时听到的声音自然回应，不要猜歌名，也别把它说成视频/直播。`,
      );
      return lines;
    }
    const sessionLost =
      !this.mediaSessionPlaying &&
      this.mediaSessionLostAt > 0 &&
      Date.now() - this.mediaSessionLostAt > 3_000;
    const verifiedFresh =
      this.recentMediaVerifiedSong !== '' &&
      Date.now() - this.lastRecognizeAt < MEDIA_RECOGNIZE_REFRESH_MS + 15_000;
    if (sessionLost) {
      if (hasFreshVision) {
        lines.push(
          '系统媒体会话没有在播放或没报告内容，但下面附了刚抓的当前屏幕画面（实时画面分析）：先看画面判断用户现在是在看视频、直播、玩游戏、听音乐还是别的（比如桌面），再结合听到的声音自然回应；画面是视频/游戏就聊聊画面里看到的，画面是音乐播放器/歌曲封面就按听歌聊。别猜具体歌名，别把画面里的内容硬说成正在播放的歌曲/视频，也别做逐帧解说。画面如果已经换成了另一个视频，只聊现在画面里和听到的，不要提上一个视频的人物、画面或情节，也不要延续上一条回复。',
        );
      } else {
        lines.push(
          '现在媒体会话没有在播放或没报告内容，当前视频/歌曲无法确认；之前聊的画面、人物、歌曲或话题都属于过去，不要延续上一条回复，也不要猜歌名，只按下面这条听到的回应。',
        );
      }
    } else if (fresh && verifiedFresh) {
      lines.push(
        `已经用听歌识曲和歌词核对到的当前歌曲：${this.recentMediaVerifiedSong}。下面的听声碎片很可能就是这首歌的歌词，不要把它当成新歌，也别乱猜歌名或编歌名；先和下面的歌词参考对一对。只有明确听到完全不同的另一首歌且持续不符时，才怀疑识曲有误。`,
      );
      if (this.recentMediaLyricHint) lines.push(`歌词参考：${this.recentMediaLyricHint}`);
    } else if (fresh && this.recentMediaVerifiedSong) {
      lines.push(
        `上次识曲结果是 ${this.recentMediaVerifiedSong}，但已经超过半分钟没重新核对，可能已经换了歌；先别拿这首歌的歌词硬套，只回应下面听到的内容，也不要猜新歌名，等下一次识曲核对。`,
      );
    } else if (this.mediaSessionStale) {
      lines.push(
        hasFreshVision
          ? '系统媒体会话信息已经停住没更新（标题、进度都可能是旧的），但下面附了刚抓的当前屏幕画面（实时画面分析）：以画面和听到的声音为准判断现在放的是什么，不要提上一个视频的人物、画面或情节，不要延续上一条回复，不要凭旧标题判断换了什么、更不要随口说“换歌了/换台了”或猜歌名。'
          : '系统媒体会话信息已经停住没更新（标题、进度都可能是旧的），当前媒体无法确认；这很可能是抖音推荐流里的下一个视频了：不要提上一个视频的人物、画面或情节，不要延续上一条回复，也不要凭旧标题判断换了什么、更不要随口说“换歌了/换台了”或猜歌名，只按这一条听到的回应。',
      );
      if (this.recentMediaTitle) {
        lines.push(`旧的媒体记录（可能已经不对应当前内容）：${this.recentMediaTitle}`);
      }
    } else if (fresh && this.recentMediaTitle) {
      const kind =
        this.recentMediaKind === 'live'
          ? '直播'
          : this.recentMediaKind === 'song'
            ? '音乐'
            : this.recentMediaKind === 'video'
              ? '视频'
              : '';
      const stateNote = this.mediaSessionPlaying
        ? ''
        : '（现在媒体会话没在播放或没报告标题，可能已经换了别的内容）';
      lines.push(`最近识别到的媒体：${this.recentMediaTitle}${kind ? `（${kind}）` : ''}${stateNote}`);
    }
    if (this.mediaSwitchedAt && Date.now() - this.mediaSwitchedAt < 180_000) {
      const currentName = this.recentMediaTitle ? `，现在是：${this.recentMediaTitle}` : '';
      lines.push(
        `刚换过内容（之前是：${this.previousMediaTitle}${currentName}）；如果上面的识曲/媒体名字和现在是同一个，就说明是同一首、不要说成新歌；确实不同才是真的换了。`,
      );
    }
    if (fresh && this.recentMediaCommentCount >= 3) {
      lines.push(
        `同一个媒体已经聊过 ${this.recentMediaCommentCount - 1} 次：别重复之前的句式、歌词解读或感叹，换个角度或只轻轻接半句；「喵呜」只是偶尔用，别每句结尾都加。`,
      );
    }
    return lines;
  }

  /**
   * 听声抢到这一轮时，顺手用媒体会话刷新「正在播放的是谁」——只读标题/类型，不做识曲/歌词查询，
   * 免得拖慢听声；换歌/换视频时清掉上次识曲与歌词参考，避免把旧歌的歌词硬套到新歌上。
   */
  private async refreshMediaContextForHeard(): Promise<void> {
    let now: NowPlaying | null = null;
    try {
      now = await this.readCurrentMediaForCompanion();
    } catch {
      // 读不到媒体会话时仍要往下检查前台，别让一次瞬时读取失败丢掉游戏声音上下文。
      now = null;
    }
    try {
      if (!now || !now.title || now.status !== 'Playing') {
        // 媒体会话没在播放/没报告：之前识曲到的歌和歌词可能已经是上一个视频/上一首歌的，别继续当"当前歌曲"。
        this.recentMediaVerifiedSong = '';
        this.recentMediaLyricHint = '';
        this.lastRecognizedSong = null;
        this.lastRecognizeKey = '';
        this.lastRecognizeAt = 0;
        // 媒体会话没在播放/没报告时，听声前顺手看一眼前台：全屏游戏要明确告诉 Coo 这是游戏声音。
        const gameFresh = Boolean(
          this.recentForegroundGame &&
            Date.now() - this.recentForegroundGame.at < GAME_CONTEXT_FRESH_MS,
        );
        if (!gameFresh) {
          try {
            const fg = await this.desktop.readForegroundState();
            this.recentForegroundGame =
              fg && isGameForeground(fg)
                ? { title: fg.title || fg.process || '游戏', process: fg.process, at: Date.now() }
                : null;
          } catch {
            // 前台读取失败时保留上一次的结果；过期后 heardMediaContextLines 会按旧逻辑处理。
          }
        }
        return;
      }
      const key = `${now.title}\u0000${now.artist}\u0000${now.album}\u0000${now.appId}`;
      if (key !== this.recentMediaKey) {
        const label = `${now.title}${now.artist ? ` — ${now.artist}` : ''}`;
        if (this.recentMediaTitle && this.recentMediaTitle !== label) {
          this.previousMediaTitle = this.recentMediaTitle;
          this.mediaSwitchedAt = Date.now();
        }
        this.recentAudioTexts = [];
        this.recentMediaCommentCount = 0;
        this.recentMediaVerifiedSong = '';
        this.recentMediaLyricHint = '';
        this.lastRecognizeKey = '';
        this.lastRecognizedSong = null;
        this.lastRecognizeAt = 0;
        this.recentMediaKey = key;
        // 缓存的画面可能还是上一个视频的：作废，下一次听声需要时再抓新的。
        this.recentVisionFrame = null;
        this.dropAudioForContentSwitch();
      }
      this.recentMediaTitle = `${now.title}${now.artist ? ` — ${now.artist}` : ''}`;
      this.recentMediaKind = this.nowPlayingKind(now);
      this.recentMediaAt = Date.now();
    } catch {
      // 更新媒体/前台上下文失败不影响听声本身。
    }
  }

  private captureSpokenMemoryFromTap(event: unknown): void {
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
    if (typeof args.script === 'string') this.captureSpokenPromise(args.script);
  }

  /** 模型在气泡里说“记小本本/记下了”时，真把这句话记进记忆，避免口头承诺没落盘。 */
  private captureSpokenPromise(script: string): void {
    const cue =
      /(?:我)?(?:记小本本|记在小本本|记到小本本|记进小本本|记入小本本|记下来了?|记下了?|记住了?|记下来|记一下|记着)[：:，,\s]*/u;
    // 只有气泡里真的出现“记下了 / 记小本本”这类承诺才兜底；普通回复不能把用户上一句话误存成记忆。
    if (!cue.test(script)) return;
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
    if (!candidate) {
      const message = this.latestUserMessage(-1);
      if (message) candidate = message.text.replace(/\s+/g, ' ').trim();
    }
    if (candidate.length < 4) return;
    const result = this.store.addMemory(candidate.length > 500 ? candidate.slice(0, 500) : candidate);
    if (result.duplicate) return;
    this.invalidateIndex();
    this.scheduleAutoIndex();
    this.broadcastState();
  }

  private invalidateIndex(): void {
    this.indexDirty = true;
  }

  /** 面板推送：连上先发一份当前状态；之后每次写入广播新状态，打开着的面板不用切换页面。 */
  private stream(panel: string, socket: WorldStreamSocket): void {
    if (panel !== PANEL_ID) throw new Error(`未知面板：${panel}`);
    this.streamClients.add(socket);
    socket.onClose(() => this.streamClients.delete(socket));
    this.sendState(socket);
  }

  private sendState(socket: WorldStreamSocket, frame = ''): void {
    if (!socket.open) return;
    try {
      socket.send(frame || JSON.stringify({ type: 'state', state: this.panelState() }));
    } catch {
      this.streamClients.delete(socket);
    }
  }

  private broadcastState(state?: Record<string, unknown>): void {
    if (this.streamClients.size === 0) return;
    // 同一轮事件循环里的多次写入合并成一次推送；显式传入的状态优先，否则推送时再算最新状态。
    this.broadcastQueued = state ?? null;
    if (this.broadcastScheduled) return;
    this.broadcastScheduled = true;
    queueMicrotask(() => {
      this.broadcastScheduled = false;
      const queued = this.broadcastQueued;
      this.broadcastQueued = undefined;
      if (this.streamClients.size === 0) return;
      const frame = JSON.stringify({ type: 'state', state: queued ?? this.panelState() });
      for (const socket of [...this.streamClients]) this.sendState(socket, frame);
    });
  }

  private panelStateAndBroadcast(): Record<string, unknown> {
    const state = this.panelState();
    this.broadcastState(state);
    return state;
  }

  /**
   * 自动增量索引：写入后重建关键词索引；配了 embedding 就补算缺少的向量。
   * 写入先做短防抖（连续写入合并成一轮）；同时只跑一份任务，期间又有写入就等这一轮跑完再补一轮。
   */
  private scheduleAutoIndex(): void {
    if (this.autoIndexTask) {
      this.autoIndexQueued = true;
      return;
    }
    if (this.autoIndexTimer) return;
    this.autoIndexTimerDone = new Promise((resolve) => {
      this.autoIndexTimerResolve = resolve;
    });
    const timer = setTimeout(() => {
      this.autoIndexTimer = null;
      const resolve = this.autoIndexTimerResolve;
      this.autoIndexTimerResolve = null;
      this.autoIndexTimerDone = null;
      resolve?.();
      void this.runAutoIndexTask();
    }, AUTO_INDEX_DEBOUNCE_MS);
    timer.unref?.();
    this.autoIndexTimer = timer;
  }

  private clearAutoIndexTimer(): void {
    if (this.autoIndexTimer) {
      clearTimeout(this.autoIndexTimer);
      this.autoIndexTimer = null;
    }
    this.autoIndexTimerResolve?.();
    this.autoIndexTimerResolve = null;
    this.autoIndexTimerDone = null;
  }

  private async runAutoIndexTask(): Promise<void> {
    if (this.autoIndexTask) {
      this.autoIndexQueued = true;
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        do {
          this.autoIndexQueued = false;
          this.autoIndexStatus = 'indexing';
          this.autoIndexError = '';
          try {
            const index = this.ensureIndex();
            this.broadcastState();
            // 让合并广播先把 indexing 这一帧推出去，再继续同步的收尾（没有 embedding 时不会自然让出）。
            await Promise.resolve();
            if (this.embeddingConfig()) await this.syncVectorIndex(index);
            this.autoIndexStatus = 'idle';
          } catch (error) {
            this.autoIndexStatus = 'error';
            this.autoIndexError = error instanceof Error ? error.message : String(error);
          }
          this.broadcastState();
        } while (this.autoIndexQueued);
      } finally {
        if (this.autoIndexTask === task) this.autoIndexTask = null;
        if (this.autoIndexQueued) this.scheduleAutoIndex();
      }
    });
    this.autoIndexTask = task;
    await task;
  }

  private async waitForAutoIndex(): Promise<void> {
    while (this.autoIndexTimer || this.autoIndexTask) {
      const pending = this.autoIndexTask ?? this.autoIndexTimerDone;
      if (!pending) break;
      await pending.catch(() => {});
    }
  }

  private ensureIndex(force = false): ConciergeIndex {
    if (!force && !this.indexDirty && this.index) return this.index;
    const memories = this.store.listMemories();
    // 知识库不是独立数据：从全部记忆重新生成单文件；记忆没变就不重写整个文件。
    const signature = textDigest(JSON.stringify(memories.map((entry) => [entry.id, entry.updatedAt, entry.text])));
    if (force || signature !== this.knowledgeSignature || !existsSync(this.store.knowledgeFile)) {
      this.store.syncKnowledgeFromMemories(memories);
      this.knowledgeSignature = signature;
    }
    const index = buildIndex(memories, []);
    this.index = index;
    this.indexDirty = false;
    return index;
  }

  private embeddingKey(): string {
    try {
      return this.opts.secret?.(EMBEDDING_KEY_NAME) ?? '';
    } catch {
      return '';
    }
  }

  private asrKey(): string {
    try {
      const own = this.opts.secret?.(ASR_KEY_NAME) ?? '';
      return own.trim() || this.embeddingKey();
    } catch {
      return this.embeddingKey();
    }
  }

  private asrHasOwnKey(): boolean {
    try {
      return Boolean((this.opts.secret?.(ASR_KEY_NAME) ?? '').trim());
    } catch {
      return false;
    }
  }

  private embeddingConfig(): EmbeddingConfig | null {
    if (!this.settings.embeddingEnabled) return null;
    const url = this.settings.embeddingUrl.trim();
    const model = this.settings.embeddingModel.trim();
    if (!url || !model) return null;
    return { url, model, key: this.embeddingKey() };
  }

  private vectorInfo(): { count: number; dim: number; updatedAt: string } {
    const data = this.store.readVectors();
    return {
      count: data ? Object.keys(data.vectors).length : 0,
      dim: data?.dim ?? 0,
      updatedAt: data?.updatedAt ?? '',
    };
  }

  /** Refresh the local vector cache for the current chunks/memories; embeddings come only from the user's endpoint. */
  private async syncVectorIndex(
    index: ConciergeIndex,
    memories?: MemoryEntry[],
  ): Promise<{ data: VectorIndexData; config: EmbeddingConfig } | null> {
    const config = this.embeddingConfig();
    if (!config) return null;
    const needed = new Map<string, { text: string; hash: string }>();
    const addNeeded = (key: string, text: string) => needed.set(key, { text, hash: textDigest(text) });
    for (const chunk of index.chunks) addNeeded(`c:${chunk.docId}:${chunk.seq}`, chunk.text);
    const memoryTexts = new Map((memories ?? this.store.listMemories()).map((memory) => [memory.id, memory.text]));
    for (const entry of index.memories) addNeeded(`m:${entry.id}`, memoryTexts.get(entry.id) ?? '');
    const saved = this.store.readVectors();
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
    this.store.writeVectors(data);
    return { data, config };
  }

  /** Keyword index first; when embeddings are configured, semantic hits fuse in by rank. */
  private async hybridSearch(query: string, limit: number): Promise<SearchHits> {
    const index = this.ensureIndex();
    const memories = this.store.listMemories();
    const docs = this.store.listDocs();
    const keyword = searchIndex(index, memories, docs, query, limit);
    if (!this.embeddingConfig()) return keyword;
    let semantic: SearchHits | null = null;
    try {
      const synced = await this.syncVectorIndex(index, memories);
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
      const bestDocs = new Map<string, { score: number; chunk: (typeof index.chunks)[number] }>();
      for (const chunk of index.chunks) {
        const vec = synced.data.vectors[`c:${chunk.docId}:${chunk.seq}`];
        if (!vec) continue;
        const score = cosineSimilarity(queryVec, vec);
        if (score < SEMANTIC_MIN) continue;
        const previous = bestDocs.get(chunk.docId);
        if (!previous || score > previous.score) bestDocs.set(chunk.docId, { score, chunk });
      }
      const docById = new Map(docs.map((doc) => [doc.id, doc]));
      const docRanked = Array.from(bestDocs.entries())
        .filter(([id]) => docById.has(id))
        .sort((a, b) => b[1].score - a[1].score)
        .slice(0, limit);
      semantic = {
        memories: memoryRanked.map((entry) => ({
          memory: memoryById.get(entry.id)!,
          score: entry.score,
        })),
        docs: docRanked.map(([id, matched]) => ({
          doc: docById.get(id)!,
          score: matched.score,
          snippet: matched.chunk.text.replace(/\s+/g, ' ').slice(0, 240),
        })),
      };
    } catch {
      return keyword;
    }
    if (!semantic || (semantic.memories.length === 0 && semantic.docs.length === 0)) return keyword;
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
    const fusedDocs = new Map<string, { hit: SearchHits['docs'][number]; score: number }>();
    keyword.docs.forEach((hit, rank) => {
      fusedDocs.set(hit.doc.id, { hit, score: 1 / (60 + rank + 1) });
    });
    semantic.docs.forEach((hit, rank) => {
      const score = 1 / (60 + rank + 1);
      const existing = fusedDocs.get(hit.doc.id);
      if (existing) existing.score += score;
      else fusedDocs.set(hit.doc.id, { hit, score });
    });
    return {
      memories: [...fusedMemories.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.hit),
      docs: [...fusedDocs.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((entry) => entry.hit),
    };
  }

  /** 从事件库最近的一段里取最后一条新的用户消息（桌宠气泡/对话页、控制台对话）。 */
  private latestUserMessage(afterCursor: number): { cursor: number; text: string } | null {
    const host = this.host;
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

  private async autoRecall(): Promise<void> {
    const host = this.host;
    if (!host) return;
    const message = this.latestUserMessage(this.lastRecallCursor);
    if (!message) return;
    this.lastRecallCursor = message.cursor;
    const query = message.text.slice(0, 300).trim();
    if (query.length < 2) return;
    // 自动回忆带的是全部记忆（按更新时间排序，最多 40 条 / 5000 字）；
    // 不再顺带做一次用不上的检索（检索结果原本只取了恒为空的 docs）。
    const allMemories = this.store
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
        source: this.id,
        origin: 'internal',
        senderKey: 'concierge.auto-recall',
        text: lines.join('\n'),
        meta: {
          query: query.slice(0, 120),
          memoryIds: shownMemories.map((memory) => memory.id),
          docIds: [],
        },
      },
      { trigger: 'preempt' },
    );
  }

  /** 自动记忆初版：用户明确说「记住… / 记一下… / 别忘了…」时，把那句话自动存成一条记忆。 */
  private async autoRemember(): Promise<void> {
    const message = this.latestUserMessage(this.lastMemoryCursor);
    if (!message) return;
    this.lastMemoryCursor = message.cursor;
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
    const result = this.store.addMemory(candidate.length > 500 ? candidate.slice(0, 500) : candidate);
    if (!result.duplicate) {
      this.invalidateIndex();
      this.scheduleAutoIndex();
      this.broadcastState();
    }
  }

  private searchTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_search,
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('query 不能为空。');
        const hits = await this.hybridSearch(query, SEARCH_LIMIT);
        return formatSearchResults(query, hits);
      },
    };
  }

  private rememberTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_remember,
      handler: async (args) => {
        const result = this.store.addMemory(args.text);
        if (result.duplicate) return '这条已经记过了，没有重复记。';
        this.invalidateIndex();
        this.scheduleAutoIndex();
        this.broadcastState();
        return `已记下，现在共有 ${result.count} 条记忆。`;
      },
    };
  }

  private addKnowledgeTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_add_knowledge,
      handler: async (args) => {
        const title = String(args.title ?? '').replace(/\s+/g, ' ').trim().slice(0, DOC_TITLE_MAX_CHARS);
        const chunks = splitForMemory(args.content);
        if (chunks.length === 0) throw new Error('资料正文不能为空。');
        let added = 0;
        let duplicate = 0;
        const existing = this.store.listMemories().map((entry) => entry.text);
        chunks.forEach((chunk, position) => {
          const text = position === 0 && title ? `${title}\n${chunk}` : chunk;
          // 同一份内容换了个标题再存也算重复，不因为标题前缀不同就多记一条。
          const alreadyStored =
            existing.includes(text) ||
            existing.includes(chunk) ||
            existing.some((one) => one.endsWith(`\n${chunk}`));
          if (alreadyStored) {
            duplicate += 1;
            return;
          }
          const result = this.store.addMemory(text);
          if (result.duplicate) {
            duplicate += 1;
          } else {
            added += 1;
            existing.push(text);
          }
        });
        if (added === 0) return '这份内容已经在记忆里了，没有重复存。';
        this.invalidateIndex();
        this.scheduleAutoIndex();
        this.broadcastState();
        return duplicate > 0
          ? `已存入记忆 ${added} 条（另有 ${duplicate} 条重复，已跳过）；知识库会自动索引。`
          : `已存入记忆 ${added} 条；知识库会自动索引。`;
      },
    };
  }

  private imageOutcome(text: string, bytes: Buffer, mime: string, name: string, fallbackText: string): ToolOutcome {
    const canSee = !this.host || this.host.modelFacts.accepts(mime);
    if (!canSee) return { text: `${text}\n（当前模型不能接收图片，只有这段文字。）` };
    return { text, blobs: [{ bytes, mime, name, fallbackText }] };
  }

  private lookTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_look,
      handler: async (args) => {
        if (args.target === 'file') {
          return this.lookAtFile(String(args.path ?? ''), Number(args.at ?? 0));
        }
        this.requireCompanion('screen');
        const frame = await this.captureScreenFrame(1920);
        const ocrText = await this.ocrScreenFrame(frame, 90);
        return this.imageOutcome(
          `当前屏幕截图：${frame.width}×${frame.height}（原屏幕 ${frame.screenWidth}×${frame.screenHeight}）。concierge_control 的 x/y 使用这张截图的像素坐标。\n\n${ocrText}`,
          frame.bytes,
          'image/jpeg',
          'screen.jpg',
          '当前屏幕截图',
        );
      },
    };
  }

  private filesTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_files,
      handler: async (args) => {
        this.requireCompanion('files');
        const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
        if (args.action === 'read') {
          return this.readLocalText(rawPath, this.clampInt(args.maxChars, 100, 30000, 12000));
        }
        return this.listLocalDirectory(rawPath, this.clampInt(args.limit, 1, 300, 200));
      },
    };
  }

  private controlTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_control,
      handler: async (args) => {
        this.requireCompanion('control');
        const action = String(args.action ?? '');
        const needsPoint = ['move', 'click', 'double_click', 'right_click', 'drag', 'scroll'].includes(action);
        const hasPoint = args.x !== undefined && args.y !== undefined;
        const point = needsPoint && (action !== 'scroll' || hasPoint) ? this.screenshotPoint(args.x, args.y) : null;
        switch (action) {
          case 'move':
            await this.desktop.moveMouse(point!.x, point!.y);
            return `鼠标移到截图坐标 (${args.x}, ${args.y})。`;
          case 'click':
            await this.desktop.clickMouse(point!.x, point!.y, 'left', 1);
            return `在截图坐标 (${args.x}, ${args.y}) 左键单击。`;
          case 'double_click':
            await this.desktop.clickMouse(point!.x, point!.y, 'left', 2);
            return `在截图坐标 (${args.x}, ${args.y}) 左键双击。`;
          case 'right_click':
            await this.desktop.clickMouse(point!.x, point!.y, 'right', 1);
            return `在截图坐标 (${args.x}, ${args.y}) 右键单击。`;
          case 'drag': {
            if (args.toX === undefined || args.toY === undefined) throw new Error('drag 需要 x、y、toX、toY。');
            const to = this.screenshotPoint(args.toX, args.toY);
            await this.desktop.dragMouse(point!.x, point!.y, to.x, to.y);
            return `从截图坐标 (${args.x}, ${args.y}) 拖到 (${args.toX}, ${args.toY})。`;
          }
          case 'scroll': {
            const amount = Math.trunc(Number(args.amount ?? 0));
            if (!Number.isFinite(amount) || amount === 0) throw new Error('scroll 的 amount 不能为 0。');
            await this.desktop.scrollMouse(amount, point?.x, point?.y);
            return amount > 0 ? `向下滚了 ${amount} 格。` : `向上滚了 ${-amount} 格。`;
          }
          case 'type': {
            const text = typeof args.text === 'string' ? args.text : '';
            if (!text) throw new Error('type 需要 text。');
            await this.desktop.typeText(text);
            return `已输入 ${Array.from(text).length} 个字符。`;
          }
          case 'key': {
            const keys = typeof args.keys === 'string' ? args.keys.trim() : '';
            if (!keys) throw new Error('key 需要 keys。');
            await this.desktop.sendKeys(keysToSendKeys(keys));
            return `已按：${keys}。`;
          }
          default:
            throw new Error(`未知操作：${action}`);
        }
      },
    };
  }

  private clampInt(value: unknown, min: number, max: number, fallback: number): number {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(number)));
  }

  private requireCompanion(kind: 'screen' | 'media' | 'files' | 'control'): void {
    const enabled =
      kind === 'screen'
        ? this.settings.companionScreen
        : kind === 'media'
          ? this.settings.companionMedia
          : kind === 'files'
            ? this.settings.companionFiles
            : this.settings.companionControl;
    if (enabled) return;
    const label =
      kind === 'screen'
        ? '看屏幕'
        : kind === 'media'
          ? '看图片和视频'
          : kind === 'files'
            ? '查看本地文件'
            : '操控鼠标键盘';
    throw new Error(`「系统」标签里的「${label}」开关还没打开。请让用户打开这个开关后再试。`);
  }

  private async captureScreenFrame(maxWidth = 1600): Promise<ScreenFrame> {
    const frame = await this.desktop.captureScreen(maxWidth);
    this.lastScreen = frame;
    // 任何功能的截图都进入共享的“最近画面”，听声/弹幕等自动事件可以直接带上同一张实时画面。
    this.visionFrameSeq += 1;
    this.recentVisionFrame = { bytes: frame.bytes, at: Date.now(), seq: this.visionFrameSeq };
    return frame;
  }

  /** 对刚拍的屏幕帧做本地 OCR；失败不影响截图本身，只返回不可用说明。 */
  private async ocrScreenFrame(frame: ScreenFrame, maxLines: number): Promise<string> {
    try {
      const ocr = await ocrImageBytes(frame.bytes, 'jpg');
      return formatOcrForPrompt(ocr, maxLines);
    } catch (error) {
      return `屏幕 OCR 不可用：${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private screenshotPoint(xValue: unknown, yValue: unknown): { x: number; y: number } {
    const x = Number(xValue);
    const y = Number(yValue);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      throw new Error('x、y 必须是截图里的非负坐标。');
    }
    const screen = this.lastScreen;
    if (!screen) throw new Error('先调用 concierge_look 看屏幕，再用截图里的坐标操作。');
    return {
      x: screen.originX + Math.round((x * screen.screenWidth) / screen.width),
      y: screen.originY + Math.round((y * screen.screenHeight) / screen.height),
    };
  }

  private async lookAtFile(rawPath: string, at: number): Promise<ToolOutcome> {
    if (!rawPath) throw new Error('path 不能为空。');
    const target = resolve(rawPath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error(`不是文件：${target}`);
    const ext = extname(target).toLowerCase();
    this.requireCompanion(IMAGE_MIME[ext] || VIDEO_MIME[ext] ? 'media' : 'files');
    const imageMime = IMAGE_MIME[ext];
    if (imageMime) {
      if (info.size > 20 * 1024 * 1024) throw new Error('图片超过 20 MB，无法直接看。');
      return this.imageOutcome(
        `本地图片：${basename(target)}（${formatFileSize(info.size)}）。`,
        await readFile(target),
        imageMime,
        basename(target),
        `图片：${basename(target)}`,
      );
    }
    if (VIDEO_MIME[ext]) {
      const seconds = Number.isFinite(at) && at > 0 ? at : 0;
      const out = join(tmpdir(), `concierge-frame-${Date.now()}-${randomBytes(4).toString('hex')}.jpg`);
      try {
        await execFileAsync(
          resolveFfmpeg(),
          [
            '-y',
            '-loglevel',
            'error',
            '-ss',
            String(seconds),
            '-i',
            target,
            '-frames:v',
            '1',
            '-vf',
            'scale=1600:-2',
            '-q:v',
            '4',
            out,
          ],
          { timeout: 20_000, windowsHide: true, maxBuffer: 1024 * 1024 },
        );
        const bytes = await readFile(out);
        if (bytes.length === 0) throw new Error('没有取到画面。');
        return this.imageOutcome(
          `本地视频《${basename(target)}》第 ${seconds} 秒的画面。`,
          bytes,
          'image/jpeg',
          'video-frame.jpg',
          `视频第 ${seconds} 秒的画面`,
        );
      } catch (error) {
        throw new Error(`视频取帧失败：${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await unlink(out).catch(() => {});
      }
    }
    const bytes = await readFile(target);
    if (!looksLikeText(bytes)) throw new Error('这个文件不是支持的图片、视频或文本文件。');
    const text = bytes.toString('utf8');
    return { text: `本地文本文件《${basename(target)}》：\n\n${text.slice(0, 15000)}` };
  }

  private async listLocalDirectory(rawPath: string, limit: number): Promise<string> {
    const dir = resolve(rawPath || homedir());
    const info = await stat(dir);
    if (!info.isDirectory()) throw new Error(`不是目录：${dir}`);
    const entries = await readdir(dir, { withFileTypes: true });
    const sorted = entries
      .slice()
      .sort(
        (a, b) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) ||
          a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
      );
    const shown = sorted.slice(0, limit);
    const lines = [
      `目录：${dir}`,
      `共 ${entries.length} 项${entries.length > limit ? `，只列前 ${limit} 项` : ''}`,
    ];
    for (const entry of shown) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        lines.push(`[dir] ${entry.name}  ${full}`);
        continue;
      }
      let size = 0;
      try {
        size = (await stat(full)).size;
      } catch {
        // An entry we cannot stat can still be listed by name.
      }
      const ext = extname(entry.name).toLowerCase();
      const kind = IMAGE_MIME[ext] ? 'image' : VIDEO_MIME[ext] ? 'video' : AUDIO_MIME[ext] ? 'audio' : 'file';
      lines.push(`[${kind}] ${entry.name}  ${formatFileSize(size)}  ${full}`);
    }
    lines.push('', '图片/视频内容用 concierge_look target=file path=... 看；文本用 concierge_files action=read path=... 读。');
    return lines.join('\n');
  }

  private async readLocalText(rawPath: string, maxChars: number): Promise<string> {
    if (!rawPath) throw new Error('path 不能为空。');
    const target = resolve(rawPath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error(`不是文件：${target}`);
    const ext = extname(target).toLowerCase();
    if (IMAGE_MIME[ext] || VIDEO_MIME[ext] || AUDIO_MIME[ext]) {
      return `这是${IMAGE_MIME[ext] ? '图片' : VIDEO_MIME[ext] ? '视频' : '音频'}文件，请用 concierge_look target=file path=${target} 查看画面。`;
    }
    if (info.size > 20 * 1024 * 1024) throw new Error('文本文件超过 20 MB，无法直接读。');
    const bytes = await readFile(target);
    if (!looksLikeText(bytes)) throw new Error('这个文件看起来不是文本文件。');
    const decoded = bytes.toString('utf8');
    const clipped =
      decoded.length > maxChars ? `${decoded.slice(0, maxChars)}\n…（已截断，原文 ${decoded.length} 字符）` : decoded;
    return `文件：${target}（${formatFileSize(info.size)}）\n\n${clipped}`;
  }

  private requireSystemAdmin(): void {
    if (!this.settings.systemAdmin) {
      throw new Error('「系统」里的「系统级操作」开关还没打开。请让用户在「系统」标签的红色确认弹窗里打开后再试。');
    }
  }

  private absolutePath(value: unknown, name = 'path'): string {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) throw new Error(`${name} 不能为空。`);
    return resolve(raw);
  }

  private guardDestructivePath(target: string): void {
    if (dirname(target) === target) throw new Error('不能对整个磁盘根目录执行这个操作。');
    if (target.toLowerCase() === resolve(homedir()).toLowerCase()) {
      throw new Error('不能对用户主目录本身执行这个操作。');
    }
  }

  private async recyclePath(target: string): Promise<string> {
    this.guardDestructivePath(target);
    let info;
    try {
      info = await stat(target);
    } catch {
      throw new Error(`找不到要删除的路径：${target}`);
    }
    if (process.platform !== 'win32') {
      await rm(target, { recursive: info.isDirectory(), force: false });
      return `已删除 ${target}。`;
    }
    const escaped = target.replace(/'/g, "''");
    const method = info.isDirectory() ? 'DeleteDirectory' : 'DeleteFile';
    const script =
      'Add-Type -AssemblyName Microsoft.VisualBasic; ' +
      `[Microsoft.VisualBasic.FileIO.FileSystem]::${method}('${escaped}', ` +
      '[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs, ' +
      '[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin)';
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 25_000,
      windowsHide: true,
    });
    return `已把 ${target} 移到回收站。`;
  }

  private async cleanTempFiles(daysRaw: unknown): Promise<string> {
    const days = this.clampInt(daysRaw, 0, 365, 7);
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const dir = tmpdir();
    const entries = await readdir(dir, { withFileTypes: true });
    let removed = 0;
    let skipped = 0;
    let failed = 0;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      const full = join(dir, entry.name);
      try {
        const info = await stat(full);
        if (info.mtimeMs > cutoff) {
          skipped += 1;
          continue;
        }
        await rm(full, { recursive: true, force: true });
        removed += 1;
      } catch {
        failed += 1;
      }
    }
    return `临时目录 ${dir}：清理了 ${removed} 项超过 ${days} 天的内容，跳过 ${skipped} 项，${failed} 项无法清理。`;
  }

  private async uninstallApplication(args: Record<string, unknown>): Promise<string> {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    const app = typeof args.app === 'string' ? args.app.trim() : '';
    if (!id && !app) throw new Error('uninstall_app 需要 app 或 id。');
    const cli = id
      ? ['uninstall', '--id', id, '--exact', '--silent', '--accept-source-agreements', '--disable-interactivity']
      : ['uninstall', '--name', app, '--silent', '--accept-source-agreements', '--disable-interactivity'];
    try {
      const result = await execFileAsync('winget', cli, {
        timeout: 180_000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      });
      const output = `${result.stdout}\n${result.stderr}`.trim();
      return `已尝试卸载 ${id || app}：\n${clip(output, 2000) || 'winget 没有输出更多内容。'}`;
    } catch (error) {
      throw new Error(`卸载失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private systemTool(): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_system,
      handler: async (args) => {
        this.requireSystemAdmin();
        const action = String(args.action ?? '');
        switch (action) {
          case 'write': {
            const target = this.absolutePath(args.path);
            const content = typeof args.content === 'string' ? args.content : '';
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, content, 'utf8');
            return `已写入 ${target}（${Array.from(content).length} 个字符）。`;
          }
          case 'append': {
            const target = this.absolutePath(args.path);
            const content = typeof args.content === 'string' ? args.content : '';
            await mkdir(dirname(target), { recursive: true });
            await appendFile(target, content, 'utf8');
            return `已追加写入 ${target}（${Array.from(content).length} 个字符）。`;
          }
          case 'make_dir': {
            const target = this.absolutePath(args.path);
            await mkdir(target, { recursive: true });
            return `已创建目录 ${target}。`;
          }
          case 'copy': {
            const from = this.absolutePath(args.path);
            const to = this.absolutePath(args.to, 'to');
            await mkdir(dirname(to), { recursive: true });
            await cp(from, to, { recursive: true, errorOnExist: true, force: false });
            return `已复制 ${from} → ${to}。`;
          }
          case 'move': {
            const from = this.absolutePath(args.path);
            const to = this.absolutePath(args.to, 'to');
            this.guardDestructivePath(from);
            await mkdir(dirname(to), { recursive: true });
            try {
              await rename(from, to);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
              await cp(from, to, { recursive: true, errorOnExist: true, force: false });
              await rm(from, { recursive: true, force: false });
            }
            return `已移动 ${from} → ${to}。`;
          }
          case 'delete':
            return this.recyclePath(this.absolutePath(args.path));
          case 'uninstall_app':
            return this.uninstallApplication(args);
          case 'clean_temp':
            return this.cleanTempFiles(args.olderThanDays);
          default:
            throw new Error(`未知系统操作：${action}`);
        }
      },
    };
  }

  private panelState(): Record<string, unknown> {
    const index = this.ensureIndex();
    return {
      memories: this.store
        .listMemories()
        .map(({ id, text, updatedAt }) => ({ id, text, updatedAt }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      docs: this.store
        .listDocs()
        .map(({ id, title, content, updatedAt }) => ({
          id,
          title,
          chars: Array.from(content).length,
          updatedAt,
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      knowledgeFile: this.store.readKnowledgeFile(),
      autoMemory: this.autoMemoryStatus(),
      audio: {
        listening: this.settings.audioListening,
        capturing: Boolean(this.audioCapture),
        lastError: this.audioCaptureError,
      },
      live: {
        window: this.settings.liveWindow,
        status: this.liveWindowStatus,
        error: this.liveWindowError,
        lastAt: this.liveWindowLastAt,
        visible: this.liveWindowLastVisible,
        rawLines: this.liveWindowRawLines,
        rows: this.liveRows.slice(-30).map((row) => ({ ...row })),
        memory: this.liveMemory.snapshot(30),
      },
      index: {
        chunks: index.chunks.length,
        terms: index.termCount,
        builtAt: index.builtAt,
        autoStatus: this.autoIndexStatus,
        autoError: this.autoIndexError,
      },
      life: this.life
        ? {
            emotion: this.life.emotion,
            moodText: this.settings.emotionEnabled ? emotionSummary(this.life.emotion) : '',
            dominant: dominantMoods(this.life.emotion),
            sleeping: this.life.sleeping,
            backoffRound: this.life.backoffRound,
            lastInteractionAt: this.life.lastInteractionAt,
            lastProactiveAt: this.life.lastProactiveAt,
            lastSpokeAt: this.life.lastSpokeAt,
            nextProactiveAt: this.nextProactiveAt(),
            bond: this.life.bond,
            bondLevel: bondLevel(this.life.bond),
            sharedMoments: this.life.sharedMoments.slice(-8),
            screenMemory: this.life.screenMemory.slice(-5),
            dream: this.life.dream,
          }
        : null,
    settings: {
      ...this.settings,
      embeddingHasKey: this.embeddingKey() !== '',
      asrHasKey: this.asrKey() !== '',
      asrHasOwnKey: this.asrHasOwnKey(),
    },
      embedding: this.vectorInfo(),
    };
  }

  private exportState(): Record<string, unknown> {
    return {
      format: 'concierge-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      memories: this.store.listMemories().map(({ text, createdAt, updatedAt }) => ({ text, createdAt, updatedAt })),
      // 知识库是从记忆自动生成的，不再单独备份/恢复；旧版导出里的 docs 会在导入时转成记忆。
      docs: [],
    };
  }

  private importPayload(value: unknown): { memories: number; docs: number; skipped: number } {
    const payload = recordOf(value);
    if (payload.format !== 'concierge-export' || payload.version !== 1) {
      throw new Error('这不是 Concierge 的导出文件（format / version 不匹配）。');
    }
    if (!Array.isArray(payload.memories) || !Array.isArray(payload.docs)) {
      throw new Error('导入文件缺少 memories 或 docs 数组。');
    }
    let memories = 0;
    let docs = 0;
    let skipped = 0;
    for (const item of payload.memories) {
      try {
        const text = typeof item === 'string' ? item : recordOf(item).text;
        const result = this.store.addMemory(text);
        if (result.duplicate) skipped += 1;
        else memories += 1;
      } catch {
        skipped += 1;
      }
    }
    for (const item of payload.docs) {
      try {
        const entry = recordOf(item);
        const rawContent = typeof entry === 'string' ? entry : entry.content;
        const title = typeof entry === 'object' && entry !== null && typeof entry.title === 'string'
          ? entry.title.replace(/\s+/g, ' ').trim().slice(0, DOC_TITLE_MAX_CHARS)
          : '';
        const chunks = splitForMemory(rawContent);
        if (chunks.length === 0) {
          skipped += 1;
          continue;
        }
        for (const [position, chunk] of chunks.entries()) {
          const result = this.store.addMemory(position === 0 && title ? `${title}\n${chunk}` : chunk);
          if (result.duplicate) skipped += 1;
          else memories += 1;
        }
      } catch {
        skipped += 1;
      }
    }
    this.invalidateIndex();
    return { memories, docs, skipped };
  }

  private async panelInvoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (
      panel !== PANEL_ID &&
      panel !== COMPANION_PANEL_ID &&
      panel !== SYSTEM_PANEL_ID &&
      panel !== MEDIA_PANEL_ID &&
      panel !== VOICE_PANEL_ID &&
      panel !== GAME_PANEL_ID &&
      panel !== PROACTIVE_PANEL_ID
    ) {
      throw new Error(`未知面板：${panel}`);
    }
    const arg = recordOf(args[0]);
    switch (method) {
      case 'load':
        return this.panelState();
      case 'previewVoice': {
        const voiceName =
          typeof arg.voiceName === 'string' && arg.voiceName.trim()
            ? arg.voiceName.trim()
            : this.settings.voiceName;
        await this.enqueueVoice('你好呀，我是 Coo，今天也要开心。', voiceName);
        return { ok: true };
      }
      case 'runAutoMemory': {
        if (!this.settings.autoMemory) throw new Error('自动记忆还没开启。');
        await this.runAutoMemoryDigest();
        return this.panelStateAndBroadcast();
      }
      case 'search': {
        const query = typeof arg.query === 'string' ? arg.query.trim() : '';
        const hits = await this.hybridSearch(query, 20);
        return {
          memories: hits.memories.map((hit) => ({
            id: hit.memory.id,
            text: hit.memory.text,
            updatedAt: hit.memory.updatedAt,
          })),
          docs: hits.docs.map((hit) => ({
            id: hit.doc.id,
            title: hit.doc.title,
            snippet: hit.snippet,
          })),
          terms: highlightTerms(query),
        };
      }
      case 'addMemory':
        this.store.addMemory(arg.text);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'updateMemory':
        this.store.updateMemory(String(arg.id ?? ''), arg.text);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'removeMemory':
        this.store.removeMemory(String(arg.id ?? ''));
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'addDoc':
        this.store.addDoc(arg.title, arg.content);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'saveKnowledgeFile': {
        this.store.writeKnowledgeFile(arg.content);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      }
      case 'getDoc': {
        const doc = this.store.getDoc(String(arg.id ?? ''));
        return { id: doc.id, title: doc.title, content: doc.content, updatedAt: doc.updatedAt };
      }
      case 'updateDoc':
        this.store.updateDoc(String(arg.id ?? ''), arg.title, arg.content);
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'removeDoc':
        this.store.removeDoc(String(arg.id ?? ''));
        this.invalidateIndex();
        this.scheduleAutoIndex();
        return this.panelStateAndBroadcast();
      case 'reindex': {
        await this.waitForAutoIndex();
        this.ensureIndex(true);
        const config = this.embeddingConfig();
        try {
          if (config) {
            this.store.writeVectors({
              url: config.url,
              model: config.model,
              dim: 0,
              vectors: {},
              updatedAt: new Date().toISOString(),
            });
            await this.syncVectorIndex(this.ensureIndex(true));
          }
          this.autoIndexStatus = 'idle';
          this.autoIndexError = '';
        } catch (error) {
          this.autoIndexStatus = 'error';
          this.autoIndexError = error instanceof Error ? error.message : String(error);
          this.broadcastState();
          throw error;
        }
        return this.panelStateAndBroadcast();
      }
      case 'exportData':
        return this.exportState();
      case 'importData': {
        const imported = this.importPayload(arg.payload);
        this.scheduleAutoIndex();
        return { ...this.panelStateAndBroadcast(), imported };
      }
      case 'saveSettings': {
        const embeddingEnabled =
          typeof arg.embeddingEnabled === 'boolean' ? arg.embeddingEnabled : this.settings.embeddingEnabled;
        const embeddingUrl =
          typeof arg.embeddingUrl === 'string' ? arg.embeddingUrl.trim() : this.settings.embeddingUrl;
        const embeddingModel =
          typeof arg.embeddingModel === 'string' ? arg.embeddingModel.trim() : this.settings.embeddingModel;
        if (embeddingEnabled && (!embeddingUrl || !embeddingModel)) {
          throw new Error('启用 embedding 之前，先填接口地址和模型名。');
        }
        const embeddingChanged =
          embeddingEnabled !== this.settings.embeddingEnabled ||
          embeddingUrl !== this.settings.embeddingUrl ||
          embeddingModel !== this.settings.embeddingModel ||
          (typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim() !== '');
        const previousVoiceName = this.settings.voiceName;
        this.settings = this.store.writeSettings({
          autoRecall: typeof arg.autoRecall === 'boolean' ? arg.autoRecall : undefined,
          autoMemory: typeof arg.autoMemory === 'boolean' ? arg.autoMemory : undefined,
          embeddingEnabled,
          embeddingUrl,
          embeddingModel,
          asrUrl: typeof arg.asrUrl === 'string' ? arg.asrUrl.trim() : undefined,
          asrModel: typeof arg.asrModel === 'string' ? arg.asrModel.trim() : undefined,
          companionScreen:
            typeof arg.companionScreen === 'boolean' ? arg.companionScreen : undefined,
          companionMedia: typeof arg.companionMedia === 'boolean' ? arg.companionMedia : undefined,
          companionFiles: typeof arg.companionFiles === 'boolean' ? arg.companionFiles : undefined,
          systemAdmin: typeof arg.systemAdmin === 'boolean' ? arg.systemAdmin : undefined,
          companionControl:
            typeof arg.companionControl === 'boolean' ? arg.companionControl : undefined,
          mediaEnabled:
            typeof arg.mediaEnabled === 'boolean' ? arg.mediaEnabled : undefined,
          mediaCompanion:
            typeof arg.mediaCompanion === 'boolean' ? arg.mediaCompanion : undefined,
          voiceEnabled:
            typeof arg.voiceEnabled === 'boolean' ? arg.voiceEnabled : undefined,
        voiceName:
          typeof arg.voiceName === 'string' && arg.voiceName.trim()
            ? arg.voiceName.trim()
            : undefined,
        voiceVolume:
          typeof arg.voiceVolume === 'number' && Number.isFinite(arg.voiceVolume)
            ? Math.max(0, Math.min(100, Math.round(arg.voiceVolume)))
            : undefined,
        voiceSpeed:
          typeof arg.voiceSpeed === 'number' && Number.isFinite(arg.voiceSpeed)
            ? Math.max(0.5, Math.min(2, arg.voiceSpeed))
            : undefined,
        audioListening:
            typeof arg.audioListening === 'boolean' ? arg.audioListening : undefined,
          gameCompanion:
            typeof arg.gameCompanion === 'boolean' ? arg.gameCompanion : undefined,
          companionIntervalSeconds:
            typeof arg.companionIntervalSeconds === 'number' ? arg.companionIntervalSeconds : undefined,
          smartThinking:
            typeof arg.smartThinking === 'boolean' ? arg.smartThinking : undefined,
          awayGreeting:
            typeof arg.awayGreeting === 'boolean' ? arg.awayGreeting : undefined,
          touchReply:
            typeof arg.touchReply === 'boolean' ? arg.touchReply : undefined,
          proactiveEnabled:
            typeof arg.proactiveEnabled === 'boolean' ? arg.proactiveEnabled : undefined,
          proactiveIntervalMinutes:
            typeof arg.proactiveIntervalMinutes === 'number' ? arg.proactiveIntervalMinutes : undefined,
          proactiveProbability:
            typeof arg.proactiveProbability === 'number' ? arg.proactiveProbability : undefined,
          proactiveScreen:
            typeof arg.proactiveScreen === 'boolean' ? arg.proactiveScreen : undefined,
          proactivePrompt:
            typeof arg.proactivePrompt === 'string' ? arg.proactivePrompt : undefined,
          proactiveQuietStart:
            typeof arg.proactiveQuietStart === 'string' ? arg.proactiveQuietStart : undefined,
          proactiveQuietEnd:
            typeof arg.proactiveQuietEnd === 'string' ? arg.proactiveQuietEnd : undefined,
          rhythmEnabled:
            typeof arg.rhythmEnabled === 'boolean' ? arg.rhythmEnabled : undefined,
          rhythmSleepStart:
            typeof arg.rhythmSleepStart === 'string' ? arg.rhythmSleepStart : undefined,
          rhythmSleepEnd:
            typeof arg.rhythmSleepEnd === 'string' ? arg.rhythmSleepEnd : undefined,
          emotionEnabled:
            typeof arg.emotionEnabled === 'boolean' ? arg.emotionEnabled : undefined,
        replyLanguage:
          arg.replyLanguage === 'zh' || arg.replyLanguage === 'en' || arg.replyLanguage === 'auto'
            ? arg.replyLanguage
            : undefined,
          liveEnabled:
            typeof arg.liveEnabled === 'boolean' ? arg.liveEnabled : undefined,
          liveAuto:
            typeof arg.liveAuto === 'boolean' ? arg.liveAuto : undefined,
          liveReplyEnabled:
            typeof arg.liveReplyEnabled === 'boolean' ? arg.liveReplyEnabled : undefined,
          liveSelfNames:
            typeof arg.liveSelfNames === 'string' ? arg.liveSelfNames : undefined,
          liveWeights:
            arg.liveWeights && typeof arg.liveWeights === 'object' ? (arg.liveWeights as LiveWeights) : undefined,
        });
        if (this.settings.voiceName !== previousVoiceName) {
          // 换音色后，排队中的旧音色朗读立即作废，避免旧音色突然蹦出来。
          this.voicePending = [];
          interruptSpeech();
        }
        if (typeof arg.smartThinking === 'boolean') {
          // 刚打开智能切换：立刻把思考关到默认（复杂提问时再临时开）；关掉则不再碰供应商设置。
          this.smartThinkingApplied = null;
          if (this.settings.smartThinking) void this.applyHostThinking(false);
        }
        if (typeof arg.awayGreeting === 'boolean') {
          if (this.settings.awayGreeting) this.scheduleAwayWatcher(1_000);
          else {
            this.clearAwayTimer();
            this.awaySince = 0;
          }
        }
        if (typeof arg.liveAuto === 'boolean') {
          // 打开傻瓜式：尽快自动找直播窗口；关掉后沿用当前绑定，可手动选窗口/框选。
          if (arg.liveAuto) this.liveAutoForceBind = true;
          this.scheduleLiveWindowWatcher(300);
        }
        if (typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim() !== '') {
          try {
            this.opts.storeSecret?.(EMBEDDING_KEY_NAME, arg.embeddingKey.trim());
          } catch (error) {
            throw new Error(`embedding 密钥保存失败：${error instanceof Error ? error.message : String(error)}`);
          }
          this.settings = this.store.readSettings();
        }
        if (typeof arg.asrKey === 'string' && arg.asrKey.trim() !== '') {
          try {
            this.opts.storeSecret?.(ASR_KEY_NAME, arg.asrKey.trim());
          } catch (error) {
            throw new Error(`听声密钥保存失败：${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (embeddingChanged) this.scheduleAutoIndex();
        if (!this.settings.autoMemory) {
          this.currentMemoryTurn = null;
          this.clearAutoMemoryTimer();
        } else {
          this.scheduleAutoMemoryIdle();
        }
        this.scheduleMediaCompanion(800);
        this.syncAudioListening();
        this.syncMediaWatcher();
        this.scheduleGameCompanion(800);
        return this.panelStateAndBroadcast();
      }
      case 'liveWindows': {
        const windows = await this.ensureLiveWorker().listWindows();
        const score = (w: LiveWindowInfo) => {
          const text = `${w.processName} ${w.title}`.toLowerCase();
          if (/直播伴侣|直播姬|livehime/.test(text)) return 0;
          if (/douyin|抖音/.test(text)) return 1;
          if (/bilibili|哔哩哔哩/.test(text)) return 2;
          if (/chrome|msedge|firefox|brave/.test(text)) return 3;
          return 4;
        };
        windows.sort((a, b) => score(a) - score(b) || a.title.localeCompare(b.title));
        return {
          windows: windows.map((w) => ({
            hwnd: w.hwnd,
            pid: w.pid,
            processName: w.processName,
            title: w.title,
            startTime: w.startTime,
            width: w.width,
            height: w.height,
            dpi: w.dpi,
            minimized: w.minimized,
          })),
        };
      }
      case 'liveBind': {
        const rawTarget = recordOf(arg.target);
        const hwnd = String(rawTarget.hwnd ?? '').trim();
        const pid = Number(rawTarget.pid ?? 0);
        const processName = String(rawTarget.processName ?? '').trim();
        const startTime = String(rawTarget.startTime ?? '').trim();
        if (!hwnd || !processName || !Number.isFinite(pid) || pid <= 0 || !startTime) {
          throw new Error('先选一个直播窗口。');
        }
        const info = await this.ensureLiveWorker().validate({ hwnd, pid, processName, startTime });
        this.settings = this.store.writeSettings({
          liveWindow: {
            hwnd: info.hwnd,
            pid: info.pid,
            processName: info.processName,
            title: info.title,
            startTime: info.startTime,
            crop: sanitizeLiveCrop(arg.crop, defaultLiveCropForWindow(info.processName, info.title)),
          },
        });
        this.rememberLiveCrop(this.settings.liveWindow);
        this.resetLiveCaptureState();
        this.liveWindowStatus = 'paused';
        this.scheduleLiveWindowWatcher(300);
        return this.panelStateAndBroadcast();
      }
      case 'liveSaveCrop': {
        const binding = this.settings.liveWindow;
        if (!binding) throw new Error('还没有绑定直播窗口。');
        this.settings = this.store.writeSettings({
          liveWindow: { ...binding, crop: sanitizeLiveCrop(arg.crop, binding.crop) },
        });
        this.rememberLiveCrop(this.settings.liveWindow);
        this.resetLiveCaptureState();
        this.liveWindowStatus = 'paused';
        this.scheduleLiveWindowWatcher(300);
        return this.panelStateAndBroadcast();
      }
      case 'livePreview': {
        const binding = this.settings.liveWindow;
        if (!binding) throw new Error('先绑定直播窗口，再预览。');
        const shot = await this.ensureLiveWorker().capture(binding, binding.crop, { full: true, preview: true, ocr: true });
        if (!shot.data) throw new Error('没有拿到窗口预览。');
        const page = detectLiveEndedPage(shot.ocr?.lines ?? []) ? 'ended' : 'comments';
        return {
          dataUrl: `data:${shot.mime};base64,${shot.data}`,
          width: shot.width,
          height: shot.height,
          window: binding,
          page,
          warning: page === 'ended' ? '当前是直播复盘/结束页，没有实时评论；请切回直播画面后再预览并框选评论区。' : '',
        };
      }
      case 'liveInspect': {
        const binding = this.settings.liveWindow;
        if (!binding) throw new Error('先绑定直播窗口，再检查识别。');
        const shot = await this.ensureLiveWorker().capture(binding, binding.crop, { ocr: true });
        const lines = shot.ocr?.lines ?? [];
        const comments = parseLiveComments(lines);
        return {
          comments: comments.slice(-24).map(formatLiveCommentLine),
          rawLines: lines.map((line) => normalizeLiveText(line.text)).slice(0, 60),
          width: shot.width,
          height: shot.height,
        };
      }
      case 'liveClear': {
        this.settings = this.store.writeSettings({ liveWindow: null });
        this.resetLiveCaptureState();
        this.liveRows = [];
        this.liveWindowStatus = 'idle';
        return this.panelStateAndBroadcast();
      }
      case 'liveMemory': {
        return { memory: this.liveMemory.snapshot(60) };
      }
      case 'liveMemoryUpdate': {
        const id = String(arg.id ?? '');
        this.liveMemory.update(id, {
          ...(typeof arg.text === 'string' ? { text: arg.text } : {}),
          ...(typeof arg.note === 'string' ? { note: arg.note } : {}),
        });
        return { memory: this.liveMemory.snapshot(60) };
      }
      case 'liveMemoryRemove': {
        this.liveMemory.remove(String(arg.id ?? ''));
        return { memory: this.liveMemory.snapshot(60) };
      }
      case 'liveMemoryClear': {
        if (arg.confirm !== true) throw new Error('清空弹幕记忆需要再次确认。');
        const removed = this.liveMemory.clear().removed;
        return { removed, memory: this.liveMemory.snapshot(60) };
      }
      case 'liveDeliver': {
        const row = this.liveRows.find((entry) => entry.id === String(arg.id ?? ''));
        if (!row) throw new Error('这条评论已经过期，请刷新后再选。');
        if (!this.host || !this.settings.liveWindow) throw new Error('先绑定直播窗口。');
        if (!this.settings.liveEnabled) throw new Error('直播评论采集已暂停，先开始采集。');
        if (this.isConversationBusy() || this.preparingKinds.has('danmaku')) throw new Error('Coo 正忙，等这一轮结束再交给它。');
        const now = Date.now();
        this.setCompanionPreparing('danmaku', true);
        try {
          await this.host.pushEvent(
            {
              type: 'concierge.danmaku',
              ts: new Date().toISOString(),
              source: this.id,
              origin: 'internal',
              ephemeral: true,
              senderKey: 'concierge.danmaku-watch',
              text: [
                '【陪看 · 直播间评论（手动挑的这一条）】',
                '这是用户从识别到的直播评论里手动挑出来交给你回的一条（本机 OCR，可能有错字）：',
                `- ${row.sender}：${row.text}（${liveKindLabel(row.kind)}，权重 ${row.weight}）`,
                '就回这一条：用一两句自然接一句、吐槽或回一下；读不通就别念、别编。同一次输出里同时给出 pet_say 和 end_turn。不要说“OCR/检测到弹幕/屏幕上有弹幕”。',
              ].join('\n'),
              meta: {
                lines: [`${row.sender}：${row.text}`],
                source: 'window',
                operatorSelected: true,
              },
            },
            { trigger: 'flush' },
          );
  row.delivered = true;
  this.markCompanionEventPushed('danmaku');
          this.liveReplyTargets.push({ id: row.id, sender: row.sender, text: row.text, at: now });
          this.liveReplyTargets = this.liveReplyTargets.filter((entry) => now - entry.at < 120_000).slice(-12);
        } finally {
          this.setCompanionPreparing('danmaku', false);
        }
        return this.panelStateAndBroadcast();
      }
      case 'embeddingTest': {
        const url =
          typeof arg.embeddingUrl === 'string' && arg.embeddingUrl.trim()
            ? arg.embeddingUrl.trim()
            : this.settings.embeddingUrl;
        const model =
          typeof arg.embeddingModel === 'string' && arg.embeddingModel.trim()
            ? arg.embeddingModel.trim()
            : this.settings.embeddingModel;
        const key =
          typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim()
            ? arg.embeddingKey.trim()
            : this.embeddingKey();
        if (!url || !model) throw new Error('先填 embedding 接口地址和模型名。');
        const [vector] = await embedTexts({ url, model, key }, ['concierge embedding probe']);
        return { ok: true, dim: vector?.length ?? 0 };
      }
      default:
        throw new Error(`未知操作：${method}`);
    }
  }
}
