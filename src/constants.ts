/** world 用到的常量与阈值（从 world.ts 抽出，功能模块共用）。 */
import { fileURLToPath } from 'node:url';

export const ENV_PROMPT_FILE = fileURLToPath(new URL('./ENV_PROMPT.md', import.meta.url));
export const PANEL_ID = 'notebook';
export const COMPANION_PANEL_ID = 'companion';
export const SYSTEM_PANEL_ID = 'system';
export const MEDIA_PANEL_ID = 'media';
export const VOICE_PANEL_ID = 'voice';
export const GAME_PANEL_ID = 'game';
export const PROACTIVE_PANEL_ID = 'proactive';
/** 主动陪伴（主动搭话 / 作息）的检查节奏（毫秒）。 */
export const PROACTIVE_TICK_MS = 30_000;
export const SEARCH_LIMIT = 5;
export const EMBEDDING_KEY_NAME = 'CONCIERGE_EMBEDDING_KEY';
export const ASR_KEY_NAME = 'CONCIERGE_ASR_KEY';
export const SEMANTIC_MIN = 0.25;
export const EMBEDDING_BATCH = 32;
export const AUTO_MEMORY_MAX_TURNS = 40;
export const AUTO_MEMORY_MAX_CHARS = 24_000;
export const AUTO_MEMORY_IDLE_MINUTES = 30;
/** 记忆写入后的自动索引防抖：连续写入合并成一轮重建。 */
export const AUTO_INDEX_DEBOUNCE_MS = 120;
export const MEDIA_POLL_INTERVAL_MS = 800;
/** 抖音等标题固定的媒体：识曲结果每隔多久重新核对一次，避免换歌后还拿旧歌词套。 */
export const MEDIA_RECOGNIZE_REFRESH_MS = 25_000;
/** 抖音直播/视频飘屏弹幕：在前台时约每 5 秒本地 OCR 一次，收集新出现的弹幕候选。 */
export const DANMAKU_POLL_INTERVAL_MS = 5_000;
export const DANMAKU_SEEN_TTL_MS = 45_000;
export const DANMAKU_PENDING_MAX = 12;
export const DANMAKU_PUSH_MAX = 6;
/** 弹幕要刚出现/还在屏幕上才接：最后一次在屏幕上看到超过 8 秒的旧候选直接丢掉，不事后补回。 */
export const DANMAKU_FRESH_MS = 8_000;
/** 自动陪聊间隔（秒）：听声 / 陪看 / 游戏 / 弹幕（抖音、游戏、音乐）共用；默认 10 秒，0 = 不等待。 */
export const DEFAULT_COMPANION_INTERVAL_SECONDS = 10;
/** 主动搭话（正常互动）的安静间隔（分钟）：默认 15 分钟。 */
export const DEFAULT_PROACTIVE_INTERVAL_MINUTES = 15;
/** 视频飘屏弹幕必须连续两帧间位置明显移动才算（字幕/PPT/界面字不动，会被丢掉）。 */
export const DANMAKU_MOTION_STEP = 15;
export const DANMAKU_MOTION_PREV_TTL_MS = 8_000;
/** 视频飘屏弹幕期间用更短间隔抓屏，才能在两帧内看到弹幕移动。 */
export const DANMAKU_VIDEO_POLL_INTERVAL_MS = 1_200;
/** 绑定直播窗口读到的评论在互动栏里会停留一会儿：确认后最多等 15 秒就投递，保留“刚出现”的感觉。 */
export const LIVE_WINDOW_PENDING_FRESH_MS = 15_000;
/** 听声按自然停顿收句：最长窗口；遇到静音可提前收（避免 2 秒窗口把句子从中间切断）。 */
export const AUDIO_WINDOW_MS = 3_000;
export const AUDIO_MIN_CAPTURE_MS = 800;
export const AUDIO_SILENCE_GAP_MS = 350;
export const AUDIO_SILENCE_CHUNK_ENERGY = 120;
export const AUDIO_BYTES_PER_MS = (48_000 * 2 * 2) / 1000;
/** 冷却期间保留最近 2 秒作为前导，冷却一结束能接上正在说的句子；中间有 0.5 秒停顿就不带旧声音。 */
export const AUDIO_PREROLL_MS = 2_000;
export const AUDIO_PREROLL_SILENCE_MS = 500;
export const GAME_POLL_INTERVAL_MS = 2_000;
/** 前台场景自动识别的轮询间隔：判断游戏 / 视频 / 直播 / 音乐，按场景切换陪聊模式。 */
export const SCENE_POLL_INTERVAL_MS = 2_000;
/** 游戏在前台时更快轮询：约每 0.8 秒采一次低分辨率灰度画面，看画面有没有明显变化。 */
export const GAME_ACTIVE_POLL_INTERVAL_MS = 800;
/** 所有陪聊功能共用：两次画面变化抓拍之间至少隔这么久，画面一直动也不会连续刷屏。 */
export const VISION_MIN_PUSH_GAP_MS = 10_000;
/** 画面变化达到这个程度才算「换了一个视频/场景」：立刻停掉旧自动朗读，并允许打断在途自动轮，不再等自动陪聊间隔。 */
export const SCENE_SWITCH_MEAN = 18;
export const SCENE_SWITCH_RATIO = 0.35;
/** 低分辨率画面采样间隔：约每 0.8 秒看一次画面有没有明显变化。 */
export const VISION_SAMPLE_INTERVAL_MS = 800;
/** 视频/直播/音乐兜底看屏幕：自动最多约每 1 分钟看一次（用户叫它看时用 concierge_look）。 */
export const MEDIA_SCREENSHOT_INTERVAL_MS = 60_000;
/** 游戏画面一直没有明显变化（或灰度采样失败）时，最多约每 1 分钟兜底看一眼。 */
export const GAME_SCREENSHOT_INTERVAL_MS = 60_000;
/** 久别回来问候：键鼠空闲超过 5 分钟算离开；离开超过 10 分钟才在回来时主动问候（短时间离开不打扰）。 */
export const AWAY_AFTER_MS = 5 * 60_000;
export const AWAY_GREET_AFTER_MS = 10 * 60_000;
export const AWAY_POLL_INTERVAL_MS = 15_000;
export const PROACTIVITY_QUIET_MS = 24 * 60 * 60 * 1000;
export const PROACTIVITY_CACHE_MS = 3_000;
/** 前台游戏状态在这段时间内算新鲜：听声时用它判断听到的是不是游戏声音。 */
export const GAME_CONTEXT_FRESH_MS = 10_000;
/** 常见音乐播放器 / 视频平台的媒体会话应用标识（只是辅助线索，因机器和安装方式而异）。 */
export const MUSIC_APP_HINT =
  /muyu|qqmusic|qq\s*music|cloudmusic|netease|music\.163|网易云音乐|spotify|apple\s*music|applemusic|itunes|zunemusic|groove\s*music|kugou|酷狗|kuwo|酷我|sodamusic|汽水音乐|lx\s*music|lxmusic|listen1|foobar|aimp|winamp|musicbee|clementine|strawberry|deadbeef|dopamine|mediamonkey|wmplayer|music\b/i;
