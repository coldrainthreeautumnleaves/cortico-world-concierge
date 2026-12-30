/** proactive-companion：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { readFileSync } from 'node:fs';

import { resolve } from 'node:path';

import type { BlobInput } from 'cortico/core/types.ts';

import { applyEmotionEvent, clockLabel as lifeClock, decayEmotion, dreamLine, emotionSummary, formatRecentMoments, inClockWindow, proactiveBackoffFactor, proactiveDue } from './proactive.ts';
import { achievementState } from './achievements.ts';

import { PROACTIVE_TICK_MS, DEFAULT_COMPANION_INTERVAL_SECONDS, DEFAULT_PROACTIVE_INTERVAL_MINUTES, PROACTIVITY_QUIET_MS, PROACTIVITY_CACHE_MS, SELF_ON_SCREEN_RULE } from './constants.ts';

export function proactivityImpl(self: ConciergeWorld): 'eager' | 'default' | 'quiet' {
    const now = Date.now();
    if (self.proactivityCache && now - self.proactivityCache.at < PROACTIVITY_CACHE_MS) return self.proactivityCache.level;
    let level: 'eager' | 'default' | 'quiet' = 'eager';
    try {
      const cfg = JSON.parse(readFileSync(resolve(self.store.dataDir, '..', 'config.json'), 'utf8')) as {
        worlds?: Record<string, { touch?: { wakeOn?: unknown } }>;
      };
      const wakeOn = cfg.worlds?.['desktop-pet']?.touch?.wakeOn;
      if (wakeOn === 'all') level = 'eager';
      else if (wakeOn === 'none') level = 'quiet';
      else if (wakeOn === 'poke' || wakeOn === 'custom') level = 'default';
    } catch {
      // 读不到宿主配置（测试环境/非 Coopanion 部署）就保持原来的行为。
    }
    self.proactivityCache = { at: now, level };
    return level;
  }

/** 自动陪聊间隔（秒）：听声 / 陪看 / 游戏 / 弹幕（抖音、游戏、音乐）共用；0 = 不等待。 */
export function companionIntervalMsImpl(self: ConciergeWorld): number {
    const value = self.settings.companionIntervalSeconds;
    const seconds = Number.isFinite(value)
      ? Math.max(0, Math.min(86400, Math.round(value)))
      : DEFAULT_COMPANION_INTERVAL_SECONDS;
    return seconds * 1000;
  }

/** 实际生效的自动陪聊间隔：按设定值；安静模式=极大值（不再主动开口）。 */
export function effectiveCompanionIntervalMsImpl(self: ConciergeWorld): number {
    const base = self.companionIntervalMs();
    if (self.proactivity() === 'quiet') return PROACTIVITY_QUIET_MS;
    return base;
  }

/** 主动搭话（正常互动）的安静间隔（毫秒）：和自动陪聊分开，按分钟设置。 */
export function proactiveIntervalMsImpl(self: ConciergeWorld): number {
    const value = self.settings.proactiveIntervalMinutes;
    const minutes = Number.isFinite(value)
      ? Math.max(1, Math.min(240, Math.round(value)))
      : DEFAULT_PROACTIVE_INTERVAL_MINUTES;
    return minutes * 60_000;
  }

/** 最近一次自动陪聊（听声 / 陪看 / 游戏 / 弹幕）的时间；主动搭话的时间不算在内。 */
function lastCompanionRemarkAt(self: ConciergeWorld): number {
    return Math.max(0, self.lastRemarkAt.audio, self.lastRemarkAt.media, self.lastRemarkAt.game, self.lastRemarkAt.danmaku);
  }

/** 自动陪聊的间隔从递出/开口/上一句朗读结束里最晚的那个时间开始算。 */
function lastCompanionActivityAt(self: ConciergeWorld): number {
    return Math.max(lastCompanionRemarkAt(self), self.lastAutoSpeechEndAt);
  }

export function persistLifeImpl(self: ConciergeWorld): void {
    if (self.life) self.store.writeLifeState(self.life);
  }

export function clearProactiveTimerImpl(self: ConciergeWorld): void {
    if (self.proactiveTimer) {
      clearTimeout(self.proactiveTimer);
      self.proactiveTimer = null;
    }
  }

