/** 文档/剪辑检查：只读检查本地文本与音视频素材，真正的修改仍走用户同意的系统工具。 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function resolveFfprobe(): string {
  const configured = process.env.FFPROBE_PATH?.trim();
  if (configured && existsSync(configured)) return configured;
  if (process.platform === 'win32') {
    for (const candidate of ['C:\\ffmpeg\\bin\\ffprobe.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffprobe.exe']) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'ffprobe';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`;
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  bit_rate?: string;
  duration?: string;
  tags?: Record<string, string>;
}

function frameRate(value: string | undefined): string {
  if (!value) return '';
  const [num, den] = value.split('/').map(Number);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return value;
  const fps = num / den;
  return fps > 0 ? `${fps.toFixed(2)} fps` : value;
}

export async function reviewMedia(rawPath: string): Promise<string> {
  const file = resolve(String(rawPath ?? '').trim());
  if (!file) throw new Error('给我一个要检查的本地音视频文件路径。');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('这里不是文件。');
  let stdout = '';
  try {
    const result = await execFileAsync(
      resolveFfprobe(),
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        file,
      ],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
    );
    stdout = result.stdout;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`读取媒体信息失败（需要本机有 ffprobe）：${detail}`);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    throw new Error('ffprobe 返回的内容无法解析。');
  }
  const format = (parsed.format ?? {}) as Record<string, unknown>;
  const streams = (Array.isArray(parsed.streams) ? parsed.streams : []) as ProbeStream[];
  const durationSeconds = Number(format.duration ?? 0);
  const lines = [
    `媒体检查：${file}`,
    `容器：${String(format.format_long_name ?? format.format_name ?? '未知')} · 时长 ${formatTime(durationSeconds)} · 大小 ${formatBytes(Number(format.size ?? info.size))}`,
  ];
  const video = streams.filter((stream) => stream.codec_type === 'video');
  const audio = streams.filter((stream) => stream.codec_type === 'audio');
  const subtitles = streams.filter((stream) => stream.codec_type === 'subtitle');
  if (video.length === 0) lines.push('视频流：没有（纯音频文件）。');
  for (const stream of video) {
    const fps = frameRate(stream.avg_frame_rate) || frameRate(stream.r_frame_rate);
    lines.push(
      `视频流：${stream.codec_name ?? '未知编码'} · ${stream.width ?? '?'}×${stream.height ?? '?'}${fps ? ` · ${fps}` : ''}`,
    );
  }
  if (audio.length === 0) lines.push('音频流：没有（无声视频/文件）。');
  for (const stream of audio) {
    lines.push(
      `音频流：${stream.codec_name ?? '未知编码'} · ${stream.channels ?? '?'} 声道${stream.sample_rate ? ` · ${stream.sample_rate} Hz` : ''}${stream.bit_rate ? ` · ${Math.round(Number(stream.bit_rate) / 1000)} kbps` : ''}`,
    );
  }
  if (subtitles.length > 0) {
    lines.push(
      `字幕轨：${subtitles.length} 条（${subtitles.map((s) => s.codec_name ?? '未知').join('、')}）`,
    );
  }
  const issues: string[] = [];
  if (video.length > 0 && audio.length === 0) issues.push('视频没有声音轨');
  if (video.some((stream) => (stream.height ?? 0) > 0 && (stream.height ?? 0) < 720)) {
    issues.push('视频高度低于 720p');
  }
  if (format.format_name && /image2/.test(String(format.format_name))) issues.push('这看起来是图片序列，不是普通视频');
  if (issues.length > 0) lines.push(`可能要注意：${issues.join('；')}。`);
  else lines.push('基本检查没有发现明显问题。');
  return lines.join('\n');
}

export async function reviewDocument(rawPath: string): Promise<string> {
  const file = resolve(String(rawPath ?? '').trim());
  if (!file) throw new Error('给我一个要检查的本地文档路径。');
  const info = await stat(file);
  if (!info.isFile()) throw new Error('这里不是文件。');
  if (info.size > 2 * 1024 * 1024) throw new Error('文档太大（超过 2 MB），先只读前段或换一个文件。');
  const text = await readFile(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const headings = lines.filter((line) => /^#{1,6}\s+\S/.test(line));
  const todos = lines.filter((line) => /TODO|FIXME|待补|待写|占位/i.test(line));
  const codeFences = (text.match(/^```/gm) ?? []).length;
  const nonEmpty = lines.filter((line) => line.trim() !== '');
  const result = [
    `文档检查：${file}`,
    `共 ${lines.length} 行（非空 ${nonEmpty.length} 行）· ${Array.from(text).length} 字 · 标题 ${headings.length} 个`,
  ];
  if (headings.length > 0) {
    result.push('标题结构：');
    for (const heading of headings.slice(0, 12)) result.push(`- ${heading.trim()}`);
    if (headings.length > 12) result.push(`- 还有 ${headings.length - 12} 个标题。`);
  } else if (file.toLowerCase().endsWith('.md')) {
    result.push('Markdown 文档还没有标题（# 开头）。');
  }
  if (codeFences % 2 !== 0) result.push('可能要注意：Markdown 代码围栏数量是奇数，可能有未闭合的代码块。');
  if (todos.length > 0) {
    result.push(`发现 ${todos.length} 处待办/占位：`);
    for (const todo of todos.slice(0, 8)) result.push(`- ${todo.trim().slice(0, 180)}`);
  } else {
    result.push('没有发现 TODO/FIXME/待补一类的占位。');
  }
  return result.join('\n');
}
