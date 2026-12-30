/**
 * 主动陪伴（自主发言 / 主动互动 / 作息 / 情绪 / 屏幕记忆 / 共同经历）的纯逻辑：
 * 不碰 IO、不碰宿主 API，方便单独测试。世界层负责读宿主事件、定时、推送和持久化。
 */

export const EMOTION_AXES = [
  'joy',
  'trust',
  'unease',
  'surprise',
  'sadness',
  'disgust',
  'anger',
  'anticipation',
  'jealousy',
  'grievance',
  'shyness',
  'pride',
] as const;

export type EmotionAxis = (typeof EMOTION_AXES)[number];

export const EMOTION_LABELS: Record<EmotionAxis, string> = {
  joy: '开心',
  trust: '信任',
  unease: '不安',
  surprise: '惊讶',
  sadness: '难过',
  disgust: '嫌弃',
  anger: '生气',
  anticipation: '期待',
  jealousy: '吃醋',
  grievance: '委屈',
  shyness: '害羞',
  pride: '得意',
};

export interface EmotionState {
  axes: Record<EmotionAxis, number>;
  /** 精力 0–100。 */
  energy: number;
  updatedAt: number;
}

/** 每条轴回落的基线（也是初始值）。 */
const EMOTION_BASELINE: Record<EmotionAxis, number> = {
  joy: 40,
  trust: 40,
  unease: 20,
  surprise: 15,
  sadness: 15,
  disgust: 10,
  anger: 10,
  anticipation: 35,
  jealousy: 10,
  grievance: 15,
  shyness: 20,
  pride: 30,
};

/** 每条轴回落到基线的时间常数（毫秒）：来得快去得也快的短，慢热的长。 */
const EMOTION_TAU: Record<EmotionAxis, number> = {
  joy: 45 * 60_000,
  trust: 12 * 3_600_000,
  unease: 3 * 3_600_000,
  surprise: 15 * 60_000,
  sadness: 6 * 3_600_000,
  disgust: 2 * 3_600_000,
  anger: 40 * 60_000,
  anticipation: 4 * 3_600_000,
  jealousy: 6 * 3_600_000,
  grievance: 2 * 3_600_000,
  shyness: 30 * 60_000,
  pride: 60 * 60_000,
};

const ENERGY_BASELINE = 60;
const ENERGY_TAU = 3 * 3_600_000;

/** 情绪事件：对十二条轴和精力的增减（0–100 夹紧）。 */
export type EmotionEvent =
  | 'chat'
  | 'praise'
  | 'poke'
  | 'pet'
  | 'throw'
  | 'drop'
  | 'companion'
  | 'proactive'
  | 'woke'
  | 'sleep';

interface EmotionDelta {
  axes?: Partial<Record<EmotionAxis, number>>;
  energy?: number;
}

