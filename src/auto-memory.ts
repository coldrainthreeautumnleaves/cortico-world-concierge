/** auto-memory：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { join } from 'node:path';

import {
  buildDistillPrompt,
  distillTranscriptWithCoopanion,
  parseDistillOutput,
  type DistillResult,
} from './auto-distill.ts';

import { AUTO_MEMORY_MAX_TURNS } from './constants.ts';
import { autoMemoryIdleMs, renderAutoMemoryTurns } from './util.ts';

export function persistAutoMemoryStateImpl(self: ConciergeWorld): void {
    try {
      self.store.writeAutoMemoryState(self.autoMemoryState);
    } catch (error) {
      self.autoMemoryState.lastError = error instanceof Error ? error.message : String(error);
    }
  }

export function clearAutoMemoryTimerImpl(self: ConciergeWorld): void {
    if (self.autoMemoryTimer) {
      clearTimeout(self.autoMemoryTimer);
      self.autoMemoryTimer = null;
    }
  }

export function scheduleAutoMemoryIdleImpl(self: ConciergeWorld, extraDelayMs = 0): void {
    self.clearAutoMemoryTimer();
    if (!self.host || !self.settings.autoMemory || self.autoMemoryDigesting) return;
    if (self.autoMemoryState.pendingTurns.length === 0) return;
    const idle = autoMemoryIdleMs();
    const last = Date.parse(self.autoMemoryState.lastActivityAt) || Date.now();
    const wait = Math.max(10, extraDelayMs, idle - (Date.now() - last));
    const timer = setTimeout(() => {
      self.autoMemoryTimer = null;
      void self.runAutoMemoryDigest();
    }, wait);
    timer.unref?.();
    self.autoMemoryTimer = timer;
  }

export function beginAutoMemoryTurnImpl(self: ConciergeWorld): void {
    if (!self.settings.autoMemory || !self.host) return;
    const message = self.latestUserMessage(self.autoMemoryState.lastUserCursor);
    if (!message) return;
    if (self.currentMemoryTurn) self.finishAutoMemoryTurn();
    self.autoMemoryState.lastUserCursor = message.cursor;
    const now = new Date().toISOString();
    self.currentMemoryTurn = { user: message.text, assistant: [], at: now };
    self.autoMemoryState.lastActivityAt = now;
    self.clearAutoMemoryTimer();
    self.persistAutoMemoryState();
    self.broadcastState();
  }

export function finishAutoMemoryTurnImpl(self: ConciergeWorld): void {
    const turn = self.currentMemoryTurn;
    self.currentMemoryTurn = null;
    if (!turn || !self.settings.autoMemory) return;
    const user = turn.user.trim();
    const assistant = turn.assistant.join('\n').trim();
    if (!user && !assistant) return;
    self.autoMemoryState.pendingTurns.push({ user, assistant, at: turn.at });
    self.autoMemoryState.lastActivityAt = new Date().toISOString();
    self.persistAutoMemoryState();
    self.scheduleAutoMemoryIdle();
    self.broadcastState();
  }

export function captureAutoMemoryAssistantFromTapImpl(self: ConciergeWorld, event: unknown): void {
    if (!self.settings.autoMemory) return;
    const text = self.assistantTextFromTap(event);
    if (text && self.currentMemoryTurn) self.currentMemoryTurn.assistant.push(text);
  }

export function assistantTextFromTapImpl(self: ConciergeWorld, event: unknown): string {
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string; arguments?: unknown; content?: unknown };
    };
    if (streamEvent.type !== 'response.output_item.done' || !streamEvent.item) return '';
    const item = streamEvent.item;
    if (item.type === 'function_call') {
      let args: Record<string, unknown> = {};
      try {
        args =
          typeof item.arguments === 'string'
            ? (JSON.parse(item.arguments) as Record<string, unknown>)
            : {};
      } catch {
        return '';
      }
      if (item.name === 'pet_say') return self.cleanAssistantText(String(args.script ?? ''));
      if (item.name === 'pet_ask') {
        const question = String(args.question ?? '').trim();
        const options = Array.isArray(args.options)
          ? args.options.filter((one): one is string => typeof one === 'string').slice(0, 6)
          : [];
        return self.cleanAssistantText(
          `${question}${options.length > 0 ? `（选项：${options.join(' / ')}）` : ''}`,
        );
      }
      return '';
    }
    if (item.type === 'message' && Array.isArray(item.content)) {
      const parts: string[] = [];
      for (const block of item.content) {
        if (!block || typeof block !== 'object') continue;
        const row = block as { type?: unknown; text?: unknown };
        if ((row.type === 'output_text' || row.type === 'text') && typeof row.text === 'string') {
          parts.push(row.text);
        }
      }
      return self.cleanAssistantText(parts.join('\n'));
    }
    return '';
  }

export function cleanAssistantTextImpl(self: ConciergeWorld, text: string): string {
    return text
      .replace(/<[^>]*>/g, '')
      .replace(/【[^】]*】/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

export function isDuplicateAutoMemoryImpl(self: ConciergeWorld, summary: string, text: string): boolean {
    const normalize = (value: string) =>
      value
        .replace(/\s+/g, '')
        .replace(/[，。！？!?,.;；:："'“”‘’（）()【】\[\]<>《》#*`~\-]/g, '')
        .toLowerCase();
    const candidate = normalize(text);
    const short = normalize(summary);
    if (!short) return false;
    return self.store.listMemories().some((memory) => {
      const existing = normalize(memory.text);
      if (!existing) return false;
      if (existing === candidate || existing.includes(short)) return true;
      return short.includes(existing) && Math.min(existing.length, short.length) >= 4;
    });
  }

export async function distillTranscriptImpl(self: ConciergeWorld, transcript: string): Promise<DistillResult> {
    const host = self.host;
    if (host?.cognition) {
      try {
        const result = await host.cognition.request({
          brief: buildDistillPrompt(transcript, self.userLabel()),
          hint: { rounds: 0 },
        });
        if ('text' in result) return parseDistillOutput(result.text);
      } catch {
        // Fall back to the active provider below.
      }
    }
    return distillTranscriptWithCoopanion(self.store.dataDir, transcript);
  }

export async function runAutoMemoryDigestImpl(self: ConciergeWorld): Promise<void> {
    if (!self.host || !self.settings.autoMemory || self.autoMemoryDigesting) return;
    if (self.autoMemoryState.pendingTurns.length === 0) return;
    const slice = self.autoMemoryState.pendingTurns.slice(0, AUTO_MEMORY_MAX_TURNS);
    const rendered = renderAutoMemoryTurns(slice);
    if (!rendered.text.trim() || rendered.count < 1) {
      self.autoMemoryState.pendingTurns = self.autoMemoryState.pendingTurns.slice(slice.length);
      self.persistAutoMemoryState();
      self.scheduleAutoMemoryIdle();
      return;
    }
    self.clearAutoMemoryTimer();
    self.autoMemoryDigesting = true;
    self.broadcastState();
    try {
      const at = new Date().toISOString();
      try {
        self.store.appendAutoMemoryArchive({ at, turns: rendered.count, transcript: rendered.text });
      } catch {
        // The archive is a safety copy; failing to write it must not lose the pending conversation.
      }
      const result = await self.distillTranscript(rendered.text);
      const now = new Date().toISOString();
      self.autoMemoryState.lastRunAt = now;
      if (!result.ok) {
        self.autoMemoryState.lastResult = `失败：${result.error}`;
        self.autoMemoryState.lastError = result.error;
        self.autoMemoryState.lastActivityAt = now;
        self.persistAutoMemoryState();
        return;
      }
      self.autoMemoryState.pendingTurns = self.autoMemoryState.pendingTurns.slice(rendered.count);
      self.autoMemoryState.lastError = '';
      if (!result.worth) {
        self.autoMemoryState.lastResult = '这段对话没有值得长期保留的内容';
      } else {
        const text = `## ${result.title}\n\n${result.summary}${result.keywords.length > 0 ? `\n\n关键词：${result.keywords.join('、')}` : ''}`;
        if (self.isDuplicateAutoMemory(result.summary, text)) {
          self.autoMemoryState.lastResult = '这段内容和已有记忆重复，没有重复入库';
        } else {
          const added = self.store.addMemory(text);
          if (added.duplicate) {
            self.autoMemoryState.lastResult = '这段内容和已有记忆重复，没有重复入库';
          } else {
            self.autoMemoryState.lastResult = `已入记忆：${result.title}`;
            self.invalidateIndex();
            self.scheduleAutoIndex();
          }
        }
      }
      self.persistAutoMemoryState();
      self.broadcastState();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      self.autoMemoryState.lastRunAt = new Date().toISOString();
      self.autoMemoryState.lastResult = `失败：${message}`;
      self.autoMemoryState.lastError = message;
      self.autoMemoryState.lastActivityAt = new Date().toISOString();
      self.persistAutoMemoryState();
    } finally {
      self.autoMemoryDigesting = false;
      self.broadcastState();
      if (self.host && self.settings.autoMemory && self.autoMemoryState.pendingTurns.length > 0) {
        self.scheduleAutoMemoryIdle(self.autoMemoryState.lastError ? 0 : 50);
      }
      if (self.autoMemoryFlushQueued) {
        self.autoMemoryFlushQueued = false;
        self.flushAutoMemorySoon();
      }
    }
  }

export function flushAutoMemorySoonImpl(self: ConciergeWorld): void {
    if (!self.host || !self.settings.autoMemory) return;
    self.finishAutoMemoryTurn();
    if (self.autoMemoryState.pendingTurns.length === 0) return;
    if (self.autoMemoryDigesting) {
      self.autoMemoryFlushQueued = true;
      return;
    }
    self.clearAutoMemoryTimer();
    const timer = setTimeout(() => {
      self.autoMemoryTimer = null;
      void self.runAutoMemoryDigest();
    }, 150);
    timer.unref?.();
    self.autoMemoryTimer = timer;
  }

export function autoMemoryStatusImpl(self: ConciergeWorld): Record<string, unknown> {
    return {
      pendingTurns: self.autoMemoryState.pendingTurns.length,
      idleMinutes: Math.round(autoMemoryIdleMs() / 60000),
      digesting: self.autoMemoryDigesting,
      lastRunAt: self.autoMemoryState.lastRunAt,
      lastResult: self.autoMemoryState.lastResult,
      lastError: self.autoMemoryState.lastError,
    };
  }
