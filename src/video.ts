/** 视频与弹幕：B 站视频搜索、视频信息、BV/av/短链解析、弹幕读取。 */

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
const BILI_HEADERS: Record<string, string> = {
  'User-Agent': USER_AGENT,
  Referer: 'https://www.bilibili.com/',
};
let biliCookie = '';

export interface VideoInfo {
  platform: 'bilibili';
  bvid: string;
  aid: number;
  title: string;
  owner: string;
  durationSeconds: number;
  description: string;
  cover: string;
  views: number;
  danmakuCount: number;
  cid: number;
  page: number;
  partTitle: string;
}

export interface DanmakuItem {
  time: number;
  text: string;
}

export interface DanmakuResult {
  total: number;
  items: DanmakuItem[];
  around: number | null;
  window: number;
}

export interface BiliLiveRoom {
  roomId: number;
  shortId: number;
  uid: number;
  title: string;
  area: string;
  liveStatus: number;
  online: number;
}

export interface LiveDanmakuItem {
  user: string;
  text: string;
  time: string;
}

export interface LiveDanmakuResult {
  room: BiliLiveRoom;
  items: LiveDanmakuItem[];
  total: number;
}

export interface SubtitleTrack {
  lang: string;
  label: string;
  url: string;
}

export interface SubtitleResult {
  tracks: SubtitleTrack[];
  lang: string;
  lines: string[];
  needLogin: boolean;
}