const EMOTION_EVENTS: Record<EmotionEvent, EmotionDelta> = {
  chat: { axes: { joy: 4, trust: 2, anticipation: 3 }, energy: -2 },
  praise: { axes: { joy: 12, pride: 10, shyness: 5 }, energy: 3 },
  poke: { axes: { anger: 8, grievance: 6, surprise: 4, joy: -2 } },
  pet: { axes: { shyness: 10, joy: 6, trust: 3 } },
  throw: { axes: { anger: 14, sadness: 6, grievance: 10 }, energy: -6 },
  drop: { axes: { surprise: 8, unease: 5, anger: 3 } },
  companion: { axes: { joy: 5, anticipation: 3 }, energy: -2 },
  proactive: { axes: { pride: 4, joy: 3 } },
  woke: { axes: { anger: 6, grievance: 5 }, energy: -4 },
  sleep: { axes: { sadness: -3, unease: -4 }, energy: 10 },
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function initialEmotion(now: number): EmotionState {
  return { axes: { ...EMOTION_BASELINE }, energy: ENERGY_BASELINE, updatedAt: now };
}

/** 时间过去后情绪和精力慢慢回落到基线。 */
export function decayEmotion(state: EmotionState, now: number): EmotionState {
  const dt = Math.max(0, now - state.updatedAt);
  if (dt === 0) return state;
  const axes = {} as Record<EmotionAxis, number>;
  for (const axis of EMOTION_AXES) {
    const base = EMOTION_BASELINE[axis];
    const value = Number.isFinite(state.axes?.[axis]) ? state.axes[axis] : base;
    axes[axis] = round1(clamp01(base + (value - base) * Math.exp(-dt / EMOTION_TAU[axis])));
  }
  const energy = round1(
    clamp01(ENERGY_BASELINE + (clamp01(state.energy) - ENERGY_BASELINE) * Math.exp(-dt / ENERGY_TAU)),
  );
  return { axes, energy, updatedAt: now };
}

/** 发生了一件事：先按时间回落到此刻，再叠加这件事的影响。 */
export function applyEmotionEvent(state: EmotionState, event: EmotionEvent, now: number): EmotionState {
  const decayed = decayEmotion(state, now);
  const delta = EMOTION_EVENTS[event];
  const axes = { ...decayed.axes };
  for (const axis of EMOTION_AXES) {
    const change = delta.axes?.[axis];
    if (change) axes[axis] = round1(clamp01(axes[axis] + change));
  }
  const energy = round1(clamp01(decayed.energy + (delta.energy ?? 0)));
  return { axes, energy, updatedAt: now };
}

export interface MoodReading {
  axis: EmotionAxis;
  label: string;
  value: number;
}

/** 当前最明显的几种情绪（比基线高出 5 以上，按高低排）。 */
export function dominantMoods(state: EmotionState, limit = 3): MoodReading[] {
  return EMOTION_AXES.map((axis) => ({ axis, label: EMOTION_LABELS[axis], value: state.axes?.[axis] ?? 0 }))
    .filter((item) => item.value >= EMOTION_BASELINE[item.axis] + 5)
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}

/** 给 Coo 看的心情一句话。 */
export function emotionSummary(state: EmotionState): string {
  const top = dominantMoods(state);
  const energy = Math.round(clamp01(state.energy));
  const mood = top.length > 0 ? top.map((item) => `${item.label} ${Math.round(item.value)}`).join('、') : '挺平静的';
  return `你现在的心情（自己的情绪，不是对用户的好感度）：${mood}；精力 ${energy}/100。`;
}

/** 解析 "HH:MM" → 当天第几分钟；不合法返回 null。 */
export function parseClockMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** 把 "HH:MM" 规范成两位数字；不合法就用 fallback。 */
export function normalizeClock(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const minutes = parseClockMinutes(value);
  if (minutes === null) return fallback;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** 现在（本地时间）是否落在 [start, end) 这个时段里；跨午夜也行；start 与 end 相同表示没有这个时段。 */
export function inClockWindow(now: number, start: string, end: string): boolean {
  const from = parseClockMinutes(start);
  const to = parseClockMinutes(end);
  if (from === null || to === null || from === to) return false;
  const date = new Date(now);
  const current = date.getHours() * 60 + date.getMinutes();
  if (from < to) return current >= from && current < to;
  return current >= from || current < to;
}

export function clockLabel(now: number): string {
  const date = new Date(now);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** 主动搭话的退避倍数：连续没开口就一次比一次等得久（1 → 2 → 3 → 4 → 5 倍，封顶）。 */
export function proactiveBackoffFactor(backoffRound: number): number {
  const round = Number.isFinite(backoffRound) ? Math.max(0, Math.min(4, Math.floor(backoffRound))) : 0;
  return round + 1;
}

/** 到点了没有：安静够久（含退避倍数）、不在忙/勿扰/睡觉。 */
export function proactiveDue(args: {
  now: number;
  lastActivityAt: number;
  intervalMs: number;
  backoffRound: number;
  quiet: boolean;
  sleeping: boolean;
  busy: boolean;
}): boolean {
  if (args.busy || args.quiet || args.sleeping) return false;
  if (!Number.isFinite(args.intervalMs) || args.intervalMs <= 0) return false;
  const factor = proactiveBackoffFactor(args.backoffRound);
  return args.now - args.lastActivityAt >= args.intervalMs * factor;
}

const DREAM_FALLBACKS = [
  '一片很安静的海，你在水面上慢慢飘着。',
  '屏幕上的字都变成了小鱼，一条条游走了。',
  '你在一条没走过的街上散步，路边全是没见过的花。',
  '有人给你留了一张纸条，可醒来怎么也想不起上面写了什么。',
];

/** 做梦的内容：从最近一起做过的事 / 看过的画面里捡一个，配一句梦话。 */
export function dreamLine(now: number, recent: string[], random: number = Math.random()): string {
  const pool = recent.map((item) => item.trim()).filter(Boolean);
  if (pool.length > 0) {
    const picked = pool[Math.min(pool.length - 1, Math.floor(random * pool.length))];
    return `梦里你还在和用户一起${picked.replace(/^一起/, '')}，醒来还有点舍不得。`;
  }
  const index = Math.min(DREAM_FALLBACKS.length - 1, Math.floor(random * DREAM_FALLBACKS.length));
  return DREAM_FALLBACKS[Math.max(0, index)];
}

/** 交情等级：按一起互动/开口的次数粗分。 */
const BOND_TIERS = [
  { level: '刚认识', min: 0 },
  { level: '有点熟了', min: 10 },
  { level: '眼熟', min: 30 },
  { level: '朋友', min: 100 },
  { level: '老熟人', min: 300 },
] as const;

export interface BondProgress {
  level: string;
  value: number;
  nextLevel: string | null;
  nextAt: number | null;
  remaining: number;
  percent: number;
}

export function bondProgress(bond: number): BondProgress {
  const value = Number.isFinite(bond) ? Math.max(0, bond) : 0;
  let index = 0;
  for (let i = 0; i < BOND_TIERS.length; i += 1) {
    if (value >= BOND_TIERS[i].min) index = i;
  }
  const tier = BOND_TIERS[index];
  const next = BOND_TIERS[index + 1] ?? null;
  if (!next) {
    return { level: tier.level, value, nextLevel: null, nextAt: null, remaining: 0, percent: 100 };
  }
  const percent = Math.min(100, Math.max(0, ((value - tier.min) / (next.min - tier.min)) * 100));
  return {
    level: tier.level,
    value,
    nextLevel: next.level,
    nextAt: next.min,
    remaining: Math.max(0, next.min - value),
    percent: Math.round(percent),
  };
}

export function bondLevel(bond: number): string {
  return bondProgress(bond).level;
}

/** 把最近一起做的事 / 看过的画面排成一句话（最多 limit 条，按时间从新到旧）。 */
export function formatRecentMoments(
  items: { at: number; text: string }[],
  limit = 4,
): string {
  const list = [...items]
    .filter((item) => item && typeof item.text === 'string' && item.text.trim() !== '')
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
  if (list.length === 0) return '';
  return list
    .map((item) => {
      const date = new Date(item.at);
      const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
      return `${clock} ${item.text.trim()}`;
    })
    .join('；');
}