export function scheduleProactiveTickImpl(self: ConciergeWorld, delayMs = PROACTIVE_TICK_MS): void {
    self.clearProactiveTimer();
    const timer = setTimeout(() => {
      self.proactiveTimer = null;
      void self.proactiveTick().finally(() => {
        if (self.host) self.scheduleProactiveTick(PROACTIVE_TICK_MS);
      });
    }, Math.max(1_000, delayMs));
    timer.unref?.();
    self.proactiveTimer = timer;
  }

export function nextProactiveAtImpl(self: ConciergeWorld): number {
    const life = self.life;
    if (!life || !self.settings.proactiveEnabled) return 0;
    const intervalMs = self.proactiveIntervalMs();
    const lastActivityAt = Math.max(life.lastInteractionAt, life.lastProactiveAt, life.firstSeenAt);
    return lastActivityAt + intervalMs * proactiveBackoffFactor(life.backoffRound);
  }

export function recordMomentImpl(self: ConciergeWorld, text: string, now = Date.now()): void {
    const life = self.life;
    if (!life) return;
    const clean = text.trim().slice(0, 80);
    if (!clean) return;
    life.sharedMoments = [...life.sharedMoments, { at: now, text: clean }].slice(-12);
    life.sharedCount = (life.sharedCount ?? 0) + 1;
    self.persistLife();
    syncAchievementsImpl(self, now);
  }

/** 检查有没有新解锁的成就；有的话记下来，并让 Coo 自然回应一次（安静/睡觉/主动陪伴关闭时不打扰）。 */
export function syncAchievementsImpl(self: ConciergeWorld, now = Date.now(), trigger: 'flush' | 'piggyback' = 'flush'): void {
    const life = self.life;
    if (!life) return;
    const states = achievementState(life, now);
    const known = new Set(Array.isArray(life.unlockedAchievements) ? life.unlockedAchievements : []);
    const unlocked = states.filter((item) => item.unlocked);
    const newly = unlocked.filter((item) => !known.has(item.id));
    if (newly.length === 0) return;
    life.unlockedAchievements = unlocked.map((item) => item.id);
    self.persistLife();
    const host = self.host;
    if (!host || !self.settings.proactiveEnabled || life.sleeping) return;
    const titles = newly.map((item) => `「${item.title}」`).join('、');
    const text = `【成就解锁】你和用户一起解锁了成就${titles}。这是你们一起攒下来的里程碑，不是系统通知；可以自然地说一句庆祝或感想（一两句，简短口语，别像播报，也别列成就清单），用 pet_say 和 end_turn 一起回应。`;
    host.pushDeferred?.(
      {
        type: 'concierge.self',
        origin: 'external',
        senderKey: 'concierge.achievement',
        meta: { kind: 'achievement', achievements: newly.map((item) => item.id) },
        render: () => text,
      },
      { trigger },
    );
  }

export function recordScreenImpl(self: ConciergeWorld, title: string, now = Date.now()): void {
    const life = self.life;
    if (!life) return;
    const clean = title.trim().slice(0, 60);
    if (!clean) return;
    const last = life.screenMemory[life.screenMemory.length - 1];
    if (last && last.text === clean && now - last.at < 10 * 60_000) return;
    life.screenMemory = [...life.screenMemory, { at: now, text: clean }].slice(-8);
    self.persistLife();
  }

export function noteInteractionImpl(self: ConciergeWorld, kind: 'chat' | 'poke' | 'pet' | 'throw' | 'drop', now = Date.now()): void {
    const life = self.life;
    if (!life) return;
    life.lastInteractionAt = now;
    life.backoffRound = 0;
    life.bond = Math.min(9999, life.bond + 1);
    if (self.settings.emotionEnabled) life.emotion = applyEmotionEvent(life.emotion, kind, now);
    const moment =
      kind === 'poke'
        ? `${self.userLabel()}戳了戳你`
        : kind === 'pet'
          ? `${self.userLabel()}摸了摸你的头`
          : kind === 'throw'
            ? `${self.userLabel()}把你扔了出去`
            : kind === 'drop'
              ? `${self.userLabel()}把你拎起来又放下`
              : '';
    if (moment) {
      life.sharedMoments = [...life.sharedMoments, { at: now, text: moment }].slice(-12);
      life.sharedCount = (life.sharedCount ?? 0) + 1;
      life.activityCounts = {
        ...(life.activityCounts ?? { audio: 0, media: 0, game: 0, danmaku: 0, touch: 0 }),
        touch: (life.activityCounts?.touch ?? 0) + 1,
      };
    }
    self.persistLife();
    syncAchievementsImpl(self, now);
  }