export const VIDEO_APP_HINT =
  /bilibili|哔哩哔哩|douyin|抖音|tiktok|iqiyi|爱奇艺|qiyi|youku|优酷|mgtv|芒果|tencentvideo|腾讯视频|qqlive|kuaishou|快手|ixigua|西瓜视频|youtube|netflix|disney\+?|hulu|twitch|dailymotion|video\b/i;
/** 媒体会话标题只是视频站点 / 平台名，不是具体歌曲标题。 */
export const SITE_MEDIA_TITLE =
  /^(抖音|哔哩哔哩|bilibili|youtube|腾讯视频|爱奇艺|优酷|芒果\s*tv|西瓜视频|微信)/i;
/** 标题只是音乐播放器 / 应用自己的名字（没有具体曲目）时，不能当歌名去搜歌词。 */
export const GENERIC_MUSIC_APP_TITLE =
  /^(qq\s*music|qq音乐|网易云音乐|cloudmusic|酷狗音乐?|酷我音乐?|汽水音乐|apple\s*music|spotify|muyu|木鱼音乐?|音乐播放器)(\.exe)?(?:\s*[-—–·|｜].*)?$/i;
/** 没有歌手时，标题像纯音乐 / 器乐 / 原声，也更可能是音乐而不是视频。 */
export const INSTRUMENTAL_TITLE_HINT =
  /纯音乐|instrumental|钢琴曲|钢琴版|轻音乐|伴奏|纯享|原声带|\bost\b|\bbgm\b|交响|协奏|奏鸣|萧邦|肖邦|贝多芬|莫扎特|巴赫|久石让|班得瑞/i;

/** 屏幕截图里出现的桌宠形象是 Coo 自己，不是用户/玩家；陪看、陪玩、听声附截图时都要说明，避免把“我”说成“你”。 */
export const SELF_ON_SCREEN_RULE =
  '画面里如果出现桌面上的桌宠（小鲸鱼、圣诞装、鹿角等造型），那是你自己（Coo），不是用户或玩家；说到它时要用「我」，不要叫成「你」，也别把它当成对方。';
