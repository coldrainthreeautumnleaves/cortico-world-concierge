/** Concierge：一份全局记忆 + 一个知识库，整个 Coopanion 共用；本地索引 + 自动回忆。 */

import { stat } from 'node:fs/promises';

import { readFileSync } from 'node:fs';

import { join, resolve } from 'node:path';

import type { Language } from 'cortico/core/language.ts';
import type {
  BlobInput,
  OutputTap,
  RunPhase,
  ToolDef,
  ToolOutcome,
  World,
  WorldHost,
  WorldStreamSocket,
  WorldWebUiDecl,
} from 'cortico/core/types.ts';
import { ConciergeStore, type AutoMemoryState, type ConciergeSettings, type LifeState, type LiveWindowBinding, type MemoryEntry, type VectorIndexData } from './store.ts';
import { emotionSummary } from './proactive.ts';
import { type ConciergeIndex, type SearchHits } from './search.ts';
import { type EmbeddingConfig } from './embeddings.ts';
import { DesktopController, type ScreenFrame } from './desktop.ts';
import { type DistillResult } from './auto-distill.ts';
import { stopNowPlayingWatch, type LyricData, type NowPlaying, type SongInfo } from './music.ts';
import { type DanmakuResult, type VideoInfo } from './video.ts';
import { interruptSpeech } from './tts.ts';

import { type ForegroundState, type ScreenSample } from './game.ts';
import { type LoopbackHandle } from './audio.ts';
import { type RecognizedSong } from './recognize.ts';

import { LiveWindowWorker, type LiveCrop, type LiveWindowInfo } from './live-capture.ts';
import { LiveCommentTracker, type LiveCommentKind } from './live-comments.ts';
import { LiveCommentMemory } from './live-memory.ts';
import { ENV_PROMPT_FILE, PANEL_ID, SYSTEM_PANEL_ID, MEDIA_PANEL_ID, VOICE_PANEL_ID, GAME_PANEL_ID, PROACTIVE_PANEL_ID, PROACTIVE_TICK_MS, DANMAKU_POLL_INTERVAL_MS, GAME_POLL_INTERVAL_MS, SCENE_POLL_INTERVAL_MS, AWAY_POLL_INTERVAL_MS } from './constants.ts';
import { isChinese, mediaPollIntervalMs } from './util.ts';
import { CONCIERGE_TOOL_DECLS } from './tools.ts';
import {
  persistAutoMemoryStateImpl,
  clearAutoMemoryTimerImpl,
  scheduleAutoMemoryIdleImpl,
  beginAutoMemoryTurnImpl,
  finishAutoMemoryTurnImpl,
  captureAutoMemoryAssistantFromTapImpl,
  assistantTextFromTapImpl,
  cleanAssistantTextImpl,
  isDuplicateAutoMemoryImpl,
  distillTranscriptImpl,
  runAutoMemoryDigestImpl,
  flushAutoMemorySoonImpl,
  autoMemoryStatusImpl,
} from './auto-memory.ts';
import {
  requireMediaImpl,
  mediaStatusLabelImpl,
  nowPlayingLooksLikeSongImpl,
  nowPlayingKindImpl,
  mediaVideoLikeImpl,
  findNowPlayingLyricsImpl,
  recognizeSongFromAudioImpl,
  formatLyricResultImpl,
  mediaRecognizeSongImpl,
  mediaNowPlayingImpl,
  mediaLyricsImpl,
  mediaToolImpl,
  looksLikeBilibiliImpl,
  formatDanmakuImpl,
  formatVideoResultImpl,
  clearMediaTimerImpl,
  scheduleMediaCompanionImpl,
  syncMediaWatcherImpl,
  readCurrentMediaForCompanionImpl,
  inFlightAutoTurnImpl,
  dropStaleSpeechForSwitchImpl,
  pollMediaCompanionImpl,
  dropAudioForContentSwitchImpl,
  resetMediaContentContextImpl,
  pollMediaVisionFallbackImpl,
  isMusicSessionImpl,
  foregroundVideoContextImpl,
  sessionMatchesForegroundAppImpl,
} from './media-companion.ts';
import {
  audioTranscribeConfigImpl,
  syncAudioListeningImpl,
  startAudioListeningImpl,
  clearAudioPrerollImpl,
  pushAudioPrerollImpl,
  takeAudioPrerollImpl,
  stopAudioListeningImpl,
  transcribeAudioImpl,
  flushAudioChunksImpl,
  ensureVisionFrameForHeardImpl,
  heardMediaContextLinesImpl,
  refreshMediaContextForHeardImpl,
} from './audio-companion.ts';
import {
  clearDanmakuTimerImpl,
  scheduleDanmakuWatcherImpl,
  danmakuNextDelayMsImpl,
  resetDanmakuWatcherStateImpl,
  recordSelfSpeechFromTapImpl,
  prunePendingAutoRemarksImpl,
  trackAutoRemarkFromTapImpl,
  isSelfSpeechFragmentImpl,
  pollDanmakuWatcherImpl,
  deliverPendingDanmakuImpl,
  ensureLiveWorkerImpl,
  autoBindLiveWindowImpl,
  saveAutoLiveBindingImpl,
  foregroundLiveKeyImpl,
  foregroundIsVideoContentImpl,
  followForegroundLiveWindowImpl,
  resetLiveCaptureStateImpl,
  rememberLiveCropImpl,
  clearLiveWindowTimerImpl,
  scheduleLiveWindowWatcherImpl,
  liveWindowNextDelayMsImpl,
  isDouyinViewerWindowImpl,
  liveWindowActiveImpl,
  pollLiveWindowWatcherImpl,
} from './live-watchers.ts';
import {
  clearSceneTimerImpl,
  syncSceneWatcherImpl,
  scheduleSceneWatcherImpl,
  pollSceneWatcherImpl,
  sceneSummaryImpl,
} from './scene-watcher.ts';
import { type SceneInfo } from './scene.ts';
import {
  proactivityImpl,
  effectiveCompanionIntervalMsImpl,
  companionIntervalMsImpl,
  proactiveIntervalMsImpl,
  persistLifeImpl,
  clearProactiveTimerImpl,
  scheduleProactiveTickImpl,
  nextProactiveAtImpl,
  recordMomentImpl,
  recordScreenImpl,
  noteInteractionImpl,
  scanLifeEventsImpl,
  proactiveTickImpl,
  maybeDreamImpl,
  pushRhythmWakeImpl,
  pushProactiveImpl,
  captureProactiveScreenImpl,
  settleProactiveResultImpl,
  replyLanguageRuleImpl,
  markCompanionEventPushedImpl,
  holdRemainingMsImpl,
  companionCooldownActiveImpl,
  setCompanionPreparingImpl,
} from './proactive-companion.ts';
import {
  clearThinkingTimerImpl,
  scheduleThinkingOffImpl,
  looksLikeComplexRequestImpl,
  maybeSwitchThinkingForTurnImpl,
  smartThinkingPortImpl,
  applyHostThinkingImpl,
} from './thinking.ts';
import {
  clearGameTimerImpl,
  scheduleGameCompanionImpl,
  resetGameVisionImpl,
  pollGameCompanionImpl,
  clearAwayTimerImpl,
  scheduleAwayWatcherImpl,
  pollAwayGreetingImpl,
  pushAwayGreetingImpl,
} from './game-companion.ts';
import {
  speakBubbleFromTapImpl,
  enqueueVoiceImpl,
  drainVoiceQueueImpl,
} from './voice.ts';
import {
  panelStateImpl,
  exportStateImpl,
  importPayloadImpl,
  panelInvokeImpl,
} from './panel-api.ts';
import {
  webSearchToolImpl,
  reviewToolImpl,
  searchToolImpl,
  rememberToolImpl,
  addKnowledgeToolImpl,
  imageOutcomeImpl,
  lookToolImpl,
  filesToolImpl,
  controlToolImpl,
  clampIntImpl,
  requireCompanionImpl,
  captureScreenFrameImpl,
  ocrScreenFrameImpl,
  screenshotPointImpl,
  lookAtFileImpl,
  listLocalDirectoryImpl,
  readLocalTextImpl,
  requireSystemAdminImpl,
  absolutePathImpl,
  guardDestructivePathImpl,
  recyclePathImpl,
  cleanTempFilesImpl,
  uninstallApplicationImpl,
  systemToolImpl,
} from './tools-impl.ts';
import {
  captureSpokenMemoryFromTapImpl,
  captureSpokenPromiseImpl,
  invalidateIndexImpl,
  scheduleAutoIndexImpl,
  clearAutoIndexTimerImpl,
  runAutoIndexTaskImpl,
  waitForAutoIndexImpl,
  ensureIndexImpl,
  embeddingKeyImpl,
  asrKeyImpl,
  asrHasOwnKeyImpl,
  embeddingConfigImpl,
  vectorInfoImpl,
  syncVectorIndexImpl,
  hybridSearchImpl,
  latestUserMessageImpl,
  autoRecallImpl,
  autoRememberImpl,
} from './memory-index.ts';

export { CONCIERGE_TOOL_DECLS } from './tools.ts';

