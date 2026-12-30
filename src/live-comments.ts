/**
 * 直播评论区解析：把窗口 OCR 出来的行整理成评论、分类、两帧确认新评论、相似去重。
 * 做法参照扩展市场「直播互动助手」（cortico-world-live-comments，MIT，yangcy123456）的
 * lib/comments.js 并改成 Concierge 自己用的形状；只用 OCR 文本，不依赖直播平台接口。
 */
import { cleanOcrText } from './ocr.ts';

export interface LiveOcrLine {
  text: string;
  /** 相对裁剪后评论区图片的千分比坐标。 */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export type LiveCommentKind = 'chat' | 'gift' | 'follow' | 'enter';

export interface LiveComment {
  /** 观众昵称；OCR 没认出昵称时为「观众」。 */
  sender: string;
  /** 评论正文（OCR 可能有错字）。 */
  text: string;
  raw: string;
  kind: LiveCommentKind;
  id?: string;
  at?: number;
}

export function normalizeLiveText(text: string): string {
  return cleanOcrText(String(text ?? '')).normalize('NFKC');
}

const GIFT = /送出|投喂|打赏|礼物|小心心|辣条|灯牌|上舰|大航海|开通|续费|电池|瓜子|火箭|嘉年华|办卡|月卡/;
const ENTER = /进入直播间|进入了?直播间|来了|回到直播间/;
const FOLLOW = /关注了?|互粉|粉丝团|点亮|赞了/;

/** 一行互动区文字属于哪一类：普通聊天、礼物、关注、进场。 */
export function classifyLiveComment(raw: string): LiveCommentKind {
  const text = String(raw ?? '');
  if (GIFT.test(text)) return 'gift';
  if (FOLLOW.test(text)) return 'follow';
  if (ENTER.test(text)) return 'enter';
  return 'chat';
}

/** 栏目名、空状态、输入框占位等界面文字。 */
const CHROME =
  /^(直播互动|互动消息|全部消息|全部评论|房间观众|观众榜|贡献榜|在线榜|本场直播|展示本场直播|送礼|暂无|说点什么|请输入|回到主界面|发个弹幕|发个弹幕呗|大航海|弹幕礼仪)|上舰消息|醒目留言|等显示在/;
const COUNTER = /^[\s\d¥￥凸·•.,\-+xX×()（）%]*$/;
const COUNTER_MARK = /[¥￥凸×%]/;
const INPUT = /^(请输入|说点什么)/;
const CLOCK = /^[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?$/;
/** 纯数字 / 数字加单位（如「1 · 8 万」「31 · 3 万」「2375」）：抖音视频右侧的点赞、评论、收藏等界面数字，不是直播评论。 */
const COUNT_ONLY = /^[\s\d.,·•\-+xX×()（）%¥￥凸]+(?:[万亿wWkK](?:人|次|条|个)?)?$/;
/** 带标签的计数行（如「在线人数 1.8万」）。 */
const COUNT_LABEL = /^(在线人数|在线|观看人数|观看|点赞|评论数|评论|收藏|分享|粉丝|人气|获赞|关注)[:：]?\s*[\d.,·•\s]+(?:[万亿wWkK](?:人|次|条|个)?)?$/;
/** 抖音界面上的按钮/栏目字，不是评论。 */
const UI_LABELS = /^(点赞|收藏|分享|评论|转发|推荐|关注|首页|朋友|消息|我|拍摄|搜索|更多|直播|热门|同城|精选|粉丝|获赞|喜欢)$/;
export const looksLikeCountOrUi = (raw: string): boolean => {
  const text = raw.trim();
  if (!text) return false;
  if (COUNT_ONLY.test(text) || COUNT_LABEL.test(text) || UI_LABELS.test(text)) return true;
  const match = /^.{1,40}?[:：]\s*(.+)$/.exec(text);
  if (match && (COUNT_ONLY.test(match[1]!.trim()) || COUNT_LABEL.test(match[1]!.trim()))) return true;
  return false;
};
const chatPrefix = (text: string): boolean => !CLOCK.test(text) && /^.{1,40}[:：]\s*.+$/.test(text);

interface PreparedLine extends LiveOcrLine {
  raw: string;
}

function prepareLines(lines: LiveOcrLine[]): PreparedLine[] {
  const normalized = lines
    .map((line) => ({ ...line, raw: normalizeLiveText(line.text) }))
    .map((line) => ({ ...line, raw: line.raw.replace(/\s*\d+\s*条新消息\s*$/u, '').trim() }))
    .filter((line) => line.raw && line.raw.length <= 500);
  const out: PreparedLine[] = [];
  let inNotice = false;
  let lastNotice: PreparedLine | null = null;
  for (let index = 0; index < normalized.length; index += 1) {
    const line = normalized[index]!;
    const raw = line.raw;
    const yGap = (a: LiveOcrLine, b: LiveOcrLine) =>
      Number.isFinite(a.y) && Number.isFinite(b.y) ? (b.y as number) - (a.y as number) : NaN;
    const noticeGap = lastNotice ? yGap(lastNotice, line) : NaN;
    if (
      inNotice &&
      (chatPrefix(raw) ||
        (Number.isFinite(noticeGap) && noticeGap > Math.max(1, (lastNotice?.height ?? 20) * 2.3)))
    ) {
      inNotice = false;
    }
    if (!chatPrefix(raw) && /^欢迎来到直播间.*抖音.*严禁/.test(raw)) inNotice = true;
    if (inNotice) {
      lastNotice = line;
      if (/谨防网络诈骗/.test(raw)) inNotice = false;
      continue;
    }
    const next = normalized[index + 1];
    // 昵称与正文被 OCR/界面拆成相邻两行：合并回一条。
    if (/^.{1,40}[:：]$/.test(raw) && next && !CHROME.test(next.raw) && !chatPrefix(next.raw)) {
      const close =
        !Number.isFinite(line.y) ||
        !Number.isFinite(next.y) ||
        Math.abs(yGap(line, next)) <= Math.max(line.height ?? 20, next.height ?? 20) * 2.3;
      if (close) {
        out.push({ ...line, raw: raw + next.raw });
        index += 1;
        continue;
      }
    }
    if (/^.{1,40}[:：]$/.test(raw)) continue;
    // 输入框行上的字数计数是界面字。
    if (
      /^\d+$/.test(raw) &&
      Number.isFinite(line.y) &&
      normalized.some(
        (other) =>
          INPUT.test(other.raw) &&
          Number.isFinite(other.y) &&
          Math.abs((other.y as number) - (line.y as number)) <= Math.max(other.height ?? 20, line.height ?? 20) * 0.5,
      )
    ) {
      continue;
    }
    out.push(line);
  }
  return out;
}

export function parseLiveComments(lines: LiveOcrLine[]): LiveComment[] {
  const prepared = prepareLines(lines);
  const rows: LiveComment[] = [];
  let lastRowY: number | undefined;
  let lastRowHeight: number | undefined;
  for (const line of prepared) {
    const raw = line.raw;
    // 抖音视频页右侧的点赞/评论/收藏数等界面数字，不是直播评论：直接丢掉，别喂给 Coo。
    if (looksLikeCountOrUi(raw)) continue;
    const passes =
      chatPrefix(raw) ||
      (!CHROME.test(raw) &&
        !(COUNTER.test(raw) && COUNTER_MARK.test(raw)) &&
        !/^[-–—·•]+$/.test(raw) &&
        !/^(全部评论|全部消息|评论区|互动消息|发送|请输入.{0,12}|暂无.{0,12}|说点什么.{0,8}|[0-9]{1,2}:[0-9]{2}(:[0-9]{2})?)$/.test(raw));
    if (!passes) continue;
    if (!chatPrefix(raw)) {
      // 没有昵称前缀的行：只有紧贴在上一条聊天后面的才算换行续写，其它当作无昵称评论。
      const prev = rows[rows.length - 1];
      if (
        prev &&
        chatPrefix(prev.raw) &&
        !CHROME.test(raw) &&
        !INPUT.test(raw) &&
        !CLOCK.test(raw) &&
        Number.isFinite(line.y) &&
        Number.isFinite(lastRowY) &&
        (line.y as number) - (lastRowY as number) <= Math.max(line.height ?? 20, lastRowHeight ?? 20) * 2.6
      ) {
        prev.raw += raw;
        prev.text += raw;
        lastRowY = line.y;
        lastRowHeight = line.height;
        continue;
      }
    }
    const match = /^(.{1,40}?)[:：]\s*(.+)$/.exec(raw);
    const sender = (match ? match[1]! : '观众').trim().replace(/^[^\u3400-\u9fffA-Za-z0-9]+/u, '') || '观众';
    rows.push({
      sender,
      text: (match ? match[2]! : raw).trim(),
      raw,
      kind: classifyLiveComment(raw),
    });
    lastRowY = line.y;
    lastRowHeight = line.height;
  }
  return rows;
}

/** 用评论正文做去重键：OCR 给昵称加的噪声前缀（如 `0j0`、`0 ,`）每次都可能不同，不能影响判重。 */
const dedupeKey = (row: { text?: string; raw: string }): string =>
  normalizeLiveText(row.text ?? row.raw)
    .toLowerCase()
    .replace(/[\s，。！？,.!?：:]/g, '');

/** OCR 没有平台消息 ID；用相邻两字组的 Dice 相似度保守去重，避免同一行抖动被当成多条新评论。 */
function similarKey(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 8 || b.length < 8 || Math.abs(a.length - b.length) > 2) return false;
  const left = new Set<string>();
  const right = new Set<string>();
  for (let i = 0; i < a.length - 1; i += 1) left.add(a.slice(i, i + 2));
  for (let i = 0; i < b.length - 1; i += 1) right.add(b.slice(i, i + 2));
  let common = 0;
  for (const item of left) if (right.has(item)) common += 1;
  return (2 * common) / (left.size + right.size) >= 0.88;
}

/**
 * 评论区跟踪：首帧只当历史基线；新评论必须连续两帧都出现（上一帧已见、这一帧才确认），
 * 这样 OCR 偶尔多读出的噪点行不会被当成新评论投给 Coo。
 */
export class LiveCommentTracker {
  private readonly ttlMs: number;
  private warm = false;
  private seen: Array<{ key: string; at: number }> = [];
  private previous: string[] = [];
  private seq = 0;
  private session = Date.now().toString(36);

