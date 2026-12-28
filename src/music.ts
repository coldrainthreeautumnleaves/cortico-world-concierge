/** 音乐解析与陪听：网易云 / QQ 音乐搜索、歌词、分享链接解析，以及 Windows 当前播放。 */
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const NOW_PLAYING_SCRIPT = fileURLToPath(new URL('./now-playing.ps1', import.meta.url));
const NOW_PLAYING_WATCH_SCRIPT = fileURLToPath(new URL('./now-playing-watch.ps1', import.meta.url));
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';

export type MusicPlatform = 'netease' | 'qq';

export interface SongInfo {
  platform: MusicPlatform;
  id: string;
  title: string;
  artists: string[];
  album: string;
  durationMs: number;
}

export interface LyricData {
  raw: string;
  plain: string;
  translation: string;
}

export interface NowPlaying {
  title: string;
  artist: string;
  album: string;
  status: string;
  positionSeconds: number;
  durationSeconds: number;
  appId: string;
}

interface JsonRecord {
  [key: string]: unknown;
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function neteaseHeaders(): Record<string, string> {
  return { 'User-Agent': USER_AGENT, Referer: 'https://music.163.com/' };
}

function qqHeaders(): Record<string, string> {
  return { 'User-Agent': USER_AGENT, Referer: 'https://y.qq.com/' };
}

async function fetchJson(url: string, headers: Record<string, string>, fetchImpl: typeof fetch): Promise<JsonRecord> {
  const response = await fetchImpl(url, {
    headers,
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`音乐接口返回 HTTP ${response.status}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('音乐接口返回的不是 JSON');
  }
  const record = asRecord(parsed);
  if (!record) throw new Error('音乐接口返回格式异常');
  return record;
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** 搜索结果排序：歌名/歌手匹配优先，翻唱、伴奏、DJ 版等没有点名时不排在前面。 */
function scoreSong(song: SongInfo, query: string): number {
  const q = query.toLowerCase().trim();
  const nq = normalize(q);
  const title = normalize(song.title);
  const artist = normalize(song.artists.join(''));
  let score = 0;
  for (const raw of q.split(/\s+/).filter(Boolean)) {
    const term = normalize(raw);
    if (!term) continue;
    if (title.includes(term)) score += 3;
    if (artist.includes(term)) score += 3;
    if (title === term) score += 4;
    if (artist === term) score += 2;
  }
  if (nq && `${title}${artist}`.includes(nq)) score += 3;
  if (nq && (title.includes(nq) || artist.includes(nq))) score += 2;
  const junk = /(伴奏|翻唱|cover|dj|remix|live|现场|钢琴版|纯音乐|原唱|片段|铃声|加速版|慢速版|女生版|男声版)/i;
  if (junk.test(song.title) && !junk.test(query)) score -= 3;
  return score;
}

async function searchNetease(
  query: string,
  limit: number,
  fetchImpl: typeof fetch,
): Promise<SongInfo[]> {
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(query)}&type=1&offset=0&limit=${limit}`;
  const data = await fetchJson(url, neteaseHeaders(), fetchImpl);
  const result = asRecord(data.result);
  return asArray(result?.songs).flatMap((entry) => {
    const song = asRecord(entry);
    if (!song) return [];
    const id = song.id;
    if (typeof id !== 'number' && typeof id !== 'string') return [];
    const album = asRecord(song.al);
    return [{
      platform: 'netease' as const,
      id: String(id),
      title: textOf(song.name) || '未命名歌曲',
      artists: asArray(song.ar)
        .map((artist) => textOf(asRecord(artist)?.name))
        .filter(Boolean),
      album: textOf(album?.name),
      durationMs: typeof song.dt === 'number' ? song.dt : 0,
    }];
  });
}

async function searchQQ(query: string, limit: number, fetchImpl: typeof fetch): Promise<SongInfo[]> {
  const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(query)}&format=json&p=1&n=${limit}&cr=1&new_json=1`;
  const data = await fetchJson(url, qqHeaders(), fetchImpl);
  const body = asRecord(data.data);
  const songBlock = asRecord(body?.song);
  return asArray(songBlock?.list).flatMap((entry) => {
    const song = asRecord(entry);
    if (!song) return [];
    const mid = textOf(song.mid) || textOf(song.songmid);
    if (!mid) return [];
    const album = asRecord(song.album);
    const interval = typeof song.interval === 'number' ? song.interval : 0;
    return [{
      platform: 'qq' as const,
      id: mid,
      title: textOf(song.name) || textOf(song.title) || '未命名歌曲',
      artists: asArray(song.singer)
        .map((artist) => textOf(asRecord(artist)?.name))
        .filter(Boolean),
      album: textOf(album?.name) || textOf(album?.title),
      durationMs: interval * 1000,
    }];
  });
}

export async function searchMusic(
  rawQuery: string,
  limit = 6,
  platform?: MusicPlatform,
  fetchImpl: typeof fetch = fetch,
): Promise<SongInfo[]> {
  const query = String(rawQuery ?? '').trim();
  if (!query) throw new Error('要搜什么歌？给我歌名、歌手或一句歌词。');
  const take = Math.min(10, Math.max(1, Math.round(limit) || 6));
  const platforms: MusicPlatform[] = platform ? [platform] : ['netease', 'qq'];
  const settled = await Promise.allSettled(
    platforms.map((which) =>
      which === 'netease' ? searchNetease(query, take, fetchImpl) : searchQQ(query, take, fetchImpl),
    ),
  );
  const songs: SongInfo[] = [];
  let firstError = '';
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') songs.push(...outcome.value);
    else if (!firstError) firstError = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
  }
  if (songs.length === 0) {
    throw new Error(firstError ? `搜索失败：${firstError}` : '没有搜到这首歌。');
  }
  return songs
    .map((song) => ({ song, score: scoreSong(song, query) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.song)
    .slice(0, take);
}

export async function getSongDetail(
  platform: MusicPlatform,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SongInfo> {
  const key = String(id ?? '').trim();
  if (!key) throw new Error('歌曲 ID 不能为空。');
  if (platform === 'netease') {
    const numeric = key.replace(/\D/g, '');
    if (!numeric) throw new Error('网易云歌曲 ID 不正确。');
    const data = await fetchJson(
      `https://music.163.com/api/song/detail/?id=${numeric}&ids=%5B${numeric}%5D`,
      neteaseHeaders(),
      fetchImpl,
    );
    const song = asRecord(asArray(data.songs)[0]);
    if (!song) throw new Error('没有找到这首歌的详情。');
    const album = asRecord(song.album);
    return {
      platform: 'netease',
      id: String(song.id ?? numeric),
      title: textOf(song.name) || '未命名歌曲',
      artists: asArray(song.artists)
        .map((artist) => textOf(asRecord(artist)?.name))
        .filter(Boolean),
      album: textOf(album?.name),
      durationMs: typeof song.duration === 'number' ? song.duration : 0,
    };
  }
  const data = await fetchJson(
    `https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg?songmid=${encodeURIComponent(key)}&format=json&platform=yqq`,
    qqHeaders(),
    fetchImpl,
  );
  const song = asRecord(asArray(data.data)[0]);
  if (!song) throw new Error('没有找到这首歌的详情。');
  const album = asRecord(song.album);
  const interval = typeof song.interval === 'number' ? song.interval : 0;
  return {
    platform: 'qq',
    id: textOf(song.mid) || key,
    title: textOf(song.name) || textOf(song.title) || '未命名歌曲',
    artists: asArray(song.singer)
      .map((artist) => textOf(asRecord(artist)?.name))
      .filter(Boolean),
    album: textOf(album?.name) || textOf(album?.title),
    durationMs: interval * 1000,
  };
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

export function lrcToPlain(raw: string): string {
  return String(raw ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter(Boolean)
    .join('\n');
}

export interface TimedLyric {
  time: number;
  text: string;
}

/** 解析 LRC 时间标签，供陪听时定位“唱到哪一句”。 */
export function parseTimedLyrics(raw: string): TimedLyric[] {
  const lines: TimedLyric[] = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const prefix = line.match(/^((?:\[[^\]]+\])+)(.*)$/);
    if (!prefix) continue;
    const body = prefix[2]?.trim() ?? '';
    if (!body) continue;
    for (const match of prefix[1]!.matchAll(/\[(\d{1,3}):(\d{1,2}(?:\.\d+)?)\]/g)) {
      const seconds = Number.parseInt(match[1]!, 10) * 60 + Number.parseFloat(match[2]!);
      if (Number.isFinite(seconds)) lines.push({ time: seconds, text: body });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

export function currentLyricAt(
  raw: string,
  positionSeconds: number,
): { current: string; next: string } | null {
  const lines = parseTimedLyrics(raw);
  if (lines.length === 0) return null;
  let index = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.time <= positionSeconds + 0.2) index = i;
    else break;
  }
  if (index < 0) index = 0;
  return {
    current: lines[index]?.text ?? '',
    next: lines[index + 1]?.text ?? '',
  };
}

export async function fetchLyrics(
  song: SongInfo,
  fetchImpl: typeof fetch = fetch,
): Promise<LyricData | null> {
  if (song.platform === 'netease') {
    const data = await fetchJson(
      `https://music.163.com/api/song/lyric?id=${encodeURIComponent(song.id)}&lv=1&kv=1&tv=-1`,
      neteaseHeaders(),
      fetchImpl,
    );
    const lrc = asRecord(data.lrc);
    const tlyric = asRecord(data.tlyric);
    const raw = textOf(lrc?.lyric);
    if (!raw.trim()) return null;
    return {
      raw,
      plain: lrcToPlain(raw),
      translation: textOf(tlyric?.lyric) ? lrcToPlain(textOf(tlyric?.lyric)) : '',
    };
  }
  const data = await fetchJson(
    `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(song.id)}&format=json&nobase64=1`,
    { ...qqHeaders(), Referer: 'https://y.qq.com/portal/player.html' },
    fetchImpl,
  );
  const raw = decodeEntities(textOf(data.lyric));
  if (!raw.trim()) return null;
  const translation = decodeEntities(textOf(data.trans));
  return {
    raw,
    plain: lrcToPlain(raw),
    translation: translation ? lrcToPlain(translation) : '',
  };
}

/** 按关键词搜歌后取最合适的一条歌词；前几条没有歌词时会往后试。 */
export async function findLyrics(
  query: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ song: SongInfo; lyric: LyricData } | null> {
  const songs = await searchMusic(query, 5, undefined, fetchImpl);
  for (const song of songs.slice(0, 3)) {
    try {
      const lyric = await fetchLyrics(song, fetchImpl);
      if (lyric) return { song, lyric };
    } catch {
      // Try the next result.
    }
  }
  return null;
}

const NETEASE_HOSTS = new Set(['music.163.com', 'y.music.163.com', 'm.music.163.com', '163cn.tv']);

function isQQHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'y.qq.com' || host === 'i.y.qq.com' || host === 'c.y.qq.com' || host === 'c6.y.qq.com' || host.endsWith('.y.qq.com');
}