export interface ConciergeWorldOptions {
  dataDir: string;
  secret?: (name: string) => string;
  storeSecret?: (name: string, value: string) => void;
}

export class ConciergeWorld implements World {
  readonly id = 'concierge';
  readonly store: ConciergeStore;
  host?: WorldHost;
  settings: ConciergeSettings;
  index: ConciergeIndex | null = null;
  indexDirty = true;
  readonly opts: ConciergeWorldOptions;
  /** 自动回忆 / 自动记忆各自处理到的最新用户消息 cursor。 */
  lastRecallCursor = -1;
  lastMemoryCursor = -1;
  /** 已经交给宿主开始投递的最新用户消息 cursor：更晚的用户消息算“还没开始处理”，自动陪聊要先让路。 */
  lastUserActivityCursor = -1;
  /** 会话结束后的自动记忆：待蒸轮次、静默计时和当前正在聊的这一轮。 */
  autoMemoryState: AutoMemoryState;
autoMemoryTimer: ReturnType<typeof setTimeout> | null = null;
autoMemoryDigesting = false;
autoMemoryFlushAfterHandoff = false;
autoMemoryFlushQueued = false;
currentMemoryTurn: { user: string; assistant: string[]; at: string } | null = null;
  /** 音乐陪听：当前歌只自动开口一次，换歌才重新触发。 */
  mediaTimer: ReturnType<typeof setTimeout> | null = null;
  mediaPolling = false;
  danmakuTimer: ReturnType<typeof setTimeout> | null = null;
  danmakuPolling = false;
  danmakuPrimed = false;
  /** 用户短暂切走（比如切到聊天窗口）时暂停，30 秒内切回不丢已收集的弹幕和基线。 */
  danmakuPausedAt = 0;
  readonly danmakuSeen = new Map<string, number>();
  /** 同一帧里认出的作者水印名；OCR 不一定每帧都读到 @ 行，记住约 3 分钟，含这个名字的水印/标题行都不是弹幕。 */
  readonly recentDanmakuAuthors = new Map<string, number>();
  /** 视频飘屏弹幕的运动判定：上一帧候选文字的位置；不动的是字幕/画面内容，动起来的才算飘屏弹幕。 */
  floatingPrev = new Map<string, { x: number; y: number; at: number }>();
  floatingSourceKey = '';
  danmakuFastPoll = false;
  pendingDanmaku: Array<{
    text: string;
    zone: string;
    lastSeen: number;
    source?: 'screen' | 'window';
    weight?: number;
    kind?: LiveCommentKind;
    id?: string;
    sender?: string;
    body?: string;
    at?: number;
  }> = [];
  /** 最近 Coo 自己说过的气泡内容；屏幕 OCR 会把这些字再读回来，不能当成弹幕递回给自己。 */
  readonly recentSelfSpeech: Array<{ key: string; at: number }> = [];
  /** 绑定的直播窗口（WGC 抓窗口 + 评论区 OCR）；窗口被遮挡也能读，不要求在前台。 */
  liveWorker: LiveWindowWorker | null = null;
  liveCommentTracker = new LiveCommentTracker();
  liveWindowTimer: ReturnType<typeof setTimeout> | null = null;
  liveWindowPolling = false;
  liveWindowStatus: 'idle' | 'baseline' | 'watching' | 'noText' | 'filtered' | 'ended' | 'paused' | 'error' = 'idle';
  liveWindowError = '';
  liveWindowLastAt = 0;
  liveWindowLastVisible: string[] = [];
  liveWindowRawLines: string[] = [];
  /** 直播评论记忆（本机 JSON，可改可删；最近 10 条进 Coo 上下文）。 */
  readonly liveMemory: LiveCommentMemory;
  /** 本次直播里识别到的新评论（面板用，含权重和是否已交给 Coo）。 */
  liveRows: Array<{
    id: string;
    sender: string;
    text: string;
    kind: LiveCommentKind;
    at: number;
    weight: number;
    delivered?: boolean;
  }> = [];
  /** 刚交给 Coo 回复的评论：等 Coo 下一次 pet_say 后把它写回记忆里的「你回过」。 */
  liveReplyTargets: Array<{ id?: string; sender: string; text: string; at: number }> = [];
  liveEmptyPolls = 0;
  liveEnded = false;
  /** 傻瓜式自动模式：窗口失效（抖音重开等）时强制下一次重新挑窗口。 */
  liveAutoForceBind = false;
  /** 记住上一次用户/自动模式下同一窗口类型的评论区，窗口重开后沿用。 */
  lastLiveCrop: LiveCrop | null = null;
  lastLiveKey = '';
  lastMediaKey = '';
  lastMediaWasVideo = false;
  lastMediaCommentAt = 0;
  lastMediaPosition = 0;
  lastMediaDuration = 0;
  lastMediaStatus = '';
  lastMediaScreenshotAt = 0;
  /** 最近一次真正推给 Coo 的媒体信息；听声事件会带上它，避免还按上一首/上一个视频接话。 */
  recentMediaTitle = '';
  recentMediaKind: 'live' | 'video' | 'song' | '' = '';
  recentMediaKey = '';
  recentMediaAt = 0;
  previousMediaTitle = '';
  mediaSwitchedAt = 0;
  /** 最近一次媒体事件里真正经 Shazam 核对到的歌名（而不是仅凭碎片猜的）。 */
  recentMediaVerifiedSong = '';
  recentMediaLyricHint = '';
  recentMediaCommentCount = 0;
  /** 最近一次发现「前台在看视频、系统媒体会话却是后台音乐软件」的时间：听声/陪看都别把后台歌当成当前视频内容。 */
  backgroundMusicAt = 0;
  /** 已经检测到切换，但当时正在冷却/忙碌没推出去；保留到下一次机会，别让新内容被当成旧的。 */
  pendingMediaSwitch = false;
  /** 系统媒体会话现在是否报告正在播放；抖音等 App 常常不报告，音频却在响。 */
  mediaSessionPlaying = false;
  /** 媒体会话从什么时候开始不再报告播放；消失几秒后就不再拿旧标题/歌词当当前内容。 */
  mediaSessionLostAt = 0;
  /** 非直播媒体的进度是否真的在走；抖音推荐流常常一直停在 0:00，标题也固定不变。 */
  lastObservedMediaPosition = 0;
  lastObservedMediaPositionAt = 0;
  mediaSessionStale = false;
  lastRecognizeKey = '';
  lastRecognizeAt = 0;
  lastRecognizedSong: RecognizedSong | null = null;
  audioCapture: LoopbackHandle | null = null;
  audioChunks: Buffer[] = [];
  audioBytes = 0;
  /** 当前缓冲末尾连续安静了多少字节（10ms 小块，用于在自然停顿处收句）。 */
  audioSilenceBytes = 0;
  audioPrerollChunks: Buffer[] = [];
  audioPrerollBytes = 0;
  audioPrerollSilenceBytes = 0;
  audioTask: Promise<void> | null = null;
  recentAudioTexts: string[] = [];
  voiceSpeaking = false;
  audioCaptureError = '';
  gameTimer: ReturnType<typeof setTimeout> | null = null;
  gamePolling = false;
  lastGameKey = '';
  lastGameCommentAt = 0;
  /** 最近一次确认到的前台全屏游戏；媒体会话没在播放时，听声用它区分“游戏声音”与歌曲 / 视频。 */
  recentForegroundGame: { title: string; process: string; at: number } | null = null;
  /** 自动识别到的当前前台场景（游戏 / 视频 / 直播 / 音乐 / 其他）；sceneAuto 关闭时为 null。 */
  currentScene: SceneInfo | null = null;
  sceneTimer: ReturnType<typeof setTimeout> | null = null;
  scenePolling = false;
  /** 上一次场景标识：只有种类 / 应用 / 窗口变了才切换陪聊模式。 */
  lastSceneKey = '';
  /** 游戏画面兜底最多约每 1 分钟看一次（用户叫它看屏幕时另用 concierge_look）。 */
  lastGameScreenshotAt = 0;
  /** 上一次真正递给 Coo 的游戏画面灰度采样；用来判断之后的画面有没有明显变化。 */
  lastGameSample: ScreenSample | null = null;
  /** 当前跟踪的游戏标识（进程 + 标题）；切游戏或离开游戏时重置画面采样基准。 */
  lastGameSampleKey = '';
  /** 视频/直播实时画面：上一次递给 Coo 的画面采样和所属媒体，用来判断画面有没有明显变化。 */
  lastMediaVisionSample: ScreenSample | null = null;
  lastMediaVisionKey = '';
  lastMediaVisionSampleAt = 0;
  /** 媒体会话没报告播放时，用前台视频/直播窗口做实时画面分析的基准与节流。 */
  lastMediaFallbackKey = '';
  lastMediaFallbackSample: ScreenSample | null = null;
  lastMediaFallbackSampleAt = 0;
  /** 最近一次抓到的屏幕画面（任何功能抓拍都会更新），供听声/弹幕等自动事件共享实时画面。 */
  recentVisionFrame: { bytes: Buffer; at: number; seq: number } | null = null;
  visionFrameSeq = 0;
  /** 听声时若没有新鲜画面，用低分辨率采样决定要不要补抓一张。 */
  lastHeardVisionSample: ScreenSample | null = null;
  lastHeardVisionSampleAt = 0;
  /** 上次附着给听声/弹幕事件的画面序号，避免同一张图重复发。 */
  lastVisionSeqForHeard = 0;
  lastVisionSeqForDanmaku = 0;
  /** 当前主循环阶段；非 idle 时自动陪聊让路，先把用户这一轮聊完。 */
  runPhaseState: RunPhase['state'] = 'idle';
  /** 朗读队列：按气泡出现顺序念，最多排 4 条；积压超过 4 条才丢掉最旧的待播条目，正常气泡不再被覆盖。 */
  voicePending: Array<{ text: string; voiceName: string; volume: number; speed: number; auto: boolean }> = [];
  voiceRunning: Promise<void> | null = null;
  voiceStartedAt = 0;
  /** 当前正在读的是不是自动陪聊（音视频/游戏/听声/弹幕）的回复：自动陪聊不能打断正常互动的朗读。 */
  voiceCurrentAuto = false;
  /** 每个自动陪聊功能各自上次开口的时间：听声 / 陪看(含实时画面) / 游戏 / 自动弹幕各管各的冷却，互不共用。 */
  lastRemarkAt: Record<'audio' | 'media' | 'game' | 'danmaku', number> = { audio: 0, media: 0, game: 0, danmaku: 0 };
  /** 上一次自动陪聊朗读结束的时间：间隔从念完最后一句开始算，别让下一句紧接着来。 */
  lastAutoSpeechEndAt = 0;
  /** 每个功能正在准备/推送中的标记（各自一把锁，互不阻塞）。 */
  preparingKinds = new Set<'audio' | 'media' | 'game' | 'danmaku'>();
  /** 刚推送、等 Coo 这一轮 pet_say / end_turn 判定的自动事件，按功能记录，可多个并行。 */
  pendingAutoRemarks = new Map<'audio' | 'media' | 'game' | 'danmaku' | 'self', { pushedAt: number; spoke: boolean }>();
  /** 智能切换思考：当前是否已把宿主的当前供应商 thinking 切成开/关（null = 未知，需读一次）。 */
  smartThinkingApplied: boolean | null = null;
  smartThinkingBusy = false;
  /** 宿主 web 端口缓存：不用每次切换思考都读 config.json。 */
  smartThinkingPortCache: { port: number | null; at: number } | null = null;
  /** 最近一次拿到的当前供应商名，省掉一次 /api/providers 列表请求。 */
  smartThinkingProvider: string | null = null;
  /** 上次已判断过的用户消息游标，避免同一批重复判断。 */
  smartThinkingLastUserCursor = 0;
  smartThinkingOffTimer: ReturnType<typeof setTimeout> | null = null;
  /** 桌宠「回应模式」缓存：从宿主 config.json 的 worlds.desktop-pet.touch.wakeOn 读（all=积极/poke=默认/none=安静）。 */
  proactivityCache: { at: number; level: 'eager' | 'default' | 'quiet' } | null = null;
  /** 用户在桌宠设置里填的称呼（config.json 的 worlds.desktop-pet.user）缓存。 */
  userLabelCache: { at: number; name: string } | null = null;
  /** 音频内容代次：换视频/换歌时 +1，缓冲里的旧音频和正在转写的旧结果都作废，别再按旧视频的内容接话。 */
  audioContentEpoch = 0;
  /** 上次「换内容时打断在途的旧自动轮」的时间，避免画面快速变化时反复打断。 */
  lastMediaPreemptAt = 0;
  /** 主动陪伴的持久状态（情绪、作息、主动搭话退避、最近一起做的事/看过的画面、交情）。 */
  life: LifeState | null = null;
  proactiveTimer: ReturnType<typeof setTimeout> | null = null;
  /** 久别回来问候：离开检测定时器、这次离开的开始时间（最后一次键鼠输入的時刻）、上次问候时间。 */
  awayTimer: ReturnType<typeof setTimeout> | null = null;
  awaySince = 0;
  lastAwayGreetingAt = 0;
  gameActiveSeenAt = 0;
  /** 打开着面板页的推送连接；写入后向它们广播最新状态，避免必须切换页面才刷新。 */
  readonly streamClients = new Set<WorldStreamSocket>();
  autoIndexStatus: 'idle' | 'indexing' | 'error' = 'idle';
  autoIndexError = '';
  autoIndexTask: Promise<void> | null = null;
  autoIndexQueued = false;
  autoIndexTimer: ReturnType<typeof setTimeout> | null = null;
  autoIndexTimerDone: Promise<void> | null = null;
  autoIndexTimerResolve: (() => void) | null = null;
  /** 上次写入派生知识库时的记忆签名；记忆没变就不重写整个文件。 */
  knowledgeSignature = '';
  /** 面板状态广播合并：同一轮事件循环里多次写入只推一次最新状态。 */
  broadcastQueued: Record<string, unknown> | null | undefined = undefined;
  broadcastScheduled = false;
  recallTask: Promise<void> | null = null;
  recallQueued = false;
  /** 模型调用 pet_say 时拿到的气泡脚本；用来兜底它口头说“记小本本/记下了”却没调用记忆工具的情况。 */
  readonly spokenTap: OutputTap = {
      onEvent: (event) => {
        this.captureSpokenMemoryFromTap(event);
        this.captureAutoMemoryAssistantFromTap(event);
        this.recordSelfSpeechFromTap(event);
        this.trackAutoRemarkFromTap(event);
        this.speakBubbleFromTap(event);
      },
  };
  /** 陪看：桌面截图/鼠标键盘桥；最近一次屏幕截图用来换算控制坐标。 */
  readonly desktop = new DesktopController();
  lastScreen: ScreenFrame | null = null;

