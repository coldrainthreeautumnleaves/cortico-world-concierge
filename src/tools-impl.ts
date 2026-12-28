/** tools-impl：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { randomBytes } from 'node:crypto';

import { appendFile, cp, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';

import type { ToolDef, ToolOutcome } from 'cortico/core/types.ts';
import { DOC_TITLE_MAX_CHARS, splitForMemory } from './store.ts';

import { formatSearchResults } from './search.ts';

import { keysToSendKeys, type ScreenFrame } from './desktop.ts';

import { reviewDocument, reviewMedia } from './review.ts';

import { webSearch } from './web-search.ts';
import { formatOcrForPrompt, ocrImageBytes } from './ocr.ts';

import { SEARCH_LIMIT } from './constants.ts';
import { execFileAsync, recordOf, clip, formatFileSize, resolveFfmpeg, looksLikeText, IMAGE_MIME, VIDEO_MIME, AUDIO_MIME } from './util.ts';
import { TOOL_DECL_BY_NAME } from './tools.ts';

export function webSearchToolImpl(self: ConciergeWorld): ToolDef {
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

export function reviewToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_review,
      handler: async (args) => {
        self.requireCompanion('files');
        const arg = recordOf(args);
        const path = typeof arg.path === 'string' ? arg.path.trim() : '';
        if (!path) throw new Error('给我一个要检查的本地文件路径。');
        if (arg.action === 'media') return reviewMedia(path);
        if (arg.action === 'document') return reviewDocument(path);
        throw new Error(`未知检查操作：${String(arg.action ?? '')}`);
      },
    };
  }

export function searchToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_search,
      handler: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('query 不能为空。');
        const hits = await self.hybridSearch(query, SEARCH_LIMIT);
        return formatSearchResults(query, hits);
      },
    };
  }

export function rememberToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_remember,
      handler: async (args) => {
        const result = self.store.addMemory(args.text);
        if (result.duplicate) return '这条已经记过了，没有重复记。';
        self.invalidateIndex();
        self.scheduleAutoIndex();
        self.broadcastState();
        return `已记下，现在共有 ${result.count} 条记忆。`;
      },
    };
  }

export function addKnowledgeToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_add_knowledge,
      handler: async (args) => {
        const title = String(args.title ?? '').replace(/\s+/g, ' ').trim().slice(0, DOC_TITLE_MAX_CHARS);
        const chunks = splitForMemory(args.content);
        if (chunks.length === 0) throw new Error('资料正文不能为空。');
        let added = 0;
        let duplicate = 0;
        const existing = self.store.listMemories().map((entry) => entry.text);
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
          const result = self.store.addMemory(text);
          if (result.duplicate) {
            duplicate += 1;
          } else {
            added += 1;
            existing.push(text);
          }
        });
        if (added === 0) return '这份内容已经在记忆里了，没有重复存。';
        self.invalidateIndex();
        self.scheduleAutoIndex();
        self.broadcastState();
        return duplicate > 0
          ? `已存入记忆 ${added} 条（另有 ${duplicate} 条重复，已跳过）；知识库会自动索引。`
          : `已存入记忆 ${added} 条；知识库会自动索引。`;
      },
    };
  }

export function imageOutcomeImpl(self: ConciergeWorld, text: string, bytes: Buffer, mime: string, name: string, fallbackText: string): ToolOutcome {
    const canSee = !self.host || self.host.modelFacts.accepts(mime);
    if (!canSee) return { text: `${text}\n（当前模型不能接收图片，只有这段文字。）` };
    return { text, blobs: [{ bytes, mime, name, fallbackText }] };
  }

export function lookToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_look,
      handler: async (args) => {
        if (args.target === 'file') {
          return self.lookAtFile(String(args.path ?? ''), Number(args.at ?? 0));
        }
        self.requireCompanion('screen');
        const frame = await self.captureScreenFrame(1920);
        const ocrText = await self.ocrScreenFrame(frame, 90);
        return self.imageOutcome(
          `当前屏幕截图：${frame.width}×${frame.height}（原屏幕 ${frame.screenWidth}×${frame.screenHeight}）。concierge_control 的 x/y 使用这张截图的像素坐标。\n\n${ocrText}`,
          frame.bytes,
          'image/jpeg',
          'screen.jpg',
          '当前屏幕截图',
        );
      },
    };
  }

export function filesToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_files,
      handler: async (args) => {
        self.requireCompanion('files');
        const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
        if (args.action === 'read') {
          return self.readLocalText(rawPath, self.clampInt(args.maxChars, 100, 30000, 12000));
        }
        return self.listLocalDirectory(rawPath, self.clampInt(args.limit, 1, 300, 200));
      },
    };
  }

export function controlToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_control,
      handler: async (args) => {
        self.requireCompanion('control');
        const action = String(args.action ?? '');
        const needsPoint = ['move', 'click', 'double_click', 'right_click', 'drag', 'scroll'].includes(action);
        const hasPoint = args.x !== undefined && args.y !== undefined;
        const point = needsPoint && (action !== 'scroll' || hasPoint) ? self.screenshotPoint(args.x, args.y) : null;
        switch (action) {
          case 'move':
            await self.desktop.moveMouse(point!.x, point!.y);
            return `鼠标移到截图坐标 (${args.x}, ${args.y})。`;
          case 'click':
            await self.desktop.clickMouse(point!.x, point!.y, 'left', 1);
            return `在截图坐标 (${args.x}, ${args.y}) 左键单击。`;
          case 'double_click':
            await self.desktop.clickMouse(point!.x, point!.y, 'left', 2);
            return `在截图坐标 (${args.x}, ${args.y}) 左键双击。`;
          case 'right_click':
            await self.desktop.clickMouse(point!.x, point!.y, 'right', 1);
            return `在截图坐标 (${args.x}, ${args.y}) 右键单击。`;
          case 'drag': {
            if (args.toX === undefined || args.toY === undefined) throw new Error('drag 需要 x、y、toX、toY。');
            const to = self.screenshotPoint(args.toX, args.toY);
            await self.desktop.dragMouse(point!.x, point!.y, to.x, to.y);
            return `从截图坐标 (${args.x}, ${args.y}) 拖到 (${args.toX}, ${args.toY})。`;
          }
          case 'scroll': {
            const amount = Math.trunc(Number(args.amount ?? 0));
            if (!Number.isFinite(amount) || amount === 0) throw new Error('scroll 的 amount 不能为 0。');
            await self.desktop.scrollMouse(amount, point?.x, point?.y);
            return amount > 0 ? `向下滚了 ${amount} 格。` : `向上滚了 ${-amount} 格。`;
          }
          case 'type': {
            const text = typeof args.text === 'string' ? args.text : '';
            if (!text) throw new Error('type 需要 text。');
            await self.desktop.typeText(text);
            return `已输入 ${Array.from(text).length} 个字符。`;
          }
          case 'key': {
            const keys = typeof args.keys === 'string' ? args.keys.trim() : '';
            if (!keys) throw new Error('key 需要 keys。');
            await self.desktop.sendKeys(keysToSendKeys(keys));
            return `已按：${keys}。`;
          }
          default:
            throw new Error(`未知操作：${action}`);
        }
      },
    };
  }

export function clampIntImpl(self: ConciergeWorld, value: unknown, min: number, max: number, fallback: number): number {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(number)));
  }

export function requireCompanionImpl(self: ConciergeWorld, kind: 'screen' | 'media' | 'files' | 'control'): void {
    const enabled =
      kind === 'screen'
        ? self.settings.companionScreen
        : kind === 'media'
          ? self.settings.companionMedia
          : kind === 'files'
            ? self.settings.companionFiles
            : self.settings.companionControl;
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

export async function captureScreenFrameImpl(self: ConciergeWorld, maxWidth = 1600): Promise<ScreenFrame> {
    const frame = await self.desktop.captureScreen(maxWidth);
    self.lastScreen = frame;
    // 任何功能的截图都进入共享的“最近画面”，听声/弹幕等自动事件可以直接带上同一张实时画面。
    self.visionFrameSeq += 1;
    self.recentVisionFrame = { bytes: frame.bytes, at: Date.now(), seq: self.visionFrameSeq };
    return frame;
  }

export async function ocrScreenFrameImpl(self: ConciergeWorld, frame: ScreenFrame, maxLines: number): Promise<string> {
    try {
      const ocr = await ocrImageBytes(frame.bytes, 'jpg');
      return formatOcrForPrompt(ocr, maxLines);
    } catch (error) {
      return `屏幕 OCR 不可用：${error instanceof Error ? error.message : String(error)}`;
    }
  }

export function screenshotPointImpl(self: ConciergeWorld, xValue: unknown, yValue: unknown): { x: number; y: number } {
    const x = Number(xValue);
    const y = Number(yValue);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      throw new Error('x、y 必须是截图里的非负坐标。');
    }
    const screen = self.lastScreen;
    if (!screen) throw new Error('先调用 concierge_look 看屏幕，再用截图里的坐标操作。');
    return {
      x: screen.originX + Math.round((x * screen.screenWidth) / screen.width),
      y: screen.originY + Math.round((y * screen.screenHeight) / screen.height),
    };
  }

export async function lookAtFileImpl(self: ConciergeWorld, rawPath: string, at: number): Promise<ToolOutcome> {
    if (!rawPath) throw new Error('path 不能为空。');
    const target = resolve(rawPath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error(`不是文件：${target}`);
    const ext = extname(target).toLowerCase();
    self.requireCompanion(IMAGE_MIME[ext] || VIDEO_MIME[ext] ? 'media' : 'files');
    const imageMime = IMAGE_MIME[ext];
    if (imageMime) {
      if (info.size > 20 * 1024 * 1024) throw new Error('图片超过 20 MB，无法直接看。');
      return self.imageOutcome(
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
        return self.imageOutcome(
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

export async function listLocalDirectoryImpl(self: ConciergeWorld, rawPath: string, limit: number): Promise<string> {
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

export async function readLocalTextImpl(self: ConciergeWorld, rawPath: string, maxChars: number): Promise<string> {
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

export function requireSystemAdminImpl(self: ConciergeWorld): void {
    if (!self.settings.systemAdmin) {
      throw new Error('「系统」里的「系统级操作」开关还没打开。请让用户在「系统」标签的红色确认弹窗里打开后再试。');
    }
  }

export function absolutePathImpl(self: ConciergeWorld, value: unknown, name = 'path'): string {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) throw new Error(`${name} 不能为空。`);
    return resolve(raw);
  }

export function guardDestructivePathImpl(self: ConciergeWorld, target: string): void {
    if (dirname(target) === target) throw new Error('不能对整个磁盘根目录执行这个操作。');
    if (target.toLowerCase() === resolve(homedir()).toLowerCase()) {
      throw new Error('不能对用户主目录本身执行这个操作。');
    }
  }

export async function recyclePathImpl(self: ConciergeWorld, target: string): Promise<string> {
    self.guardDestructivePath(target);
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

export async function cleanTempFilesImpl(self: ConciergeWorld, daysRaw: unknown): Promise<string> {
    const days = self.clampInt(daysRaw, 0, 365, 7);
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

export async function uninstallApplicationImpl(self: ConciergeWorld, args: Record<string, unknown>): Promise<string> {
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

export function systemToolImpl(self: ConciergeWorld): ToolDef {
    return {
      ...TOOL_DECL_BY_NAME.concierge_system,
      handler: async (args) => {
        self.requireSystemAdmin();
        const action = String(args.action ?? '');
        switch (action) {
          case 'write': {
            const target = self.absolutePath(args.path);
            const content = typeof args.content === 'string' ? args.content : '';
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, content, 'utf8');
            return `已写入 ${target}（${Array.from(content).length} 个字符）。`;
          }
          case 'append': {
            const target = self.absolutePath(args.path);
            const content = typeof args.content === 'string' ? args.content : '';
            await mkdir(dirname(target), { recursive: true });
            await appendFile(target, content, 'utf8');
            return `已追加写入 ${target}（${Array.from(content).length} 个字符）。`;
          }
          case 'make_dir': {
            const target = self.absolutePath(args.path);
            await mkdir(target, { recursive: true });
            return `已创建目录 ${target}。`;
          }
          case 'copy': {
            const from = self.absolutePath(args.path);
            const to = self.absolutePath(args.to, 'to');
            await mkdir(dirname(to), { recursive: true });
            await cp(from, to, { recursive: true, errorOnExist: true, force: false });
            return `已复制 ${from} → ${to}。`;
          }
          case 'move': {
            const from = self.absolutePath(args.path);
            const to = self.absolutePath(args.to, 'to');
            self.guardDestructivePath(from);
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
            return self.recyclePath(self.absolutePath(args.path));
          case 'uninstall_app':
            return self.uninstallApplication(args);
          case 'clean_temp':
            return self.cleanTempFiles(args.olderThanDays);
          default:
            throw new Error(`未知系统操作：${action}`);
        }
      },
    };
  }