type FetchLike = typeof fetch;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberOf(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function cleanHtml(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

function coverUrl(value: string): string {
  if (value.startsWith('//')) return `https:${value}`;
  return value;
}

function parseDuration(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parts = String(value ?? '')
    .split(':')
    .map((part) => Number(part));
  if (parts.length === 0 || parts.some((part) => !Number.isFinite(part))) return 0;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

async function fetchBiliJson(url: string, fetchImpl: FetchLike): Promise<Record<string, unknown>> {
  const response = await biliFetch(url, fetchImpl);
  const raw = await response.text();
  if (!response.ok) throw new Error(`B 站接口返回 HTTP ${response.status}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('B 站接口返回的不是 JSON');
  }
  const record = asRecord(parsed);
  if (!record) throw new Error('B 站接口返回格式异常');
  if (typeof record.code === 'number' && record.code !== 0) {
    throw new Error(`B 站接口：${textOf(record.message) || `错误 ${record.code}`}`);
  }
  return record;
}

async function refreshBiliCookie(fetchImpl: FetchLike): Promise<void> {
  try {
    const response = await fetchImpl('https://www.bilibili.com/', {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    });
    await response.text().catch(() => '');
    const headerBag = response.headers as Headers & { getSetCookie?: () => string[] };
    const rawCookies =
      typeof headerBag.getSetCookie === 'function'
        ? headerBag.getSetCookie()
        : [response.headers.get('set-cookie') ?? ''];
    const cookie = rawCookies
      .flatMap((entry) => entry.split(/,(?=\s*[A-Za-z0-9_\-]+=)/))
      .map((entry) => entry.split(';')[0]?.trim())
      .filter(Boolean)
      .join('; ');
    if (cookie) biliCookie = cookie;
  } catch {
    // A failed cookie refresh leaves the original request's result in place.
  }
}

/** B 站 412 风控时，先访问一次主页拿 buvid3 等 cookie，再重试。 */
async function biliFetch(
  url: string,
  fetchImpl: FetchLike,
  init: RequestInit = {},
): Promise<Response> {
  const build = (): RequestInit => ({
    ...init,
    headers: {
      ...BILI_HEADERS,
      ...(biliCookie ? { Cookie: biliCookie } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(20_000),
  });
  let response = await fetchImpl(url, build());
  if (response.status === 412) {
    await response.text().catch(() => '');
    await refreshBiliCookie(fetchImpl);
    response = await fetchImpl(url, build());
  }
  return response;
}

export async function searchVideos(
  rawQuery: string,
  limit = 6,
  fetchImpl: FetchLike = fetch,
): Promise<VideoInfo[]> {
  const query = String(rawQuery ?? '').trim();
  if (!query) throw new Error('要搜什么视频？给我关键词。');
  const take = Math.min(10, Math.max(1, Math.round(limit) || 6));
  const record = await fetchBiliJson(
    `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query)}&page=1`,
    fetchImpl,
  );
  const data = asRecord(record.data);
  const rows = asArray(data?.result).flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    const bvid = textOf(item.bvid);
    if (!bvid) return [];
    return [{
      platform: 'bilibili' as const,
      bvid,
      aid: numberOf(item.aid),
      title: cleanHtml(textOf(item.title)) || '未命名视频',
      owner: textOf(item.author).trim(),
      durationSeconds: parseDuration(item.duration),
      description: cleanHtml(textOf(item.description)),
      cover: coverUrl(textOf(item.pic)),
      views: numberOf(item.play),
      danmakuCount: numberOf(item.video_review),
      cid: 0,
      page: 1,
      partTitle: '',
    }];
  });
  if (rows.length === 0) throw new Error('没有搜到相关视频。');
  return rows.slice(0, take);
}

export async function getVideoInfo(
  ref: { bvid?: string; aid?: number | string; page?: number },
  fetchImpl: FetchLike = fetch,
): Promise<VideoInfo> {
  const bvid = textOf(ref.bvid).trim();
  const aid = typeof ref.aid === 'number' ? ref.aid : Number.parseInt(String(ref.aid ?? ''), 10);
  if (!bvid && !Number.isFinite(aid)) throw new Error('缺少视频 BV 号或 av 号。');
  const query = bvid ? `bvid=${encodeURIComponent(bvid)}` : `aid=${aid}`;
  const record = await fetchBiliJson(`https://api.bilibili.com/x/web-interface/view?${query}`, fetchImpl);
  const data = asRecord(record.data);
  if (!data) throw new Error('没有找到这个视频。');
  const pages = asArray(data.pages).map(asRecord).filter(Boolean);
  const page = Math.min(Math.max(1, Math.round(ref.page ?? 1)), Math.max(1, pages.length));
  const selectedPage = pages[page - 1];
  const owner = asRecord(data.owner);
  const stat = asRecord(data.stat);
  return {
    platform: 'bilibili',
    bvid: textOf(data.bvid) || bvid,
    aid: numberOf(data.aid),
    title: cleanHtml(textOf(data.title)) || '未命名视频',
    owner: textOf(owner?.name).trim(),
    durationSeconds: numberOf(data.duration),
    description: cleanHtml(textOf(data.desc)),
    cover: coverUrl(textOf(data.pic)),
    views: numberOf(stat?.view),
    danmakuCount: numberOf(stat?.danmaku),
    cid: numberOf(selectedPage?.cid) || numberOf(data.cid),
    page,
    partTitle: textOf(selectedPage?.part).trim(),
  };
}

export async function getDanmaku(
  cid: number,
  opts: { around?: number; window?: number; limit?: number; fetchImpl?: FetchLike } = {},
): Promise<DanmakuResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (!Number.isFinite(cid) || cid <= 0) throw new Error('这个视频还没有可用的弹幕 ID（cid）。');
  const fetchLimit = Math.min(200, Math.max(1, Math.round(opts.limit ?? 30)));
  const around =
    typeof opts.around === 'number' && Number.isFinite(opts.around) && opts.around >= 0
      ? opts.around
      : null;
  const window = Math.min(120, Math.max(1, opts.window ?? 8));
  const response = await biliFetch(`https://api.bilibili.com/x/v1/dm/list.so?oid=${cid}`, fetchImpl);
  const xml = await response.text();
  if (!response.ok) throw new Error(`B 站弹幕接口返回 HTTP ${response.status}`);
  const all: DanmakuItem[] = [];
  const pattern = /<d\s+p="([^"]*)"\s*>([\s\S]*?)<\/d>/g;
  for (const match of xml.matchAll(pattern)) {
    const time = Number.parseFloat((match[1] ?? '').split(',')[0] ?? '');
    const text = cleanHtml(match[2] ?? '');
    if (!text || !Number.isFinite(time)) continue;
    all.push({ time, text });
  }
  all.sort((a, b) => a.time - b.time);
  const total = all.length;
  let items: DanmakuItem[];
  if (around !== null) {
    items = all
      .filter((item) => Math.abs(item.time - around) <= window)
      .sort((a, b) => Math.abs(a.time - around) - Math.abs(b.time - around) || a.time - b.time)
      .slice(0, fetchLimit);
  } else if (total <= fetchLimit) {
    items = all;
  } else {
    items = [];
    for (let i = 0; i < fetchLimit; i += 1) {
      const index = Math.floor((i * total) / fetchLimit);
      const item = all[index];
      if (item) items.push(item);
    }
  }
  return { total, items, around, window };
}