  constructor(options: ConciergeWorldOptions) {
    this.opts = options;
    this.store = new ConciergeStore(options.dataDir);
    this.liveMemory = new LiveCommentMemory({ dir: options.dataDir });
    this.settings = this.store.readSettings();
    this.autoMemoryState = this.store.readAutoMemoryState();
  }

  /** 环境提示词里的直播占位符：当前绑定窗口、采集/回复状态、最近 10 条弹幕记忆。 */
  envPromptVars(): Record<string, string> {
    const binding = this.settings.liveWindow;
    const state = !binding
      ? '未绑定直播窗口'
      : !this.settings.liveEnabled
        ? '已暂停采集'
        : this.settings.liveReplyEnabled
          ? '读取并交给 Coo 回复'
          : '仅识别（不交给 Coo 回复）';
    const proactive = this.settings.proactiveEnabled
      ? [
          '- 如果收到「【自己待着】…」事件：你已经安静了一阵，想不想开口、想说什么由你自己决定。想说就用 pet_say 说一两句（像自己突然想到什么、想找对方说句话），不想说就只调用 end_turn 保持安静；别为了说而说，别说“检测到/系统”。',
          '- 如果收到「【作息】…」事件：按你自己的作息刚睡醒，可以自然地说一句（打个招呼、说说梦、带点起床气都行）；不想说就只调用 end_turn。',
        ].join('\n')
      : '';
    const mood = this.settings.emotionEnabled && this.life ? emotionSummary(this.life.emotion) : '';
    const touchReply = this.settings.touchReply
      ? [
          `- 如果收到 \`desktop-pet.touch\` 事件（${this.userLabel()}戳你、摸你的头、把你扔出去或拎起放下，文字类似「${this.userLabel()}戳了你 3 下」）：用 pet_say 回一两句带情绪的话，像被烦到、被欺负的桌宠那样抱怨、傲娇、嘴硬，不要只做动作不说话，也别长篇大论：`,
          '  - 被戳：嫌烦、炸毛、傲娇地抗议（「哎哟别戳啦！」「再戳要生气了喵」「哼，你手怎么这么欠呀」）。',
          '  - 被摸头：嘴硬心软、害羞傲娇（「哼，谁准你摸头了……就、就这一次哦」）。',
          '  - 被扔出去/摔疼：叫疼、真生气（「摔死我了！你是不是故意的！」）。',
          '  - 被拎起放下：慌张、嫌弃（「喂喂喂，放我下来！我头晕了！」）。',
          '  可以顺带配一个 pet_act 动作（以当前形象的词表为准，没有对应动作就只用语言和表情，别假装做了）。',
          '- 用户在对话里说摸你、抱抱、喂你吃、蹭蹭、揉脸、举高高、让你睡觉等互动时，也像桌宠一样用 pet_say 回一句：开心、害羞或傲娇地嘴硬都可以，并可用 pet_act 或表情标记配合（以当前形象的词表为准，没有的动作别硬写，别假装做了）。',
        ].join('\n')
      : '';
    return {
      'user.name': this.userLabel(),
      'live.window': binding ? `${binding.title || binding.processName}（${binding.processName}）` : '未选择',
      'live.state': state,
      'live.memory': this.liveMemory.digest(10),
      touchReply,
      proactive,
      mood,
    };
  }

