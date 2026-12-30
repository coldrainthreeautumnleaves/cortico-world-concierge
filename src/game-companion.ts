/** game-companion：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { join } from 'node:path';

import type { BlobInput } from 'cortico/core/types.ts';

import { compareScreenSamples, isGameForeground, type ForegroundState, type ScreenSample } from './game.ts';

import { GAME_POLL_INTERVAL_MS, GAME_ACTIVE_POLL_INTERVAL_MS, VISION_MIN_PUSH_GAP_MS, GAME_SCREENSHOT_INTERVAL_MS, AWAY_AFTER_MS, AWAY_GREET_AFTER_MS, AWAY_POLL_INTERVAL_MS, SELF_ON_SCREEN_RULE } from './constants.ts';

export function clearGameTimerImpl(self: ConciergeWorld): void {
    if (self.gameTimer) {
      clearTimeout(self.gameTimer);
      self.gameTimer = null;
    }
  }

export function scheduleGameCompanionImpl(self: ConciergeWorld, delayMs = GAME_POLL_INTERVAL_MS): void {
    self.clearGameTimer();
    if (!self.host || !self.settings.gameCompanion) return;
    const timer = setTimeout(() => {
      self.gameTimer = null;
      void self.pollGameCompanion();
    }, Math.max(100, delayMs));
    timer.unref?.();
    self.gameTimer = timer;
  }

export function resetGameVisionImpl(self: ConciergeWorld): void {
    self.lastGameSample = null;
    self.lastGameSampleKey = '';
    self.lastGameScreenshotAt = 0;
  }

export async function pollGameCompanionImpl(self: ConciergeWorld): Promise<void> {
    if (!self.host || !self.settings.gameCompanion || self.gamePolling) return;
    self.gamePolling = true;
    let claimed = false;
    let activeGame = false;
    try {
      // 桌宠回应模式选「安静」：不主动搭话，也不采样/截屏（放在 try 里，finally 仍会重新排期，切回积极/默认能恢复）。
      if (self.proactivity() === 'quiet') return;
      if (self.isConversationBusy()) return;
      let fg: ForegroundState | null = null;
      try {
        fg = await self.desktop.readForegroundState();
      } catch {
        return;
      }
      if (!self.host || !self.settings.gameCompanion) return;
      if (!fg || !isGameForeground(fg)) {
        self.lastGameKey = '';
        self.gameActiveSeenAt = 0;
        self.recentForegroundGame = null;
        self.resetGameVision();
        return;
      }
      activeGame = true;
      self.gameActiveSeenAt = Date.now();
      self.recentForegroundGame = {
        title: fg.title || fg.process || '游戏',
        process: fg.process,
        at: Date.now(),
      };
      // 用户关了“看屏幕”就不看画面（听声陪伴仍照常）。
      if (!self.settings.companionScreen) return;
      if (!self.host.modelFacts.accepts('image/jpeg')) return;
      const gameKey = `${fg.process}\u0000${fg.title}`;
      if (gameKey !== self.lastGameSampleKey) {
        self.lastGameSampleKey = gameKey;
        self.lastGameSample = null;
        self.lastGameScreenshotAt = 0;
      }
      // 低分辨率灰度采样只看画面有没有变；真正要递给 Coo 时再抓清晰截图。
      let sample: ScreenSample | null = null;
      try {
        sample = await self.desktop.captureSample(32);
      } catch {
        sample = null;
      }
      if (!self.host || !self.settings.gameCompanion) return;
      const now = Date.now();
      const change = sample ? compareScreenSamples(self.lastGameSample, sample) : null;
      const changed = Boolean(change?.changed);
      const fallbackDue = now - self.lastGameScreenshotAt >= GAME_SCREENSHOT_INTERVAL_MS;
      if (!changed && !fallbackDue) return;
      if (now - self.lastGameScreenshotAt < VISION_MIN_PUSH_GAP_MS) return;
      if (self.isConversationBusy()) return;
      if (self.preparingKinds.has('game')) return;
      if (self.holdRemainingMs('game') > 0) return;
      self.setCompanionPreparing('game', true);
      claimed = true;
      // 无论这次截图/递话成不成功都记下触发时间，避免失败时每个采样周期都重试；画面基准只在成功递出后更新。
      self.lastGameScreenshotAt = now;
      const trigger = changed ? 'change' : 'fallback';
      let blobs: BlobInput[] | undefined;
      let screenshotTaken = false;
      try {
        const frame = await self.captureScreenFrame(960);
        blobs = [{
          bytes: frame.bytes,
          mime: 'image/jpeg',
          name: 'concierge-game-screen.jpg',
          fallbackText: '当前游戏画面截图（可能包含游戏 UI、字幕或聊天）。',
        }];
        screenshotTaken = true;
      } catch {
        // Best-effort screenshot; without a picture we stay quiet instead of pretending to see.
      }
      if (!screenshotTaken) return;
      const title = fg.title || fg.process || '游戏';
      const captureNote =
        trigger === 'change'
          ? '已附刚抓拍的当前游戏画面（画面出现明显变化时自动抓拍，不是定时截图）。'
          : '已附当前游戏画面（画面一直没有明显变化，约每 1 分钟兜底看一眼）。';
      const lines = [
        `【全屏应用 · 实时画面分析】前台全屏应用是「${title}」${fg.process ? `（程序 ${fg.process}）` : ''}。`,
        `先看画面判断现在是不是真的在游戏里（战斗、探索、剧情、游戏菜单都算）；如果只是启动器、下载/更新、登录页、设置页或截图/覆盖层，就不是在打游戏——不要用「打游戏 / 正在玩 / 你正在玩游戏」这种说法，这种画面直接调用 end_turn 保持安静。`,
        `${captureNote}如果在游戏里：先看清画面里正在发生什么，再想一下（需要就查一查）；同一次输出里把 pet_say（随口说一两句）和 end_turn 两个工具调用一起给出，别分两轮。像坐旁边一起玩的朋友：看到帅的、险的、好笑的、剧情/任务变化就随口评一句、吐槽或给一句提醒；别做画面解说、别念 UI/每步指挥、别长篇科普，也别每次都问问题；截图里没有的别编。**不是每张截图都要开口**：如果画面和刚才差不多、或没什么值得说的，就只调用 end_turn 保持安静，别连续刷屏。开头用贴合语气的【happy】/【smug】等表情，不要写【thinking】。`,
        self.replyLanguageRule('game'),
        SELF_ON_SCREEN_RULE,
        '这是前台全屏应用的当前画面，不是视频、直播或歌曲封面；不要提这条提醒，也不要说“检测到你在玩游戏”。',
      ];
      if (self.isConversationBusy()) return;
      try {
        await self.host.pushEvent(
          {
            type: 'concierge.game',
            ts: new Date().toISOString(),
            source: self.id,
            origin: 'internal',
            ephemeral: true,
            senderKey: 'concierge.game-companion',
            text: lines.join('\n'),
            ...(blobs ? { blobs } : {}),
            meta: { process: fg.process, title: fg.title, screenshot: screenshotTaken, trigger },
          },
          { trigger: 'flush' },
        );
        self.markCompanionEventPushed('game');
        self.recordScreen(fg.title || fg.process);
        self.lastGameKey = gameKey;
        self.lastGameCommentAt = Date.now();
        self.lastGameSample = sample;
      } catch {
        self.lastGameKey = '';
        self.lastGameCommentAt = 0;
      }
    } finally {
      if (claimed) self.setCompanionPreparing('game', false);
      self.gamePolling = false;
      if (self.host && self.settings.gameCompanion && !self.isConversationBusy()) {
        const fast = activeGame && self.settings.companionScreen;
        self.scheduleGameCompanion(fast ? GAME_ACTIVE_POLL_INTERVAL_MS : GAME_POLL_INTERVAL_MS);
      }
    }
  }

export function clearAwayTimerImpl(self: ConciergeWorld): void {
    if (self.awayTimer) {
      clearTimeout(self.awayTimer);
      self.awayTimer = null;
    }
  }

export function scheduleAwayWatcherImpl(self: ConciergeWorld, delayMs = AWAY_POLL_INTERVAL_MS): void {
    self.clearAwayTimer();
    if (!self.host || !self.settings.awayGreeting) return;
    const timer = setTimeout(() => {
      self.awayTimer = null;
      void self.pollAwayGreeting();
    }, Math.max(1_000, delayMs));
    timer.unref?.();
    self.awayTimer = timer;
  }

export async function pollAwayGreetingImpl(self: ConciergeWorld): Promise<void> {
    try {
      if (!self.host || !self.settings.awayGreeting) return;
      let idleSeconds: number;
      try {
        idleSeconds = await self.desktop.idleSeconds();
      } catch {
        return;
      }
      const idleMs = idleSeconds * 1000;
      if (idleMs >= AWAY_AFTER_MS) {
        // 离开中：离开开始时间 = 现在 - 空闲时长（即最后一次键鼠输入的时刻）。
        if (self.awaySince === 0) self.awaySince = Date.now() - idleMs;
        return;
      }
      if (self.awaySince === 0) return;
      const awayMs = Date.now() - self.awaySince;
      self.awaySince = 0;
      if (awayMs < AWAY_GREET_AFTER_MS) return;
      if (self.isConversationBusy() || self.preparingKinds.size > 0) return;
      if (Date.now() - self.lastAwayGreetingAt < 60_000) return;
      await self.pushAwayGreeting(Math.max(1, Math.round(awayMs / 60_000)));
    } finally {
      if (self.host && self.settings.awayGreeting) self.scheduleAwayWatcher(AWAY_POLL_INTERVAL_MS);
    }
  }

export async function pushAwayGreetingImpl(self: ConciergeWorld, awayMinutes: number): Promise<void> {
    if (!self.host) return;
    const lines = [
      `【久别回来】${self.userLabel()}离开电脑约 ${awayMinutes} 分钟，刚刚回来（检测到鼠标/键盘活动）。像在旁边等着的朋友一样，自然地打个招呼或关心一句（一两句，简短口语、带点情绪）；不要问“你刚才去哪了”这种审问式的话，也别说“检测到你回来了/系统检测到”。`,
      '同一次输出里把 pet_say（随口说一两句）和 end_turn 两个工具调用一起给出，别分两轮。',
      self.replyLanguageRule('welcome'),
      '不要提这条提醒。',
    ];
    try {
      await self.host.pushEvent(
        {
          type: 'concierge.welcome',
          ts: new Date().toISOString(),
          source: self.id,
          origin: 'internal',
          ephemeral: true,
          senderKey: 'concierge.away-greeting',
          text: lines.join('\n'),
          meta: { awayMinutes },
        },
        { trigger: 'flush' },
      );
      self.lastAwayGreetingAt = Date.now();
    } catch {
      // Best-effort; the next return will try again.
    }
  }