/** 从直播间链接、房间号里取 B 站直播间 ID。 */
export function parseLiveRoomId(input: string): number | null {
  const text = String(input ?? '').trim();
  const fromQuery = text.match(/[?&]room_id=(\d+)/)?.[1];
  if (fromQuery) return Number.parseInt(fromQuery, 10);
  const fromUrl = text.match(/live\.bilibili\.com\/(?:h5\/)?(\d+)/)?.[1];
  if (fromUrl) return Number.parseInt(fromUrl, 10);
  if (/^\d{1,12}$/.test(text)) return Number.parseInt(text, 10);
  return null;
}

export async function getLiveRoom(
  roomId: number,
  fetchImpl: FetchLike = fetch,
): Promise<BiliLiveRoom> {
  const id = Math.round(Number(roomId));
  if (!Number.isFinite(id) || id <= 0) throw new Error('直播间房间号不正确。');
  const record = await fetchBiliJson(
    `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${id}`,
    fetchImpl,
  );
  const data = asRecord(record.data);
  if (!data) throw new Error('没有找到这个直播间。');
  return {
    roomId: numberOf(data.room_id) || id,
    shortId: numberOf(data.short_id),
    uid: numberOf(data.uid),
    title: textOf(data.title) || '未命名直播间',
    area: textOf(data.area_name) || textOf(data.parent_area_name),
    liveStatus: numberOf(data.live_status),
    online: numberOf(data.online),
  };
}

export async function getLiveDanmaku(
  roomId: number,
  limit = 30,
  fetchImpl: FetchLike = fetch,
): Promise<LiveDanmakuResult> {
  const room = await getLiveRoom(roomId, fetchImpl);
  const record = await fetchBiliJson(
    `https://api.live.bilibili.com/xlive/web-room/v1/dM/gethistory?roomid=${room.roomId}&room_type=0`,
    fetchImpl,
  );
  const data = asRecord(record.data);
  const rows = [...asArray(data?.room), ...asArray(data?.admin)];
  const items = rows.flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    const text = textOf(item.text) || textOf(item.content);
    if (!text.trim()) return [];
    return [{
      user: textOf(item.nickname) || textOf(item.uname) || textOf(item.user),
      text: text.trim(),
      time: textOf(item.timeline) || textOf(item.time) || '',
    }];
  });
  const take = Math.min(100, Math.max(1, Math.round(limit) || 30));
  return { room, items: items.slice(-take), total: items.length };
}

