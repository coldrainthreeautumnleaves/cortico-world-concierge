/** Concierge 设置：类型、默认值、逐项解析/校验（readSettings / writeSettings / 面板保存共用这一份 schema）。 */
import { LIVE_WEIGHT_DEFAULTS, normalizeLiveWeights, type LiveWeights } from './live-comments.ts';
import { normalizeClock } from './proactive.ts';

/** 自动陪聊回复语言：zh=一律中文（默认）；en=一律英文；auto=英文内容用英文、其余中文。 */
export type ReplyLanguage = 'zh' | 'en' | 'auto';

export interface LiveWindowBinding {
  hwnd: string;
  pid: number;
  processName: string;
  title: string;
  startTime: string;
  /** 评论区在窗口客户区里的相对位置（0–1）。 */
  crop: { x: number; y: number; width: number; height: number };
}

export function normalizeLiveWindowBinding(input: unknown): LiveWindowBinding | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const hwnd = String(raw.hwnd ?? '').trim();
  const pid = typeof raw.pid === 'number' && Number.isFinite(raw.pid) ? Math.round(raw.pid) : 0;
  const processName = typeof raw.processName === 'string' ? raw.processName.trim() : '';
  const startTime = typeof raw.startTime === 'string' ? raw.startTime.trim() : '';
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!hwnd || pid <= 0 || !processName || !startTime) return null;
  const cropRaw = (raw.crop && typeof raw.crop === 'object' ? raw.crop : {}) as Record<string, unknown>;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  const x = Math.max(0, Math.min(0.95, num(cropRaw.x, 0.78)));
  const y = Math.max(0, Math.min(0.95, num(cropRaw.y, 0.3)));
  const width = Math.max(0.02, Math.min(1 - x, num(cropRaw.width, 0.17)));
  const height = Math.max(0.02, Math.min(1 - y, num(cropRaw.height, 0.63)));
  return { hwnd, pid, processName, title, startTime, crop: { x, y, width, height } };
}