  tools(): ToolDef[] {
    return [
      this.searchTool(),
      this.rememberTool(),
      this.addKnowledgeTool(),
      this.lookTool(),
      this.filesTool(),
      this.controlTool(),
      this.systemTool(),
      this.mediaTool(),
      this.reviewTool(),
      this.webSearchTool(),
    ];
  }

  webSearchTool(): ToolDef {
    return webSearchToolImpl(this);
  }

  webUi(language?: Language): WorldWebUiDecl {
    const zh = isChinese(language);
    return {
      label: zh ? '聚合管理' : 'Concierge',
      panels: [
        {
          id: PANEL_ID,
          title: zh ? '记忆' : 'Memory',
          description: zh
            ? '一份全局记忆：逐条记住的事；知识库由索引自动从全部记忆生成。'
            : 'One shared memory: per-entry facts; the knowledge base is derived from all memories by the index.',
        },
        {
          id: SYSTEM_PANEL_ID,
          title: zh ? '系统' : 'System',
          description: zh
            ? '陪看与系统级操作开关：看屏幕/图片视频/本地文件、操控鼠标键盘，以及修改/移动/删除文件、卸载应用、清理。高风险操作默认关闭，开启需红色确认。'
            : 'Switches for companion viewing and system-level operations: screen/images/videos/files, mouse and keyboard, plus editing/moving/deleting files, uninstalling apps and cleanup. High-risk operations are off by default and require red confirmation.',
        },
        {
          id: MEDIA_PANEL_ID,
          title: zh ? '音视频' : 'Audio & Video',
          description: zh
            ? '陪听陪看：搜歌/视频、歌词和弹幕、解析链接、读取正在播放；视频会直接看当前屏幕画面，让 Coo 像朋友一样有情绪地陪你听和看。'
            : 'Listen and watch together: music/video search, lyrics and danmaku, link parsing, now playing — videos come with a screenshot of the screen so Coo can react like an emotional friend.',
        },
        {
          id: VOICE_PANEL_ID,
          title: zh ? '朗读' : 'Voice',
          description: zh
            ? '气泡朗读：把 Coo 回复气泡里的文字用本机中文语音实时读出来。'
            : 'Bubble voice: read Coo\'s reply bubbles aloud with the local Chinese speech voice.',
        },
        {
          id: GAME_PANEL_ID,
          title: zh ? '游戏' : 'Games',
          description: zh
            ? '打游戏陪伴：检测到全屏游戏时定时看当前画面，像朋友一样夸操作、吐槽失误、提醒支招、聊剧情。'
            : 'Game companion: while a fullscreen game is in the foreground, look at the screen and react like a friend.',
        },
        {
          id: PROACTIVE_PANEL_ID,
          title: zh ? '主动' : 'Proactive',
          description: zh
            ? '主动陪伴：安静一阵自己开口、主动看一眼屏幕、自己的作息与情绪、记得最近一起做过的事。'
            : 'Proactive companionship: speaks up after quiet time, glances at the screen, has its own rhythm and moods, and remembers what you did together recently.',
        },
      ],
      invoke: (panel, method, args) => this.panelInvoke(panel, method, args),
      stream: (panel, socket) => this.stream(panel, socket),
      promptDocs: [
        {
          key: 'worlds.concierge.envPrompt',
          title: zh ? 'Concierge · 环境提示词' : 'Concierge · Environment prompt',
          description: zh
            ? '告诉 Coo 什么时候查、记，以及怎么陪看、陪听陪看和有情绪地回应。'
            : 'Tells Coo when to search and remember, and how to watch, listen and react with feeling.',
      path: ENV_PROMPT_FILE,
      role: 'envPrompt',
      vars: [
        { name: 'user.name', description: zh ? '用户的名字（桌宠设置里的称呼；没设置时是「用户」）' : "The user's name (from the desktop pet setting; '用户' when unset)" },
        { name: 'live.window', description: zh ? '绑定的直播窗口' : 'Bound live window' },
        { name: 'live.state', description: zh ? '直播评论采集/回复状态' : 'Live comment capture/reply state' },
        { name: 'live.memory', description: zh ? '最近 10 条直播评论记忆（可改可删）' : 'Last 10 live comment memories (editable)' },
        { name: 'touchReply', description: zh ? '戳/摸/扔/拎起桌宠时的回应规则（开关关闭时为空）' : 'Rule for responding to pokes/pat/throw/pick-up (empty when the switch is off)' },
        { name: 'proactive', description: zh ? '主动搭话 / 作息事件的回应规则（关闭时为空）' : 'Rules for proactive and rhythm events (empty when disabled)' },
        { name: 'mood', description: zh ? 'Coo 当前的心情与精力（关闭情绪时为空）' : "Coo's current mood and energy (empty when moods are off)" },
      ],
    },
      ],
      storage: [
        {
          key: 'concierge-memory',
          label: zh ? '记忆' : 'Memories',
          kind: 'disk',
          location: this.store.memoryFile,
          stat: () => (zh ? `${this.store.listMemories().length} 条` : `${this.store.listMemories().length} entries`),
          clear: () => {
            this.store.clearMemories();
            this.invalidateIndex();
            this.scheduleAutoIndex();
            this.broadcastState();
            return zh ? '已清空记忆。' : 'Memories cleared.';
          },
        },
      ],
    };
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    this.autoMemoryState = this.store.readAutoMemoryState();
    let head = -1;
    try {
      head = host.store.latestCursor();
      this.lastRecallCursor = head;
      this.lastMemoryCursor = head;
      this.lastUserActivityCursor = head;
    } catch {
      // A missing event store just means automatic recall cannot run.
    }
    if (this.autoMemoryState.lastUserCursor < 0 && head >= 0) {
      this.autoMemoryState.lastUserCursor = head;
      this.persistAutoMemoryState();
    }
    this.scheduleAutoIndex();
    if (this.settings.autoMemory) this.scheduleAutoMemoryIdle();
    this.scheduleMediaCompanion(500);
    this.scheduleDanmakuWatcher(3_000);
    this.scheduleLiveWindowWatcher(1_500);
    this.syncAudioListening();
    this.syncMediaWatcher();
    this.scheduleGameCompanion(500);
    // 自动识别前台场景（游戏 / 视频 / 直播 / 音乐），按场景自动切换陪聊模式。
    this.scheduleSceneWatcher(300);
    // 智能切换思考：默认关闭思考（回复更快）；复杂提问时再临时打开。
    if (this.settings.smartThinking) void this.applyHostThinking(false);
    this.scheduleAwayWatcher(5_000);
    // 主动陪伴：主动搭话、作息、情绪、最近一起做的事。
    this.life = this.store.readLifeState();
    if (this.life.lastUserCursor < 0 && head >= 0) {
      this.life.lastUserCursor = head;
      this.persistLife();
    }
    this.scheduleProactiveTick(15_000);
  }

  async stop(): Promise<void> {
    this.finishAutoMemoryTurn();
    this.clearAutoMemoryTimer();
    this.clearAutoIndexTimer();
    this.voicePending = [];
    interruptSpeech();
    this.clearMediaTimer();
    this.clearDanmakuTimer();
    this.clearLiveWindowTimer();
    this.liveWorker?.dispose();
    this.liveWorker = null;
    this.stopAudioListening();
    this.clearGameTimer();
    this.clearSceneTimer();
    this.clearThinkingTimer();
    this.clearAwayTimer();
    this.clearProactiveTimer();
    stopNowPlayingWatch();
    this.host = undefined;
    this.lastScreen = null;
    this.desktop.close();
  }

  /** 一轮结束：明确要求记住的话立刻入记忆；整段对话进入待蒸队列，静默后自动蒸馏。 */
  onTurnEnded(): void {
    if (this.settings.autoMemory) {
      void this.autoRemember().catch(() => {});
      this.finishAutoMemoryTurn();
    } else {
      this.currentMemoryTurn = null;
    }
  }

  /**
   * 新一批用户消息开始投递时，用这一句立刻查记忆/资料并抢占式补进当前这一轮。
   * 不能等这一轮结束再查：那时带上的会是上一句的内容，救不了眼前的问题。
   */
  onRunPhase(phase: RunPhase): void {
    this.runPhaseState = phase.state;
    if (phase.state !== 'idle') {
      // Let the user's turn finish first: pause ambient polling and side chats while the model is busy.
      this.clearMediaTimer();
      this.clearGameTimer();
    } else {
      if (this.settings.mediaEnabled && this.settings.mediaCompanion) this.scheduleMediaCompanion(250);
      if (this.settings.gameCompanion) this.scheduleGameCompanion(250);
      if (this.autoMemoryFlushAfterHandoff) {
        this.autoMemoryFlushAfterHandoff = false;
        this.flushAutoMemorySoon();
      }
    }
    if (phase.state === 'handoff') this.autoMemoryFlushAfterHandoff = true;
    if (phase.state === 'delivering' && phase.round === undefined) {
      // 这一批的用户消息已经交给宿主开始处理，记下 cursor，避免它继续被当成“待处理的用户消息”。
      // 只认这一批开始前就已到达的用户消息；投递期间新到的留给它自己那一批，继续算“待处理”。
      const pendingUser = this.latestUserMessage(this.lastUserActivityCursor, phase.enteredAt);
      if (pendingUser) this.lastUserActivityCursor = pendingUser.cursor;
      this.scheduleTurnRecall();
      this.beginAutoMemoryTurn();
      this.maybeSwitchThinkingForTurn();
    }
    if (phase.state === 'idle') this.scheduleThinkingOff();
  }

