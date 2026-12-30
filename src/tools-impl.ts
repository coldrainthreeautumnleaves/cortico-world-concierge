/** tools-impl：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import type { ToolDef, ToolOutcome } from 'cortico/core/types.ts';
import { DOC_TITLE_MAX_CHARS, splitForMemory } from './store.ts';

import { formatSearchResults } from './search.ts';

import { type ScreenFrame } from './desktop.ts';

import { webSearch } from './web-search.ts';
import { formatOcrForPrompt, ocrImageBytes } from './ocr.ts';

import { SEARCH_LIMIT } from './constants.ts';
import { recordOf } from './util.ts';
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
      handler: async () => {
        self.requireCompanion('screen');
        const frame = await self.captureScreenFrame(1920);
        const ocrText = await self.ocrScreenFrame(frame, 90);
        return self.imageOutcome(
          `当前屏幕截图：${frame.width}×${frame.height}（原屏幕 ${frame.screenWidth}×${frame.screenHeight}）。\n\n${ocrText}`,
          frame.bytes,
          'image/jpeg',
          'screen.jpg',
          '当前屏幕截图',
        );
      },
    };
  }

export function requireCompanionImpl(self: ConciergeWorld, kind: 'screen'): void {
    if (self.settings.companionScreen) return;
    throw new Error(`「音视频」面板里的「看屏幕」开关还没打开。请让用户打开这个开关后再试。`);
  }

export async function captureScreenFrameImpl(self: ConciergeWorld, maxWidth = 1600): Promise<ScreenFrame> {
    const frame = await self.desktop.captureScreen(maxWidth);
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
