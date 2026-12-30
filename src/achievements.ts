/** 主动陪伴成就：只根据生活状态里的累计数据计算，供面板和 Coo 的解锁互动共用。 */
import type { LifeState } from './store.ts';

export interface AchievementDef {
  id: string;
  title: string;
  target: number;
  value(life: LifeState, now?: number): number;
}

export interface AchievementState {
  id: string;
  title: string;
  target: number;
  value: number;
  unlocked: boolean;
}

export function daysTogether(life: Pick<LifeState, 'firstSeenAt'>, now = Date.now()): number {
  const first = Number(life.firstSeenAt) || 0;
  if (first <= 0) return 1;
  return Math.max(1, Math.floor((now - first) / 86_400_000) + 1);
}

export function achievementDefs(): AchievementDef[] {
  return [
    { id: 'bond10', title: '有点熟了', target: 10, value: (life) => life.bond ?? 0 },
    { id: 'bond30', title: '眼熟', target: 30, value: (life) => life.bond ?? 0 },
    { id: 'bond100', title: '朋友', target: 100, value: (life) => life.bond ?? 0 },
    { id: 'bond300', title: '老熟人', target: 300, value: (life) => life.bond ?? 0 },
    { id: 'spoke1', title: '第一次主动开口', target: 1, value: (life) => life.proactiveSpokeCount ?? 0 },
    { id: 'spoke10', title: '主动开口 10 次', target: 10, value: (life) => life.proactiveSpokeCount ?? 0 },
    { id: 'shared5', title: '一起做过 5 件事', target: 5, value: (life) => life.sharedCount ?? 0 },
    { id: 'shared25', title: '一起做过 25 件事', target: 25, value: (life) => life.sharedCount ?? 0 },
    { id: 'days7', title: '陪伴 7 天', target: 7, value: (life, now) => daysTogether(life, now) },
    { id: 'days30', title: '陪伴 30 天', target: 30, value: (life, now) => daysTogether(life, now) },
    { id: 'audio1', title: '一起听过歌', target: 1, value: (life) => life.activityCounts?.audio ?? 0 },
    { id: 'media1', title: '一起看过视频/直播', target: 1, value: (life) => life.activityCounts?.media ?? 0 },
    { id: 'game1', title: '一起玩过游戏', target: 1, value: (life) => life.activityCounts?.game ?? 0 },
    { id: 'danmaku1', title: '一起看过弹幕', target: 1, value: (life) => life.activityCounts?.danmaku ?? 0 },
    { id: 'touch5', title: '被摸摸/拎起 5 次', target: 5, value: (life) => life.activityCounts?.touch ?? 0 },
    { id: 'touch25', title: '被摸摸/拎起 25 次', target: 25, value: (life) => life.activityCounts?.touch ?? 0 },
  ];
}

export function achievementState(life: LifeState, now = Date.now()): AchievementState[] {
  return achievementDefs().map((item) => {
    const value = Math.max(0, Number(item.value(life, now)) || 0);
    return { id: item.id, title: item.title, target: item.target, value, unlocked: value >= item.target };
  });
}