export interface ConciergeSettings {
  /** 每轮结束后，用最后一句用户消息预取相关记忆/资料，搭下一批投递。 */
  autoRecall: boolean;
  /** 开启后，把用户明确说「记住…」的话自动存进记忆。默认关。 */
  autoMemory: boolean;
  /** 可选：OpenAI 兼容的 embeddings 接口，用来做语义检索。 */
  embeddingEnabled: boolean;
  embeddingUrl: string;
  embeddingModel: string;
  /** 听声（系统环回）语音转写的接口；留空用 embedding 同源的 /audio/transcriptions 或默认硅基流动。 */
  asrUrl: string;
  /** 听声转写模型；留空默认 Qwen/Qwen3-ASR-1.7B（免费可用 FunAudioLLM/SenseVoiceSmall）。 */
  asrModel: string;
  /** 陪看能力开关：看屏幕 / 看图片视频 / 查本地文件 / 操控鼠标键盘。 */
  companionScreen: boolean;
  companionMedia: boolean;
  companionFiles: boolean;
  /** 最高风险的系统级操作：修改/移动/删除文件、卸载应用、清理临时文件。默认关，开启需红色确认。 */
  systemAdmin: boolean;
  /** 允许 Coo 通过 concierge_control 移动/点击鼠标、按键和输入文字。默认关。 */
  companionControl: boolean;
  /** 允许 Coo 在会话里搜歌、解析音乐链接、取歌词、读取正在播放。 */
  mediaEnabled: boolean;
  /** 换歌时主动把当前歌曲和歌词交给 Coo，让它像朋友一样有情绪地陪听。 */
  mediaCompanion: boolean;
  /**
   * 自动识别当前场景：判断前台是游戏 / 视频 / 直播 / 音乐，并自动切换到对应陪聊模式
   * （游戏时暂停陪看 / 直播评论；视频看画面 + 整屏弹幕；直播自动跟随并读直播窗口评论；音乐走歌词 / 识曲）。默认开。
   */
  sceneAuto: boolean;
  /** 把 Coo 的气泡文字用本机中文语音实时读出来。 */
  voiceEnabled: boolean;
  /** 朗读用的音色；Edge 神经语音名，或 local 表示本机 SAPI。 */
  voiceName: string;
  /** 朗读音量 0–100。 */
  voiceVolume: number;
  /** 朗读语速倍率 0.5–2.0（1=原速）。 */
  voiceSpeed: number;
  /** 用 WASAPI 环回真正听系统声音，转成文字后交给 Coo 陪听。默认关。 */
  audioListening: boolean;
  /** 检测到全屏游戏时自动看屏幕陪玩、夸/吐槽/提醒。 */
  gameCompanion: boolean;
  /** 自动陪聊间隔（秒）：听声 / 陪看 / 游戏 / 弹幕（抖音、游戏、音乐）共用；默认 10，0 = 不等待。 */
  companionIntervalSeconds: number;
  /** 智能切换思考：陪聊默认关闭思考（回复更快），用户提出需要分析/写代码/推理的问题时临时打开，回答完恢复关闭。默认开。 */
  smartThinking: boolean;
  /** 久别回来问候：离开电脑超过约 10 分钟，回来动鼠标/键盘时 Coo 主动打个招呼。默认开。 */
  awayGreeting: boolean;
  /** 戳一戳回应：用户戳、摸、扔或拎起桌宠时，Coo 用一两句话抱怨/撒娇/回应（不只做动作不说话）。默认开。 */
  touchReply: boolean;
  /** 主动搭话（自主发言）：安静一阵后叫醒 Coo，看一眼屏幕，由它自己决定开不开口。默认开。 */
  proactiveEnabled: boolean;
  /** 主动搭话（正常互动）的安静间隔（分钟，1–240）：安静够这么久才叫醒一次。默认 15。 */
  proactiveIntervalMinutes: number;
  /** 主动搭话的命中概率（%，0–100）：到点按这个概率叫醒，没命中就不打扰。默认 60。 */
  proactiveProbability: number;
  /** 主动搭话时顺手看一眼屏幕（附当前截图）。默认开。 */
  proactiveScreen: boolean;
  /** 主动搭话的自定义提示词（可用 {time} / {quiet} / {round} 占位符）；留空用内置提示。 */
  proactivePrompt: string;
  /** 勿扰时段起止（HH:MM）：这段时间不主动搭话。 */
  proactiveQuietStart: string;
  proactiveQuietEnd: string;
  /** 作息：按睡觉时段睡觉、做梦、醒来；睡觉时不主动搭话。默认开。 */
  rhythmEnabled: boolean;
  rhythmSleepStart: string;
  rhythmSleepEnd: string;
  /** 情绪：自己的十二条情绪轴和精力，会随时间回落、随互动变化，并在提示词里告诉 Coo。默认开。 */
  emotionEnabled: boolean;
  /** 自动陪聊回复语言：听声 / 陪看 / 游戏 / 自动弹幕共用；默认 zh（中文）。 */
  replyLanguage: ReplyLanguage;
  /**
   * 绑定的直播窗口（抖音/抖音直播伴侣/B站直播姬等）：抓这个窗口的评论区做 OCR，窗口被遮挡也能读。
   * 没绑定时自动弹幕观察仍走前台抖音整屏截图。
   */
  liveWindow: LiveWindowBinding | null;
  /** 绑定窗口的直播评论采集开关（关掉只暂停抓窗口，不影响整屏弹幕）。 */
  liveEnabled: boolean;
  /** 傻瓜式：自动找直播窗口（抖音 / 直播伴侣 / 直播姬）、自动绑定与默认评论区；窗口重开自动重绑。默认开。 */
  liveAuto: boolean;
  /** 是否把抓到的新评论交给 Coo 自己挑着回复（关掉只记记忆，不让 Coo 开口）。 */
  liveReplyEnabled: boolean;
  /** 自己的直播间昵称（逗号分隔）：识别到这些人的发言不投喂、不记记忆（避免接自己的话）。 */
  liveSelfNames: string;
  /** 按评论类型设置的回复权重：0–10，0 表示只看不投喂。 */
  liveWeights: LiveWeights;
}

interface SettingSpec<T> {
  default: T;
  /** 合法值返回归一化结果；非法/缺省返回 undefined（读时回落默认值，写时保持原值）。 */
  parse: (value: unknown) => T | undefined;
}

const bool = (defaultValue: boolean): SettingSpec<boolean> => ({
  default: defaultValue,
  parse: (value) => (typeof value === 'boolean' ? value : undefined),
});

const text = (defaultValue: string, trim = false): SettingSpec<string> => ({
  default: defaultValue,
  parse: (value) => (typeof value === 'string' ? (trim ? value.trim() : value) : undefined),
});

const nonEmptyText = (defaultValue: string): SettingSpec<string> => ({
  default: defaultValue,
  parse: (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined),
});