  constructor(options: { ttlMs?: number } = {}) {
    this.ttlMs = options.ttlMs ?? 90_000;
  }

  reset(): void {
    this.warm = false;
    this.seen = [];
    this.previous = [];
    this.seq = 0;
    this.session = Date.now().toString(36);
  }

  ingest(
    lines: LiveOcrLine[],
    now = Date.now(),
  ): { baseline: boolean; visible: LiveComment[]; fresh: LiveComment[] } {
    const rows = parseLiveComments(lines);
    const keys = rows.map((row) => dedupeKey(row));
    this.seen = this.seen.filter((row) => now - row.at < this.ttlMs);
    if (!this.warm) {
      this.warm = true;
      this.seen.push(...keys.map((key) => ({ key, at: now })));
      this.previous = keys;
      return { baseline: true, visible: rows, fresh: [] };
    }
    const fresh: LiveComment[] = [];
    for (let index = 0; index < rows.length; index += 1) {
      const key = keys[index]!;
      const old = this.seen.find((entry) => similarKey(entry.key, key));
      if (old) {
        old.at = now;
        continue;
      }
      // 新行要连续两帧出现才算：这一帧新见到的先记为 previous，下一帧还在才确认。
      if (!this.previous.some((prev) => similarKey(prev, key))) continue;
      this.seen.push({ key, at: now });
      fresh.push({
        ...rows[index]!,
        id: `lc-${this.session}-${++this.seq}`,
        at: now,
      });
    }
    if (this.seen.length > 5000) this.seen = this.seen.slice(-5000);
    this.previous = keys;
    return { baseline: false, visible: rows, fresh };
  }
}

/** 给模型看的评论行：带分类标记；进场类不投喂。 */
export function formatLiveCommentLine(comment: LiveComment): string {
  const label = comment.kind === 'gift' ? '礼物' : comment.kind === 'follow' ? '关注' : comment.kind === 'enter' ? '进场' : '聊天';
  return `- ${comment.sender}：${comment.text}（${label}）`;
}

/** 只投喂聊天/礼物/关注；进场和纯界面行不投喂。 */
export function feedableLiveComments(comments: LiveComment[]): LiveComment[] {
  return comments.filter((comment) => comment.kind !== 'enter');
}

export type LiveWeights = Record<LiveCommentKind, number>;

/** 默认回复权重：礼物最优先、关注其次、聊天 1、进场只看不投喂（0）。 */
export const LIVE_WEIGHT_DEFAULTS: LiveWeights = { chat: 1, gift: 3, follow: 1.5, enter: 0 };

/** 权重统一收拢到 0–10、保留一位小数；缺省/非法值回退默认。 */
export function normalizeLiveWeights(input: unknown): LiveWeights {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const one = (kind: LiveCommentKind) => {
    const value = raw[kind];
    if (typeof value !== 'number' || !Number.isFinite(value)) return LIVE_WEIGHT_DEFAULTS[kind];
    return Math.round(Math.max(0, Math.min(10, value)) * 10) / 10;
  };
  return { chat: one('chat'), gift: one('gift'), follow: one('follow'), enter: one('enter') };
}

export function weightOfLiveComment(weights: LiveWeights, kind: LiveCommentKind): number {
  const value = weights[kind];
  return Number.isFinite(value) ? Math.max(0, Math.min(10, value)) : LIVE_WEIGHT_DEFAULTS[kind];
}

/** 投喂顺序：权重大的先答，权重 0 的直接排除（只显示/只记记忆，不交给 Coo）。 */
export function byLiveWeight<T extends { kind: LiveCommentKind; at?: number }>(weights: LiveWeights, rows: T[]): T[] {
  return rows
    .map((row) => ({ row, weight: weightOfLiveComment(weights, row.kind) }))
    .filter((entry) => entry.weight > 0)
    .sort((a, b) => b.weight - a.weight || (a.row.at ?? 0) - (b.row.at ?? 0))
    .map((entry) => entry.row);
}

export function liveKindLabel(kind: LiveCommentKind): string {
  return kind === 'gift' ? '礼物' : kind === 'follow' ? '关注' : kind === 'enter' ? '进场' : '聊天';
}

/**
 * 直播复盘/结束页：有「直播已结束」且带「直播复盘 / 数据汇总 / 直播回放分析 / 本场榜」等复盘栏目名。
 * OCR 偶尔会认错个别字（如「直播复盘」只读出「播复盘」、「数据汇总」只读出「汇总」），
 * 所以在同一帧的不同行里同时出现「结束」类和「复盘/汇总/本场榜/回放分析」类，或同时出现「复盘」和「汇总/本场榜/回放分析」，也算复盘页。
 */
export function detectLiveEndedPage(lines: Array<{ text: string }>): boolean {
  const labels = lines.map((line) => normalizeLiveText(line.text).replace(/\s/g, ''));
  const ended = labels.some((label) => /直播已结束|直播结束|已结束/.test(label));
  const recap = labels.some((label) => /直播复盘|数据汇总|直播回放分析|复盘|汇总|本场榜|回放分析/.test(label));
  if (ended && recap) return true;
  const hasReview = labels.some((label) => /复盘/.test(label));
  const hasSummary = labels.some((label) => /汇总|本场榜|回放分析/.test(label));
  return hasReview && hasSummary;
}

/**
 * 傻瓜式自动挑直播窗口：优先开播软件（直播伴侣 / 直播姬 / 直播助手），其次抖音，再 B站，最后是标题在放直播的浏览器；
 * 其他窗口（包括 Coopanion、聊天软件、桌面）一律不算。只从没最小化的窗口里挑。
 */
export function pickLiveWindowCandidate<
  T extends { processName: string; title?: string; minimized?: boolean },
>(windows: T[]): T | null {
  const score = (win: T): number => {
    const proc = win.processName.toLowerCase();
    const title = win.title ?? '';
    const text = `${proc} ${title}`.toLowerCase();
    // 聊天/编辑器/宿主窗口不是直播窗口：标题里带「抖音」只是会话标题或文档标题。
    if (/coopanion|deepseek harness|cortico|桌面宠物/.test(proc)) return 99;
    if (/直播伴侣|直播姬|直播助手|livehime/.test(text)) return 0;
    // B 站桌面端的「直播间」窗口（标题带 直播/直播间；主窗口只有 哔哩哔哩…bilibili，不算）。
    if (/bilibili|哔哩哔哩/.test(text) && /直播间|直播姬|直播伴侣|桌面端直播/.test(title)) return 1;
    // 抖音观看端窗口：只认抖音客户端进程，不按窗口标题猜。
    if (/douyin|抖音/.test(proc)) return 1;
    // 浏览器里的直播页。
    if (/chrome|msedge|firefox|brave|opera/.test(proc) && /直播/.test(title) && /bilibili|哔哩哔哩|抖音|douyin/.test(title)) {
      return 2;
    }
    return 99;
  };
  const candidates = windows.filter((win) => !win.minimized && score(win) < 99);
  candidates.sort((a, b) => score(a) - score(b) || (a.title ?? '').localeCompare(b.title ?? ''));
  return candidates[0] ?? null;
}

/**
 * 不同直播窗口的默认评论区（相对窗口客户区）：
 * B 站桌面端直播间聊天栏在右侧约 0.746–0.96、0.21–0.87；抖音 / 直播伴侣等仍是右侧互动栏。
 */
export function defaultLiveCropForWindow(
  processName: string,
  title: string,
): { x: number; y: number; width: number; height: number } {
  const text = `${processName} ${title}`.toLowerCase();
  if (/bilibili|哔哩哔哩/.test(text) && /直播间|直播姬|直播伴侣|桌面端直播/.test(title) && !/直播姬|livehime/.test(text)) {
    return { x: 0.7, y: 0.19, width: 0.3, height: 0.72 };
  }
  return { x: 0.78, y: 0.3, width: 0.17, height: 0.63 };
}
