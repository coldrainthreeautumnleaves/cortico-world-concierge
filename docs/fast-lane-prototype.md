# 自动陪聊快线原型（0.20.1，仅供官方参考，未发布）

本分支 `experiment/fast-lane` 保留 2026-12-27 在本地试做的自动陪聊「快线」原型，给 Coopanion / Cortico 官方在 issue [Pal-AI-Lab/Coopanion#1011](https://github.com/Pal-AI-Lab/Coopanion/issues/1011) 里参考。

> **这个分支没有发布到 npm 或扩展市场。** 发布的 `0.21.0` 走官方支持的主会话路径：`pushEvent` → 主会话 Coo → 模型调 `pet_say` → 气泡/朗读。这里只是把当时的实验完整留档，方便官方判断是否值得提供受支持的接口。

## 思路

主会话路径从事件递出到气泡实测要 5–25 秒（约 2.4 万 token 上下文 + thinking），对听歌 / 看视频 / 打游戏这种实时场景太慢。

快线做法：World 扩展自己拿**当前 provider**（`home/providers/<activeProvider>/config.json` 的 `baseUrl`、`spec.model`、`secret`，密钥读同目录 `.env`）直接发一个小请求——极小 `instructions`、`reasoning: { effort: 'none' }`、`max_output_tokens: 260`、不带 `tools`，有图时附 720/640 小图——实测 0.8–3 秒拿到纯文本（偶发 10 秒+），再让桌宠把这句话显示成气泡。

## 插件侧（本分支 `src/world.ts`、`tests/concierge.test.ts`）

- `fastModelConfig()`：解析当前供应商配置（或环境变量 `CONCIERGE_FAST_MODEL_URL` / `CONCIERGE_FAST_MODEL` / `CONCIERGE_FAST_MODEL_KEY` 覆盖）。
- `callFastModel()`：`POST {baseUrl}/responses` 发上述小请求，超时 12 秒。
- `tryFastAutoRemark()`：拼场景提示词调用模型；返回 `[SKIP]` 则保持安静；没配置或失败返回 `unavailable`，调用方回退到原来的 `pushEvent` 主会话路径。
- `speakFastRemark()`：`POST http://127.0.0.1:7797/api/say { text }`，再自己 `enqueueVoice` 朗读，并把文本记进 `recentSelfSpeech`（防 OCR 读回自己的话）和 `fastRemarkRecent`（避免重复句式）。
- 接入点：听声（`concierge.heard` 之前）、换歌/换视频（`pollMediaCompanion`）、游戏看屏（`pollGameCompanion`）、自动弹幕（`deliverPendingDanmaku`）。
- 调试：面板状态里多一个 `fastLane` 诊断字段和一个 `panels/notebook/fastModelProbe` 方法（文字 + 视觉小探针）。

## 宿主补丁（见 `docs/fast-lane-host.patch`）

目标：Coopanion 0.2.31 自带的 `cortico-world-desktop-pet`。

1. `src/server.ts`：`PetServerOptions` 增加可选 `onExternalSay?(text: string): void`；`handle()` 增加 `POST /api/say`（沿用本机 loopback 校验，无 `onExternalSay` 时 404，文本上限 600 字）。
2. `src/world.ts`：`new PetServer({ ... onExternalSay: (text) => { void this.say({ script: text }); } })`——直接调桌宠自己的 `say()`（`pet_say` 工具内部最终也是调它）。
3. 注意：Coopanion 实际加载的是 `resources/app/build/core-modules.json` 里的编译版模块（`core/modules.mjs`），所以本地原型对那里的 `server.ts` / `world.ts` 编译源码做了同样两处修改。本分支不包含任何 Coopanion 源码或编译产物，只保留 diff 说明。

## 实测与已知限制

- 模型：快线 0.8–3 秒（上游抖动时可到 10 秒+）；主会话 5–25 秒。
- 气泡显示走宿主 `say()` + `PetServer.sendPet({ t: 'say', id, beats })`，实测能出气泡、能写 `desktop-pet.self` 记录；朗读由插件 `enqueueVoice` 负责。
- 本地原型还有一处听声 bug 修复（连续音乐无 500ms 静音时音频缓冲卡在约 3997ms、永不收句），这个修复已在发布的 0.21.0 里保留。
- 用系统环回采集来触发一次真实听声时，SAPI 合成语音在测试中未触发转写（真实音乐可正常触发），原因未查明，不影响上面的结论。

## 为什么没有发布

官方在 #443、#795 明确说过「不开放程序绕过 Coo 直接往气泡里推字」，#148 / #918 / #538 / #925 / #556 / #304 也分别说明不提供跨 World 说话、气泡/语音时序、发送前钩子等接口；改写安装目录的程序文件会被升级覆盖，这类改法市场也不会收录。因此 0.21.0 撤回本原型，等待官方对 #1011 的回复；如果官方愿意提供受控入口，我们可以按官方接口重做。

本地完整备份（含宿主补丁的 `.orig` / `.patched` 文件）保存在开发机分支 `backup-fast-lane`（指向 `e494ca4`，未推送），不在本公开分支里。