const numberIn = (defaultValue: number, min: number, max: number, integer = false): SettingSpec<number> => ({
  default: defaultValue,
  parse: (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    const clamped = Math.max(min, Math.min(max, value));
    return integer ? Math.round(clamped) : clamped;
  },
});

const clock = (defaultValue: string): SettingSpec<string> => ({
  default: defaultValue,
  parse: (value) => (typeof value === 'string' ? normalizeClock(value, defaultValue) : undefined),
});

/** 每个设置项一行：默认值 + 解析/校验；新增设置只改这里和上面的接口。 */
const SETTINGS_SCHEMA = {
  autoRecall: bool(true),
  autoMemory: bool(false),
  embeddingEnabled: bool(false),
  embeddingUrl: text('', true),
  embeddingModel: text('', true),
  asrUrl: text('', true),
  asrModel: text('', true),
  companionScreen: bool(true),
  companionMedia: bool(true),
  companionFiles: bool(true),
  systemAdmin: bool(false),
  companionControl: bool(false),
  mediaEnabled: bool(true),
  mediaCompanion: bool(false),
  sceneAuto: bool(true),
  voiceEnabled: bool(true),
  voiceName: nonEmptyText('zh-CN-XiaoxiaoNeural'),
  voiceVolume: numberIn(100, 0, 100, true),
  voiceSpeed: numberIn(1.5, 0.5, 2),
  audioListening: bool(false),
  gameCompanion: bool(false),
  companionIntervalSeconds: numberIn(10, 0, 86400, true),
  proactiveIntervalMinutes: numberIn(15, 1, 240, true),
  smartThinking: bool(true),
  awayGreeting: bool(true),
  touchReply: bool(true),
  proactiveEnabled: bool(true),
  proactiveProbability: numberIn(60, 0, 100, true),
  proactiveScreen: bool(true),
  proactivePrompt: text(''),
  proactiveQuietStart: clock('23:00'),
  proactiveQuietEnd: clock('08:00'),
  rhythmEnabled: bool(true),
  rhythmSleepStart: clock('23:00'),
  rhythmSleepEnd: clock('07:00'),
  emotionEnabled: bool(true),
  replyLanguage: {
    default: 'zh' as ReplyLanguage,
    parse: (value) => (value === 'zh' || value === 'en' || value === 'auto' ? value : undefined),
  },
  liveWindow: {
    default: null as LiveWindowBinding | null,
    parse: (value) => (value ? normalizeLiveWindowBinding(value) : null),
  },
  liveEnabled: bool(true),
  liveAuto: bool(true),
  liveReplyEnabled: bool(true),
  liveSelfNames: text('', true),
  liveWeights: {
    default: { ...LIVE_WEIGHT_DEFAULTS } as LiveWeights,
    parse: (value) => normalizeLiveWeights(value),
  },
} satisfies { [K in keyof ConciergeSettings]: SettingSpec<ConciergeSettings[K]> };

type SettingKey = keyof ConciergeSettings;
const SETTING_KEYS = Object.keys(SETTINGS_SCHEMA) as SettingKey[];

function cloneValue<T>(value: T): T {
  return value && typeof value === 'object' ? structuredClone(value) : value;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function defaultSettings(): ConciergeSettings {
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    out[key] = cloneValue((SETTINGS_SCHEMA[key] as SettingSpec<unknown>).default);
  }
  return out as unknown as ConciergeSettings;
}

export const CONCIERGE_DEFAULT_SETTINGS: ConciergeSettings = defaultSettings();

/** 读文件用：缺项或非法值回落到默认值。 */
export function parseSettings(raw: unknown): ConciergeSettings {
  const record = asRecord(raw);
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const spec = SETTINGS_SCHEMA[key] as SettingSpec<unknown>;
    const parsed = spec.parse(record[key]);
    out[key] = parsed === undefined ? cloneValue(spec.default) : parsed;
  }
  return out as unknown as ConciergeSettings;
}

/** 写补丁用：只动 patch 里给出且合法的项，没给的或类型不对的保持原值。 */
export function applySettingsPatch(current: ConciergeSettings, patch: unknown): ConciergeSettings {
  const record = asRecord(patch);
  const out: Record<string, unknown> = { ...current };
  for (const key of SETTING_KEYS) {
    const value = record[key];
    if (value === undefined) continue;
    const spec = SETTINGS_SCHEMA[key] as SettingSpec<unknown>;
    const parsed = spec.parse(value);
    if (parsed !== undefined) out[key] = parsed;
  }
  return out as unknown as ConciergeSettings;
}