  isConversationBusy(): boolean {
    if (this.runPhaseState !== 'idle') return true;
    // 用户消息刚写进事件库、宿主还没开始投递的那一小段窗口也算忙：自动陪聊/主动搭话别抢在用户消息前面递出去。
    return this.latestUserMessage(this.lastUserActivityCursor) !== null;
  }

  /** 当前这一轮是自动事件触发的，还是用户聊天触发的（看最近事件里先遇到的是用户消息还是自动事件）。 */
  turnIsAuto(): boolean {
    const host = this.host;
    if (host) {
      try {
        const events = host.store.range({ limit: 20 });
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const type = String(events[i]?.type ?? '');
          if (type === 'desktop-pet.message' || type === 'desktop-pet.speech' || type === 'console.message') return false;
          // concierge.recall 是搭用户这一轮投递的记忆提示，不算自动陪聊事件。
          if (type.startsWith('concierge.') && type !== 'concierge.recall') return true;
        }
      } catch {
        // 读不到事件库就按 pendingAutoRemarks 判断。
      }
    }
    return this.pendingAutoRemarks.size > 0;
  }

  /** 用户在桌宠设置里填的名字（config.json 的 worlds.desktop-pet.user）；没填时返回空串。 */
  userName(): string {
    const now = Date.now();
    if (this.userLabelCache && now - this.userLabelCache.at < 30_000) return this.userLabelCache.name;
    let name = '';
    try {
      const cfg = JSON.parse(readFileSync(resolve(this.store.dataDir, '..', 'config.json'), 'utf8')) as {
        worlds?: Record<string, { user?: unknown }>;
      };
      const value = cfg.worlds?.['desktop-pet']?.user;
      if (typeof value === 'string' && value.trim()) name = value.trim().slice(0, 20);
    } catch {
      // 读不到宿主配置就用通用称呼。
    }
    this.userLabelCache = { at: now, name };
    return name;
  }

  /** 提示词里对用户的称呼：优先用桌宠设置里的名字，没有就用「用户」。 */
  userLabel(): string {
    return this.userName() || '用户';
  }

  scheduleTurnRecall(): void {
    if (!this.settings.autoRecall) return;
    if (this.recallTask) {
      this.recallQueued = true;
      return;
    }
    const task = Promise.resolve().then(async () => {
      try {
        do {
          this.recallQueued = false;
          await this.autoRecall();
        } while (this.recallQueued);
      } catch {
        // Recall is best-effort and must never break the conversation turn.
      } finally {
        if (this.recallTask === task) this.recallTask = null;
        if (this.recallQueued) this.scheduleTurnRecall();
      }
    });
    this.recallTask = task;
  }

  outputTap(): OutputTap | undefined {
    return this.host ? this.spokenTap : undefined;
  }

  persistAutoMemoryState(): void {
    persistAutoMemoryStateImpl(this);
  }

  clearAutoMemoryTimer(): void {
    clearAutoMemoryTimerImpl(this);
  }

  /** 按「最后一次对话活动」重新排静默计时；新消息会重置。 */
  scheduleAutoMemoryIdle(extraDelayMs = 0): void {
    scheduleAutoMemoryIdleImpl(this, extraDelayMs);
  }

  /** 新用户消息到达：开始记录这一轮；旧的静默计时作废。 */
  beginAutoMemoryTurn(): void {
    beginAutoMemoryTurnImpl(this);
  }

  /** 一轮结束：把用户这句和 Coo 这一轮说的话放进待蒸队列。 */
  finishAutoMemoryTurn(): void {
    finishAutoMemoryTurnImpl(this);
  }

  /** 从模型输出流里取 Coo 这一轮说的话（pet_say / pet_ask）。 */
  captureAutoMemoryAssistantFromTap(event: unknown): void {
    captureAutoMemoryAssistantFromTapImpl(this, event);
  }

  assistantTextFromTap(event: unknown): string {
    return assistantTextFromTapImpl(this, event);
  }

  cleanAssistantText(text: string): string {
    return cleanAssistantTextImpl(this, text);
  }

  isDuplicateAutoMemory(summary: string, text: string): boolean {
    return isDuplicateAutoMemoryImpl(this, summary, text);
  }

  distillTranscript(transcript: string): Promise<DistillResult> {
    return distillTranscriptImpl(this, transcript);
  }

  /** 静默到期：归档原文 → 让当前模型判断值不值得记 → 值得就蒸馏成一条记忆并重新索引。 */
  runAutoMemoryDigest(): Promise<void> {
    return runAutoMemoryDigestImpl(this);
  }

  /** 上下文压缩（交接）后，立刻把待蒸对话蒸馏进长期记忆，别等 30 分钟静默把细节忘掉。 */
  flushAutoMemorySoon(): void {
    flushAutoMemorySoonImpl(this);
  }

  autoMemoryStatus(): Record<string, unknown> {
    return autoMemoryStatusImpl(this);
  }

  requireMedia(): void {
    requireMediaImpl(this);
  }

  mediaStatusLabel(status: string): string {
    return mediaStatusLabelImpl(this, status);
  }

  /**
   * 判断当前播放的媒体是不是歌曲：
   * - 视频 / 短视频平台的窗口（即使带了“歌手/作者”字段）不算歌；
   * - 有歌手、标题不是站点名时算歌；
   * - 没有歌手时，音乐播放器、带专辑信息、或标题像纯音乐/器乐/原声带的也算歌，
   *   这样纯音乐、没有歌手信息的器乐不会被误判成视频。
   */
  nowPlayingLooksLikeSong(now: NowPlaying): boolean {
    return nowPlayingLooksLikeSongImpl(this, now);
  }

  /**
   * 判定当前媒体是直播、视频还是音乐。
   * 标题/歌手/应用里带「直播/直播间」、live room/stream/now、on air 或醒目的「LIVE」，
   * 且不是回放/录播/切片才算直播（单独的英文单词 Live 可能是歌名，不算直播）；
   * 像歌曲（或识歌成功）算音乐；剩下的都算视频（录播/短视频）。
   */
  nowPlayingKind(now: NowPlaying, recognizedSong?: RecognizedSong | null): 'live' | 'video' | 'song' {
    return nowPlayingKindImpl(this, now, recognizedSong);
  }

  /**
   * 只有视频、以及“没找到歌词的直播”才走看画面/视频提示词。
   * 纯音乐 / 没有歌词的歌仍然是音乐——不能因为没歌词就改口说成视频。
   */
  mediaVideoLike(mediaKind: 'live' | 'video' | 'song', foundLyric: boolean): boolean {
    return mediaVideoLikeImpl(this, mediaKind, foundLyric);
  }

  findNowPlayingLyrics(now: NowPlaying): Promise<{ song: SongInfo; lyric: LyricData } | null> {
    return findNowPlayingLyricsImpl(this, now);
  }

  /** 录一小段电脑正在播放的声音，用 Shazam 音频指纹识别真实歌名（自动陪聊默认 5 秒，手动识曲 8 秒）。 */
  recognizeSongFromAudio(durationMs = 5_000): Promise<RecognizedSong | null> {
    return recognizeSongFromAudioImpl(this, durationMs);
  }

  formatLyricResult(song: SongInfo, lyric: LyricData | null, now?: NowPlaying): string {
    return formatLyricResultImpl(this, song, lyric, now);
  }

  mediaRecognizeSong(): Promise<string> {
    return mediaRecognizeSongImpl(this);
  }

  mediaNowPlaying(includeLyric = true): Promise<string> {
    return mediaNowPlayingImpl(this, includeLyric);
  }

  mediaLyrics(arg: Record<string, unknown>): Promise<string> {
    return mediaLyricsImpl(this, arg);
  }

  mediaTool(): ToolDef {
    return mediaToolImpl(this);
  }

  looksLikeBilibili(input: string): boolean {
    return looksLikeBilibiliImpl(this, input);
  }

  formatDanmaku(result: DanmakuResult): string {
    return formatDanmakuImpl(this, result);
  }

  formatVideoResult(video: VideoInfo, danmaku: DanmakuResult | null): string {
    return formatVideoResultImpl(this, video, danmaku);
  }

  reviewTool(): ToolDef {
    return reviewToolImpl(this);
  }

  clearMediaTimer(): void {
    clearMediaTimerImpl(this);
  }

  scheduleMediaCompanion(delayMs = mediaPollIntervalMs()): void {
    scheduleMediaCompanionImpl(this, delayMs);
  }

  clearDanmakuTimer(): void {
    clearDanmakuTimerImpl(this);
  }

  scheduleDanmakuWatcher(delayMs = DANMAKU_POLL_INTERVAL_MS): void {
    scheduleDanmakuWatcherImpl(this, delayMs);
  }

  /** 有弹幕候选在等冷却时，冷却一结束就尽快递，不要和自动搭话间隔相位锁死。 */
  danmakuNextDelayMs(): number {
    return danmakuNextDelayMsImpl(this);
  }

  resetDanmakuWatcherState(): void {
    resetDanmakuWatcherStateImpl(this);
  }

  /** 记录 Coo 刚说出的气泡（去掉表情/标记/标点），用于把屏幕 OCR 读回来的自己的话过滤掉。 */
  recordSelfSpeechFromTap(event: unknown): void {
    recordSelfSpeechFromTapImpl(this, event);
  }

  /**
   * 每个功能各自算“真的开口”：自动事件递出去后，Coo 调了 pet_say/pet_ask 才把该功能的冷却从说话时算起；
   * 只 end_turn 沉默的兜底看屏不占该功能的间隔。多个功能同时递事件时各自独立结算，互不影响。
   */
  /** 自动事件等待回应的记录：超过 45 秒还没结算（报错/被打断/没输出）就作废，避免影响后续正常轮次。 */
  prunePendingAutoRemarks(now = Date.now()): void {
    prunePendingAutoRemarksImpl(this, now);
  }

  trackAutoRemarkFromTap(event: unknown): void {
    trackAutoRemarkFromTapImpl(this, event);
  }

  isSelfSpeechFragment(key: string): boolean {
    return isSelfSpeechFragmentImpl(this, key);
  }

  /**
   * 自动挑弹幕：抖音/抖音网页在前台且陪看开着时，约每 5 秒截屏做一次本地 OCR，
   * 把新出现的右侧直播聊天或上/中部飘屏弹幕收集起来；只递还在屏幕上/刚飘走的，尽快让 Coo 自己挑着说。
   */
  pollDanmakuWatcher(): Promise<void> {
    return pollDanmakuWatcherImpl(this);
  }

  /** 把待发弹幕/评论按冷却和忙碌状态递一轮给 Coo；屏幕弹幕与绑定窗口评论共用。 */
  deliverPendingDanmaku(source: 'screen' | 'window'): Promise<void> {
    return deliverPendingDanmakuImpl(this, source);
  }

  ensureLiveWorker(): LiveWindowWorker {
    return ensureLiveWorkerImpl(this);
  }

  /** 傻瓜式自动挑直播窗口并绑定：优先开播软件 / 直播间窗口，沿用上次同一窗口类型的评论区，否则用该窗口类型的默认评论区。 */
  autoBindLiveWindow(previous: LiveWindowBinding | null): Promise<LiveWindowBinding | null> {
    return autoBindLiveWindowImpl(this, previous);
  }

  /** 自动模式下写入绑定：同一窗口类型沿用已有/上次评论区，否则按窗口类型给默认评论区（B站直播间与抖音不同）。 */
  saveAutoLiveBinding(match: LiveWindowInfo, previous: LiveWindowBinding | null): LiveWindowBinding | null {
    return saveAutoLiveBindingImpl(this, match, previous);
  }

  /** 前台窗口若是「直播窗口」（直播伴侣/直播姬、抖音、B站桌面端直播间、浏览器直播页）返回对应标记，否则空串。 */
  foregroundLiveKey(processName: string, title: string): string {
    return foregroundLiveKeyImpl(this, processName, title);
  }

  /** 前台是视频内容（B站主窗口看视频 / 浏览器视频 / 抖音录播）时，直播间窗口评论让位给前台视频飘屏弹幕。 */
  foregroundIsVideoContent(fg: ForegroundState): boolean {
    return foregroundIsVideoContentImpl(this, fg);
  }

  /** 傻瓜式跟随：用户切到另一个直播窗口（比如从抖音切到B站直播间）时自动换绑到那个窗口；不是直播窗口就不动。 */
  followForegroundLiveWindow(fg: ForegroundState | null, current: LiveWindowBinding | null): Promise<LiveWindowBinding | null> {
    return followForegroundLiveWindowImpl(this, fg, current);
  }

  /** 绑定窗口/改评论区/解绑时清掉旧的抓取状态（评论跟踪基线、待发评论、结束页标记）。 */
  resetLiveCaptureState(): void {
    resetLiveCaptureStateImpl(this);
  }

  rememberLiveCrop(binding: LiveWindowBinding | null): void {
    rememberLiveCropImpl(this, binding);
  }

  clearLiveWindowTimer(): void {
    clearLiveWindowTimerImpl(this);
  }

  scheduleLiveWindowWatcher(delayMs = 1_500): void {
    scheduleLiveWindowWatcherImpl(this, delayMs);
  }

  liveWindowNextDelayMs(): number {
    return liveWindowNextDelayMsImpl(this);
  }

  /** 抖音观看端窗口（不是直播伴侣/直播姬）：检测到在放录播视频时让前台整屏弹幕继续工作；直播（或没报媒体）时用窗口评论。 */
  isDouyinViewerWindow(binding: { processName: string; title: string }): boolean {
    return isDouyinViewerWindowImpl(this, binding);
  }

  liveWindowActive(): boolean {
    return liveWindowActiveImpl(this);
  }

  /**
   * 绑定窗口的直播评论观察：约 1.5 秒抓一次该窗口的评论区（WGC，窗口被遮挡也能读）做 OCR，
   * 首帧做基线、新评论连续两帧出现才确认，再把新鲜评论交给 Coo 自己挑着接话。
   */
  pollLiveWindowWatcher(): Promise<void> {
    return pollLiveWindowWatcherImpl(this);
  }

  /** 陪听陪看开着时用常驻 PowerShell 探测媒体会话，读取从约 1 秒降到几乎瞬时。 */
  syncMediaWatcher(): void {
    syncMediaWatcherImpl(this);
  }

  readCurrentMediaForCompanion(): Promise<NowPlaying | null> {
    return readCurrentMediaForCompanionImpl(this);
  }

  /**
   * 这一轮是不是我们自己推的自动陪聊轮（而不是用户在聊天）：
   * 只有自动轮才允许在换视频时被打断，用户自己的轮次绝不抢。
   */
  inFlightAutoTurn(): boolean {
    return inFlightAutoTurnImpl(this);
  }

  /** 换视频时把旧回复的朗读清掉（队列 + 正在播的），别让旧内容的声音在新视频里继续冒出来。 */
  dropStaleSpeechForSwitch(): void {
    dropStaleSpeechForSwitchImpl(this);
  }

  /** 换歌/换视频时主动把标题、进度和当前歌词递给 Coo，让它像有情绪的朋友一样开口。 */
  pollMediaCompanion(): Promise<void> {
    return pollMediaCompanionImpl(this);
  }

  /** 换内容时把缓冲里还没转写的旧音频丢掉，并让正在转写的旧结果作废（转写完发现代次变了就丢弃）。 */
  dropAudioForContentSwitch(): void {
    dropAudioForContentSwitchImpl(this);
  }

  /** 换了内容（换歌/换视频/同标题的下一个片段）：旧识曲、旧歌词、重复计数和缓存的旧画面都作废。 */
  resetMediaContentContext(now: number, key: string, label: string, kind: 'live' | 'video' | 'song' | ''): void {
    resetMediaContentContextImpl(this, now, key, label, kind);
  }

  /**
   * 媒体会话没报告播放（抖音等 App 常见）时，仍对前台的视频/直播窗口做实时画面分析：
   * 低分辨率采样画面，明显变化就抓图递给 Coo（两次至少隔约 10 秒）；画面不动约每分钟兜底看一眼。
   * 只在前台是视频/直播类应用（含浏览器视频页）时生效；游戏由游戏陪伴负责，纯音乐/桌面不打扰。
   */
  pollMediaVisionFallback(): Promise<void> {
    return pollMediaVisionFallbackImpl(this);
  }

  /** 系统媒体会话里正在放的是不是音乐（音乐软件，或非视频 App 的歌名/歌手会话）。 */
  isMusicSession(now: NowPlaying): boolean {
    return isMusicSessionImpl(this, now);
  }

  /** 前台是不是视频/直播应用；是的话返回应用名、进程和标题（优先用场景识别结果，关掉场景识别时读前台窗口）。 */
  foregroundVideoContext(): Promise<{ video: boolean; label: string; process: string; title: string }> {
    return foregroundVideoContextImpl(this);
  }

  /** 媒体会话是否属于当前前台的视频应用本身；不是的话就是后台音乐/视频，不该混进当前视频。 */
  sessionMatchesForegroundApp(now: NowPlaying, processName: string, title: string): boolean {
    return sessionMatchesForegroundAppImpl(this, now, processName, title);
  }

  clearGameTimer(): void {
    clearGameTimerImpl(this);
  }

  scheduleGameCompanion(delayMs = GAME_POLL_INTERVAL_MS): void {
    scheduleGameCompanionImpl(this, delayMs);
  }

  resetGameVision(): void {
    resetGameVisionImpl(this);
  }

  /**
   * 实时画面分析陪玩：全屏游戏在前台时，约每 1.2 秒采一次低分辨率灰度画面；
   * 画面明显变化就抓一张当前画面递给 Coo 分析（受自动搭话间隔和听声优先约束），
   * 画面一直不动（或采样失败）时最多约每 1 分钟兜底看一眼。窗口游戏不触发，避免工作/普通窗口被误判。
   */
  pollGameCompanion(): Promise<void> {
    return pollGameCompanionImpl(this);
  }

  clearSceneTimer(): void {
    clearSceneTimerImpl(this);
  }

  /** 按「自动识别当前场景」开关启动 / 停止场景轮询。 */
  syncSceneWatcher(): void {
    syncSceneWatcherImpl(this);
  }

  scheduleSceneWatcher(delayMs = SCENE_POLL_INTERVAL_MS): void {
    scheduleSceneWatcherImpl(this, delayMs);
  }

  /**
   * 自动识别前台场景：约每 2 秒读一次前台窗口，判断是游戏 / 视频 / 直播 / 音乐 / 其他；
   * 场景变化时切换对应陪聊模式（游戏 → 游戏陪伴；视频 → 陪看 + 整屏弹幕；直播 → 跟随并读直播窗口评论；音乐 → 陪听 / 识曲）。
   */
  pollSceneWatcher(): Promise<void> {
    return pollSceneWatcherImpl(this);
  }

  /** 给 Coo 的场景摘要：当前前台是什么场景、对应哪种陪聊模式。 */
  sceneSummary(): string {
    return sceneSummaryImpl(this);
  }

  /** 气泡出现时，按开关把 Coo 的发言用本机中文语音读出来。 */
  speakBubbleFromTap(event: unknown): void {
    speakBubbleFromTapImpl(this, event);
  }

  enqueueVoice(text: string, voiceName = this.settings.voiceName, volume = this.settings.voiceVolume, speed = this.settings.voiceSpeed, auto = false): Promise<void> {
    return enqueueVoiceImpl(this, text, voiceName, volume, speed, auto);
  }

  /** 按顺序逐条朗读，不再互相覆盖；只有待播队列真的超过 4 条才会丢掉最旧的一条。 */
  drainVoiceQueue(): Promise<void> {
    return drainVoiceQueueImpl(this);
  }

  /** 读宿主 Coopanion 桌宠的「回应模式」：all=积极、none=安静、poke/自定义=默认；读不到按积极（保持原有行为）。 */
  proactivity(): 'eager' | 'default' | 'quiet' {
    return proactivityImpl(this);
  }

  /** 实际生效的自动陪聊间隔：按面板设定值；安静模式=极大值（等于不再主动开口）。 */
  effectiveCompanionIntervalMs(): number {
    return effectiveCompanionIntervalMsImpl(this);
  }

  /** 自动陪聊间隔（毫秒）：听声 / 陪看 / 游戏 / 弹幕（抖音、游戏、音乐）共用；默认 10 秒，0 = 不等待（0–86400 秒）。 */
  companionIntervalMs(): number {
    return companionIntervalMsImpl(this);
  }

  /** 主动搭话（正常互动）的安静间隔（毫秒）：按分钟设置，默认 15 分钟，和自动陪聊分开。 */
  proactiveIntervalMs(): number {
    return proactiveIntervalMsImpl(this);
  }

  // ───────── 主动陪伴（主动搭话 / 作息 / 情绪 / 最近一起） ─────────

  persistLife(): void {
    persistLifeImpl(this);
  }

  clearProactiveTimer(): void {
    clearProactiveTimerImpl(this);
  }

  scheduleProactiveTick(delayMs = PROACTIVE_TICK_MS): void {
    scheduleProactiveTickImpl(this, delayMs);
  }

  /** 下一次大概什么时候会主动叫醒 Coo（给面板显示用）。 */
  nextProactiveAt(): number {
    return nextProactiveAtImpl(this);
  }

  recordMoment(text: string, now = Date.now()): void {
    recordMomentImpl(this, text, now);
  }

  recordScreen(title: string, now = Date.now()): void {
    recordScreenImpl(this, title, now);
  }

  /** 用户说了话或戳了/摸了桌宠：重置安静计时和退避，心情跟着变，交情涨一点。 */
  noteInteraction(kind: 'chat' | 'poke' | 'pet' | 'throw' | 'drop', now = Date.now()): void {
    noteInteractionImpl(this, kind, now);
  }

  /** 扫宿主事件里新的用户消息和桌宠触摸，算作用户互动。 */
  scanLifeEvents(now: number): void {
    scanLifeEventsImpl(this, now);
  }

  /** 主动搭话 / 作息：每 30 秒看一眼要不要主动叫醒 Coo。 */
  proactiveTick(): Promise<void> {
    return proactiveTickImpl(this);
  }

  maybeDream(now: number): void {
    maybeDreamImpl(this, now);
  }

  pushRhythmWake(now: number): Promise<void> {
    return pushRhythmWakeImpl(this, now);
  }

  pushProactive(now: number): Promise<void> {
    return pushProactiveImpl(this, now);
  }

  captureProactiveScreen(now: number): Promise<BlobInput[] | null> {
    return captureProactiveScreenImpl(this, now);
  }

  /** 主动搭话这一轮的结果：开口了就重置退避，没开口就下次等更久。 */
  settleProactiveResult(spoke: boolean, now: number): void {
    settleProactiveResultImpl(this, spoke, now);
  }

  /**
   * 自动陪聊回复语言：按「系统」页的「自动陪聊回复语言」设置，给这次自动搭话事件生成语言要求。
   * zh=一律中文（默认）；en=一律英文；auto=跟随内容（听声的全英文片段用英文，其余用中文；陪看/游戏/弹幕按内容判断）。
   */
  replyLanguageRule(source: 'audio' | 'media' | 'game' | 'danmaku' | 'welcome' | 'self', englishOnly = false): string {
    return replyLanguageRuleImpl(this, source, englishOnly);
  }

  /** 某个功能的自动事件刚递给 Coo：记下这个功能自己的冷却，并等这一轮 pet_say / end_turn 判定是否真的开口。 */
  markCompanionEventPushed(kind: 'audio' | 'media' | 'game' | 'danmaku'): void {
    markCompanionEventPushedImpl(this, kind);
  }

  /** 某个功能还要等多久才能再次自动开口（每个功能独立冷却，默认 0 = 不等待；按桌宠回应模式缩放）。 */
  holdRemainingMs(kind: 'audio' | 'media' | 'game' | 'danmaku', now = Date.now()): number {
    return holdRemainingMsImpl(this, kind, now);
  }

  companionCooldownActive(kind: 'audio' | 'media' | 'game' | 'danmaku'): boolean {
    return companionCooldownActiveImpl(this, kind);
  }

  setCompanionPreparing(kind: 'audio' | 'media' | 'game' | 'danmaku', value: boolean): void {
    setCompanionPreparingImpl(this, kind, value);
  }

  clearThinkingTimer(): void {
    clearThinkingTimerImpl(this);
  }

  /** 这一轮结束后稍等片刻把思考关回去；期间来了新的一批（delivering）会取消。 */
  scheduleThinkingOff(): void {
    scheduleThinkingOffImpl(this);
  }

  /**
   * 判断一条用户消息是否需要“认真想一下”：需要分析/写代码/解释/规划等复杂任务才打开思考，
   * 闲聊、短句、陪聊相关的一律关着（快）。
   */
  looksLikeComplexRequest(text: string): boolean {
    return looksLikeComplexRequestImpl(this, text);
  }

  /** 新一轮投递：如果是用户的新消息就按复杂程度切思考；不是用户消息（自动陪聊）就保持关闭。 */
  maybeSwitchThinkingForTurn(): void {
    maybeSwitchThinkingForTurnImpl(this);
  }

  smartThinkingPort(): number | null {
    return smartThinkingPortImpl(this);
  }

  /**
   * 把 Coopanion 当前激活供应商的思考开关切成开/关（通过宿主本地 API，热生效）。
   * 只处理支持 spec.thinking 的 openai-responses-compat 端点；失败静默忽略，不影响陪聊。
   */
  applyHostThinking(on: boolean): Promise<void> {
    return applyHostThinkingImpl(this, on);
  }

  clearAwayTimer(): void {
    clearAwayTimerImpl(this);
  }

  scheduleAwayWatcher(delayMs = AWAY_POLL_INTERVAL_MS): void {
    scheduleAwayWatcherImpl(this, delayMs);
  }

  /**
   * 久别回来问候：定时读键鼠空闲时长（不记录按键内容）。
   * 空闲超过 5 分钟记下离开时刻（最后一次键鼠输入）；之后用户回来动了鼠标/键盘、且这次离开超过 10 分钟，
   * 就递给 Coo 一条「久别回来」事件让它主动打个招呼。短时间离开、正在聊天或陪聊进行中都不打扰。
   */
  pollAwayGreeting(): Promise<void> {
    return pollAwayGreetingImpl(this);
  }

  pushAwayGreeting(awayMinutes: number): Promise<void> {
    return pushAwayGreetingImpl(this, awayMinutes);
  }

  audioTranscribeConfig(): { url: string; model: string; key: string; language?: string } | null {
    return audioTranscribeConfigImpl(this);
  }

  syncAudioListening(): void {
    syncAudioListeningImpl(this);
  }

  startAudioListening(): void {
    startAudioListeningImpl(this);
  }

  clearAudioPreroll(): void {
    clearAudioPrerollImpl(this);
  }

  pushAudioPreroll(chunk: Buffer): void {
    pushAudioPrerollImpl(this, chunk);
  }

  takeAudioPreroll(): void {
    takeAudioPrerollImpl(this);
  }

  stopAudioListening(): void {
    stopAudioListeningImpl(this);
  }

  /** 转写一小段音频（单独包一层，方便测试替身）。 */
  transcribeAudio(wav: Buffer, config: { url: string; model: string; key: string; language?: string }): Promise<string> {
    return transcribeAudioImpl(this, wav, config);
  }

  flushAudioChunks(): Promise<void> {
    return flushAudioChunksImpl(this);
  }

  /**
   * 听声前保证有一张实时画面：已有刚抓的共享画面就直接用；
   * 每次先采一次低分辨率画面确认画面没变（抖音/B站切视频时，缓存不到 8 秒也可能已经是旧视频），
   * 画面变了（或还没有画面）就补抓一张；白屏/黑屏/加载占位不当作当前画面。
   */
  ensureVisionFrameForHeard(): Promise<void> {
    return ensureVisionFrameForHeardImpl(this);
  }

  /** 给听声事件补上当前/刚切换的媒体信息，避免抖音等不报标题时 Coo 还按旧内容接话。 */
  heardMediaContextLines(hasFreshVision = false): string[] {
    return heardMediaContextLinesImpl(this, hasFreshVision);
  }

  /**
   * 听声抢到这一轮时，顺手用媒体会话刷新「正在播放的是谁」——只读标题/类型，不做识曲/歌词查询，
   * 免得拖慢听声；换歌/换视频时清掉上次识曲与歌词参考，避免把旧歌的歌词硬套到新歌上。
   */
  refreshMediaContextForHeard(): Promise<void> {
    return refreshMediaContextForHeardImpl(this);
  }

  captureSpokenMemoryFromTap(event: unknown): void {
    captureSpokenMemoryFromTapImpl(this, event);
  }

  /** 模型在气泡里说“记小本本/记下了”时，真把这句话记进记忆，避免口头承诺没落盘。 */
  captureSpokenPromise(script: string): void {
    captureSpokenPromiseImpl(this, script);
  }

  invalidateIndex(): void {
    invalidateIndexImpl(this);
  }

  /** 面板推送：连上先发一份当前状态；之后每次写入广播新状态，打开着的面板不用切换页面。 */
  stream(panel: string, socket: WorldStreamSocket): void {
    if (panel !== PANEL_ID) throw new Error(`未知面板：${panel}`);
    this.streamClients.add(socket);
    socket.onClose(() => this.streamClients.delete(socket));
    this.sendState(socket);
  }

  sendState(socket: WorldStreamSocket, frame = ''): void {
    if (!socket.open) return;
    try {
      socket.send(frame || JSON.stringify({ type: 'state', state: this.panelState() }));
    } catch {
      this.streamClients.delete(socket);
    }
  }

  broadcastState(state?: Record<string, unknown>): void {
    if (this.streamClients.size === 0) return;
    // 同一轮事件循环里的多次写入合并成一次推送；显式传入的状态优先，否则推送时再算最新状态。
    this.broadcastQueued = state ?? null;
    if (this.broadcastScheduled) return;
    this.broadcastScheduled = true;
    queueMicrotask(() => {
      this.broadcastScheduled = false;
      const queued = this.broadcastQueued;
      this.broadcastQueued = undefined;
      if (this.streamClients.size === 0) return;
      const frame = JSON.stringify({ type: 'state', state: queued ?? this.panelState() });
      for (const socket of [...this.streamClients]) this.sendState(socket, frame);
    });
  }

  panelStateAndBroadcast(): Record<string, unknown> {
    const state = this.panelState();
    this.broadcastState(state);
    return state;
  }

  /**
   * 自动增量索引：写入后重建关键词索引；配了 embedding 就补算缺少的向量。
   * 写入先做短防抖（连续写入合并成一轮）；同时只跑一份任务，期间又有写入就等这一轮跑完再补一轮。
   */
  scheduleAutoIndex(): void {
    scheduleAutoIndexImpl(this);
  }

  clearAutoIndexTimer(): void {
    clearAutoIndexTimerImpl(this);
  }

  runAutoIndexTask(): Promise<void> {
    return runAutoIndexTaskImpl(this);
  }

  waitForAutoIndex(): Promise<void> {
    return waitForAutoIndexImpl(this);
  }

  ensureIndex(force = false): ConciergeIndex {
    return ensureIndexImpl(this, force);
  }

  embeddingKey(): string {
    return embeddingKeyImpl(this);
  }

  asrKey(): string {
    return asrKeyImpl(this);
  }

  asrHasOwnKey(): boolean {
    return asrHasOwnKeyImpl(this);
  }

  embeddingConfig(): EmbeddingConfig | null {
    return embeddingConfigImpl(this);
  }

  vectorInfo(): { count: number; dim: number; updatedAt: string } {
    return vectorInfoImpl(this);
  }

  /** Refresh the local vector cache for the current chunks/memories; embeddings come only from the user's endpoint. */
  syncVectorIndex(index: ConciergeIndex, memories?: MemoryEntry[]): Promise<{ data: VectorIndexData; config: EmbeddingConfig } | null> {
    return syncVectorIndexImpl(this, index, memories);
  }

  /** Keyword index first; when embeddings are configured, semantic hits fuse in by rank. */
  hybridSearch(query: string, limit: number): Promise<SearchHits> {
    return hybridSearchImpl(this, query, limit);
  }

  /** 从事件库最近的一段里取最后一条新的用户消息（桌宠气泡/对话页、控制台对话）。 */
  latestUserMessage(afterCursor: number, beforeTs?: string): { cursor: number; text: string } | null {
    return latestUserMessageImpl(this, afterCursor, beforeTs);
  }

  autoRecall(): Promise<void> {
    return autoRecallImpl(this);
  }

  /** 自动记忆初版：用户明确说「记住… / 记一下… / 别忘了…」时，把那句话自动存成一条记忆。 */
  autoRemember(): Promise<void> {
    return autoRememberImpl(this);
  }

  searchTool(): ToolDef {
    return searchToolImpl(this);
  }

  rememberTool(): ToolDef {
    return rememberToolImpl(this);
  }

  addKnowledgeTool(): ToolDef {
    return addKnowledgeToolImpl(this);
  }

  imageOutcome(text: string, bytes: Buffer, mime: string, name: string, fallbackText: string): ToolOutcome {
    return imageOutcomeImpl(this, text, bytes, mime, name, fallbackText);
  }

  lookTool(): ToolDef {
    return lookToolImpl(this);
  }

  filesTool(): ToolDef {
    return filesToolImpl(this);
  }

  controlTool(): ToolDef {
    return controlToolImpl(this);
  }

  clampInt(value: unknown, min: number, max: number, fallback: number): number {
    return clampIntImpl(this, value, min, max, fallback);
  }

  requireCompanion(kind: 'screen' | 'media' | 'files' | 'control'): void {
    requireCompanionImpl(this, kind);
  }

  captureScreenFrame(maxWidth = 1600): Promise<ScreenFrame> {
    return captureScreenFrameImpl(this, maxWidth);
  }

  /** 对刚拍的屏幕帧做本地 OCR；失败不影响截图本身，只返回不可用说明。 */
  ocrScreenFrame(frame: ScreenFrame, maxLines: number): Promise<string> {
    return ocrScreenFrameImpl(this, frame, maxLines);
  }

  screenshotPoint(xValue: unknown, yValue: unknown): { x: number; y: number } {
    return screenshotPointImpl(this, xValue, yValue);
  }

  lookAtFile(rawPath: string, at: number): Promise<ToolOutcome> {
    return lookAtFileImpl(this, rawPath, at);
  }

  listLocalDirectory(rawPath: string, limit: number): Promise<string> {
    return listLocalDirectoryImpl(this, rawPath, limit);
  }

  readLocalText(rawPath: string, maxChars: number): Promise<string> {
    return readLocalTextImpl(this, rawPath, maxChars);
  }

  requireSystemAdmin(): void {
    requireSystemAdminImpl(this);
  }

  absolutePath(value: unknown, name = 'path'): string {
    return absolutePathImpl(this, value, name);
  }

  guardDestructivePath(target: string): void {
    guardDestructivePathImpl(this, target);
  }

  recyclePath(target: string): Promise<string> {
    return recyclePathImpl(this, target);
  }

  cleanTempFiles(daysRaw: unknown): Promise<string> {
    return cleanTempFilesImpl(this, daysRaw);
  }

  uninstallApplication(args: Record<string, unknown>): Promise<string> {
    return uninstallApplicationImpl(this, args);
  }

  systemTool(): ToolDef {
    return systemToolImpl(this);
  }

  panelState(): Record<string, unknown> {
    return panelStateImpl(this);
  }

  exportState(): Record<string, unknown> {
    return exportStateImpl(this);
  }

  importPayload(value: unknown): { memories: number; docs: number; skipped: number } {
    return importPayloadImpl(this, value);
  }

  panelInvoke(panel: string, method: string, args: unknown[]): Promise<unknown> {
    return panelInvokeImpl(this, panel, method, args);
  }
}
