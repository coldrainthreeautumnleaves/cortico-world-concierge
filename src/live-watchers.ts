/** live-watchers：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { join } from 'node:path';

import { type LiveWindowBinding } from './store.ts';

import { type ForegroundState } from './game.ts';

import { danmakuAuthorNames, filterMovingScreenDanmaku, likelyDanmakuLine, ocrImageBytes } from './ocr.ts';
import { LiveWindowWorker, type LiveWindowInfo, type LiveWindowTarget } from './live-capture.ts';
import { defaultLiveCropForWindow, detectLiveEndedPage, formatLiveCommentLine, liveKindLabel, normalizeLiveText, pickLiveWindowCandidate, weightOfLiveComment } from './live-comments.ts';
import { foregroundLiveKeyOf } from './scene.ts';
import { sceneAllowsLiveWindow } from './scene-watcher.ts';

import { DANMAKU_POLL_INTERVAL_MS, DANMAKU_SEEN_TTL_MS, DANMAKU_PENDING_MAX, DANMAKU_PUSH_MAX, DANMAKU_FRESH_MS, DANMAKU_MOTION_STEP, DANMAKU_MOTION_PREV_TTL_MS, DANMAKU_VIDEO_POLL_INTERVAL_MS, LIVE_WINDOW_PENDING_FRESH_MS, SELF_ON_SCREEN_RULE } from './constants.ts';

export function clearDanmakuTimerImpl(self: ConciergeWorld): void {
    if (self.danmakuTimer) {
      clearTimeout(self.danmakuTimer);
      self.danmakuTimer = null;
    }
  }

export function scheduleDanmakuWatcherImpl(self: ConciergeWorld, delayMs = DANMAKU_POLL_INTERVAL_MS): void {
    self.clearDanmakuTimer();
    if (!self.host) return;
    const timer = setTimeout(() => {
      self.danmakuTimer = null;
      void self.pollDanmakuWatcher().finally(() => {
        if (self.host) self.scheduleDanmakuWatcher(self.danmakuNextDelayMs());
      });
    }, Math.max(1_000, delayMs));
    timer.unref?.();
    self.danmakuTimer = timer;
  }

export function danmakuNextDelayMsImpl(self: ConciergeWorld): number {
    if (self.proactivity() === 'quiet') {
      return self.danmakuFastPoll ? DANMAKU_VIDEO_POLL_INTERVAL_MS : DANMAKU_POLL_INTERVAL_MS;
    }
    if (self.pendingDanmaku.length > 0) {
      const now = Date.now();
      const hasFresh = self.pendingDanmaku.some((item) => now - item.lastSeen <= DANMAKU_FRESH_MS);
      if (!hasFresh) return DANMAKU_POLL_INTERVAL_MS;
      if (self.isConversationBusy()) return 2_000;
      if (self.preparingKinds.has('danmaku')) return 1_500;
      const remaining = self.holdRemainingMs('danmaku', now);
      if (remaining > 0) return Math.max(1_000, remaining + 250);
      return 1_500;
    }
    return self.danmakuFastPoll ? DANMAKU_VIDEO_POLL_INTERVAL_MS : DANMAKU_POLL_INTERVAL_MS;
  }

export function resetDanmakuWatcherStateImpl(self: ConciergeWorld): void {
    self.danmakuPrimed = false;
    self.danmakuPausedAt = 0;
    self.danmakuFastPoll = false;
    self.floatingPrev.clear();
    self.floatingSourceKey = '';
    self.danmakuSeen.clear();
    self.recentDanmakuAuthors.clear();
    self.pendingDanmaku = self.pendingDanmaku.filter((item) => item.source === 'window');
  }

export function recordSelfSpeechFromTapImpl(self: ConciergeWorld, event: unknown): void {
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string; arguments?: unknown };
    };
    if (streamEvent.type !== 'response.output_item.done') return;
    const item = streamEvent.item;
    if (!item || item.type !== 'function_call' || item.name !== 'pet_say') return;
    let args: { script?: unknown };
    try {
      args =
        typeof item.arguments === 'string' ? (JSON.parse(item.arguments) as { script?: unknown }) : {};
    } catch {
      return;
    }
    if (typeof args.script !== 'string') return;
    const cleaned = self.cleanAssistantText(args.script);
    const key = cleaned.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase();
    if (key.length < 4) return;
    self.recentSelfSpeech.push({ key, at: Date.now() });
    while (self.recentSelfSpeech.length > 14) self.recentSelfSpeech.shift();
    // Coo 刚回完直播间评论：把这句话写回对应弹幕记忆的「你回过」。
    const replyNow = Date.now();
    self.liveReplyTargets = self.liveReplyTargets.filter((entry) => replyNow - entry.at < 120_000);
    if (self.liveReplyTargets.length > 0 && cleaned) {
      for (const target of self.liveReplyTargets) {
        if (target.id) {
          self.liveMemory.attachReply({ id: target.id, sender: target.sender, text: target.text }, cleaned);
        }
      }
      self.liveReplyTargets = [];
    }
  }

export function prunePendingAutoRemarksImpl(self: ConciergeWorld, now = Date.now()): void {
    for (const [kind, pending] of [...self.pendingAutoRemarks]) {
      if (now - pending.pushedAt > 45_000) self.pendingAutoRemarks.delete(kind);
    }
  }

export function trackAutoRemarkFromTapImpl(self: ConciergeWorld, event: unknown): void {
    if (self.pendingAutoRemarks.size === 0) return;
    const streamEvent = event as {
      type?: string;
      item?: { type?: string; name?: string };
    };
    if (streamEvent.type !== 'response.output_item.done') return;
    const item = streamEvent.item;
    if (!item || item.type !== 'function_call') return;
    const now = Date.now();
    self.prunePendingAutoRemarks(now);
    if (self.pendingAutoRemarks.size === 0) return;
    // 用户在聊天：这一轮的 pet_say / end_turn 属于用户，不要算到之前自动陪聊的头上。
    if (!self.turnIsAuto()) return;
    if (item.name === 'pet_say' || item.name === 'pet_ask') {
      for (const [kind, pending] of self.pendingAutoRemarks) {
        pending.spoke = true;
        if (kind !== 'self') self.lastRemarkAt[kind] = now;
      }
      return;
    }
    if (item.name !== 'end_turn') return;
    for (const [kind, pending] of [...self.pendingAutoRemarks]) {
      if (kind === 'self') {
        self.settleProactiveResult(pending.spoke, now);
      } else if (!pending.spoke) {
        self.lastRemarkAt[kind] = 0;
      }
      self.pendingAutoRemarks.delete(kind);
    }
  }

export function isSelfSpeechFragmentImpl(self: ConciergeWorld, key: string): boolean {
    if (key.length < 5) return false;
    const now = Date.now();
    while (self.recentSelfSpeech.length > 0 && now - self.recentSelfSpeech[0]!.at > 5 * 60_000) {
      self.recentSelfSpeech.shift();
    }
    for (const entry of self.recentSelfSpeech) {
      if (entry.key.includes(key)) return true;
      if (entry.key.length >= 8 && key.includes(entry.key)) return true;
      if (key.length >= 8) {
        // OCR 可能把个别字认错、把标点读成汉字（如 「」→ 一一、量→0）：按相邻两字的字组重合度判断。
        const bigrams: string[] = [];
        for (let i = 0; i + 1 < key.length; i += 1) bigrams.push(key.slice(i, i + 2));
        let matched = 0;
        for (const gram of bigrams) if (entry.key.includes(gram)) matched += 1;
        if (matched >= 4 && matched / bigrams.length >= 0.45) return true;
      }
    }
    return false;
  }

export async function pollDanmakuWatcherImpl(self: ConciergeWorld): Promise<void> {
    if (self.danmakuPolling) return;
    if (!self.host) return;
    self.danmakuFastPoll = false;
    // 桌宠回应模式选「安静」：不主动搭话，也不截屏 OCR，等切回积极/默认再继续。
    if (self.proactivity() === 'quiet') return;
    if (!self.settings.companionScreen || !self.settings.mediaEnabled || !self.settings.mediaCompanion) {
      self.resetDanmakuWatcherState();
      return;
    }
    if (self.isConversationBusy()) {
      return;
    }
    let fg: ForegroundState | null = null;
    try {
      fg = await self.desktop.readForegroundState();
    } catch {
      return;
    }
    if (!fg || !fg.active) {
      if (self.danmakuPausedAt === 0) self.danmakuPausedAt = Date.now();
      return;
    }
    const proc = fg.process.trim().toLowerCase();
    const title = fg.title || '';
    const isDouyin = proc === 'douyin' || proc.includes('douyin');
    const isBrowser = ['msedge', 'chrome', 'firefox', 'brave', 'opera'].some(
      (name) => proc === name || proc.startsWith(`${name}.`) || proc.startsWith(name),
    );
    // B 站桌面端（进程 哔哩哔哩/bilibili）：看视频时前台飘屏弹幕走这里；「直播间」窗口交给绑定窗口那条路。
    const isBiliApp =
      /哔哩哔哩|bilibili/.test(proc) && !/直播间|直播姬|直播伴侣|桌面端直播/.test(title);
    const browserVideo = isBrowser && /抖音|douyin|tiktok|bilibili|哔哩哔哩|直播|视频/i.test(title);
    // 浏览器里的 B站视频页（标题含 哔哩哔哩/bilibili 且没有「直播」）：按视频飘屏弹幕处理，哪怕媒体会话误报 live。
    const isBiliBrowserVideo = isBrowser && /哔哩哔哩|bilibili/i.test(title) && !/直播/.test(title);
    const browserLive =
      isBrowser && /直播/.test(title) && /bilibili|哔哩哔哩|抖音|douyin/.test(title);
    // 视频飘屏模式（B站桌面端主窗口 / B站浏览器视频页 / 抖音录播等）：弹幕必须“动起来”才算，字幕和画面文字不接。
    const liveMode = !isBiliApp && !isBiliBrowserVideo && (self.recentMediaKind === 'live' || browserLive);
    const videoMotionMode =
      isBiliApp ||
      isBiliBrowserVideo ||
      (isDouyin && self.recentMediaKind === 'video') ||
      (browserVideo && !browserLive && self.recentMediaKind !== 'live' && !isDouyin);
    if (!isDouyin && !browserVideo && !isBiliApp) {
      if (self.danmakuPausedAt === 0) self.danmakuPausedAt = Date.now();
      return;
    }
    // 绑定了直播窗口时：前台是视频内容（B站主窗口看视频 / 抖音录播 / 浏览器视频）仍允许前台飘屏弹幕；
    // 前台是直播窗口（正在看直播）时交给绑定窗口的评论区，避免同一段直播读两遍。
    const isVideoForeground =
      isBiliApp ||
      isBiliBrowserVideo ||
      (isDouyin && self.recentMediaKind === 'video') ||
      (browserVideo && self.recentMediaKind !== 'live' && !isDouyin);
    if (self.liveWindowActive() && !isVideoForeground) return;
    if (self.danmakuPausedAt > 0) {
      if (Date.now() - self.danmakuPausedAt > 30_000) self.resetDanmakuWatcherState();
      self.danmakuPausedAt = 0;
    }
    self.danmakuPolling = true;
    try {
      const frame = await self.captureScreenFrame(1600);
      let ocr;
      try {
        ocr = await ocrImageBytes(frame.bytes, 'jpg');
      } catch {
        return;
      }
      const now = Date.now();
      for (const [key, at] of self.danmakuSeen) {
        if (now - at > DANMAKU_SEEN_TTL_MS) self.danmakuSeen.delete(key);
      }
      for (const [name, at] of self.recentDanmakuAuthors) {
        if (now - at > 180_000) self.recentDanmakuAuthors.delete(name);
      }
      for (const name of danmakuAuthorNames(ocr.lines)) self.recentDanmakuAuthors.set(name, now);
      const keyOf = (text: string) => text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase();
      const authorNames = [...self.recentDanmakuAuthors.keys()];
      const rawCandidates = ocr.lines
        .filter((line) =>
          likelyDanmakuLine(line, { live: liveMode }),
        )
        .filter((line) => !authorNames.some((name) => line.text.includes(name)))
        .filter((line) => !self.isSelfSpeechFragment(keyOf(line.text)));
      let candidates = rawCandidates;
      if (videoMotionMode) {
        const sourceKey = `${proc}|${title}`;
        if (self.floatingSourceKey !== sourceKey) {
          self.floatingSourceKey = sourceKey;
          self.floatingPrev.clear();
          self.danmakuSeen.clear();
          self.danmakuPrimed = false;
        }
        self.danmakuFastPoll = true;
        const tracked = filterMovingScreenDanmaku(self.floatingPrev, rawCandidates, now, {
          step: DANMAKU_MOTION_STEP,
          ttlMs: DANMAKU_MOTION_PREV_TTL_MS,
        });
        self.floatingPrev = tracked.current;
        candidates = tracked.moved;
      } else {
        self.floatingPrev.clear();
        self.floatingSourceKey = '';
      }
      if (!self.danmakuPrimed) {
        // 第一次扫描只建立当前屏幕的基线，避免把已有的界面字/视频标题当新弹幕。
        for (const line of candidates) self.danmakuSeen.set(keyOf(line.text), now);
        self.danmakuPrimed = true;
        return;
      }
      for (const line of candidates) {
        const key = keyOf(line.text);
        if (self.danmakuSeen.has(key)) {
          self.danmakuSeen.set(key, now);
          const existing = self.pendingDanmaku.find((item) => keyOf(item.text) === key);
          if (existing) existing.lastSeen = now;
          continue;
        }
        self.danmakuSeen.set(key, now);
        if (!self.pendingDanmaku.some((item) => keyOf(item.text) === key)) {
          self.pendingDanmaku.push({
            text: line.text,
            zone: line.x >= 600 ? '偏右' : line.y <= 220 ? '上部' : '中部',
            lastSeen: now,
          });
        }
      }
      self.pendingDanmaku = self.pendingDanmaku.filter(
        (item) =>
          item.source === 'window'
            ? now - item.lastSeen <= LIVE_WINDOW_PENDING_FRESH_MS
            : now - item.lastSeen <= DANMAKU_FRESH_MS && !self.isSelfSpeechFragment(keyOf(item.text)),
      );
      while (self.pendingDanmaku.length > DANMAKU_PENDING_MAX) self.pendingDanmaku.shift();
      if (self.pendingDanmaku.length === 0) return;
      await self.deliverPendingDanmaku('screen');
    } catch {
      // Screen/OCR failures are best-effort; the next poll will try again.
    } finally {
      self.danmakuPolling = false;
    }
  }

export async function deliverPendingDanmakuImpl(self: ConciergeWorld, source: 'screen' | 'window'): Promise<void> {
    if (self.pendingDanmaku.length === 0) return;
    if (
      self.proactivity() === 'quiet' ||
      self.isConversationBusy() ||
      self.preparingKinds.has('danmaku') ||
      self.holdRemainingMs('danmaku') > 0 ||
      !self.host ||
      !self.settings.mediaCompanion
    ) {
      return;
    }
    const windowMode = source === 'window';
    // 窗口评论按权重大的先答、同权先出现的先说；屏幕弹幕保持原来的最新几条。
    const picks = windowMode
      ? [...self.pendingDanmaku]
          .sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1) || a.lastSeen - b.lastSeen)
          .slice(0, DANMAKU_PUSH_MAX)
      : self.pendingDanmaku.slice(-DANMAKU_PUSH_MAX);
    if (picks.length === 0) return;
    const picked = new Set(picks);
    self.pendingDanmaku = self.pendingDanmaku.filter((item) => !picked.has(item));
    const visionFrame =
      self.settings.companionScreen &&
      self.host.modelFacts.accepts('image/jpeg') &&
      self.recentVisionFrame &&
      self.recentVisionFrame.seq !== self.lastVisionSeqForDanmaku &&
      Date.now() - self.recentVisionFrame.at < 30_000
        ? self.recentVisionFrame
        : null;
    self.setCompanionPreparing('danmaku', true);
    try {
      await self.host.pushEvent(
        {
              type: 'concierge.danmaku',
              ts: new Date().toISOString(),
              source: self.id,
              origin: 'external',
          ephemeral: true,
          senderKey: 'concierge.danmaku-watch',
          text: [
            windowMode ? '【陪看 · 直播间评论】' : '【陪看 · 屏幕弹幕（OCR）】',
            windowMode
              ? '刚刚直播间评论区新出现的评论（从绑定的直播窗口读取，本机 OCR，可能有错字；括号里是类型和回复权重，权重大的先说，权重 0 的已过滤）：'
              : '刚刚还在屏幕上的新弹幕候选（本机 OCR，可能有错，也可能混有界面文字/字幕）：',
            ...picks.map(
              (item) =>
                `- ${item.text}（${item.zone}${windowMode && item.weight !== undefined ? `，权重 ${item.weight}` : ''}）`,
            ),
            windowMode
              ? '自己从里面挑 1–2 条像真评论、有意思的接一句、吐槽或回一下，不要全念；礼物/关注通知不是普通聊天，按内容决定要不要提一句；读不通就别念、别编。同一次输出里同时给出 pet_say 和 end_turn；别每句都用固定句式，「喵呜」只是偶尔用。不要说“OCR/检测到弹幕/屏幕上有弹幕”。'
              : '自己从里面挑 1–2 条像真弹幕、有意思的接一句、吐槽或回一下，不要全念；界面按钮、设置项、系统提示、视频字幕不要当弹幕；如果都不像弹幕或读不通（只调用 end_turn）。同一次输出里同时给出 pet_say 和 end_turn；别每句都用固定句式，「喵呜」只是偶尔用。不要说“OCR/检测到弹幕/屏幕上有弹幕”。',
            self.replyLanguageRule('danmaku'),
            visionFrame
              ? `已附当前屏幕画面（实时画面分析抓拍）：可结合画面理解弹幕/评论里的语境，但别做画面解说，也别把画面里的字幕/界面文字当成弹幕。${SELF_ON_SCREEN_RULE}`
              : '',
          ].join('\n'),
          ...(visionFrame
            ? {
                blobs: [
                  {
                    bytes: visionFrame.bytes,
                    mime: 'image/jpeg',
                    name: 'concierge-danmaku-screen.jpg',
                    fallbackText: '当前屏幕截图（实时画面分析）。',
                  },
                ],
              }
            : {}),
          meta: {
            lines: picks.map((item) => item.text),
            source,
            ...(visionFrame ? { screenshot: true } : {}),
            ...(windowMode
              ? {
                  items: picks.map((item) => ({
                    id: item.id,
                    sender: item.sender,
                    text: item.body,
                    kind: item.kind,
                    weight: item.weight,
                  })),
                }
              : {}),
          },
        },
    { trigger: 'flush' },
  );
  self.markCompanionEventPushed('danmaku');
  if (visionFrame) self.lastVisionSeqForDanmaku = visionFrame.seq;
  if (windowMode) {
        const now = Date.now();
        for (const item of picks) {
          if (item.id && item.sender) {
            self.liveReplyTargets.push({ id: item.id, sender: item.sender, text: item.body ?? '', at: now });
          }
          if (item.id) {
            const row = self.liveRows.find((entry) => entry.id === item.id);
            if (row) row.delivered = true;
          }
        }
        self.liveReplyTargets = self.liveReplyTargets.filter((entry) => now - entry.at < 120_000).slice(-12);
      }
    } finally {
      self.setCompanionPreparing('danmaku', false);
    }
  }

export function ensureLiveWorkerImpl(self: ConciergeWorld): LiveWindowWorker {
    if (!self.liveWorker) self.liveWorker = new LiveWindowWorker();
    return self.liveWorker;
  }

export async function autoBindLiveWindowImpl(self: ConciergeWorld, previous: LiveWindowBinding | null): Promise<LiveWindowBinding | null> {
    self.liveAutoForceBind = false;
    let windows: LiveWindowInfo[] = [];
    try {
      windows = await self.ensureLiveWorker().listWindows();
    } catch {
      windows = [];
    }
    const picked = pickLiveWindowCandidate(windows);
    if (!picked) {
      if (self.settings.liveWindow) {
        self.lastLiveCrop = self.settings.liveWindow.crop;
        self.lastLiveKey = `${self.settings.liveWindow.processName}|${self.settings.liveWindow.title}`;
        self.settings = self.store.writeSettings({ liveWindow: null });
      }
      return null;
    }
    return self.saveAutoLiveBinding(picked, previous);
  }

export function saveAutoLiveBindingImpl(self: ConciergeWorld, match: LiveWindowInfo, previous: LiveWindowBinding | null): LiveWindowBinding | null {
    const key = `${match.processName}|${match.title}`;
    const sameAsPrevious = Boolean(previous && `${previous.processName}|${previous.title}` === key);
    const crop = sameAsPrevious
      ? previous!.crop
      : self.lastLiveCrop && self.lastLiveKey === key
        ? self.lastLiveCrop
        : defaultLiveCropForWindow(match.processName, match.title);
    const binding: LiveWindowBinding = {
      hwnd: match.hwnd,
      pid: match.pid,
      processName: match.processName,
      title: match.title,
      startTime: match.startTime,
      crop,
    };
    self.lastLiveCrop = crop;
    self.lastLiveKey = key;
    self.settings = self.store.writeSettings({ liveWindow: binding });
    self.resetLiveCaptureState();
    self.liveWindowStatus = 'baseline';
    return self.settings.liveWindow;
  }

export function foregroundLiveKeyImpl(self: ConciergeWorld, processName: string, title: string): string {
    // 统一走 scene.ts 的纯函数，场景识别和直播窗口跟随共用同一套判定。
    return foregroundLiveKeyOf(processName, title);
  }

export function foregroundIsVideoContentImpl(self: ConciergeWorld, fg: ForegroundState): boolean {
    const proc = fg.process.trim().toLowerCase();
    const title = fg.title || '';
    if (self.foregroundLiveKey(fg.process, title)) return false;
    if (/哔哩哔哩|bilibili/.test(proc)) return true;
    const isBrowser = ['msedge', 'chrome', 'firefox', 'brave', 'opera'].some(
      (name) => proc === name || proc.startsWith(`${name}.`) || proc.startsWith(name),
    );
    if (isBrowser && /哔哩哔哩|bilibili|抖音|douyin|视频|video/i.test(title)) return true;
    if (/douyin/.test(proc) && self.recentMediaKind === 'video') return true;
    return false;
  }

export async function followForegroundLiveWindowImpl(self: ConciergeWorld, fg: ForegroundState | null, current: LiveWindowBinding | null): Promise<LiveWindowBinding | null> {
    if (!fg || !fg.active) return null;
    const title = fg.title || '';
    if (!self.foregroundLiveKey(fg.process, title)) return null;
    const proc = fg.process.trim().toLowerCase();
    if (current && current.processName.toLowerCase() === proc && current.title === title) return null;
    let windows: LiveWindowInfo[] = [];
    try {
      windows = await self.ensureLiveWorker().listWindows();
    } catch {
      return null;
    }
    const match = windows.find(
      (win) =>
        !win.minimized &&
        win.processName.toLowerCase() === proc &&
        (win.title === title || (Boolean(win.title) && (win.title.includes(title) || title.includes(win.title)))),
    );
    if (!match) return null;
    return self.saveAutoLiveBinding(match, null);
  }

export function resetLiveCaptureStateImpl(self: ConciergeWorld): void {
    self.liveCommentTracker.reset();
    self.pendingDanmaku = self.pendingDanmaku.filter((item) => item.source !== 'window');
    self.liveWindowError = '';
    self.liveWindowLastVisible = [];
    self.liveWindowRawLines = [];
    self.liveEmptyPolls = 0;
    self.liveEnded = false;
    self.liveReplyTargets = [];
    self.liveRows = [];
  }

export function rememberLiveCropImpl(self: ConciergeWorld, binding: LiveWindowBinding | null): void {
    if (!binding) return;
    self.lastLiveCrop = binding.crop;
    self.lastLiveKey = `${binding.processName}|${binding.title}`;
  }

export function clearLiveWindowTimerImpl(self: ConciergeWorld): void {
    if (self.liveWindowTimer) {
      clearTimeout(self.liveWindowTimer);
      self.liveWindowTimer = null;
    }
  }

export function scheduleLiveWindowWatcherImpl(self: ConciergeWorld, delayMs = 1_500): void {
    self.clearLiveWindowTimer();
    if (!self.host) return;
    const timer = setTimeout(() => {
      self.liveWindowTimer = null;
      void self.pollLiveWindowWatcher().finally(() => {
        if (self.host) self.scheduleLiveWindowWatcher(self.liveWindowNextDelayMs());
      });
    }, Math.max(300, delayMs));
    timer.unref?.();
    self.liveWindowTimer = timer;
  }

export function liveWindowNextDelayMsImpl(self: ConciergeWorld): number {
    if (!self.settings.liveWindow) return 5_000;
    if (
      self.liveWindowStatus === 'error' ||
      self.liveWindowStatus === 'paused' ||
      self.liveWindowStatus === 'ended' ||
      self.liveWindowStatus === 'idle'
    ) {
      return self.settings.liveAuto && self.liveWindowStatus === 'idle' ? 3_000 : 5_000;
    }
    return 1_500;
  }

export function isDouyinViewerWindowImpl(self: ConciergeWorld, binding: { processName: string; title: string }): boolean {
    const proc = binding.processName.toLowerCase();
    return (proc === 'douyin' || proc.startsWith('douyin')) && !/直播伴侣|直播姬|livehime|bilibili/i.test(binding.title);
  }

export function liveWindowActiveImpl(self: ConciergeWorld): boolean {
    const binding = self.settings.liveWindow;
    if (!binding) return false;
    if (!self.settings.companionScreen || !self.settings.mediaEnabled || !self.settings.mediaCompanion) return false;
    if (self.isDouyinViewerWindow(binding) && self.recentMediaKind === 'video') return false;
    return true;
  }

export async function pollLiveWindowWatcherImpl(self: ConciergeWorld): Promise<void> {
    if (self.liveWindowPolling) return;
    if (!self.host) return;
    // 桌宠回应模式选「安静」：不主动搭话，也不读取直播窗口评论。
    if (self.proactivity() === 'quiet') {
      self.liveWindowStatus = 'paused';
      return;
    }
    if (
      !self.settings.companionScreen ||
      !self.settings.mediaEnabled ||
      !self.settings.mediaCompanion ||
      !self.settings.liveEnabled
    ) {
      self.liveWindowStatus = 'paused';
      return;
    }
    // 场景自动识别：游戏 / 视频 / 音乐场景下直播窗口评论暂停，让位给对应陪聊模式；直播或其他场景照常。
    if (self.settings.sceneAuto && self.currentScene && !sceneAllowsLiveWindow(self.currentScene.kind)) {
      self.liveWindowStatus = 'paused';
      return;
    }
    if (self.isConversationBusy()) return;
    self.liveWindowPolling = true;
    try {
      let binding = self.settings.liveWindow;
      let fg: ForegroundState | null = null;
      if (self.settings.liveAuto) {
        try {
          fg = await self.desktop.readForegroundState();
        } catch {
          fg = null;
        }
        if (fg && fg.active && self.foregroundIsVideoContent(fg)) {
          self.liveWindowStatus = 'paused';
          return;
        }
        // 傻瓜式跟随：切到另一个直播窗口（如从抖音切到B站直播间）时自动换绑。
        if (fg && fg.active) {
          const followed = await self.followForegroundLiveWindow(fg, binding);
          if (followed) binding = followed;
        }
      }
      // 自动模式下当前绑定如果不是直播窗口（例如之前误绑的 B站主窗口），重新自动挑。
      if (self.settings.liveAuto && binding && !self.liveAutoForceBind && !pickLiveWindowCandidate([binding])) {
        self.liveAutoForceBind = true;
      }
      // 傻瓜式：没绑定、或者绑定的窗口重开/最小化失效时，自动重新找直播窗口并绑定。
      if (self.settings.liveAuto && (!binding || self.liveAutoForceBind)) {
        binding = await self.autoBindLiveWindow(binding);
        if (!binding) {
          self.liveWindowStatus = 'idle';
          self.liveWindowError = '';
          return;
        }
      }
      if (!binding) {
        self.liveWindowStatus = 'idle';
        return;
      }
      if (self.isDouyinViewerWindow(binding) && self.recentMediaKind === 'video') {
        self.liveWindowStatus = 'paused';
        return;
      }
      const target: LiveWindowTarget = {
        hwnd: binding.hwnd,
        pid: binding.pid,
        processName: binding.processName,
        startTime: binding.startTime,
      };
      const shot = await self.ensureLiveWorker().capture(target, binding.crop, { ocr: true });
      const now = Date.now();
      const ocrLines = shot.ocr?.lines ?? [];
      const tracked = self.liveCommentTracker.ingest(ocrLines, now);
      self.liveWindowError = '';
      self.liveWindowLastAt = now;
      self.liveWindowLastVisible = tracked.visible.map(formatLiveCommentLine).slice(-14);
      self.liveWindowRawLines = ocrLines.map((line) => normalizeLiveText(line.text)).slice(0, 40);

      // 抖音观看端：只有看到真正的直播迹象（带昵称的聊天行、礼物/关注/进场，或直播界面提示）才当直播间读；
      // 否则按视频界面处理，不把视频右侧的文字/按钮当直播评论记录或投递（防止视频模式还没识别出来时误读）。
      if (self.isDouyinViewerWindow(binding)) {
        const liveEvidence =
          tracked.visible.some((comment) => comment.sender !== '观众' || comment.kind !== 'chat') ||
          ocrLines.some((line) => /直播中|在线观众|说点什么|发个弹幕|送礼物|关注主播|粉丝团|点亮|直播间|人气榜|小时榜|本场榜/.test(line.text));
        if (!liveEvidence) {
          self.liveWindowStatus = 'paused';
          return;
        }
      }

      // 评论区没有文字/只有界面字时连续两次后做一次整窗 OCR：若是直播结束后的复盘页就暂停并标成 ended。
      const rawEmpty = ocrLines.length === 0;
      const looksEnded = detectLiveEndedPage(ocrLines);
      if (!rawEmpty && !looksEnded) {
        self.liveEmptyPolls = 0;
        self.liveEnded = false;
      } else {
        self.liveEmptyPolls += 1;
        if (looksEnded) self.liveEnded = true;
        if (self.liveEmptyPolls >= 2 && !self.liveEnded) {
          self.liveEmptyPolls = 0;
          try {
            const full = await self.ensureLiveWorker().capture(target, binding.crop, { full: true, ocr: true });
            if (detectLiveEndedPage(full.ocr?.lines ?? [])) self.liveEnded = true;
          } catch {
            // 整窗检查只是辅助判断，失败不影响评论区本身的读取。
          }
        }
      }
      if (self.liveEnded) {
        self.liveWindowStatus = 'ended';
        self.liveCommentTracker.reset();
        self.pendingDanmaku = self.pendingDanmaku.filter((item) => item.source !== 'window');
        return;
      }
      if (tracked.baseline) self.liveWindowStatus = 'baseline';
      else if (rawEmpty) self.liveWindowStatus = 'noText';
      else if (tracked.visible.length === 0) self.liveWindowStatus = 'filtered';
      else self.liveWindowStatus = 'watching';

      self.pendingDanmaku = self.pendingDanmaku.filter(
        (item) =>
          now - item.lastSeen <= (item.source === 'window' ? LIVE_WINDOW_PENDING_FRESH_MS : DANMAKU_FRESH_MS) &&
          !(item.source !== 'window' && self.isSelfSpeechFragment(item.text.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase())),
      );
      const selfNames = self.settings.liveSelfNames
        .split(/[,，\n]/)
        .map((name) => name.trim())
        .filter(Boolean);
      const weights = self.settings.liveWeights;
      for (const comment of tracked.fresh) {
        // 自己的直播间昵称（开播时自己发的评论）不投喂、不记记忆，避免接自己的话。
        if (selfNames.some((name) => name === comment.sender)) continue;
        const weight = weightOfLiveComment(weights, comment.kind);
        const row = {
          id: comment.id ?? `lc-${now}-${self.liveRows.length}`,
          sender: comment.sender,
          text: comment.text,
          kind: comment.kind,
          at: now,
          weight,
        };
        self.liveMemory.add({ id: row.id, sender: row.sender, text: row.text, kind: row.kind, at: now });
        self.liveRows.push(row);
        // 权重 0 的类型（默认是进场）只显示、只记记忆，不交给 Coo。
        if (weight <= 0) continue;
        const text = `${comment.sender}：${comment.text}`;
        if (!self.pendingDanmaku.some((item) => item.source === 'window' && item.id === row.id)) {
          self.pendingDanmaku.push({
            text,
            zone: liveKindLabel(comment.kind),
            lastSeen: now,
            source: 'window',
            weight,
            kind: comment.kind,
            id: row.id,
            sender: comment.sender,
            body: comment.text,
            at: now,
          });
        }
      }
      if (self.liveRows.length > 100) self.liveRows = self.liveRows.slice(-100);
      while (self.pendingDanmaku.length > DANMAKU_PENDING_MAX) self.pendingDanmaku.shift();
      if (self.settings.liveReplyEnabled) await self.deliverPendingDanmaku('window');
    } catch (error) {
      self.liveWindowError = error instanceof Error ? error.message : String(error);
      if (
        self.settings.liveAuto &&
        /WINDOW_STALE|WINDOW_MINIMIZED|WINDOW_IDENTITY|WINDOW_SIZE|invalid window handle/i.test(self.liveWindowError)
      ) {
        // 自动模式下窗口失效不是错误：下次轮询自动找新窗口重新绑定。
        self.liveAutoForceBind = true;
        self.liveWindowStatus = 'idle';
      } else {
        self.liveWindowStatus = 'error';
      }
    } finally {
      self.liveWindowPolling = false;
    }
  }
