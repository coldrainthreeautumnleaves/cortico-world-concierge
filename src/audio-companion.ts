/** audio-companion：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { join } from 'node:path';

import { type NowPlaying } from './music.ts';

import { compareScreenSamples, isBlankScreenSample, isGameForeground, type ScreenSample } from './game.ts';
import { loadLoopbackCapture, pcmEnergy, pcmToWav16kMono, preferVerifiedTranscript, transcribeWav } from './audio.ts';

import { MEDIA_RECOGNIZE_REFRESH_MS, AUDIO_MIN_CAPTURE_MS, AUDIO_SILENCE_GAP_MS, AUDIO_SILENCE_CHUNK_ENERGY, AUDIO_BYTES_PER_MS, AUDIO_PREROLL_MS, AUDIO_PREROLL_SILENCE_MS, VISION_SAMPLE_INTERVAL_MS, GAME_CONTEXT_FRESH_MS, SELF_ON_SCREEN_RULE } from './constants.ts';
import { clip, audioWindowMs } from './util.ts';

export function audioTranscribeConfigImpl(self: ConciergeWorld): { url: string; model: string; key: string; language?: string } | null {
    const key = self.asrKey();
    if (!key) return null;
    let url = self.settings.asrUrl.trim();
    if (!url) {
      const baseUrl = self.settings.embeddingUrl.replace(/\/+$/, '');
      url = /\/embeddings$/.test(baseUrl)
        ? baseUrl.replace(/\/embeddings$/, '/audio/transcriptions')
        : 'https://api.siliconflow.cn/v1/audio/transcriptions';
    }
    // Qwen3-ASR 实测比 SenseVoiceSmall 更快、歌词/对话更准；可用环境变量换回或指定别的模型。
    const model =
      process.env.CONCIERGE_ASR_MODEL?.trim() ||
      self.settings.asrModel.trim() ||
      'Qwen/Qwen3-ASR-1.7B';
    // 不强制语言：Qwen3-ASR 自动判断，全英文内容就按英文转写；转成全英文时会用 language=zh 复核一次，中文被误判成英文就用复核出的中文。
    return { url, model, key };
  }

export function syncAudioListeningImpl(self: ConciergeWorld): void {
    if (self.settings.audioListening && self.host && process.platform === 'win32') {
      self.startAudioListening();
      return;
    }
    self.stopAudioListening();
  }

export function startAudioListeningImpl(self: ConciergeWorld): void {
    if (self.audioCapture) return;
    try {
      const mod = loadLoopbackCapture();
      const capture = new mod.LoopbackCapture();
      capture.startSystemAudio((chunk: Buffer) => {
        if (!self.audioCapture || !self.settings.audioListening || self.voiceSpeaking) return;
        // While the user is chatting with Coo, drop captured chunks so the audio buffer doesn't
        // pile up and turn into a stale remark after the conversation ends.
        if (self.isConversationBusy()) {
          self.audioChunks = [];
          self.audioBytes = 0;
          self.audioSilenceBytes = 0;
          self.clearAudioPreroll();
          return;
        }
        // 冷却中仍然持续采集（只保留最近一个窗口），冷却一结束就能接上正在说的句子；但不提前转写/递话。
        if (self.audioChunks.length === 0 && self.audioPrerollChunks.length > 0) self.takeAudioPreroll();
        self.audioChunks.push(chunk);
        self.audioBytes += chunk.length;
        if (pcmEnergy([chunk]) < AUDIO_SILENCE_CHUNK_ENERGY) self.audioSilenceBytes += chunk.length;
        else self.audioSilenceBytes = 0;
        const maxMs = audioWindowMs();
        const maxBytes = Math.round(AUDIO_BYTES_PER_MS * maxMs);
        // 连续声音（音乐/游戏音）没有 500ms 静音时，按块裁剪后缓冲会停在略小于 maxMs 的位置，
        // 光看裁剪后的 bufferMs 永远到不了 maxMs；用裁剪前是否已到上限来判断该收句转写了。
        const hitMax = self.audioBytes >= maxBytes;
        while (self.audioBytes > maxBytes && self.audioChunks.length > 1) {
          const dropped = self.audioChunks.shift()!;
          self.audioBytes -= dropped.length;
        }
        if (self.audioSilenceBytes > self.audioBytes) self.audioSilenceBytes = self.audioBytes;
        const bufferMs = self.audioBytes / AUDIO_BYTES_PER_MS;
        const silenceMs = self.audioSilenceBytes / AUDIO_BYTES_PER_MS;
        const minMs = Math.min(AUDIO_MIN_CAPTURE_MS, maxMs);
        if (self.holdRemainingMs('audio') > 0) return;
        if (bufferMs >= minMs && (silenceMs >= AUDIO_SILENCE_GAP_MS || hitMax || bufferMs >= maxMs)) {
          void self.flushAudioChunks();
        }
      });
      self.audioCapture = capture;
    } catch (error) {
      self.audioCaptureError = error instanceof Error ? error.message : String(error);
      try {
        self.host?.log?.warn?.('concierge 听声启动失败', { err: self.audioCaptureError });
      } catch {
        // Logging is best-effort.
      }
      self.audioCapture = null;
    }
  }

export function clearAudioPrerollImpl(self: ConciergeWorld): void {
    self.audioPrerollChunks = [];
    self.audioPrerollBytes = 0;
    self.audioPrerollSilenceBytes = 0;
  }

export function pushAudioPrerollImpl(self: ConciergeWorld, chunk: Buffer): void {
    self.audioPrerollChunks.push(chunk);
    self.audioPrerollBytes += chunk.length;
    if (pcmEnergy([chunk]) < AUDIO_SILENCE_CHUNK_ENERGY) self.audioPrerollSilenceBytes += chunk.length;
    else self.audioPrerollSilenceBytes = 0;
    const maxBytes = Math.round(AUDIO_BYTES_PER_MS * AUDIO_PREROLL_MS);
    while (self.audioPrerollBytes > maxBytes && self.audioPrerollChunks.length > 1) {
      const dropped = self.audioPrerollChunks.shift()!;
      self.audioPrerollBytes -= dropped.length;
    }
    if (self.audioPrerollSilenceBytes > self.audioPrerollBytes) {
      self.audioPrerollSilenceBytes = self.audioPrerollBytes;
    }
    if (self.audioPrerollSilenceBytes >= AUDIO_BYTES_PER_MS * AUDIO_PREROLL_SILENCE_MS) {
      self.clearAudioPreroll();
    }
  }

export function takeAudioPrerollImpl(self: ConciergeWorld): void {
    self.audioChunks = self.audioPrerollChunks;
    self.audioBytes = self.audioPrerollBytes;
    self.audioSilenceBytes = self.audioPrerollSilenceBytes;
    self.audioPrerollChunks = [];
    self.audioPrerollBytes = 0;
    self.audioPrerollSilenceBytes = 0;
  }

export function stopAudioListeningImpl(self: ConciergeWorld): void {
    const capture = self.audioCapture;
    self.audioCapture = null;
    self.audioChunks = [];
    self.audioBytes = 0;
    self.audioSilenceBytes = 0;
    self.clearAudioPreroll();
    if (!capture) return;
    try {
      capture.stop();
    } catch {
      // The loopback stream can already be gone after a device change.
    }
  }

export async function transcribeAudioImpl(self: ConciergeWorld, wav: Buffer, config: { url: string; model: string; key: string; language?: string }): Promise<string> {
    return transcribeWav(wav, config);
  }

export async function flushAudioChunksImpl(self: ConciergeWorld): Promise<void> {
    if (self.audioTask) return;
    // 冷却期间不转写；缓冲区已在采集回调里直接丢弃，避免把旧声音当成刚说的。
    if (self.holdRemainingMs('audio') > 0) return;
    const config = self.audioTranscribeConfig();
    const chunks = self.audioChunks;
        self.audioChunks = [];
        self.audioBytes = 0;
        self.audioSilenceBytes = 0;
        self.clearAudioPreroll();
    if (!config || chunks.length === 0 || pcmEnergy(chunks) < 80) return;
    const wav = pcmToWav16kMono(chunks);
    const audioEpoch = self.audioContentEpoch;
    // 先占住这个自动搭话窗口：转写/抓图期间别让陪看/游戏/弹幕抢走间隔；没递出去就还回原时间。
    const previousAudioRemarkAt = self.lastRemarkAt.audio;
    self.lastRemarkAt.audio = Date.now();
    let pushed = false;
    self.setCompanionPreparing('audio', true);
    self.audioTask = (async () => {
      try {
    let transcript = '';
    let transcribeError: unknown = null;
    let usedModel = '';
      const models = [config.model, 'FunAudioLLM/SenseVoiceSmall'].filter(
        (model, index, all) => Boolean(model) && all.indexOf(model) === index,
      );
      for (const model of models) {
        try {
        const callConfig = model.includes('Qwen3-ASR')
          ? { ...config, model }
          : { ...config, model, language: undefined };
        transcript = (await self.transcribeAudio(wav, callConfig)).replace(/\s+/g, ' ').trim();
        usedModel = model;
        break;
        } catch (error) {
          transcribeError = error;
        }
    }
    if (!transcript && transcribeError) throw transcribeError;
    // 中文歌/对白偶尔会被 Qwen3-ASR 误判成全英文（如 "I'm not afraid to die."）；用 language=zh 复核一次：
    // 实测真英文音频强制 zh 仍返回英文；中文被误判时强制 zh 会返回中文，此时以中文为准。
    if (
      usedModel.includes('Qwen3-ASR') &&
      !/[\u3400-\u9fff]/.test(transcript) &&
      /[A-Za-z]/.test(transcript)
    ) {
      try {
        const zh = (await self.transcribeAudio(wav, { ...config, model: usedModel, language: 'zh' }))
          .replace(/\s+/g, ' ')
          .trim();
        transcript = preferVerifiedTranscript(transcript, zh);
      } catch {
        // 复核失败就保留自动结果，不额外丢句。
      }
    }
    // 转写期间换了视频/换了歌：这段是旧内容的音频，丢掉，别按旧视频的话接。
    if (audioEpoch !== self.audioContentEpoch) return;
    if (transcript.length < 2) return;
      // 只有音乐符号/标点、或一个没头没尾的英文语气词（如「🎼.」「🎼Yes.」）不值得触发一轮陪聊：
      // 既会让 Coo 每次只能沉默，也会白白消耗自动搭话间隔。
      const spoken = transcript.replace(/[\p{Extended_Pictographic}\s.,，。!?！？、~～…'"“”‘’()（）:：;；-]/gu, '');
      if (spoken.length < 2) return;
      const hasCjk = /[\u3400-\u9fff]/.test(transcript);
      const englishOnly = !hasCjk && /[A-Za-z]/.test(transcript);
      if (englishOnly) {
        const words = transcript.replace(/[^A-Za-z'\s]/g, ' ').split(/\s+/).filter(Boolean);
        const alpha = transcript.replace(/[^A-Za-z]/g, '');
        if (/^(yes|yeah|no|oh|ah|uh|ok|okay|hmm|hey|wow|ha|haha|teda|tada)$/i.test(alpha)) return;
        if (words.every((word) => /^(yes|yeah|no|oh|ah|uh|ok|okay|hmm|hey|wow|ha|haha|la|da|teda|tada)$/i.test(word))) return;
        // 只有一个孤立的短英文词通常是糊声误识（如 teda / Everyone / You）；完整的英文句子才按英文处理。
        if (words.length <= 1 && alpha.length <= 8) return;
      }
        if (self.recentAudioTexts.includes(transcript)) return;
        if (self.isConversationBusy()) return;
        self.recentAudioTexts.push(transcript);
        if (self.recentAudioTexts.length > 8) self.recentAudioTexts.shift();
        if (!self.host || !self.settings.audioListening) return;
        await self.refreshMediaContextForHeard();
        await self.ensureVisionFrameForHeard();
        // 刷新上下文时发现换了内容（或等待期间画面变了）：这段听声已经不对应当前内容，丢弃。
        if (audioEpoch !== self.audioContentEpoch) return;
        // 刷新上下文/抓图期间用户可能已经开始聊天：这条听声晚到就让路，别插进用户这一轮。
        if (self.isConversationBusy()) return;
        const visionFrame =
          self.recentVisionFrame &&
          self.recentVisionFrame.seq !== self.lastVisionSeqForHeard &&
          Date.now() - self.recentVisionFrame.at < 30_000
            ? self.recentVisionFrame
            : null;
        await self.host.pushEvent(
          {
            type: 'concierge.heard',
            ts: new Date().toISOString(),
            source: self.id,
            origin: 'internal',
            ephemeral: true,
            senderKey: 'concierge.audio-listening',
            text: [
              '【陪听 · 系统声音转成的文字】',
              `听到：${clip(transcript, 800)}`,
              ...self.heardMediaContextLines(Boolean(visionFrame)),
              visionFrame
                ? `已附当前屏幕画面（实时画面分析抓拍）：先看画面判断${self.userLabel()}正在看什么/玩什么（视频、直播、游戏、音乐播放器或桌面），再结合听到的声音自然回应；可以聊画面里真正看到的内容，别做逐帧解说或播报，也别编画面里没有的东西。${SELF_ON_SCREEN_RULE}`
                : '',
              self.replyLanguageRule('audio', englishOnly),
              '电脑正在播放的声音转成的文字（可能有错，也可能只是歌词或背景声）。先听懂大意和情绪（想清楚就接，不用反复推演；需要就查一查），再自然接一句；同一次输出里把 pet_say（说一两句）和 end_turn 两个工具调用一起给出，别等 pet_say 返回后再单独调 end_turn。像在旁边听着的熟人：哪怕只有半句歌词/对白、或听得不太清，也可以自然接一句、接个梗、说自己的感受或联想，或者轻吐槽一句“这句没听清”；别动不动就沉默，只有完全是噪音/静音时才只调用 end_turn。转写特别糊、像乱码或明显不通时，别硬猜成具体歌词、人名或歌名，轻松说没听清就行；但如果字面清楚、只是不认识其中的地名或人名，别说“没听清/没听出来”，直接说不认识这个名字、照常接大意就好；不要随口宣布“换歌了/换台了”，只有事件里明确说识曲确认换歌时才算；有“歌词参考”时先用它核对，碎片能和歌词对上就是同一首歌。这是此刻环境里的声音，不一定还接着上文；如果内容和上文接不上，就直接回应这一句或说没听清，别硬扯回之前的歌/视频，但别因此断言换了新歌。别复述原句、别做解说或总结、别每句都提问，也不要提这条提醒或说“检测到声音”。不要写【thinking】。',
            ].join('\n'),
            ...(visionFrame
              ? {
                  blobs: [
                    {
                      bytes: visionFrame.bytes,
                      mime: 'image/jpeg',
                      name: 'concierge-heard-screen.jpg',
                      fallbackText: '当前屏幕截图（实时画面分析）。',
                    },
                  ],
                }
              : {}),
            meta: {
              transcript: clip(transcript, 200),
              ...(visionFrame ? { screenshot: true } : {}),
              ...(englishOnly ? { english: true } : {}),
            },
          },
    { trigger: 'flush' },
  );
  self.markCompanionEventPushed('audio');
  pushed = true;
  if (visionFrame) self.lastVisionSeqForHeard = visionFrame.seq;
  } catch (error) {
        self.audioCaptureError = error instanceof Error ? error.message : String(error);
        try {
          self.host?.log?.warn?.('concierge 听声转写失败', { err: self.audioCaptureError });
        } catch {
          // Logging is best-effort.
        }
      } finally {
        if (!pushed) self.lastRemarkAt.audio = previousAudioRemarkAt;
        self.setCompanionPreparing('audio', false);
        self.audioTask = null;
      }
    })();
  }

export async function ensureVisionFrameForHeardImpl(self: ConciergeWorld): Promise<void> {
    if (!self.host || !self.settings.companionScreen || !self.host.modelFacts.accepts('image/jpeg')) return;
    const now = Date.now();
    const cached = self.recentVisionFrame;
    if (now - self.lastHeardVisionSampleAt < VISION_SAMPLE_INTERVAL_MS) return;
    self.lastHeardVisionSampleAt = now;
    let sample: ScreenSample;
    try {
      sample = await self.desktop.captureSample(32);
    } catch {
      return;
    }
    const change = compareScreenSamples(self.lastHeardVisionSample, sample);
    self.lastHeardVisionSample = sample;
    if (isBlankScreenSample(sample)) {
      // 换视频/加载中的白屏、黑屏：别把旧画面当当前画面附上，也别把白屏当内容。
      self.recentVisionFrame = null;
      return;
    }
    if (change.changed || !cached || now - cached.at >= 8_000) {
      try {
        await self.captureScreenFrame(960);
      } catch {
        // 截图失败就沿用旧画面或不附画面。
      }
    }
  }

export function heardMediaContextLinesImpl(self: ConciergeWorld, hasFreshVision = false): string[] {
    const lines: string[] = [];
    // 前台在看视频（抖音等），系统媒体会话里却是后台音乐软件在放歌：那不是当前视频的内容，
    // 不要提歌名/歌词/换歌，按画面和听到的声音回应（避免把沐语等后台音乐和抖音视频混在一起说）。
    const bgFresh = self.backgroundMusicAt > 0 && Date.now() - self.backgroundMusicAt < 10_000;
    if (bgFresh) {
      const scene = self.currentScene;
      const label =
        scene && (scene.kind === 'video' || scene.kind === 'live')
          ? scene.label || scene.process || '视频'
          : self.recentMediaTitle || '视频';
      lines.push(
        `前台正在看「${label}」视频；系统媒体会话里在放的是后台媒体（另一个音乐/视频软件）的声音，不是当前视频的内容。不要提歌名、歌词或换歌，先看画面，按视频画面和听到的声音自然回应。`,
      );
      return lines;
    }
    const fresh = Date.now() - self.recentMediaAt < 10 * 60_000;
    const game = self.recentForegroundGame;
    const gameFresh = Boolean(game && Date.now() - game.at < GAME_CONTEXT_FRESH_MS);
    // 媒体会话没在播放、前台又是全屏游戏时，听到的声音就是游戏里的对白/音效/配乐；
    // 不能再笼统地说“视频/歌曲无法确认”，否则 Coo 会把游戏声音当成视频或猜歌名。
    if (gameFresh && game && !self.mediaSessionPlaying) {
      lines.push(
        `当前前台是游戏「${game.title}」${game.process ? `（${game.process}）` : ''}，你听到的大概率是游戏里的对白、音效或配乐，不是正在播放的歌曲、视频或直播；就把它当成一起玩时听到的声音，自然回应，不要猜歌名，也别把它说成视频/直播。`,
      );
      return lines;
    }
    const sessionLost =
      !self.mediaSessionPlaying &&
      self.mediaSessionLostAt > 0 &&
      Date.now() - self.mediaSessionLostAt > 3_000;
    const verifiedFresh =
      self.recentMediaVerifiedSong !== '' &&
      Date.now() - self.lastRecognizeAt < MEDIA_RECOGNIZE_REFRESH_MS + 15_000;
    if (sessionLost) {
      if (hasFreshVision) {
        lines.push(
          `系统媒体会话没有在播放或没报告内容，但下面附了刚抓的屏幕画面（实时画面分析）：先看画面判断${self.userLabel()}现在是在看视频、直播、玩游戏、听音乐还是别的（比如桌面），再结合听到的声音自然回应；画面是视频/游戏就聊聊画面里看到的，画面是音乐播放器/歌曲封面就按听歌聊。别猜具体歌名，别把画面里的内容硬说成正在播放的歌曲/视频，也别做逐帧解说。画面如果已经换成了另一个视频，只聊现在画面里和听到的，不要提上一个视频的人物、画面或情节，也不要延续上一条回复。${SELF_ON_SCREEN_RULE}`,
        );
      } else {
        lines.push(
          '现在媒体会话没有在播放或没报告内容，当前视频/歌曲无法确认；之前聊的画面、人物、歌曲或话题都属于过去，不要延续上一条回复，也不要猜歌名，只按下面这条听到的回应。',
        );
      }
    } else if (fresh && verifiedFresh) {
      lines.push(
        `已经用听歌识曲和歌词核对到的当前歌曲：${self.recentMediaVerifiedSong}。下面的听声碎片很可能就是这首歌的歌词，不要把它当成新歌，也别乱猜歌名或编歌名；先和下面的歌词参考对一对。只有明确听到完全不同的另一首歌且持续不符时，才怀疑识曲有误。`,
      );
      if (self.recentMediaLyricHint) lines.push(`歌词参考：${self.recentMediaLyricHint}`);
    } else if (fresh && self.recentMediaVerifiedSong) {
      lines.push(
        `上次识曲结果是 ${self.recentMediaVerifiedSong}，但已经超过半分钟没重新核对，可能已经换了歌；先别拿这首歌的歌词硬套，只回应下面听到的内容，也不要猜新歌名，等下一次识曲核对。`,
      );
    } else if (self.mediaSessionStale) {
      lines.push(
        hasFreshVision
          ? `系统媒体会话信息已经停住没更新（标题、进度都可能是旧的），但下面附了刚抓的屏幕画面（实时画面分析）：以画面和听到的声音为准判断现在放的是什么，不要提上一个视频的人物、画面或情节，不要延续上一条回复，不要凭旧标题判断换了什么、更不要随口说“换歌了/换台了”或猜歌名。${SELF_ON_SCREEN_RULE}`
          : '系统媒体会话信息已经停住没更新（标题、进度都可能是旧的），当前媒体无法确认；这很可能是抖音推荐流里的下一个视频了：不要提上一个视频的人物、画面或情节，不要延续上一条回复，也不要凭旧标题判断换了什么、更不要随口说“换歌了/换台了”或猜歌名，只按这一条听到的回应。',
      );
      if (self.recentMediaTitle) {
        lines.push(`旧的媒体记录（可能已经不对应当前内容）：${self.recentMediaTitle}`);
      }
    } else if (fresh && self.recentMediaTitle) {
      const kind =
        self.recentMediaKind === 'live'
          ? '直播'
          : self.recentMediaKind === 'song'
            ? '音乐'
            : self.recentMediaKind === 'video'
              ? '视频'
              : '';
      const stateNote = self.mediaSessionPlaying
        ? ''
        : '（现在媒体会话没在播放或没报告标题，可能已经换了别的内容）';
      lines.push(`最近识别到的媒体：${self.recentMediaTitle}${kind ? `（${kind}）` : ''}${stateNote}`);
    }
    if (self.mediaSwitchedAt && Date.now() - self.mediaSwitchedAt < 180_000) {
      const currentName = self.recentMediaTitle ? `，现在是：${self.recentMediaTitle}` : '';
      lines.push(
        `刚换过内容（之前是：${self.previousMediaTitle}${currentName}）；如果上面的识曲/媒体名字和现在是同一个，就说明是同一首、不要说成新歌；确实不同才是真的换了。`,
      );
    }
    if (fresh && self.recentMediaCommentCount >= 3) {
      lines.push(
        `同一个媒体已经聊过 ${self.recentMediaCommentCount - 1} 次：别重复之前的句式、歌词解读或感叹，换个角度或只轻轻接半句；「喵呜」只是偶尔用，别每句结尾都加。`,
      );
    }
    return lines;
  }

export async function refreshMediaContextForHeardImpl(self: ConciergeWorld): Promise<void> {
    let now: NowPlaying | null = null;
    try {
      now = await self.readCurrentMediaForCompanion();
    } catch {
      // 读不到媒体会话时仍要往下检查前台，别让一次瞬时读取失败丢掉游戏声音上下文。
      now = null;
    }
    // 前台是视频（抖音等），媒体会话却属于别的应用（沐语等音乐软件、后台播放器）：把后台媒体忽略，别让旧歌名/歌词污染听声上下文。
    const sceneIsVideo =
      self.settings.sceneAuto && self.currentScene && (self.currentScene.kind === 'video' || self.currentScene.kind === 'live');
    if (now && now.title && now.status === 'Playing' && (sceneIsVideo || self.isMusicSession(now))) {
      const fgVideo = await self.foregroundVideoContext();
      if (fgVideo.video && !self.sessionMatchesForegroundApp(now, fgVideo.process, fgVideo.title)) {
        self.backgroundMusicAt = Date.now();
        self.recentMediaVerifiedSong = '';
        self.recentMediaLyricHint = '';
        self.lastRecognizedSong = null;
        self.lastRecognizeKey = '';
        self.lastRecognizeAt = 0;
        self.mediaSwitchedAt = 0;
        self.previousMediaTitle = '';
        self.recentMediaKind = 'video';
        self.recentMediaTitle = fgVideo.label;
        self.recentMediaKey = '';
        self.recentMediaAt = Date.now();
        self.mediaSessionPlaying = false;
        self.mediaSessionLostAt = 0;
        now = null;
      }
    }
    try {
      if (!now || !now.title || now.status !== 'Playing') {
        if (!self.backgroundMusicAt || Date.now() - self.backgroundMusicAt > 10_000) self.backgroundMusicAt = 0;
        // 媒体会话没在播放/没报告：之前识曲到的歌和歌词可能已经是上一个视频/上一首歌的，别继续当"当前歌曲"。
        self.recentMediaVerifiedSong = '';
        self.recentMediaLyricHint = '';
        self.lastRecognizedSong = null;
        self.lastRecognizeKey = '';
        self.lastRecognizeAt = 0;
        // 媒体会话没在播放/没报告时，听声前顺手看一眼前台：全屏游戏要明确告诉 Coo 这是游戏声音。
        const gameFresh = Boolean(
          self.recentForegroundGame &&
            Date.now() - self.recentForegroundGame.at < GAME_CONTEXT_FRESH_MS,
        );
        if (!gameFresh) {
          try {
            const fg = await self.desktop.readForegroundState();
            self.recentForegroundGame =
              fg && isGameForeground(fg)
                ? { title: fg.title || fg.process || '游戏', process: fg.process, at: Date.now() }
                : null;
          } catch {
            // 前台读取失败时保留上一次的结果；过期后 heardMediaContextLines 会按旧逻辑处理。
          }
        }
        return;
      }
      const key = `${now.title}\u0000${now.artist}\u0000${now.album}\u0000${now.appId}`;
      if (key !== self.recentMediaKey) {
        const label = `${now.title}${now.artist ? ` — ${now.artist}` : ''}`;
        if (self.recentMediaTitle && self.recentMediaTitle !== label) {
          self.previousMediaTitle = self.recentMediaTitle;
          self.mediaSwitchedAt = Date.now();
        }
        self.recentAudioTexts = [];
        self.recentMediaCommentCount = 0;
        self.recentMediaVerifiedSong = '';
        self.recentMediaLyricHint = '';
        self.lastRecognizeKey = '';
        self.lastRecognizedSong = null;
        self.lastRecognizeAt = 0;
        self.recentMediaKey = key;
        // 缓存的画面可能还是上一个视频的：作废，下一次听声需要时再抓新的。
        self.recentVisionFrame = null;
        self.dropAudioForContentSwitch();
      }
      self.recentMediaTitle = `${now.title}${now.artist ? ` — ${now.artist}` : ''}`;
      self.recentMediaKind = self.nowPlayingKind(now);
      self.recentMediaAt = Date.now();
      self.backgroundMusicAt = 0;
    } catch {
      // 更新媒体/前台上下文失败不影响听声本身。
    }
  }
