/** scene-watcher：自动识别前台场景（游戏 / 视频 / 直播 / 音乐），并让各陪聊模块按场景自动切换。 */
import type { ConciergeWorld } from './world.ts';

import { classifyForegroundScene, sceneLabel, sceneModeName, type SceneInfo, type SceneKind } from './scene.ts';
import { SCENE_POLL_INTERVAL_MS } from './constants.ts';

/** 直播窗口评论是否该工作：直播场景读评论；其他场景保持原来的后台行为；游戏 / 视频 / 音乐场景让位给对应陪聊。 */
export function sceneAllowsLiveWindow(kind: SceneKind): boolean {
  return kind === 'live' || kind === 'other';
}

export function clearSceneTimerImpl(self: ConciergeWorld): void {
  if (self.sceneTimer) {
    clearTimeout(self.sceneTimer);
    self.sceneTimer = null;
  }
}

/** 按场景自动识别开关启动 / 停止轮询；关掉时清空当前场景，各模块恢复原来的判定方式。 */
export function syncSceneWatcherImpl(self: ConciergeWorld): void {
  if (!self.host || !self.settings.sceneAuto) {
    self.clearSceneTimer();
    self.currentScene = null;
    self.lastSceneKey = '';
    return;
  }
  self.scheduleSceneWatcher(300);
}

export function scheduleSceneWatcherImpl(self: ConciergeWorld, delayMs = SCENE_POLL_INTERVAL_MS): void {
  self.clearSceneTimer();
  if (!self.host || !self.settings.sceneAuto) return;
  const timer = setTimeout(() => {
    self.sceneTimer = null;
    void self.pollSceneWatcher().finally(() => {
      if (self.host && self.settings.sceneAuto) self.scheduleSceneWatcher(SCENE_POLL_INTERVAL_MS);
    });
  }, Math.max(100, delayMs));
  timer.unref?.();
  self.sceneTimer = timer;
}

export async function pollSceneWatcherImpl(self: ConciergeWorld): Promise<void> {
  if (!self.host || !self.settings.sceneAuto || self.scenePolling) return;
  self.scenePolling = true;
  try {
    let fg = null;
    try {
      fg = await self.desktop.readForegroundState();
    } catch {
      // 桌面桥一时读不到（超时 / 重启中）：保留上一个场景，别把读取失败当成切到了「其他」。
      return;
    }
    if (!self.host || !self.settings.sceneAuto) return;
    const liveKey = fg && fg.active ? self.foregroundLiveKey(fg.process, fg.title || '') : '';
    const next = classifyForegroundScene(fg, { liveKey, recentMediaKind: self.recentMediaKind });
    const previous = self.currentScene;
    self.currentScene = next;
    if (next.key === self.lastSceneKey) return;
    self.lastSceneKey = next.key;
    applySceneChangeImpl(self, previous, next);
  } finally {
    self.scenePolling = false;
  }
}

/** 场景发生变化时：让旧模式的自动朗读作废、清掉旧直播评论状态，并立刻调度新场景对应的陪聊模块。 */
export function applySceneChangeImpl(self: ConciergeWorld, previous: SceneInfo | null, next: SceneInfo): void {
  const prevKind: SceneKind = previous?.kind ?? 'other';
  if (prevKind === next.kind) return;
  // 换场景：上个场景还在排队 / 正在读的自动陪聊气泡作废，别让旧场景的话串到新模式里（用户自己的互动朗读不动）。
  if (prevKind !== 'other' && next.kind !== 'other') self.dropStaleSpeechForSwitch();
  // 离开直播场景：丢掉旧评论跟踪和待发窗口评论，回来重新做基线，别把离开前的评论当成新的。
  if (prevKind === 'live' && next.kind !== 'live') {
    self.resetLiveCaptureState();
    self.liveWindowStatus = 'paused';
  }
  switch (next.kind) {
    case 'live':
      // 立刻去跟随 / 绑定前台的直播窗口并读评论，不等下一轮 1.5–5 秒。
      self.scheduleLiveWindowWatcher(100);
      break;
    case 'video':
      // 陪看 / 整屏弹幕尽快跟上；直播窗口评论由场景门控让位。
      self.scheduleMediaCompanion(100);
      self.scheduleDanmakuWatcher(600);
      break;
    case 'music':
      self.scheduleMediaCompanion(100);
      break;
    case 'game':
      self.scheduleGameCompanion(100);
      break;
    default:
      break;
  }
}

/** 给 Coo 的 concierge_media(action=scene) 结果：当前前台是什么场景、对应哪种陪聊模式。 */
export function sceneSummaryImpl(self: ConciergeWorld): string {
  if (!self.settings.sceneAuto) {
    return '场景自动识别已关闭：Coo 不会按前台应用自动切换陪聊模式；需要时可用 action=now_playing 看正在播放什么。';
  }
  const scene = self.currentScene;
  if (!scene || scene.kind === 'other') {
    return `当前场景：其他${scene?.label ? `（前台是「${scene.label}」）` : ''}；没有对应的自动陪聊，听声和主动搭话照常。`;
  }
  return `当前场景：${sceneLabel(scene.kind)}「${scene.label}」${scene.process ? `（程序 ${scene.process}）` : ''}；对应模式：${sceneModeName(scene.kind)}。`;
}
