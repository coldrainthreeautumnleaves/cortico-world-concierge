/** voice：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { resolve } from 'node:path';

import { cleanSpeechText, interruptSpeech, speakText } from './tts.ts';

export function speakBubbleFromTapImpl(self: ConciergeWorld, event: unknown): void {
    if (!self.settings.voiceEnabled) return;
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string; arguments?: unknown };
    };
    if (streamEvent.type !== 'response.output_item.done') return;
    const item = streamEvent.item;
    if (!item || item.type !== 'function_call' || item.name !== 'pet_say') return;
    let args: { script?: unknown };
    try {
      args = typeof item.arguments === 'string' ? (JSON.parse(item.arguments) as { script?: unknown }) : {};
    } catch {
      return;
    }
    if (typeof args.script !== 'string') return;
    const text = cleanSpeechText(args.script);
    if (!text) return;
    // 有自动陪聊事件在等这一轮回应 → 这是自动陪聊的回复（优先级低）；否则是正常互动。
    self.prunePendingAutoRemarks();
    const auto = self.pendingAutoRemarks.size > 0 && self.turnIsAuto();
    self.enqueueVoice(text, self.settings.voiceName, self.settings.voiceVolume, self.settings.voiceSpeed, auto);
  }

export function enqueueVoiceImpl(self: ConciergeWorld, text: string, voiceName = self.settings.voiceName, volume = self.settings.voiceVolume, speed = self.settings.voiceSpeed, auto = false): Promise<void> {
    // 新气泡一进来，还没读的旧自动陪聊朗读就作废：正常回复优先，新视频/新事件的新自动回复也不该排在旧视频的话后面。
    self.voicePending = self.voicePending.filter((item) => !item.auto);
    self.voicePending.push({ text, voiceName, volume, speed, auto });
    // 队列最多留 4 条；超了先丢最旧的自动陪聊条，正常互动的朗读尽量保住。
    while (self.voicePending.length > 4) {
      const idx = self.voicePending.findIndex((item) => item.auto);
      self.voicePending.splice(idx >= 0 ? idx : 0, 1);
    }
    if (self.voiceRunning) {
      // 正常互动的朗读可以打断自动陪聊；自动陪聊不能打断正常互动；自动陪聊之间（新视频 vs 旧视频）按 1.2 秒规则互相打断，旧话不再接着读完。
      const canPreempt = auto ? self.voiceCurrentAuto : true;
      if (canPreempt && Date.now() - self.voiceStartedAt > 1_200) interruptSpeech();
    } else {
      self.voiceRunning = self.drainVoiceQueue();
    }
    return self.voiceRunning;
  }

export async function drainVoiceQueueImpl(self: ConciergeWorld): Promise<void> {
    try {
      while (self.voicePending.length > 0) {
        const item = self.voicePending.shift()!;
        self.voiceSpeaking = true;
        self.voiceCurrentAuto = item.auto;
        self.voiceStartedAt = Date.now();
        // Don't let the microphone (system loopback) hear Coo's own TTS and loop forever.
        self.audioChunks = [];
        self.audioBytes = 0;
        self.audioSilenceBytes = 0;
        try {
          const ok = await speakText(item.text, item.voiceName, item.volume, item.speed, () => {
            try {
            self.host?.log?.warn?.('concierge 在线朗读失败，这一句跳过（不换本机音色）', { voice: item.voiceName });
            } catch {
              // Logging is best-effort.
            }
          });
          if (!ok && self.voicePending.length === 0) {
            try {
              self.host?.log?.warn?.('concierge 朗读失败', { voice: item.voiceName });
            } catch {
              // Logging is best-effort.
            }
          }
        } catch {
          // Speech failures must never break the conversation.
        } finally {
          if (self.settings.audioListening) {
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          // 自动陪聊的间隔从这一句念完开始算：别让下一句紧接着念出来，也给听声留出采集窗口。
          if (item.auto) self.lastAutoSpeechEndAt = Date.now();
          self.voiceSpeaking = false;
        }
      }
    } finally {
      self.voiceSpeaking = false;
      self.voiceCurrentAuto = false;
      self.voiceRunning = null;
      if (self.voicePending.length > 0) self.voiceRunning = self.drainVoiceQueue();
    }
  }
