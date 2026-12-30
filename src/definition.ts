import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { CONCIERGE_DEFAULTS, type ConciergeConfigSection } from './config.ts';
import { CONCIERGE_TOOL_DECLS, ConciergeWorld } from './world.ts';

export const CONCIERGE: WorldDefinition<ConciergeConfigSection> = {
  id: 'concierge',
  label: 'Concierge',
  defaults: () => ({ ...CONCIERGE_DEFAULTS }),
  create: (ctx) =>
    new ConciergeWorld({
      dataDir: ctx.dataDir,
      secret: (name) => ctx.secret(name),
      storeSecret: (name, value) => ctx.storeSecret(name, value),
    }),
  describe: {
    tools: describeTools(CONCIERGE_TOOL_DECLS, {
      concierge_search: {
        zh: '在记忆和知识库里按关键词查一查。',
        en: 'Searches the memories and knowledge base by keyword.',
      },
      concierge_remember: {
        zh: '记下一条关于用户的事实或偏好。',
        en: 'Saves one fact or preference about the user.',
      },
      concierge_add_knowledge: {
        zh: '把一份完整资料存进知识库。',
        en: 'Adds a complete document to the knowledge base.',
      },
    }),
    events: [
      {
        type: 'concierge.recall',
        description: {
          zh: '自动回忆：每轮结束后按最后一句用户消息预取的记忆/资料线索，搭下一批投递。',
          en: 'Auto-recall: memory/knowledge clues retrieved from the last user message after a turn, piggybacking on the next batch.',
        },
        trigger: 'piggyback',
      },
      {
        type: 'concierge.danmaku',
        description: {
          zh: '自动挑弹幕/直播评论：绑定的直播窗口（或前台抖音画面）里新出现的弹幕/评论候选；陪看开着时递给 Coo，由它自己挑一两条接话。',
          en: 'Auto-picked danmaku/live comments: fresh candidates from the bound live window (or the foreground Douyin screen); delivered to Coo while watching together so it picks one or two to answer by itself.',
        },
        trigger: 'flush',
      },
      {
        type: 'concierge.media',
        description: {
          zh: '陪听陪看：换歌/换视频/换直播，或同一段视频/直播画面明显变化时，把标题、进度、歌词和当前画面截图递给 Coo。',
          en: 'Watch/listen companion: when the song/video/live stream changes, or the picture of the current video changes noticeably, hands Coo the title, position, lyrics and a fresh screenshot.',
        },
        trigger: 'flush',
      },
      {
        type: 'concierge.heard',
        description: {
          zh: '陪听：系统环回收到的声音转成文字后递给 Coo，附当前媒体信息和最近的实时画面截图。',
          en: 'Hearing: a phrase captured from system audio, transcribed and handed to Coo with the current media context and the latest real-time screen frame.',
        },
        trigger: 'flush',
      },
      {
        type: 'concierge.game',
        description: {
          zh: '游戏陪玩：前台全屏应用画面明显变化（或静帧兜底）时抓图递给 Coo，由它看画面判断是不是真的在游戏里。',
          en: 'Game companion: when a fullscreen app is in the foreground, a fresh screenshot is handed to Coo on noticeable screen changes (or as a fallback glance) so it can tell whether this is really gameplay.',
        },
        trigger: 'flush',
      },
      {
        type: 'concierge.scene',
        description: {
          zh: '场景变化提示：离开游戏等场景后，随下一批附带的背景信息，提醒 Coo 当前已经不在游戏里。',
          en: 'Scene change note: background info piggybacked on the next batch after leaving a game, so Coo knows the game is over.',
        },
        trigger: 'piggyback',
      },
      {
        type: 'concierge.welcome',
        description: {
          zh: '久别回来问候：用户离开电脑超过约 10 分钟后回来动了鼠标/键盘，递给 Coo 让它主动打个招呼。',
          en: 'Welcome back: after the user has been away for more than about 10 minutes and returns (mouse/keyboard activity), Coo is asked to greet them.',
        },
        trigger: 'flush',
      },
      {
        type: 'concierge.self',
        description: {
          zh: '主动搭话（自主发言）：安静一阵后叫醒 Coo，附上心情、最近一起做过的事、最近看过的画面（可带一张当前屏幕截图），由它自己决定开不开口。',
          en: 'Proactive self-talk: after a quiet stretch, wakes Coo with its mood, recent moments and recently seen screens (optionally a screenshot) and lets it decide whether to speak.',
        },
        trigger: 'flush',
      },
      {
        type: 'concierge.rhythm',
        description: {
          zh: '作息：按睡觉时段睡醒后叫醒 Coo（带昨晚的梦和心情），让它自己决定要不要打个招呼。',
          en: 'Rhythm: wakes Coo after its sleep window with the last dream and mood, letting it decide whether to greet the user.',
        },
        trigger: 'flush',
      },
    ],
  },
};