/** B 站视频字幕：优先中文轨；字幕接口可能需要登录（AI 字幕）。 */
export async function getVideoSubtitles(
  video: VideoInfo,
  fetchImpl: FetchLike = fetch,
): Promise<SubtitleResult> {
  if (!video.bvid || !video.cid) throw new Error('这个视频缺少字幕所需的 bvid / cid。');
  const record = await fetchBiliJson(
    `https://api.bilibili.com/x/player/v2?bvid=${encodeURIComponent(video.bvid)}&cid=${video.cid}`,
    fetchImpl,
  );
  const data = asRecord(record.data);
  const subtitle = asRecord(data?.subtitle);
  const rawTracks = asArray(subtitle?.subtitles).flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    let url = textOf(item.subtitle_url);
    if (!url) return [];
    if (url.startsWith('//')) url = `https:${url}`;
    return [{
      lang: textOf(item.lan) || textOf(item.lan_doc) || 'unknown',
      label: textOf(item.lan_doc) || textOf(item.lan) || '字幕',
      url,
    }];
  });
  const needLogin = Boolean(data?.need_login_subtitle);
  if (rawTracks.length === 0) {
    return { tracks: [], lang: '', lines: [], needLogin };
  }
  const chosen =
    rawTracks.find((track) => /^zh/i.test(track.lang)) ??
    rawTracks.find((track) => /中文|汉语|Chinese/i.test(track.label)) ??
    rawTracks[0]!;
  const response = await biliFetch(chosen.url, fetchImpl);
  if (!response.ok) throw new Error(`字幕接口返回 HTTP ${response.status}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await response.text());
  } catch {
    throw new Error('字幕内容不是 JSON。');
  }
  const body = asRecord(parsed);
  const lines = asArray(body?.body).flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    const content = textOf(item.content).trim();
    if (!content) return [];
    const from = numberOf(item.from);
    return [`[${formatDuration(from)}] ${content}`];
  });
  return { tracks: rawTracks, lang: chosen.label, lines, needLogin };
}

function extractVideoRef(text: string): { bvid?: string; aid?: number; page: number } | null {
  const bvid = text.match(/BV[0-9A-Za-z]{10}/)?.[0];
  if (bvid) {
    const page = Number.parseInt(text.match(/[?&]p=(\d+)/)?.[1] ?? '1', 10) || 1;
    return { bvid, page };
  }
  const aid = text.match(/\bav(\d+)\b/i)?.[1];
  if (aid) {
    const page = Number.parseInt(text.match(/[?&]p=(\d+)/)?.[1] ?? '1', 10) || 1;
    return { aid: Number.parseInt(aid, 10), page };
  }
  return null;
}

/** 解析 B 站视频链接或短链；只对 bilibili.com / b23.tv 的地址发起请求。 */
export async function parseBilibiliLink(
  input: string,
  fetchImpl: FetchLike = fetch,
): Promise<VideoInfo> {
  const raw = String(input ?? '').trim();
  const direct = extractVideoRef(raw);
  if (direct) return getVideoInfo(direct, fetchImpl);
  const urlMatch = raw.match(/https?:\/\/[^\s<>"']+/i);
  if (!urlMatch) throw new Error('没有找到 B 站视频链接或 BV 号。');
  let url: URL;
  try {
    url = new URL(urlMatch[0].replace(/[),.;，。；]+$/g, ''));
  } catch {
    throw new Error('这个视频链接看起来不完整。');
  }
  const host = url.hostname.toLowerCase();
  const allowed =
    host === 'b23.tv' ||
    host === 'bili2233.cn' ||
    host === 'www.bilibili.com' ||
    host === 'm.bilibili.com' ||
    host.endsWith('.bilibili.com');
  if (!allowed) throw new Error('目前只支持 B 站视频链接。');
  if (host === 'b23.tv' || host === 'bili2233.cn') {
    const response = await biliFetch(url.href, fetchImpl, { redirect: 'follow' });
    const body = await response.text();
    const found = extractVideoRef(body) ?? extractVideoRef(response.url);
    if (!found) throw new Error('没有从这个 B 站短链里找到视频。');
    return getVideoInfo(found, fetchImpl);
  }
  const page = Number.parseInt(url.searchParams.get('p') ?? '1', 10) || 1;
  const ref = extractVideoRef(url.href);
  if (!ref) throw new Error('没有从这个 B 站链接里找到视频 BV 号。');
  return getVideoInfo({ ...ref, page }, fetchImpl);
}

export function formatVideo(video: VideoInfo): string {
  const parts = [
    `${video.title}${video.partTitle ? ` · ${video.partTitle}` : ''} — ${video.owner || '未知 UP 主'}`,
    formatDuration(video.durationSeconds),
  ];
  if (video.bvid) parts.push(video.bvid);
  if (video.danmakuCount > 0) parts.push(`弹幕 ${video.danmakuCount}`);
  return parts.filter(Boolean).join(' · ');
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`;
}