export function scanLifeEventsImpl(self: ConciergeWorld, now: number): void {
    const host = self.host;
    const life = self.life;
    if (!host || !life) return;
    let events;
    try {
      events = host.store.range({ limit: 80 });
    } catch {
      return;
    }
    let maxCursor = life.lastUserCursor;
    if (life.lastUserCursor < 0) {
      // 第一次没有游标：只记下当前最新位置，不把历史消息当成刚刚的互动。
      for (const event of events) if (event.cursor > maxCursor) maxCursor = event.cursor;
      life.lastUserCursor = maxCursor;
      self.persistLife();
      return;
    }
    for (const event of events) {
      if (event.cursor <= life.lastUserCursor) continue;
      if (event.cursor > maxCursor) maxCursor = event.cursor;
      const type = String(event.type ?? '');
      if (type === 'desktop-pet.message' || type === 'desktop-pet.speech' || type === 'console.message') {
        self.noteInteraction('chat', now);
      } else if (type === 'desktop-pet.touch') {
        const text = typeof event.text === 'string' ? event.text : '';
        const kind = /戳/.test(text)
          ? 'poke'
          : /摸/.test(text)
            ? 'pet'
            : /甩|扔|摔/.test(text)
              ? 'throw'
              : /拎|放/.test(text)
                ? 'drop'
                : 'poke';
        self.noteInteraction(kind, now);
      }
    }
    if (maxCursor !== life.lastUserCursor) {
      life.lastUserCursor = maxCursor;
      self.persistLife();
    }
  }

export async function proactiveTickImpl(self: ConciergeWorld): Promise<void> {
    const host = self.host;
    const life = self.life;
    if (!host || !life) return;
    const now = Date.now();
    self.scanLifeEvents(now);
    if (self.settings.emotionEnabled) life.emotion = decayEmotion(life.emotion, now);
    if (self.isConversationBusy()) return;
    const sleeping =
      self.settings.rhythmEnabled && inClockWindow(now, self.settings.rhythmSleepStart, self.settings.rhythmSleepEnd);
    if (sleeping) {
      if (!life.sleeping) {
        life.sleeping = true;
        self.persistLife();
      }
      self.maybeDream(now);
      return;
    }
    if (life.sleeping) {
      life.sleeping = false;
      self.persistLife();
      await self.pushRhythmWake(now);
      return;
    }
    // 用户不在电脑前（离开中）不主动找话说，等回来由「久别回来」问候；刚问候完的 1 分钟内也别紧接着再主动开口。
    if (self.awaySince > 0) return;
    if (Date.now() - self.lastAwayGreetingAt < 60_000) return;
    if (!self.settings.proactiveEnabled) return;
    if (inClockWindow(now, self.settings.proactiveQuietStart, self.settings.proactiveQuietEnd)) return;
    const intervalMs = self.proactiveIntervalMs();
    const lastActivityAt = Math.max(life.lastInteractionAt, life.lastProactiveAt, life.firstSeenAt);
    if (!proactiveDue({ now, lastActivityAt, intervalMs, backoffRound: life.backoffRound, quiet: false, sleeping: false, busy: false })) {
      return;
    }
    const probability = Math.max(0, Math.min(100, self.settings.proactiveProbability));
    if (probability <= 0 || (probability < 100 && Math.random() * 100 >= probability)) {
      // 没命中：这次不打扰，下一次再来。
      life.lastProactiveAt = now;
      self.persistLife();
      return;
    }
    await self.pushProactive(now);
  }

export function maybeDreamImpl(self: ConciergeWorld, now: number): void {
    const life = self.life;
    if (!life || !self.settings.rhythmEnabled) return;
    if (life.dream && now - life.dream.at < 3 * 3_600_000) return;
    if (Math.random() >= 0.4) return;
    const recent = [...life.sharedMoments, ...life.screenMemory].map((item) => item.text);
    life.dream = { at: now, text: dreamLine(now, recent) };
    self.persistLife();
  }