function extractId(text: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

/** 解析用户贴的网易云 / QQ 音乐分享链接（含短链）；只抓取这两个平台自己的域名。 */
export async function parseMusicLink(
  input: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SongInfo> {
  const raw = String(input ?? '').trim();
  const urlMatch = raw.match(/https?:\/\/[^\s<>"']+/i);
  if (!urlMatch) throw new Error('没有找到音乐链接。');
  let url: URL;
  try {
    url = new URL(urlMatch[0].replace(/[),.;，。；]+$/g, ''));
  } catch {
    throw new Error('这个音乐链接看起来不完整。');
  }
  const host = url.hostname.toLowerCase();
  if (NETEASE_HOSTS.has(host)) {
    let id = extractId(url.href, [/[?&]id=(\d+)/, /\/song\/(\d+)/]);
    if (!id) {
      const response = await fetchImpl(url.href, {
        headers: neteaseHeaders(),
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.text();
      id = extractId(
        `${response.url}\n${body}`,
        [/[?&]id=(\d+)/, /\/song\/(\d+)/, /song\?id=(\d+)/, /"id"\s*:\s*(\d{4,})/],
      );
    }
    if (!id) throw new Error('没有从这个网易云链接里找到歌曲 ID。');
    return getSongDetail('netease', id, fetchImpl);
  }
  if (isQQHost(host)) {
    let id = extractId(url.href, [
      /\/songDetail\/([A-Za-z0-9]+)/,
      /[?&](?:songmid|mid)=([A-Za-z0-9]+)/,
    ]);
    if (!id) {
      const response = await fetchImpl(url.href, {
        headers: qqHeaders(),
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.text();
      id = extractId(
        `${response.url}\n${body}`,
        [
          /\/songDetail\/([A-Za-z0-9]+)/,
          /[?&](?:songmid|mid)=([A-Za-z0-9]+)/,
          /"mid"\s*:\s*"([A-Za-z0-9]+)"/,
          /"songmid"\s*:\s*"([A-Za-z0-9]+)"/,
        ],
      );
    }
    if (!id) throw new Error('没有从这个 QQ 音乐链接里找到歌曲 ID。');
    return getSongDetail('qq', id, fetchImpl);
  }
  throw new Error('目前只支持网易云音乐和 QQ 音乐的歌曲线链接。');
}

function parseNowPlayingRaw(raw: string): NowPlaying | null {
  const clean = raw.replace(/^\uFEFF/, '').trim();
  if (!clean) return null;
  const line = clean.split(/\r?\n/).filter(Boolean).pop() ?? '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (!record || record.playing === null) return null;
  const title = textOf(record.title).trim();
  if (!title) return null;
  return {
    title,
    artist: textOf(record.artist).trim(),
    album: textOf(record.album).trim(),
    status: textOf(record.status) || 'Unknown',
    positionSeconds: typeof record.positionSeconds === 'number' ? record.positionSeconds : 0,
    durationSeconds: typeof record.durationSeconds === 'number' ? record.durationSeconds : 0,
    appId: textOf(record.appId),
  };
}

interface NowPlayingWatch {
  child: ReturnType<typeof spawn>;
  latest: NowPlaying | null;
  latestAt: number;
  ready: boolean;
  buffer: string;
  waiters: Array<(ready: boolean) => void>;
}

let nowPlayingWatch: NowPlayingWatch | null = null;
/** 陪听陪看是否要求探测常驻：进程意外退出后按这个标记自动重启，而不是每次轮询新起 PowerShell。 */
let nowPlayingWanted = false;
let nowPlayingRestartTimer: ReturnType<typeof setTimeout> | null = null;
const NOW_PLAYING_RESTART_MS = 1_500;

function scheduleNowPlayingRestart(): void {
  if (!nowPlayingWanted || nowPlayingRestartTimer) return;
  const timer = setTimeout(() => {
    nowPlayingRestartTimer = null;
    if (nowPlayingWanted) startNowPlayingWatch();
  }, NOW_PLAYING_RESTART_MS);
  timer.unref?.();
  nowPlayingRestartTimer = timer;
}

/**
 * 常驻探测：每约 0.4 秒读一次系统媒体会话并通过 stdout 输出 JSON 行。
 * 一次 PowerShell 启动约 1 秒，之前每轮陪看轮询都要重新启动，既慢又费 CPU；常驻后读取几乎是瞬时的。
 */
export function startNowPlayingWatch(): void {
  nowPlayingWanted = true;
  if (process.platform !== 'win32' || nowPlayingWatch) return;
  if (nowPlayingRestartTimer) {
    clearTimeout(nowPlayingRestartTimer);
    nowPlayingRestartTimer = null;
  }
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NOW_PLAYING_WATCH_SCRIPT, String(process.pid)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch {
    scheduleNowPlayingRestart();
    return;
  }
  const state: NowPlayingWatch = { child, latest: null, latestAt: 0, ready: false, buffer: '', waiters: [] };
  nowPlayingWatch = state;
  const stdout = child.stdout;
  if (stdout) {
    stdout.setEncoding('utf8');
    stdout.on('data', (chunk: string) => {
      state.buffer += chunk;
      let index: number;
      while ((index = state.buffer.indexOf('\n')) >= 0) {
        const line = state.buffer.slice(0, index).trim();
        state.buffer = state.buffer.slice(index + 1);
        if (!line) continue;
        state.latest = parseNowPlayingRaw(line);
        state.latestAt = Date.now();
        state.ready = true;
        for (const waiter of state.waiters.splice(0)) waiter(true);
      }
    });
  }
  child.stderr?.resume();
  const fail = () => {
    if (nowPlayingWatch !== state) return;
    nowPlayingWatch = null;
    for (const waiter of state.waiters.splice(0)) waiter(false);
    // 常驻进程意外退出时自动拉起来；否则 readNowPlaying 会退化成每次轮询都新起一个 PowerShell。
    scheduleNowPlayingRestart();
  };
  child.on('exit', fail);
  child.on('error', fail);
  child.unref?.();
}

/** 停掉常驻探测进程（扩展停止或关掉陪听陪看时调用）。 */
export function stopNowPlayingWatch(): void {
  nowPlayingWanted = false;
  if (nowPlayingRestartTimer) {
    clearTimeout(nowPlayingRestartTimer);
    nowPlayingRestartTimer = null;
  }
  const state = nowPlayingWatch;
  nowPlayingWatch = null;
  if (!state) return;
  for (const waiter of state.waiters.splice(0)) waiter(false);
  try {
    state.child.kill();
  } catch {
    // The process may already be gone.
  }
}

/** 读取 Windows 媒体会话（Windows 10+ 的“正在播放”），拿歌名、歌手、进度。 */
export async function readNowPlaying(): Promise<NowPlaying | null> {
  if (process.platform !== 'win32') return null;
  const watch = nowPlayingWatch;
  if (watch) {
    if (watch.ready && Date.now() - watch.latestAt < 5000) return watch.latest;
    const fresh = await new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      timer = setTimeout(() => {
        const index = watch.waiters.indexOf(finish);
        if (index >= 0) watch.waiters.splice(index, 1);
        finish(false);
      }, 2500);
      watch.waiters.push(finish);
    });
    if (fresh && watch.ready) return watch.latest;
  }
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', NOW_PLAYING_SCRIPT],
    { timeout: 15_000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' },
  );
  return parseNowPlayingRaw(String(stdout ?? ''));
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function formatSong(song: SongInfo): string {
  const artists = song.artists.length > 0 ? song.artists.join(' / ') : '未知歌手';
  const parts = [`${song.title} — ${artists}`];
  if (song.album) parts.push(`《${song.album}》`);
  if (song.durationMs > 0) parts.push(formatClock(song.durationMs / 1000));
  const source = song.platform === 'netease' ? '网易云音乐' : 'QQ 音乐';
  const idLabel = song.platform === 'netease' ? `id=${song.id}` : `mid=${song.id}`;
  return `${parts.join(' · ')} [${source} ${idLabel}]`;
}
