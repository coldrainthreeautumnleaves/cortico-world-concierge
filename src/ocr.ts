/** 本地屏幕文字识别：用 Windows 自带 OCR（中文 zh-Hans-CN），图片只在本机处理。 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const OCR_SCRIPT = fileURLToPath(new URL('./ocr.ps1', import.meta.url));
const OCR_WORKER_SCRIPT = fileURLToPath(new URL('./ocr-worker.ps1', import.meta.url));

interface WorkerReply extends RawOcrResult {
  id?: unknown;
}

/**
 * 常驻 OCR 进程：Windows OCR 引擎只加载一次，之后每张图约 0.2–0.3 秒；
 * 每次新起 PowerShell 要 1.1–1.4 秒。进程起不来或挂掉时 ocrImageBytes 会退回一次性脚本。
 */
class OcrWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (value: WorkerReply) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  private buffer = '';
  private chain: Promise<unknown> = Promise.resolve();

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && this.child.exitCode === null) return this.child;
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_WORKER_SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.onData(chunk));
    child.stderr.on('data', () => {});
    child.on('error', (error) => this.failAll(error));
    child.on('exit', () => {
      if (this.child === child) this.child = null;
      this.failAll(new Error('OCR 常驻进程已退出'));
    });
    return child;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim().replace(/^\uFEFF/, '');
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf('\n');
      if (!line) continue;
      let reply: WorkerReply;
      try {
        reply = JSON.parse(line) as WorkerReply;
      } catch {
        continue;
      }
      const id = Number(reply.id);
      const pending = this.pending.get(id);
      if (!pending) continue;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve(reply);
    }
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private request(path: string): Promise<WorkerReply> {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.ensure();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const id = this.nextId++;
    return new Promise<WorkerReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('OCR 超时。'));
        this.kill();
      }, 25_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ id, path })}\n`, 'utf8');
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** 串行排队：同一时间只让常驻进程处理一张图。 */
  run(path: string): Promise<WorkerReply> {
    const task = this.chain.then(() => this.request(path));
    this.chain = task.catch(() => undefined);
    return task;
  }

  private kill(): void {
    const child = this.child;
    this.child = null;
    try {
      child?.kill();
    } catch {
      // Already gone.
    }
    this.failAll(new Error('OCR 常驻进程已停止'));
  }

  reset(): void {
    this.kill();
  }
}

const ocrWorker = new OcrWorker();

/** 每次新起一个 PowerShell 做 OCR（慢，作常驻进程不可用时的兜底）。 */
async function ocrOnce(path: string): Promise<RawOcrResult> {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, path],
    { timeout: 25_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
  );
  const rawLine = String(stdout ?? '').replace(/^\uFEFF/, '').trim().split(/\r?\n/).filter(Boolean).pop();
  if (!rawLine) throw new Error('OCR 没有返回结果。');
  try {
    return JSON.parse(rawLine) as RawOcrResult;
  } catch {
    throw new Error('OCR 返回的不是 JSON。');
  }
}

export interface OcrLine {
  text: string;
  /** 千分比坐标（相对整张图片宽高，0–1000），方便判断在屏幕左/右/上/下。 */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloatingSeen {
  x: number;
  y: number;
  at: number;
}

/** 两段 OCR 文字的字组相似度（Dice），用于跨帧认出同一行飘屏（OCR 偶尔差一两个字）。 */
function bigramDice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = (value: string) => {
    const set = new Set<string>();
    for (let i = 0; i + 1 < value.length; i += 1) set.add(value.slice(i, i + 2));
    return set;
  };
  const left = grams(a);
  const right = grams(b);
  let common = 0;
  for (const gram of left) if (right.has(gram)) common += 1;
  return (2 * common) / (left.size + right.size);
}

/**
 * 视频飘屏弹幕的「运动判定」：连续两帧 OCR 文字（允许差一两个字）位置明显移动才算弹幕；
 * 不动的字幕 / PPT / 界面文字会被丢掉。首次出现（上一帧没有）的只记下来、不确认。
 */
export function filterMovingScreenDanmaku<
  T extends { text: string; x: number; y: number },
>(
  previous: Map<string, FloatingSeen>,
  lines: T[],
  now: number,
  options: { step?: number; ttlMs?: number } = {},
): { moved: T[]; current: Map<string, FloatingSeen> } {
  const step = options.step ?? 15;
  const ttlMs = options.ttlMs ?? 8_000;
  const keyOf = (text: string) => text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase();
  const moved: T[] = [];
  const current = new Map<string, FloatingSeen>();
  for (const line of lines) {
    const key = keyOf(line.text);
    if (key.length < 2) continue;
    let best: FloatingSeen | null = null;
    let bestScore = 0;
    for (const [prevKey, prev] of previous) {
      if (now - prev.at > ttlMs) continue;
      const score =
        prevKey === key
          ? 1
          : key.length >= 5 && prevKey.length >= 5
            ? bigramDice(prevKey, key)
            : 0;
      if (score > bestScore) {
        bestScore = score;
        best = prev;
      }
    }
    if (best && bestScore >= 0.55) {
      if (Math.abs(line.x - best.x) >= step || Math.abs(line.y - best.y) >= step) moved.push(line);
    }
    current.set(key, { x: line.x, y: line.y, at: now });
  }
  return { moved, current };
}

export interface OcrResult {
  text: string;
  lines: OcrLine[];
}

const DANMAKU_UI_WORDS =
  /^(搜索|搜索你感兴趣的内容|通知|消息|投稿|关注|朋友|我的|直播|小游戏|精选|推荐|壁纸|充值|充钻石|标准模式|任务管理|对话轨迹统计|编辑|发送|表情|礼物|分享|收藏|评论|点赞|设置|系统|文件|查看|复制|保存|取消|确定|返回|首页|智能|倍速|连播|清屏|连播清屏|高清|超清|流畅|标清|原画|自动连播|自动|全屏|退出全屏|静音|暂停|播放|输入弹幕|发个弹幕|发个弹幕呗|发送弹幕|弹幕设置|更多|展开|收起|听抖音|抖音|剪映|今日头条|回到主界面|弹幕礼仪|清空弹幕|关闭弹幕|开启弹幕|大航海)$/;

/** 抖音画面上的作者水印通常是「@名字」后面只跟点赞数字/引号/时间（如 `@星晚曦 1 "`、`_@星晚 · 1 周`）。 */
const AUTHOR_WATERMARK_LINE =
  /^[^\u3400-\u9fffA-Za-z0-9]*@\s*([\u3400-\u9fffA-Za-z0-9_]{2,12})[\s\d"'“”‘’·.．]*\s*(?:周前|周|天前|天|小时前|小时|分钟前|分钟)?$/;

/** 从同一帧 OCR 里找作者水印的名字；含这个名字的其它行（如「—戴上耳机 @星晚曦—」）也不是弹幕。 */
export function danmakuAuthorNames(lines: OcrLine[]): string[] {
  const names = new Set<string>();
  for (const line of lines) {
    const match = line.text.trim().match(AUTHOR_WATERMARK_LINE);
    if (match?.[1]) names.add(match[1]);
  }
  return [...names];
}

/** 从整屏 OCR 行里挑出像直播右侧聊天/视频飘屏弹幕的候选（不保证准确，Coo 还要自己筛）。 */
export function likelyDanmakuLine(line: OcrLine, options: { live?: boolean } = {}): boolean {
  const text = line.text.trim();
  const length = Array.from(text).length;
  if (length < 3 || length > 50) return false;
  if (!/[\u3400-\u9fffA-Za-z0-9]/.test(text)) return false;
  if (DANMAKU_UI_WORDS.test(text)) return false;
  if (AUTHOR_WATERMARK_LINE.test(text)) return false;
  // B站 logo「bilibili」被 OCR 读成的纯 l/i 串（如 LiIiLiIi、liiiliii）。
  if (length >= 4 && /^[li]+$/i.test(text)) return false;
  // 视频标题/简介：「第 20 集：…」或带话题标签的行不是弹幕。
  if (/^第\s*\d+\s*[集期话]/.test(text) || /[#＃][\u3400-\u9fffA-Za-z]{2,}/.test(text)) return false;
  // 直播间公告/风险提示/礼物系统行（不是观众弹幕）。
  if (/切勿|谨防|财产损失|纯属虚构|与现实无关|欢迎回到|欢迎来到|进入直播间|粉丝团|灯牌|送出了|仅显示最近|礼包码/.test(text)) {
    return false;
  }
  if (/周前|天前|小时前|分钟前|次播放|人在看|正在看|粉丝|关注|点赞|评论|收藏|分享|举报|不感兴趣|倍速|连播|清屏|智能|高清|原画|流畅|超清|标清|弹幕设置|弹幕列表|弹幕礼仪|发个弹幕|发个友善|发个|发消息|商务合作|进入.{0,4}播间|全屏|退出全屏|充电|订阅|投币|万播放|播放|bilibili|lililili/i.test(text)) {
    return false;
  }
  const meaningful = text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '');
  if (meaningful.length < 3) return false;
  const cjkCount = (meaningful.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latinWords = text.match(/[A-Za-z]{2,}/g) ?? [];
  const looksLikeLanguage = cjkCount >= 3 || latinWords.length >= 2 || (latinWords.length >= 1 && latinWords[0]!.length >= 5);
  if (!looksLikeLanguage) return false;
  // 直播右侧聊天/弹幕区：靠右的一段；视频飘屏弹幕：上/中部的短句（下方字幕不算）。
  const rightChat = line.x >= 600 && line.y >= 80 && line.width <= 520;
  // 直播间的观众弹幕在右侧聊天栏；上/中部多是游戏公告、礼物动画、活动浮层，直播时只取右侧。
  if (options.live) return rightChat;
  const floating = line.y >= 40 && line.y <= 650 && line.x >= 70 && line.x <= 900 && length <= 32;
  return rightChat || floating;
}

interface RawOcrLine {
  text?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
}

interface RawOcrResult {
  ok?: unknown;
  error?: unknown;
  imageWidth?: unknown;
  imageHeight?: unknown;
  lines?: unknown;
}

/** Windows OCR 会在每个中文字之间插空格；还原成正常中文，英文单词间空格保留。 */
export function cleanOcrText(text: string): string {
  let value = String(text ?? '').replace(/\s+/g, ' ').trim();
  for (let pass = 0; pass < 3; pass += 1) {
    const next = value.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1');
    if (next === value) break;
    value = next;
  }
  return value
    .replace(/([\u3400-\u9fff])\s+(?=[，。！？、：；（）【】《》“”‘’])/g, '$1')
    .replace(/([，。！？、：；（）【】《》“”‘’])\s+(?=[\u3400-\u9fff])/g, '$1')
    .trim();
}

/** 识别一张图片里的文字；返回按从上到下、从左到右排序的行（含千分比位置）。 */
export async function ocrImageBytes(bytes: Buffer, extension = 'jpg'): Promise<OcrResult> {
  if (process.platform !== 'win32') throw new Error('本地 OCR 目前只支持 Windows。');
  const temp = join(tmpdir(), `concierge-ocr-${randomBytes(6).toString('hex')}.${extension}`);
  await writeFile(temp, bytes);
  try {
    let parsed: RawOcrResult;
    try {
      parsed = await ocrWorker.run(temp);
    } catch {
      // 常驻进程起不来 / 挂了：退回每次新起 PowerShell（慢但能用）。
      parsed = await ocrOnce(temp);
    }
    if (parsed.ok !== true) throw new Error(String(parsed.error ?? 'OCR 识别失败。'));
    const width = Number(parsed.imageWidth) || 0;
    const height = Number(parsed.imageHeight) || 0;
    const rawLines = Array.isArray(parsed.lines) ? (parsed.lines as RawOcrLine[]) : [];
    const lines: OcrLine[] = [];
    for (const row of rawLines) {
      const text = typeof row.text === 'string' ? cleanOcrText(row.text) : '';
      if (!text) continue;
      const x = width > 0 ? Math.round((Number(row.x) / width) * 1000) : 0;
      const y = height > 0 ? Math.round((Number(row.y) / height) * 1000) : 0;
      const w = width > 0 ? Math.round((Number(row.width) / width) * 1000) : 0;
      const h = height > 0 ? Math.round((Number(row.height) / height) * 1000) : 0;
      lines.push({
        text,
        x: Number.isFinite(x) ? Math.max(0, Math.min(1000, x)) : 0,
        y: Number.isFinite(y) ? Math.max(0, Math.min(1000, y)) : 0,
        width: Number.isFinite(w) ? Math.max(0, Math.min(1000, w)) : 0,
        height: Number.isFinite(h) ? Math.max(0, Math.min(1000, h)) : 0,
      });
    }
    lines.sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));
    return { text: lines.map((line) => line.text).join('\n'), lines };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

/** 把 OCR 结果排成给 Coo 看的文字（文本 + 简单位置，方便区分右侧弹幕区和飘屏弹幕）。 */
export function formatOcrForPrompt(result: OcrResult, maxLines = 90): string {
  if (result.lines.length === 0) return '屏幕 OCR：没有识别到文字。';
  const rows = result.lines.slice(0, maxLines).map((line) => {
    const hZone = line.x >= 667 ? '偏右' : line.x <= 333 ? '偏左' : '居中';
    const vZone = line.y <= 220 ? '上部' : line.y >= 780 ? '下部' : '中部';
    return `${line.text}（${hZone}${vZone}）`;
  });
  const more = result.lines.length > maxLines ? `\n（还有 ${result.lines.length - maxLines} 行未列出）` : '';
  return `屏幕 OCR 文字（本机识别，可能有错；括号是位置，**偏右**通常是直播聊天/弹幕，**上/中部飘过的短句**可能是视频弹幕，字幕和按钮自己分辨）：\n${rows.join('\n')}${more}`;
}