export async function pushRhythmWakeImpl(self: ConciergeWorld, now: number): Promise<void> {
    const host = self.host;
    const life = self.life;
    if (!host || !life || !self.settings.rhythmEnabled) return;
    if (self.isConversationBusy()) return;
    if (self.awaySince > 0) return;
    const lines = [
      '【作息】',
      `现在是 ${lifeClock(now)}，你刚睡醒。想跟${self.userLabel()}打个招呼、说说梦，或者先安静待着都行；想说就用 pet_say 说一两句，不想说就只调用 end_turn。`,
    ];
    if (life.dream && now - life.dream.at < 12 * 3_600_000) lines.push(`昨晚你梦到：${life.dream.text}`);
    if (self.settings.emotionEnabled) lines.push(emotionSummary(life.emotion));
    lines.push(self.replyLanguageRule('self'));
    await host.pushEvent(
      {
        type: 'concierge.rhythm',
        ts: new Date().toISOString(),
        source: self.id,
        origin: 'external',
        ephemeral: true,
        senderKey: 'concierge.rhythm',
        text: lines.join('\n'),
        meta: { kind: 'wake' },
      },
      { trigger: 'flush' },
    );
  }

export async function pushProactiveImpl(self: ConciergeWorld, now: number): Promise<void> {
    const host = self.host;
    const life = self.life;
    if (!host || !life) return;
    if (self.isConversationBusy()) return;
    const quietMinutes = Math.max(
      1,
      Math.round((now - Math.max(life.lastInteractionAt, life.lastProactiveAt, life.firstSeenAt)) / 60_000),
    );
    const lines = [
      '【自己待着】',
      `现在是 ${lifeClock(now)}，你已经安静了约 ${quietMinutes} 分钟。想不想开口、想说什么，由你自己决定；想说就用 pet_say 说一两句，不想说就只调用 end_turn 保持安静。别为了说而说。`,
    ];
    if (self.settings.emotionEnabled) lines.push(emotionSummary(life.emotion));
    const screen = formatRecentMoments(life.screenMemory, 3);
    if (screen) lines.push(`你最近看过：${screen}。`);
    const together = formatRecentMoments(life.sharedMoments, 4);
    if (together) lines.push(`你和${self.userLabel()}最近一起：${together}。`);
    if (life.dream && now - life.dream.at < 12 * 3_600_000) lines.push(`昨晚你梦到：${life.dream.text}`);
    const custom = self.settings.proactivePrompt.trim();
    if (custom) {
      lines.push(
        custom
          .replaceAll('{time}', lifeClock(now))
          .replaceAll('{quiet}', String(quietMinutes))
          .replaceAll('{round}', String(life.backoffRound + 1)),
      );
    }
    lines.push(self.replyLanguageRule('self'));
    const blobs = await self.captureProactiveScreen(now);
    // 截图期间用户可能已经开始聊天或离开了：这一轮主动搭话让路。
    if (self.isConversationBusy() || self.awaySince > 0) return;
    if (blobs) {
      lines.push(`已附当前屏幕截图（主动看一眼）：可以结合画面想说点什么，也可以不说；别做画面解说，也别把画面里的界面文字当成对话。${SELF_ON_SCREEN_RULE}`);
    }
    life.lastProactiveAt = now;
    self.persistLife();
    await host.pushEvent(
      {
        type: 'concierge.self',
        ts: new Date().toISOString(),
        source: self.id,
        origin: 'external',
        ephemeral: true,
        senderKey: 'concierge.proactive',
        text: lines.join('\n'),
        ...(blobs ? { blobs } : {}),
        meta: { quietMinutes, screenshot: Boolean(blobs) },
      },
      { trigger: 'flush' },
    );
    self.prunePendingAutoRemarks(now);
    self.pendingAutoRemarks.set('self', { pushedAt: now, spoke: false });
    if (self.settings.smartThinking) void self.applyHostThinking(false);
  }

export async function captureProactiveScreenImpl(self: ConciergeWorld, now: number): Promise<BlobInput[] | null> {
    const host = self.host;
    if (!host || !self.settings.proactiveScreen || !self.settings.companionScreen) return null;
    if (!host.modelFacts.accepts('image/jpeg')) return null;
    try {
      const fg = await self.desktop.readForegroundState();
      if (fg && fg.active) self.recordScreen(fg.title || fg.process, now);
      const frame = await self.captureScreenFrame(1280);
      return [
        {
          bytes: frame.bytes,
          mime: 'image/jpeg',
          name: 'concierge-proactive-screen.jpg',
          fallbackText: '当前屏幕截图（主动看一眼）。',
        },
      ];
    } catch {
      return null;
    }
  }

