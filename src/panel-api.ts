/** panel-api：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { DOC_TITLE_MAX_CHARS, splitForMemory } from './store.ts';
import { bondLevel, bondProgress, dominantMoods, emotionSummary } from './proactive.ts';
import { highlightTerms } from './search.ts';
import { embedTexts } from './embeddings.ts';

import { interruptSpeech } from './tts.ts';

import { type LiveWindowInfo } from './live-capture.ts';
import { defaultLiveCropForWindow, detectLiveEndedPage, formatLiveCommentLine, liveKindLabel, normalizeLiveText, parseLiveComments } from './live-comments.ts';

import { PANEL_ID, MEDIA_PANEL_ID, VOICE_PANEL_ID, PROACTIVE_PANEL_ID, EMBEDDING_KEY_NAME, ASR_KEY_NAME } from './constants.ts';
import { sanitizeLiveCrop, recordOf } from './util.ts';

export function panelStateImpl(self: ConciergeWorld): Record<string, unknown> {
    const index = self.ensureIndex();
    return {
      memories: self.store
        .listMemories()
        .map(({ id, text, updatedAt }) => ({ id, text, updatedAt }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      knowledgeFile: self.store.readKnowledgeFile(),
      autoMemory: self.autoMemoryStatus(),
      audio: {
        listening: self.settings.audioListening,
        capturing: Boolean(self.audioCapture),
        lastError: self.audioCaptureError,
      },
      live: {
        window: self.settings.liveWindow,
        status: self.liveWindowStatus,
        error: self.liveWindowError,
        lastAt: self.liveWindowLastAt,
        visible: self.liveWindowLastVisible,
        rawLines: self.liveWindowRawLines,
        rows: self.liveRows.slice(-30).map((row) => ({ ...row })),
        memory: self.liveMemory.snapshot(30),
      },
      scene: {
        auto: self.settings.sceneAuto,
        kind: self.currentScene?.kind ?? 'other',
        label: self.currentScene?.label ?? '',
        process: self.currentScene?.process ?? '',
        title: self.currentScene?.title ?? '',
        at: self.currentScene?.at ?? 0,
      },
      index: {
        items: index.memories.length,
        terms: index.termCount,
        builtAt: index.builtAt,
        autoStatus: self.autoIndexStatus,
        autoError: self.autoIndexError,
      },
      life: self.life
        ? {
            emotion: self.life.emotion,
            moodText: self.settings.emotionEnabled ? emotionSummary(self.life.emotion) : '',
            dominant: dominantMoods(self.life.emotion),
            sleeping: self.life.sleeping,
            backoffRound: self.life.backoffRound,
            lastInteractionAt: self.life.lastInteractionAt,
            lastProactiveAt: self.life.lastProactiveAt,
            lastSpokeAt: self.life.lastSpokeAt,
            nextProactiveAt: self.nextProactiveAt(),
            bond: self.life.bond,
            bondLevel: bondLevel(self.life.bond),
            bondProgress: bondProgress(self.life.bond),
            firstSeenAt: self.life.firstSeenAt,
            sharedCount: self.life.sharedCount,
            proactiveSpokeCount: self.life.proactiveSpokeCount,
            activityCounts: self.life.activityCounts,
            sharedMoments: self.life.sharedMoments.slice(-8),
            screenMemory: self.life.screenMemory.slice(-5),
            dream: self.life.dream,
          }
        : null,
    settings: {
      ...self.settings,
      embeddingHasKey: self.embeddingKey() !== '',
      asrHasKey: self.asrKey() !== '',
      asrHasOwnKey: self.asrHasOwnKey(),
    },
      embedding: self.vectorInfo(),
    };
  }

export function exportStateImpl(self: ConciergeWorld): Record<string, unknown> {
    return {
      format: 'concierge-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      memories: self.store.listMemories().map(({ text, createdAt, updatedAt }) => ({ text, createdAt, updatedAt })),
      // 知识库是从记忆自动生成的，不再单独备份/恢复；旧版导出里的 docs 会在导入时转成记忆。
      docs: [],
    };
  }

export function importPayloadImpl(self: ConciergeWorld, value: unknown): { memories: number; docs: number; skipped: number } {
    const payload = recordOf(value);
    if (payload.format !== 'concierge-export' || payload.version !== 1) {
      throw new Error('这不是 Concierge 的导出文件（format / version 不匹配）。');
    }
    if (!Array.isArray(payload.memories) || !Array.isArray(payload.docs)) {
      throw new Error('导入文件缺少 memories 或 docs 数组。');
    }
    let memories = 0;
    let docs = 0;
    let skipped = 0;
    for (const item of payload.memories) {
      try {
        const text = typeof item === 'string' ? item : recordOf(item).text;
        const result = self.store.addMemory(text);
        if (result.duplicate) skipped += 1;
        else memories += 1;
      } catch {
        skipped += 1;
      }
    }
    for (const item of payload.docs) {
      try {
        const entry = recordOf(item);
        const rawContent = typeof entry === 'string' ? entry : entry.content;
        const title = typeof entry === 'object' && entry !== null && typeof entry.title === 'string'
          ? entry.title.replace(/\s+/g, ' ').trim().slice(0, DOC_TITLE_MAX_CHARS)
          : '';
        const chunks = splitForMemory(rawContent);
        if (chunks.length === 0) {
          skipped += 1;
          continue;
        }
        for (const [position, chunk] of chunks.entries()) {
          const result = self.store.addMemory(position === 0 && title ? `${title}\n${chunk}` : chunk);
          if (result.duplicate) skipped += 1;
          else memories += 1;
        }
      } catch {
        skipped += 1;
      }
    }
    self.invalidateIndex();
    return { memories, docs, skipped };
  }

export async function panelInvokeImpl(self: ConciergeWorld, panel: string, method: string, args: unknown[]): Promise<unknown> {
    if (
      panel !== PANEL_ID &&
      panel !== MEDIA_PANEL_ID &&
      panel !== VOICE_PANEL_ID &&
      panel !== PROACTIVE_PANEL_ID
    ) {
      throw new Error(`未知面板：${panel}`);
    }
    const arg = recordOf(args[0]);
    switch (method) {
      case 'load':
        return self.panelState();
      case 'previewVoice': {
        const voiceName =
          typeof arg.voiceName === 'string' && arg.voiceName.trim()
            ? arg.voiceName.trim()
            : self.settings.voiceName;
        await self.enqueueVoice('你好呀，我是 Coo，今天也要开心。', voiceName);
        return { ok: true };
      }
      case 'runAutoMemory': {
        if (!self.settings.autoMemory) throw new Error('自动记忆还没开启。');
        await self.runAutoMemoryDigest();
        return self.panelStateAndBroadcast();
      }
      case 'search': {
        const query = typeof arg.query === 'string' ? arg.query.trim() : '';
        const hits = await self.hybridSearch(query, 20);
        return {
          memories: hits.memories.map((hit) => ({
            id: hit.memory.id,
            text: hit.memory.text,
            updatedAt: hit.memory.updatedAt,
          })),
          terms: highlightTerms(query),
        };
      }
      case 'addMemory':
        self.store.addMemory(arg.text);
        self.invalidateIndex();
        self.scheduleAutoIndex();
        return self.panelStateAndBroadcast();
      case 'updateMemory':
        self.store.updateMemory(String(arg.id ?? ''), arg.text);
        self.invalidateIndex();
        self.scheduleAutoIndex();
        return self.panelStateAndBroadcast();
      case 'removeMemory':
        self.store.removeMemory(String(arg.id ?? ''));
        self.invalidateIndex();
        self.scheduleAutoIndex();
        return self.panelStateAndBroadcast();
      case 'reindex': {
        await self.waitForAutoIndex();
        self.ensureIndex(true);
        const config = self.embeddingConfig();
        try {
          if (config) {
            self.store.writeVectors({
              url: config.url,
              model: config.model,
              dim: 0,
              vectors: {},
              updatedAt: new Date().toISOString(),
            });
            await self.syncVectorIndex(self.ensureIndex(true));
          }
          self.autoIndexStatus = 'idle';
          self.autoIndexError = '';
        } catch (error) {
          self.autoIndexStatus = 'error';
          self.autoIndexError = error instanceof Error ? error.message : String(error);
          self.broadcastState();
          throw error;
        }
        return self.panelStateAndBroadcast();
      }
      case 'exportData':
        return self.exportState();
      case 'importData': {
        const imported = self.importPayload(arg.payload);
        self.scheduleAutoIndex();
        return { ...self.panelStateAndBroadcast(), imported };
      }
      case 'saveSettings': {
        const embeddingEnabled =
          typeof arg.embeddingEnabled === 'boolean' ? arg.embeddingEnabled : self.settings.embeddingEnabled;
        const embeddingUrl =
          typeof arg.embeddingUrl === 'string' ? arg.embeddingUrl.trim() : self.settings.embeddingUrl;
        const embeddingModel =
          typeof arg.embeddingModel === 'string' ? arg.embeddingModel.trim() : self.settings.embeddingModel;
        if (embeddingEnabled && (!embeddingUrl || !embeddingModel)) {
          throw new Error('启用 embedding 之前，先填接口地址和模型名。');
        }
        const embeddingChanged =
          embeddingEnabled !== self.settings.embeddingEnabled ||
          embeddingUrl !== self.settings.embeddingUrl ||
          embeddingModel !== self.settings.embeddingModel ||
          (typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim() !== '');
        const previousVoiceName = self.settings.voiceName;
        // 设置项的校验与归一化统一在 store/settings 的 schema 里，这里直接把面板给的补丁交过去。
        self.settings = self.store.writeSettings(arg);
        if (self.settings.voiceName !== previousVoiceName) {
          // 换音色后，排队中的旧音色朗读立即作废，避免旧音色突然蹦出来。
          self.voicePending = [];
          interruptSpeech();
        }
        if (typeof arg.smartThinking === 'boolean') {
          // 刚打开智能切换：立刻把思考关到默认（复杂提问时再临时开）；关掉则不再碰供应商设置。
          self.smartThinkingApplied = null;
          if (self.settings.smartThinking) void self.applyHostThinking(false);
        }
        if (typeof arg.awayGreeting === 'boolean') {
          if (self.settings.awayGreeting) self.scheduleAwayWatcher(1_000);
          else {
            self.clearAwayTimer();
            self.awaySince = 0;
          }
        }
        if (typeof arg.liveAuto === 'boolean') {
          // 打开傻瓜式：尽快自动找直播窗口；关掉后沿用当前绑定，可手动选窗口/框选。
          if (arg.liveAuto) self.liveAutoForceBind = true;
          self.scheduleLiveWindowWatcher(300);
        }
        if (typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim() !== '') {
          try {
            self.opts.storeSecret?.(EMBEDDING_KEY_NAME, arg.embeddingKey.trim());
          } catch (error) {
            throw new Error(`embedding 密钥保存失败：${error instanceof Error ? error.message : String(error)}`);
          }
          self.settings = self.store.readSettings();
        }
        if (typeof arg.asrKey === 'string' && arg.asrKey.trim() !== '') {
          try {
            self.opts.storeSecret?.(ASR_KEY_NAME, arg.asrKey.trim());
          } catch (error) {
            throw new Error(`听声密钥保存失败：${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (embeddingChanged) self.scheduleAutoIndex();
        if (!self.settings.autoMemory) {
          self.currentMemoryTurn = null;
          self.clearAutoMemoryTimer();
        } else {
          self.scheduleAutoMemoryIdle();
        }
        self.scheduleMediaCompanion(800);
        self.syncAudioListening();
        self.syncMediaWatcher();
        self.scheduleGameCompanion(800);
        // 打开 / 关闭「自动识别当前场景」时启动 / 停止场景轮询。
        if (typeof arg.sceneAuto === 'boolean') self.syncSceneWatcher();
        return self.panelStateAndBroadcast();
      }
      case 'liveWindows': {
        const windows = await self.ensureLiveWorker().listWindows();
        const score = (w: LiveWindowInfo) => {
          const text = `${w.processName} ${w.title}`.toLowerCase();
          if (/coopanion|deepseek harness|cortico|桌面宠物/.test(text)) return 9;
          if (/直播伴侣|直播姬|livehime/.test(text)) return 0;
          if (/douyin|抖音/.test(w.processName.toLowerCase())) return 1;
          if (/bilibili|哔哩哔哩/.test(text)) return 2;
          if (/chrome|msedge|firefox|brave/.test(text)) return 3;
          return 4;
        };
        windows.sort((a, b) => score(a) - score(b) || a.title.localeCompare(b.title));
        return {
          windows: windows.map((w) => ({
            hwnd: w.hwnd,
            pid: w.pid,
            processName: w.processName,
            title: w.title,
            startTime: w.startTime,
            width: w.width,
            height: w.height,
            dpi: w.dpi,
            minimized: w.minimized,
          })),
        };
      }
      case 'liveBind': {
        const rawTarget = recordOf(arg.target);
        const hwnd = String(rawTarget.hwnd ?? '').trim();
        const pid = Number(rawTarget.pid ?? 0);
        const processName = String(rawTarget.processName ?? '').trim();
        const startTime = String(rawTarget.startTime ?? '').trim();
        if (!hwnd || !processName || !Number.isFinite(pid) || pid <= 0 || !startTime) {
          throw new Error('先选一个直播窗口。');
        }
        const info = await self.ensureLiveWorker().validate({ hwnd, pid, processName, startTime });
        self.settings = self.store.writeSettings({
          liveWindow: {
            hwnd: info.hwnd,
            pid: info.pid,
            processName: info.processName,
            title: info.title,
            startTime: info.startTime,
            crop: sanitizeLiveCrop(arg.crop, defaultLiveCropForWindow(info.processName, info.title)),
          },
        });
        self.rememberLiveCrop(self.settings.liveWindow);
        self.resetLiveCaptureState();
        self.liveWindowStatus = 'paused';
        self.scheduleLiveWindowWatcher(300);
        return self.panelStateAndBroadcast();
      }
      case 'liveSaveCrop': {
        const binding = self.settings.liveWindow;
        if (!binding) throw new Error('还没有绑定直播窗口。');
        self.settings = self.store.writeSettings({
          liveWindow: { ...binding, crop: sanitizeLiveCrop(arg.crop, binding.crop) },
        });
        self.rememberLiveCrop(self.settings.liveWindow);
        self.resetLiveCaptureState();
        self.liveWindowStatus = 'paused';
        self.scheduleLiveWindowWatcher(300);
        return self.panelStateAndBroadcast();
      }
      case 'livePreview': {
        const binding = self.settings.liveWindow;
        if (!binding) throw new Error('先绑定直播窗口，再预览。');
        const shot = await self.ensureLiveWorker().capture(binding, binding.crop, { full: true, preview: true, ocr: true });
        if (!shot.data) throw new Error('没有拿到窗口预览。');
        const page = detectLiveEndedPage(shot.ocr?.lines ?? []) ? 'ended' : 'comments';
        return {
          dataUrl: `data:${shot.mime};base64,${shot.data}`,
          width: shot.width,
          height: shot.height,
          window: binding,
          page,
          warning: page === 'ended' ? '当前是直播复盘/结束页，没有实时评论；请切回直播画面后再预览并框选评论区。' : '',
        };
      }
      case 'liveInspect': {
        const binding = self.settings.liveWindow;
        if (!binding) throw new Error('先绑定直播窗口，再检查识别。');
        const shot = await self.ensureLiveWorker().capture(binding, binding.crop, { ocr: true });
        const lines = shot.ocr?.lines ?? [];
        const comments = parseLiveComments(lines);
        return {
          comments: comments.slice(-24).map(formatLiveCommentLine),
          rawLines: lines.map((line) => normalizeLiveText(line.text)).slice(0, 60),
          width: shot.width,
          height: shot.height,
        };
      }
      case 'liveClear': {
        self.settings = self.store.writeSettings({ liveWindow: null });
        self.resetLiveCaptureState();
        self.liveRows = [];
        self.liveWindowStatus = 'idle';
        return self.panelStateAndBroadcast();
      }
      case 'liveMemory': {
        return { memory: self.liveMemory.snapshot(60) };
      }
      case 'liveMemoryUpdate': {
        const id = String(arg.id ?? '');
        self.liveMemory.update(id, {
          ...(typeof arg.text === 'string' ? { text: arg.text } : {}),
          ...(typeof arg.note === 'string' ? { note: arg.note } : {}),
        });
        return { memory: self.liveMemory.snapshot(60) };
      }
      case 'liveMemoryRemove': {
        self.liveMemory.remove(String(arg.id ?? ''));
        return { memory: self.liveMemory.snapshot(60) };
      }
      case 'liveMemoryClear': {
        if (arg.confirm !== true) throw new Error('清空弹幕记忆需要再次确认。');
        const removed = self.liveMemory.clear().removed;
        return { removed, memory: self.liveMemory.snapshot(60) };
      }
      case 'liveDeliver': {
        const row = self.liveRows.find((entry) => entry.id === String(arg.id ?? ''));
        if (!row) throw new Error('这条评论已经过期，请刷新后再选。');
        if (!self.host || !self.settings.liveWindow) throw new Error('先绑定直播窗口。');
        if (!self.settings.liveEnabled) throw new Error('直播评论采集已暂停，先开始采集。');
        if (self.isConversationBusy() || self.preparingKinds.has('danmaku')) throw new Error('Coo 正忙，等这一轮结束再交给它。');
        const now = Date.now();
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
                '【陪看 · 直播间评论（手动挑的这一条）】',
                '这是用户从识别到的直播评论里手动挑出来交给你回的一条（本机 OCR，可能有错字）：',
                `- ${row.sender}：${row.text}（${liveKindLabel(row.kind)}，权重 ${row.weight}）`,
                '就回这一条：用一两句自然接一句、吐槽或回一下；读不通就别念、别编。同一次输出里同时给出 pet_say 和 end_turn。不要说“OCR/检测到弹幕/屏幕上有弹幕”。',
              ].join('\n'),
              meta: {
                lines: [`${row.sender}：${row.text}`],
                source: 'window',
                operatorSelected: true,
              },
            },
            { trigger: 'flush' },
          );
  row.delivered = true;
  self.markCompanionEventPushed('danmaku');
          self.liveReplyTargets.push({ id: row.id, sender: row.sender, text: row.text, at: now });
          self.liveReplyTargets = self.liveReplyTargets.filter((entry) => now - entry.at < 120_000).slice(-12);
        } finally {
          self.setCompanionPreparing('danmaku', false);
        }
        return self.panelStateAndBroadcast();
      }
      case 'embeddingTest': {
        const url =
          typeof arg.embeddingUrl === 'string' && arg.embeddingUrl.trim()
            ? arg.embeddingUrl.trim()
            : self.settings.embeddingUrl;
        const model =
          typeof arg.embeddingModel === 'string' && arg.embeddingModel.trim()
            ? arg.embeddingModel.trim()
            : self.settings.embeddingModel;
        const key =
          typeof arg.embeddingKey === 'string' && arg.embeddingKey.trim()
            ? arg.embeddingKey.trim()
            : self.embeddingKey();
        if (!url || !model) throw new Error('先填 embedding 接口地址和模型名。');
        const [vector] = await embedTexts({ url, model, key }, ['concierge embedding probe']);
        return { ok: true, dim: vector?.length ?? 0 };
      }
      default:
        throw new Error(`未知操作：${method}`);
    }
  }