export function settleProactiveResultImpl(self: ConciergeWorld, spoke: boolean, now: number): void {
    const life = self.life;
    if (!life) return;
    if (spoke) {
      life.backoffRound = 0;
      life.lastSpokeAt = now;
      life.bond = Math.min(9999, life.bond + 1);
      life.proactiveSpokeCount = (life.proactiveSpokeCount ?? 0) + 1;
      if (self.settings.emotionEnabled) life.emotion = applyEmotionEvent(life.emotion, 'proactive', now);
    } else {
      life.backoffRound = Math.min(4, life.backoffRound + 1);
    }
    self.persistLife();
    syncAchievementsImpl(self, now);
  }

export function replyLanguageRuleImpl(self: ConciergeWorld, source: 'audio' | 'media' | 'game' | 'danmaku' | 'welcome' | 'self', englishOnly = false): string {
    const language = self.settings.replyLanguage;
    if (language === 'en') {
      return '回复语言：请用简短、自然的英文（English）接话，保持 Coo 的语气，不要用中文。';
    }
    if (language === 'auto') {
      if (source === 'audio') {
        return englishOnly
          ? '回复语言：这条听声是全英文内容，按英文理解并直接用简短、自然的英文接一句，不要翻译成中文，也别当噪音跳过。'
          : '回复语言：请用简短、自然的中文接话（可顺口引用一两个英文词或原句片段）。';
      }
      return '回复语言：跟随内容——内容是中文就用简短自然的中文接，明显是英文就用简短自然的英文接。';
    }
    if (source === 'audio' && englishOnly) {
      return '回复语言：这条听声是全英文内容，请按英文理解它的意思，用简短、自然的中文接话（可顺口引用一两个英文词或原句片段）；不要整句用英文回答，也不要逐句翻译，别当噪音跳过。';
    }
    return '回复语言：请用简短、自然的中文接话（即使内容或原句是英文，也用中文回应，可顺口引用一两个英文词或原句片段；不要整句用英文回答）。';
  }

export function markCompanionEventPushedImpl(self: ConciergeWorld, kind: 'audio' | 'media' | 'game' | 'danmaku'): void {
    const now = Date.now();
    self.prunePendingAutoRemarks(now);
    self.lastRemarkAt[kind] = now;
    self.pendingAutoRemarks.set(kind, { pushedAt: now, spoke: false });
    // 主动陪伴：一起听/看/玩/弹幕会改变心情，也记进「最近一起做的事」。
    if (self.life) {
      if (self.settings.emotionEnabled) self.life.emotion = applyEmotionEvent(self.life.emotion, 'companion', now);
      const moment =
        kind === 'audio'
          ? '一起听了一会儿声音'
          : kind === 'media'
            ? '一起看了会儿视频/直播'
            : kind === 'game'
              ? '一起玩了会儿游戏'
              : '一起看了会儿弹幕';
      self.life.sharedMoments = [...self.life.sharedMoments, { at: now, text: moment }].slice(-12);
      self.life.sharedCount = (self.life.sharedCount ?? 0) + 1;
      self.life.activityCounts = {
        ...(self.life.activityCounts ?? { audio: 0, media: 0, game: 0, danmaku: 0, touch: 0 }),
        [kind]: (self.life.activityCounts?.[kind] ?? 0) + 1,
      };
      self.persistLife();
      syncAchievementsImpl(self, now, 'piggyback');
    }
    // 自动陪聊是短回复：一律用关闭思考，回复更快。
    if (self.settings.smartThinking) void self.applyHostThinking(false);
  }

export function holdRemainingMsImpl(self: ConciergeWorld, kind: 'audio' | 'media' | 'game' | 'danmaku', now = Date.now()): number {
    if (self.proactivity() === 'quiet') return PROACTIVITY_QUIET_MS;
    return self.effectiveCompanionIntervalMs() - (now - lastCompanionActivityAt(self));
  }

export function companionCooldownActiveImpl(self: ConciergeWorld, kind: 'audio' | 'media' | 'game' | 'danmaku'): boolean {
    if (self.proactivity() === 'quiet') return true;
    if (self.preparingKinds.has(kind)) return true;
    return Date.now() - lastCompanionActivityAt(self) < self.effectiveCompanionIntervalMs();
  }

export function setCompanionPreparingImpl(self: ConciergeWorld, kind: 'audio' | 'media' | 'game' | 'danmaku', value: boolean): void {
    if (value) self.preparingKinds.add(kind);
    else self.preparingKinds.delete(kind);
  }
