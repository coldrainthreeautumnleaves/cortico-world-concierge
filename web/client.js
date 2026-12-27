/**
 * Concierge · 记忆与知识库 · 浏览器面板。
 * 宿主只发这一个文件：不 import 别的文件，不直连 /api/，只通过 ctx.invoke 调本面板数据面。
 */

const ZH = {
  heroTitle: '记忆',
  heroSub: '逐条记住的事；索引会自动提取全部记忆生成知识库。整个 Coo 共用，只存在这台电脑上。',
  statMemories: '条记忆',
  statDocs: '知识库字数',
  searchPlaceholder: '在记忆里搜一搜…',
  clear: '清除',
  exportLabel: '导出',
  importLabel: '导入',
  reindex: '重建索引',
  indexInfo: (chunks, terms, vectors) =>
    `索引：${chunks} 块 · ${terms} 词条${vectors > 0 ? ` · 向量 ${vectors} 条` : ''}`,
  autoIndexSynced: '自动索引 · 已同步',
  autoIndexing: '自动索引中…',
  autoIndexFailed: '自动索引失败',
  autoIndexFailedDetail: (error) => `自动索引失败：${error}`,
  autoMemoryIdle: '自动记忆 · 待命',
  autoMemoryPending: (count) => `自动记忆 · ${count} 段待整理`,
  autoMemoryPendingHint: (minutes) => `会话静默满 ${minutes} 分钟自动整理；上下文交接压缩时会立刻整理；也可以点「立即整理」`,
  autoMemoryDigesting: '自动记忆 · 整理中…',
  autoMemoryFailed: '自动记忆 · 上次整理失败',
  autoMemoryDone: '自动记忆 · 上次已整理',
  autoMemoryArchived: '自动记忆 · 上次仅归档',
  autoMemoryNow: '立即整理',
  autoMemoryRunError: '自动整理失败：',
  autoMemoryArchivedOnly: '已归档原文；模型判断这段对话没有值得长期保留的内容，没有写入记忆。',
  autoMemorySaved: (title) => `已写入记忆：${title}；知识库已同步。`,
  knowledgeSynced: (count, chars) =>
    count > 0 ? `知识库已同步 · ${count} 条 · ${chars} 字` : '知识库 · 空',
  indexSettingsButton: '索引设置',
  autoRecall: '自动回忆',
  autoMemory: '自动记忆',
  updated: (time) => `更新于 ${time}`,
  exported: '已导出备份文件。',
  reindexed: '索引已重建。',
  importTitle: '导入备份？',
  importBody: (memories, docs) => `会合并 ${memories} 条记忆、${docs} 篇资料到现有内容里；已有的相同内容会跳过。`,
  imported: (r) => `已导入：记忆 ${r.memories} 条 · 资料 ${r.docs} 篇 · 跳过 ${r.skipped} 条。`,
  importFailed: '导入失败：',
  importBadFile: '这不是 Concierge 的导出文件。',
  embeddingTitle: '索引设置',
  embeddingDesc: '索引包含关键词和可选的向量两部分：填一个 OpenAI 兼容的 embeddings 接口就启用向量（语义检索），不配就只用关键词。密钥只保存在这台电脑上。',
  embeddingUrl: '接口地址',
  embeddingUrlPlaceholder: '例如 https://api.example.com/v1',
  embeddingModel: '模型',
  embeddingModelPlaceholder: '例如 text-embedding-3-small',
  embeddingKey: '密钥',
  embeddingKeyPlaceholder: 'API Key（没有可不填）',
  embeddingKeySaved: '已保存（留空不改）',
  embeddingEnable: '启用向量检索',
  embeddingSave: '保存配置',
  embeddingTest: '测试连接',
  embeddingOn: '已启用',
  embeddingOff: '未启用',
  embeddingNone: '还没有向量数据',
  embeddingState: (n, dim) => `向量索引：${n} 条${dim ? ` · ${dim} 维` : ''}`,
  embeddingTesting: '正在测试连接…',
  embeddingTestOk: (dim) => `连接成功：返回 ${dim} 维向量。`,
  embeddingSaved: '向量检索配置已保存。',
  embeddingRebuilding: '正在生成向量索引…',
  embeddingRebuilt: (n) => `向量索引已重建：${n} 条。`,
  memoryTitle: '记忆',
  memoryDesc: '一句话一条，记住关于你的事。',
  addMemoryButton: '添加记忆',
  memoryPlaceholder: '记一条，比如：我喜欢喝美式',
  remember: '记下',
  emptyMemory: '还没有记忆',
  emptyMemoryHint: '点上面的「添加记忆」写一句。',
  knowledgeTitle: '知识库文件',
  knowledgeDesc: '一个本地文件，直接在这里修改、删除或移动里面的内容。',
  saveKnowledgeFile: '保存知识库文件',
  knowledgeFileSaved: '知识库文件已保存。',
  knowledgeFilePath: (path) => `保存在：${path}`,
  addDocButton: '添加知识',
  titlePlaceholder: '标题（可不填）',
  contentPlaceholder: '把资料正文贴在这里…',
  addDoc: '存进知识库',
  emptyDocs: '知识库还是空的',
  emptyDocsHint: '点上面的「添加知识」存一份资料。',
  edit: '编辑',
  del: '删除',
  save: '保存',
  cancel: '取消',
  back: '返回库',
  open: '打开',
  chars: (n) => `${n} 字`,
  countMemories: (n) => `${n} 条`,
  countDocs: (n) => `${n} 篇`,
  noHitMemory: '记忆里没有找到',
  noHitMemoryHint: '换个关键词试试。',
  noHitDocs: '知识库里没有找到',
  noHitDocsHint: '换个关键词试试。',
  searching: '查找中…',
  searchSummary: (q, memories) => `搜索「${q}」：记忆 ${memories} 条`,
  confirmDelMemory: '删掉这条记忆？',
  confirmDelDoc: '删掉这份资料？',
  confirmDelDocBody: (title) => `《${title}》删掉后就找不回来了。`,
  loadError: '读取失败：',
  opError: '操作失败：',
  needMemory: '先写点要记的内容。',
  saved: '已保存。',
  needDoc: '先写点资料正文。',
  dialogClose: '关闭',
  editorEyebrow: '知识库资料',
  editorTitlePlaceholder: '给这份资料起个标题',
  companionTitle: '陪看',
  companionSub: '打开要用的开关，然后在会话里让 Coo 看屏幕、看图片视频、找文件或操控电脑。',
  companionSwitchesTitle: '开关',
  companionSwitchesDesc: '关掉某项后，Coo 在会话里就不能用对应能力。',
  companionScreenLabel: '看屏幕',
  companionScreenDesc: 'Coo 可以看当前屏幕的画面。',
  companionMediaLabel: '看图片和视频',
  companionMediaDesc: 'Coo 可以看本地图片、本地视频某一秒的画面。',
  companionFilesLabel: '查看本地文件',
  companionFilesDesc: 'Coo 可以列目录、读文本文件。',
  companionControlLabel: '操控鼠标键盘',
  companionControlDesc: 'Coo 可以移动、点击、拖拽鼠标，滚动，打字，按快捷键。',
  systemTitle: '系统',
  systemSub: '陪看能力与系统级操作的开关。系统级操作默认关闭，开启需要你通过红色确认弹窗确认。',
  systemSwitchesTitle: '开关',
  systemSwitchesDesc: '陪看能力按需开关；系统级操作默认关闭，开启前会让你确认风险。',
  replyLanguageLabel: '自动陪聊回复语言',
  replyLanguageDesc: 'Coo 自动陪聊（听声 / 陪看 / 游戏 / 自动弹幕）时使用的语言。默认中文；主对话的语言仍由 Coopanion 的「语言」设置决定。保存后立即生效。',
  replyLanguageZh: '中文',
  replyLanguageEn: 'English',
  replyLanguageAuto: '跟随内容（英文内容用英文接）',
  replyLanguageSaved: '自动陪聊回复语言已保存。',
  systemAdminLabel: '系统级操作',
  systemAdminDesc: '开启后，Coo 在会话里可以使用 concierge_system：修改/移动/删除文件、卸载应用、清理临时文件。关闭时一律拒绝。',
  systemRiskTitle: '高风险操作',
  systemRiskDesc: '可能修改、移动或删除这台电脑上的任意文件，卸载应用，清理系统临时文件；操作可能无法恢复。',
  systemConfirmTitle: '开启系统级操作？',
  systemConfirmIntro: '开启后，Coo 在会话里可以执行这些系统级操作：',
  systemConfirmBullets: [
    '修改、覆盖、追加或创建任意文件',
    '移动、复制或删除文件和文件夹（删除默认移到回收站）',
    '卸载应用、清理临时目录中超过指定天数的文件',
  ],
  systemConfirmFooter: '只有你本人在这里确认后才会开启。开启后，Coo 每次动这些能力前仍应先向你说明并得到同意。',
  systemConfirmDanger: '我知道风险，仍要开启',
  systemDisabled: '系统级操作已关闭。',
  mediaTitle: '音视频',
  mediaSub: '让 Coo 陪你听歌、看视频、看歌词和弹幕：它知道现在放到哪，会像有情绪的朋友一样夸、吐槽、接梗和安慰。',
  mediaSwitchesTitle: '开关',
  mediaSwitchesDesc: "关掉某项后，Coo 在会话里就不能用对应能力；「陪听陪看」打开时换歌/换视频会接话；视频/直播画面明显变化时会实时抓拍递给 Coo（两次变化抓拍至少隔约 10 秒），画面不动时最多约每 1 分钟兜底看一眼；游戏陪玩也在画面明显变化时实时抓拍。听声、自动弹幕事件会共用最近抓到的实时画面。所有自动陪聊（陪听陪看 / 听声 / 自动弹幕 / 游戏）共用「自动搭话最短间隔」，默认 0 = 不等待、可调；一律以听声音为主。",
  mediaEnabledLabel: '音视频解析',
  mediaEnabledDesc: 'Coo 可以在会话里搜歌、搜视频，解析网易云 / QQ 音乐 / B 站链接，取歌词和弹幕，也能读取当前播放到第几秒。',
  mediaCompanionLabel: '陪听陪看',
  mediaCompanionDesc: "陪听陪看：换歌/换视频时把标题、进度和歌词交给 Coo；视频/直播即使没换内容，画面明显变化时会实时抓拍当前画面递一条（两次抓拍至少隔约 10 秒），画面不动时最多约每 1 分钟兜底看一眼；同一首音乐/画面没变的同一视频不会定时重复冒一句（持续陪听由听声驱动）；会自动分辨直播 / 视频 / 音乐并按类型聊（直播不当录播猜剧情，视频不叫成直播）。一律以听系统声音为主：音乐优先用歌词/识曲，纯音乐/无歌词歌曲也不会被当成视频。如果标题只是抖音/直播之类的站点名，会听系统声音识曲（Shazam）找出真实歌名再找歌词。所有自动搭话（陪听陪看 / 听声 / 自动弹幕 / 游戏）共用「自动搭话最短间隔」，默认 0 = 不等待、可填 0–600 秒调成安静一点；你自己聊天时它会先让路。默认关闭，需要时再开。",
  mediaAudioLabel: '听声音（系统环回）',
  mediaAudioDesc: "真正听这台电脑当前播放的声音：按自然停顿收句（至少约 1 秒、最长约 4 秒）再转成文字交给 Coo 陪听，避免把句子从中间切断；静音不转写、中间不存盘。听声事件会附上最近的实时画面（画面明显变化时抓拍，帧超过约 30 秒不附），帮 Coo 分清游戏/视频/音乐和看到画面语境；只作参考，别做画面解说。开着陪看和看屏幕时，抖音在前台还会约每 5 秒本地 OCR 自动挑新出现的直播聊天/飘屏弹幕接话，只接刚出现/还在屏幕上的，超过约 8 秒的旧弹幕不补回。所有自动搭话（听声 / 陪看 / 自动弹幕 / 游戏）默认 0 = 不等待，有新的声音就马上接；可设 0–600 秒的「自动搭话最短间隔」调成安静一点。默认关；要用时打开。",
  asrTitle: '听声转写（语音识别）',
  asrDesc: '付费的 Qwen3-ASR-1.7B 更快、歌词更准；接口地址和模型留空时用默认（https://api.siliconflow.cn/v1/audio/transcriptions / Qwen/Qwen3-ASR-1.7B），想用免费的或别的模型可直接改。密钥只保存在这台电脑上；留空时沿用「索引设置」里的密钥。',
  asrUrlLabel: '接口地址',
  asrUrlPlaceholder: '留空默认：https://api.siliconflow.cn/v1/audio/transcriptions',
  asrModelLabel: '模型',
  asrModelPlaceholder: '留空默认：Qwen/Qwen3-ASR-1.7B（免费可填 FunAudioLLM/SenseVoiceSmall）',
  asrKeyLabel: '密钥',
  asrKeyPlaceholder: 'API Key（需要时自己填）',
  asrKeyFallback: '已沿用索引设置的密钥（要换就填新的）',
  asrKeySaved: '已保存（留空不改）',
  asrSave: '保存听声设置',
  asrSaved: '听声转写设置已保存。',
  liveTitle: '直播窗口评论（窗口抓取）',
  liveDesc: '打开「自动读取直播评论（傻瓜式）」时自动找直播窗口（抖音 / 直播伴侣 / 直播姬等）、自动绑定右侧评论区并做本地 OCR，窗口被遮挡也能读、不用保持前台；抖音重开自动重新绑定。手动选窗口、拖框选评论区、检查识别在「更多设置 → 手动选窗口 / 框选评论区」里。约每 1.5 秒读一次；首帧只当历史，新评论连续两帧出现才算，由 Coo 自己挑着接话。最小化的窗口读不到。',
  liveWindowLabel: '选择窗口',
  liveRefresh: '刷新窗口',
  liveBind: '绑定窗口',
  livePreview: '预览并框选评论区',
  liveSaveCrop: '保存评论区',
  liveInspect: '检查识别',
  liveUnbind: '解绑',
  liveNotBound: '还没绑定直播窗口。绑定后直播评论改为读这个窗口（被遮挡也能读）；看录播视频仍用前台画面弹幕。',
  liveBoundPrefix: '已绑定：',
  liveRegionPrefix: '评论区：',
  liveCropTip: '在预览图上拖一个框，框住右侧评论区（不要框到观众榜、统计和底部输入框），再点「保存评论区」。',
  liveInspectTitle: '识别到的评论（不会发给 Coo）：',
  liveRawTitle: 'OCR 原文：',
  liveIdle: '等待直播窗口（打开抖音 / 直播伴侣 / 直播姬后自动开始）',
  liveWatching: '正在读取评论',
  livePaused: '已暂停（等直播间/开关）',
  liveError: '读取失败',
  liveBoundOk: '已绑定直播窗口。',
  liveCropSaved: '评论区已保存。',
  liveUnbound: '已解绑直播窗口。',
  liveLoading: '正在读取…',
  liveAutoLabel: '自动读取直播评论（傻瓜式）',
  liveAutoDesc: '打开后自动找直播窗口（抖音 / 直播伴侣 / 直播姬等）、自动绑定并用默认的右侧评论区读取；抖音重开或换窗口自动重新绑定，不用手动选窗口/框选。',
  liveManualSummary: '手动选窗口 / 框选评论区 / 检查识别',
  liveMoreSummary: '更多设置（回复权重 / 自己的昵称 / 弹幕记忆 / 手动选窗口与框选）',
  liveEnabledLabel: '开始采集（抓直播窗口评论区）',
  liveEnabledDesc: '关掉只暂停抓这个窗口，不删除绑定和评论区；整屏弹幕也不会接管这个窗口。',
  liveReplyLabel: '交给 Coo 回复（自己从新评论里挑着说）',
  liveReplyDesc: '关掉后仍会抓评论并记进弹幕记忆，但不会自动让 Coo 开口。',
  liveSelfNamesLabel: '自己的昵称（逗号分隔）：识别到这些人的发言不接、不记记忆',
  liveSelfNamesPlaceholder: '例如：我的抖音昵称',
  liveSaveNames: '保存昵称',
  liveNamesSaved: '昵称已保存。',
  liveWeightsTitle: '回复权重（0–10，数字大的先交给 Coo；0 只看不投喂）',
  liveWeightChat: '聊天',
  liveWeightGift: '礼物',
  liveWeightFollow: '关注',
  liveWeightEnter: '进场',
  liveWeightsSave: '保存权重',
  liveWeightsSaved: '回复权重已保存。',
  liveRowsTitle: '最近识别到的评论（可手动交给 Coo 回复；不会发进直播间）',
  liveRowsEmpty: '还没有识别到评论。',
  liveDeliver: '交给 Coo 回复',
  liveDelivered: '已交给 Coo',
  liveDeliverRequested: '已交给 Coo。',
  liveMemoryTitle: '弹幕记忆（只存在这台电脑；最近 10 条进 Coo 上下文）',
  liveMemoryEmpty: '还没有弹幕记忆。',
  liveMemorySave: '保存',
  liveMemoryDelete: '删除',
  liveMemoryNotePlaceholder: '备注（可选）',
  liveMemoryClear: '清空全部',
  liveMemoryClearConfirm: '确定清空全部弹幕记忆？',
  liveMemorySaved: '弹幕记忆已更新。',
  liveBaseline: '首帧基线（只当历史）',
  liveNoText: '评论区没有文字',
  liveFiltered: '只有界面字/没有评论',
  liveEnded: '直播已结束/复盘页，已暂停',
  liveEndedWarn: '当前是直播复盘/结束页，没有实时评论；请切回直播画面后再预览并框选评论区。',
  paceLabel: '自动搭话最短间隔',
  paceUnit: '秒（默认 0 = 不等待）',
  paceSave: '保存间隔',
  paceSaved: '自动搭话间隔已保存。',
  paceHint: "所有自动搭话（陪听陪看 / 听声 / 自动弹幕 / 游戏）共用；默认 0 = 不等待，有新的声音 / 换歌 / 新内容就马上接；可填 0–600 秒调成想安静一点。以听声音为主；所有陪聊功能共享实时画面分析：视频/直播/游戏画面明显变化时实时抓拍（最短约 10 秒一次），音乐/静态画面最多约每分钟兜底看一眼。",
  voiceTitle: '朗读',
  voiceSub: '让 Coo 的气泡直接读出来：可选晓晓、云希等神经音色；在线神经语音偶尔失败时这一句会跳过，不会换成别的音色。想离线朗读可在音色里选「本机语音」。',
  voiceSwitchesTitle: '开关',
  voiceSwitchesDesc: '关掉后只显示气泡，不再朗读；重新打开后新的气泡会继续读。',
  voiceEnabledLabel: '气泡实时朗读',
  voiceEnabledDesc: 'Coo 每次回复气泡里的文字会立刻用所选音色读出来；动作提示和【表情】不会念。',
  voiceChoices: [
    { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 自然女声' },
    { value: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼女声' },
    { value: 'zh-CN-YunxiNeural', label: '云希 · 阳光男声' },
    { value: 'zh-CN-YunjianNeural', label: '云健 · 沉稳男声' },
    { value: 'zh-CN-YunyangNeural', label: '云扬 · 播音男声' },
    { value: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北女声' },
    { value: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西女声' },
    { value: 'local', label: '本机语音 · 慧慧（离线）' },
  ],
  voicePickerLabel: '音色',
  voicePreview: '试听',
  voicePreviewing: '试听中…',
  voicePreviewError: '试听失败：',
  voiceVolumeLabel: '音量',
  voiceSpeedLabel: '语速',
  voiceSpeedChoices: [
    { value: '1', label: '1.0× · 原速' },
    { value: '1.25', label: '1.25×' },
    { value: '1.5', label: '1.5× · 推荐（跟得上气泡）' },
    { value: '1.75', label: '1.75× · 快' },
    { value: '2', label: '2.0× · 极快' },
  ],
  gameTitle: '游戏',
  gameSub: '打游戏时的陪伴：检测到全屏游戏后持续看画面变化，画面明显变化就立即抓图给 Coo 看，像坐在旁边的朋友一样夸、吐槽、提醒和聊剧情；画面不动时最多约每 1 分钟兜底看一眼。',
  gameSwitchesTitle: '开关',
  gameSwitchesDesc: '关掉后不再自动看游戏画面。',
  gameEnabledLabel: '打游戏陪伴',
  gameEnabledDesc: '前台是全屏游戏时，持续低分辨率采样画面：画面明显变化就立即抓一张当前画面递给 Coo（两次变化抓拍至少隔约 10 秒），画面不动时最多约每 1 分钟兜底看一眼；以听系统声音为主、听声优先（游戏不会让听声让位），自动搭话最短间隔默认 0 = 不等待（可调成 0–600 秒安静一点）；不是每张图都会开口，没值得说的保持安静。需要「系统」里的查看屏幕也开着。默认关闭，需要时再开。',
};

const EN = {
  heroTitle: 'Memory',
  heroSub: 'Facts kept one by one; the index builds the knowledge base from all of them. Shared by all of Coo, on this computer only.',
  statMemories: 'memories',
  statDocs: 'knowledge chars',
  searchPlaceholder: 'Search memories…',
  clear: 'Clear',
  exportLabel: 'Export',
  importLabel: 'Import',
  reindex: 'Rebuild index',
  indexInfo: (chunks, terms, vectors) =>
    `Index: ${chunks} chunks · ${terms} terms${vectors > 0 ? ` · ${vectors} vectors` : ''}`,
  autoIndexSynced: 'Auto-index · synced',
  autoIndexing: 'Auto-indexing…',
  autoIndexFailed: 'Auto-index failed',
  autoIndexFailedDetail: (error) => `Auto-index failed: ${error}`,
  autoMemoryIdle: 'Auto memory · standby',
  autoMemoryPending: (count) => `Auto memory · ${count} turns waiting`,
  autoMemoryPendingHint: (minutes) => `Filed after ${minutes} minutes of quiet, or immediately when the context is handed off/compressed; you can also run now`,
  autoMemoryDigesting: 'Auto memory · filing…',
  autoMemoryFailed: 'Auto memory · last run failed',
  autoMemoryDone: 'Auto memory · last run filed',
  autoMemoryArchived: 'Auto memory · last run archived only',
  autoMemoryNow: 'File now',
  autoMemoryRunError: 'Auto memory failed: ',
  autoMemoryArchivedOnly: 'Raw transcript archived; the model judged nothing worth keeping long-term, so nothing was written to memory.',
  autoMemorySaved: (title) => `Saved to memory: ${title}; knowledge base synced.`,
  knowledgeSynced: (count, chars) =>
    count > 0 ? `Knowledge synced · ${count} entries · ${chars} chars` : 'Knowledge base · empty',
  indexSettingsButton: 'Index settings',
  autoRecall: 'Auto recall',
  autoMemory: 'Auto memory',
  updated: (time) => `updated ${time}`,
  exported: 'Backup exported.',
  reindexed: 'Index rebuilt.',
  importTitle: 'Import this backup?',
  importBody: (memories, docs) => `This merges ${memories} memories and ${docs} documents into what you already have; duplicates are skipped.`,
  imported: (r) => `Imported: ${r.memories} memories · ${r.docs} documents · ${r.skipped} skipped.`,
  importFailed: 'Import failed: ',
  importBadFile: 'This is not a Concierge export file.',
  embeddingTitle: 'Index settings',
  embeddingDesc: 'The index has a keyword part and an optional vector part: an OpenAI-compatible embeddings endpoint enables semantic search; without one only keywords are used. The key stays on this computer.',
  embeddingUrl: 'Endpoint',
  embeddingUrlPlaceholder: 'e.g. https://api.example.com/v1',
  embeddingModel: 'Model',
  embeddingModelPlaceholder: 'e.g. text-embedding-3-small',
  embeddingKey: 'Key',
  embeddingKeyPlaceholder: 'API key (optional for local endpoints)',
  embeddingKeySaved: 'Saved (leave blank to keep)',
  embeddingEnable: 'Enable vector search',
  embeddingSave: 'Save settings',
  embeddingTest: 'Test connection',
  embeddingOn: 'enabled',
  embeddingOff: 'off',
  embeddingNone: 'No vector data yet',
  embeddingState: (n, dim) => `Vector index: ${n} items${dim ? ` · ${dim} dims` : ''}`,
  embeddingTesting: 'Testing connection…',
  embeddingTestOk: (dim) => `Connected: got a ${dim}-dim vector.`,
  embeddingSaved: 'Vector search settings saved.',
  embeddingRebuilding: 'Building the vector index…',
  embeddingRebuilt: (n) => `Vector index rebuilt: ${n} items.`,
  memoryTitle: 'Memories',
  memoryDesc: 'One sentence each, facts about you.',
  addMemoryButton: 'Add memory',
  memoryPlaceholder: 'Remember something, e.g. I like black coffee',
  remember: 'Remember',
  emptyMemory: 'No memories yet',
  emptyMemoryHint: 'Click “Add memory” above to write one.',
  knowledgeTitle: 'Knowledge file',
  knowledgeDesc: 'One local file — edit, delete or move anything inside it right here.',
  saveKnowledgeFile: 'Save knowledge file',
  knowledgeFileSaved: 'Knowledge file saved.',
  knowledgeFilePath: (path) => `Saved at: ${path}`,
  addDocButton: 'Add knowledge',
  titlePlaceholder: 'Title (optional)',
  contentPlaceholder: 'Paste the document here…',
  addDoc: 'Add to knowledge base',
  emptyDocs: 'The knowledge base is empty',
  emptyDocsHint: 'Click “Add knowledge” above to store a document.',
  edit: 'Edit',
  del: 'Delete',
  save: 'Save',
  cancel: 'Cancel',
  back: 'Back to library',
  open: 'Open',
  chars: (n) => `${n} chars`,
  countMemories: (n) => `${n} memories`,
  countDocs: (n) => `${n} docs`,
  noHitMemory: 'Nothing found in memories',
  noHitMemoryHint: 'Try another keyword.',
  noHitDocs: 'Nothing found in the knowledge base',
  noHitDocsHint: 'Try another keyword.',
  searching: 'Searching…',
  searchSummary: (q, memories) => `Search "${q}": ${memories} memories`,
  confirmDelMemory: 'Delete this memory?',
  confirmDelDoc: 'Delete this document?',
  confirmDelDocBody: (title) => `"${title}" will be gone for good.`,
  loadError: 'Could not load: ',
  opError: 'Failed: ',
  needMemory: 'Write something to remember first.',
  saved: 'Saved.',
  needDoc: 'Write the document content first.',
  dialogClose: 'Close',
  editorEyebrow: 'Knowledge document',
  editorTitlePlaceholder: 'Give this document a title',
  companionTitle: 'Together',
  companionSub: 'Turn on what Coo may use, then ask it in the conversation to watch the screen, view images and videos, browse files, or control the computer.',
  companionSwitchesTitle: 'Switches',
  companionSwitchesDesc: 'When a switch is off, Coo cannot use that ability in the conversation.',
  companionScreenLabel: 'See the screen',
  companionScreenDesc: 'Coo can look at the current screen.',
  companionMediaLabel: 'View images and videos',
  companionMediaDesc: 'Coo can view local images and a frame from a local video.',
  companionFilesLabel: 'Browse local files',
  companionFilesDesc: 'Coo can list folders and read text files.',
  companionControlLabel: 'Control mouse and keyboard',
  companionControlDesc: 'Coo can move, click and drag the mouse, scroll, type and press shortcuts.',
  systemTitle: 'System',
  systemSub: 'Switches for companion viewing and system-level operations. System-level operations are off by default and require confirmation in a red warning dialog.',
  systemSwitchesTitle: 'Switches',
  systemSwitchesDesc: 'Companion abilities can be toggled as needed; system-level operations are off by default and ask you to confirm the risk.',
  replyLanguageLabel: 'Automatic-companion reply language',
  replyLanguageDesc: 'Language Coo uses for automatic companion remarks (hearing, watch-along media, games and auto danmaku). Default: Chinese; the main chat language is still set by Coopanion\'s Language setting. Takes effect immediately.',
  replyLanguageZh: '中文',
  replyLanguageEn: 'English',
  replyLanguageAuto: 'Follow content (English content gets an English reply)',
  replyLanguageSaved: 'Automatic-companion reply language saved.',
  systemAdminLabel: 'System-level operations',
  systemAdminDesc: 'When on, Coo can use concierge_system in the conversation: edit/move/delete files, uninstall apps and clean temporary files. When off, everything is refused.',
  systemRiskTitle: 'High-risk operations',
  systemRiskDesc: 'This may edit, move or delete any file on this computer, uninstall apps and clean temporary files; actions may be hard to undo.',
  systemConfirmTitle: 'Enable system-level operations?',
  systemConfirmIntro: 'Once enabled, Coo can use these system-level operations in the conversation:',
  systemConfirmBullets: [
    'Edit, overwrite, append to or create any file',
    'Move, copy or delete files and folders (deletion goes to the Recycle Bin by default)',
    'Uninstall apps and clean temporary files older than the chosen number of days',
  ],
  systemConfirmFooter: 'It only turns on after you confirm here. Even after that, Coo should explain what it will do and get your consent before each of these actions.',
  systemConfirmDanger: 'I understand the risk — enable it',
  systemDisabled: 'System-level operations are off.',
  mediaTitle: 'Audio & Video',
  mediaSub: 'Let Coo listen with you, watch videos and read lyrics/danmaku — it knows where playback is, and reacts like an emotional friend: praise, roast, joke, comfort.',
  mediaSwitchesTitle: 'Switches',
  mediaSwitchesDesc: "When a switch is off, Coo cannot use that ability in the conversation. With \"Listen together\" on, it speaks up when the song or video changes; for videos/live streams it also grabs a fresh screenshot when the picture changes noticeably (at most about one change-triggered capture every 10 seconds), with a fallback glance at most about once per minute while the picture is still. Game companion also captures on noticeable screen changes. Hearing and auto-danmaku events share the latest captured frame. All ambient companion chat (watch/listen, hearing, auto danmaku, games) shares one \"Shortest gap between automatic remarks\" (0 by default = no wait, editable up to 600 seconds). Companionship is sound-first.",
  mediaEnabledLabel: 'Audio & video lookup',
  mediaEnabledDesc: 'Coo can search songs and videos, parse NetEase / QQ Music / Bilibili links, fetch lyrics and danmaku, and read the current playback and position.',
  mediaCompanionLabel: 'Listen together',
  mediaCompanionDesc: "Listen together: when the song or video changes, Coo gets the title, position and lyrics right away; for a video/live stream that stays on the same content, Coo still gets a fresh screenshot whenever the picture changes noticeably (at most about one capture every 10 seconds), with a fallback glance at most about once per minute while the picture is still. The same song or an unchanged video is no longer repeated on a timer (ongoing reactions come from hearing). It labels the media kind — live stream / recorded video / music — so live streams are never treated like replayable videos. System sound comes first: music relies on lyrics/song recognition, and instrumental or lyric-less tracks are still treated as music. If the title is only a site/live-room name such as Douyin, it samples the system audio and identifies the real song with Shazam before looking up lyrics. All automatic remarks (watch/listen, hearing, auto danmaku, games) share one \"Shortest gap between automatic remarks\" (0 by default = no wait, editable 0–600 seconds); it steps aside while you are chatting. Off by default; turn it on when you want Coo to speak up on its own.",
  mediaAudioLabel: 'Hear system audio',
  mediaAudioDesc: "Actually listen to this computer's sound: a phrase is cut at a natural pause (at least ~1 second, at most ~4 seconds) and transcribed, so sentences are less likely to be cut mid-way. Silence is skipped and audio isn't saved to disk. Heard events carry the latest real-time screen frame when available (captured when the picture changes noticeably; frames older than about 30 seconds are not attached), helping Coo tell games/videos/music apart and understand the on-screen context — use it as reference only, don't narrate the screen. With listen-together and screen viewing on, while Douyin is in front it also runs local OCR about every 5 seconds and automatically picks new live-chat/floating danmaku to react to; only lines still on screen or just gone (seen within about 8 seconds) are used, so old danmaku are not answered late. All automatic remarks (hearing, watch/listen, auto danmaku, games) share one \"Shortest gap between automatic remarks\" (0 by default = no wait, editable 0–600 seconds). Off by default.",
  asrTitle: 'Hearing transcription (speech recognition)',
  asrDesc: 'Paid Qwen3-ASR-1.7B is faster and more accurate on lyrics. Leave endpoint/model blank for the defaults (https://api.siliconflow.cn/v1/audio/transcriptions / Qwen/Qwen3-ASR-1.7B), or enter your own — e.g. the free FunAudioLLM/SenseVoiceSmall. The key stays on this computer; if blank, the key from Index settings is reused.',
  asrUrlLabel: 'Endpoint',
  asrUrlPlaceholder: 'Default: https://api.siliconflow.cn/v1/audio/transcriptions',
  asrModelLabel: 'Model',
  asrModelPlaceholder: 'Default: Qwen/Qwen3-ASR-1.7B (free: FunAudioLLM/SenseVoiceSmall)',
  asrKeyLabel: 'Key',
  asrKeyPlaceholder: 'API key (fill in if needed)',
  asrKeyFallback: 'Using the key from Index settings (enter a new one to override)',
  asrKeySaved: 'Saved (leave blank to keep)',
  asrSave: 'Save hearing settings',
  asrSaved: 'Hearing transcription settings saved.',
  liveTitle: 'Live window comments (window capture)',
  liveDesc: 'With "Read live comments automatically (simple mode)" on, Concierge finds the live window (Douyin, Live Companion, Livehime, etc.) by itself, binds the right-side comment column and runs local OCR — even while the window is covered, no need to keep it in front; it rebinds automatically when Douyin restarts. Manual window picking, preview/drag to select comments area and recognition check are under "More settings → Manual window / select comments area". It is read about every 1.5 seconds; the first frame is history only, a new comment must appear in two consecutive frames, then Coo picks one or two to answer by itself. Minimized windows cannot be captured.',
  liveWindowLabel: 'Choose a window',
  liveRefresh: 'Refresh windows',
  liveBind: 'Bind window',
  livePreview: 'Preview & select comments area',
  liveSaveCrop: 'Save comments area',
  liveInspect: 'Check recognition',
  liveUnbind: 'Unbind',
  liveNotBound: 'No live window bound yet. Once bound, live comments are read from that window (works while covered); recorded videos still use floating danmaku on the foreground screen.',
  liveBoundPrefix: 'Bound: ',
  liveRegionPrefix: 'Comments area: ',
  liveCropTip: 'Drag a box on the preview over the right-side comment column (do not include the viewer ranks, stats or the bottom input), then click "Save comments area".',
  liveInspectTitle: 'Recognised comments (not sent to Coo):',
  liveRawTitle: 'OCR raw text:',
  liveIdle: 'waiting for a live window (starts automatically when Douyin / Live Companion / Livehime is open)',
  liveWatching: 'reading comments',
  livePaused: 'paused (waiting for live room/switches)',
  liveError: 'read failed',
  liveBoundOk: 'Live window bound.',
  liveCropSaved: 'Comments area saved.',
  liveUnbound: 'Live window unbound.',
  liveLoading: 'Reading…',
  liveAutoLabel: 'Read live comments automatically (simple mode)',
  liveAutoDesc: 'Finds the live window (Douyin, Live Companion, Livehime, etc.), binds it by itself and reads the default right-side comment column; it rebinds automatically when Douyin restarts or the window changes — no manual window picking or box dragging.',
  liveManualSummary: 'Manual window / select comments area / check recognition',
  liveMoreSummary: 'More settings (reply weights / own nicknames / comment memory / manual window & area)',
  liveEnabledLabel: 'Capture (read the live window comments)',
  liveEnabledDesc: 'Turning this off only pauses capture of this window; the bound window and comments area stay saved, and the screen danmaku watcher does not take over this window.',
  liveReplyLabel: 'Hand to Coo to reply (pick from fresh comments by itself)',
  liveReplyDesc: 'When off, comments are still captured and written to comment memory, but Coo is not asked to speak automatically.',
  liveSelfNamesLabel: 'Your own nicknames (comma separated): their lines are not fed or remembered',
  liveSelfNamesPlaceholder: 'e.g. my Douyin nickname',
  liveSaveNames: 'Save nicknames',
  liveNamesSaved: 'Nicknames saved.',
  liveWeightsTitle: 'Reply weights (0–10, higher goes to Coo first; 0 = show only, do not feed)',
  liveWeightChat: 'Chat',
  liveWeightGift: 'Gift',
  liveWeightFollow: 'Follow',
  liveWeightEnter: 'Enter',
  liveWeightsSave: 'Save weights',
  liveWeightsSaved: 'Reply weights saved.',
  liveRowsTitle: 'Recently recognised comments (hand one to Coo manually; it is never sent into the live room)',
  liveRowsEmpty: 'No comments recognised yet.',
  liveDeliver: 'Hand to Coo',
  liveDelivered: 'Handed to Coo',
  liveDeliverRequested: 'Handed to Coo.',
  liveMemoryTitle: 'Comment memory (stored only on this computer; last 10 entries go into Coo context)',
  liveMemoryEmpty: 'No comment memory yet.',
  liveMemorySave: 'Save',
  liveMemoryDelete: 'Delete',
  liveMemoryNotePlaceholder: 'Note (optional)',
  liveMemoryClear: 'Clear all',
  liveMemoryClearConfirm: 'Clear all comment memory?',
  liveMemorySaved: 'Comment memory updated.',
  liveBaseline: 'first-frame baseline (history only)',
  liveNoText: 'no text in the comments area',
  liveFiltered: 'only UI text / no comments',
  liveEnded: 'live ended / recap page — paused',
  liveEndedWarn: 'This is the post-live recap page with no live comments; switch back to the live picture, then preview and select the comments area again.',
  paceLabel: 'Shortest gap between automatic remarks',
  paceUnit: 'seconds (default 0 = no wait)',
  paceSave: 'Save interval',
  paceSaved: 'Automatic remark interval saved.',
  paceHint: "Shared by all automatic remarks (watch/listen, hearing, auto danmaku, games): 0 by default = no waiting, so new sound / a new song / new content is picked up right away; set 0–600 seconds to make Coo calmer. Sound comes first; all companion features share real-time visual analysis: videos/live streams/games are captured when the picture changes noticeably (at most about once every 10 seconds), and music/static screens fall back to at most about one glance per minute.",
  voiceTitle: 'Voice',
  voiceSub: 'Read Coo\'s reply bubbles aloud: choose neural voices like Xiaoxiao or Yunxi; if the online voice fails, that line is skipped instead of switching to a different voice — pick the local SAPI voice if you want offline speech.',
  voiceSwitchesTitle: 'Switches',
  voiceSwitchesDesc: 'When off, bubbles stay silent; turning it back on reads new bubbles again.',
  voiceEnabledLabel: 'Read bubbles aloud',
  voiceEnabledDesc: 'Every Coo reply bubble is spoken immediately with the local Chinese voice; stage directions and 【expressions】 are skipped.',
  voiceChoices: [
    { value: 'zh-CN-XiaoxiaoNeural', label: 'Xiaoxiao · warm female' },
    { value: 'zh-CN-XiaoyiNeural', label: 'Xiaoyi · lively female' },
    { value: 'zh-CN-YunxiNeural', label: 'Yunxi · sunny male' },
    { value: 'zh-CN-YunjianNeural', label: 'Yunjian · steady male' },
    { value: 'zh-CN-YunyangNeural', label: 'Yunyang · announcer male' },
    { value: 'zh-CN-liaoning-XiaobeiNeural', label: 'Xiaobei · northeastern female' },
    { value: 'zh-CN-shaanxi-XiaoniNeural', label: 'Xiaoni · Shaanxi female' },
    { value: 'local', label: 'Local SAPI voice (offline)' },
  ],
  voicePickerLabel: 'Voice',
  voicePreview: 'Preview',
  voicePreviewing: 'Previewing…',
  voicePreviewError: 'Preview failed: ',
  voiceVolumeLabel: 'Volume',
  voiceSpeedLabel: 'Speed',
  voiceSpeedChoices: [
    { value: '1', label: '1.0× · normal' },
    { value: '1.25', label: '1.25×' },
    { value: '1.5', label: '1.5× · recommended (keeps up with bubbles)' },
    { value: '1.75', label: '1.75× · fast' },
    { value: '2', label: '2.0× · very fast' },
  ],
  gameTitle: 'Games',
  gameSub: 'Companionship while gaming: while a fullscreen game is in front, Concierge watches for screen changes and hands Coo a fresh frame as soon as something changes, so Coo can react like a friend — praise, roast, remind and chat about the story; when the screen stays still, Coo takes a fallback glance about once a minute.',
  gameSwitchesTitle: 'Switches',
  gameSwitchesDesc: 'When off, Coo stops looking at game screens automatically.',
  gameEnabledLabel: 'Game companion',
  gameEnabledDesc: 'While a fullscreen game is in front, Concierge continuously samples the screen at low resolution: when the picture changes noticeably it captures a fresh frame for Coo (at most about one change-triggered capture every 10 seconds); when the screen stays still it takes a fallback glance at most about once per minute. System-audio hearing still comes first — gaming does not interrupt or take priority over hearing. All automatic remarks share the "Shortest gap between automatic remarks" setting (0 by default = no wait, editable 0–600 seconds to make Coo calmer). Coo speaks only when something is worth saying. Requires screen viewing in System. Off by default; turn it on when you want it.',
};

const ICONS = {
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.4C10.4 5.2 8.4 4.6 6 4.6c-.8 0-1.4.1-2 .2v13c.6-.1 1.2-.2 2-.2 2.4 0 4.4.6 6 1.8 1.6-1.2 3.6-1.8 6-1.8.8 0 1.4.1 2 .2v-13c-.6-.1-1.2-.2-2-.2-2.4 0-4.4.6-6 1.8Z"/><path d="M12 6.4v13"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m20 20-3.7-3.7"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3.6 13.7 8.5 18.6 10.2 13.7 11.9 12 16.8 10.3 11.9 5.4 10.2 10.3 8.5 12 3.6Z"/><path d="m18.6 15.2.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/></svg>',
  doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5v4h4"/><path d="M9 12h6M9 16h6"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m14 6-6 6 6 6"/></svg>',
  screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="11" rx="2"/><path d="M9 20h6M12 15.5V20"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 19 6v5c0 4.2-2.8 7.2-7 9.5-4.2-2.3-7-5.3-7-9.5V6l7-2.5Z"/><path d="M12 8v4.4M12 15.6v.2"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="16" r="2"/></svg>',
  speaker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3l4.5 3.5V6L7 9.5H4Z"/><path d="M15 9.2a4 4 0 0 1 0 5.6M17.5 6.8a7.3 7.3 0 0 1 0 10.4"/></svg>',
  gamepad: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8h10a4 4 0 0 1 3.6 5.8l-1.2 2.3a2 2 0 0 1-3.4.2L14.8 15H9.2l-1.2 1.3a2 2 0 0 1-3.4-.2l-1.2-2.3A4 4 0 0 1 7 8Z"/><path d="M8.5 11v2M7.5 12h2M15.5 11.2h.01M17 12.6h.01"/></svg>',
};

function makeIcon(name) {
  const span = document.createElement('span');
  span.className = 'concierge-icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = ICONS[name] ?? '';
  return span;
}

function errorText(error) {
  return String(error && error.message ? error.message : error ?? '');
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

/** Split text on the query terms and wrap matches in <mark>; text stays text nodes, never HTML. */
function appendHighlighted(container, text, terms) {
  const list = Array.from(new Set((terms ?? []).filter(Boolean))).sort((a, b) => b.length - a.length);
  if (list.length === 0) {
    container.append(document.createTextNode(text));
    return;
  }
  const pattern = new RegExp(list.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) container.append(document.createTextNode(text.slice(last, match.index)));
    const mark = node('mark', 'concierge-mark', match[0]);
    container.append(mark);
    last = match.index + match[0].length;
  }
  if (last < text.length) container.append(document.createTextNode(text.slice(last)));
}

function shortTime(iso) {
  const date = new Date(iso ?? '');
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function mountNotebook(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = {
    memories: [],
    docs: [],
    knowledgeFile: { path: '', content: '', chars: 0, updatedAt: '' },
    autoMemory: { pendingTurns: 0, idleMinutes: 30, digesting: false, lastResult: '', lastError: '' },
    index: { chunks: 0, terms: 0, builtAt: '' },
    settings: { autoRecall: true, autoMemory: false },
  };
  let query = '';
  let searchResult = null;
  let searchSeq = 0;
  let editingMemoryId = null;
  let openDoc = null;
  let knowledgeDirty = false;

  const shell = node('div', 'concierge-shell');

  // ── 顶部概览 + 搜索 ────────────────────────────────────────────────────────
  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('book'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE'),
    node('h2', 'concierge-heading', S.heroTitle),
    node('p', 'concierge-sub', S.heroSub),
  );
  brand.append(mark, brandText);

  const stats = node('div', 'concierge-stats');
  const memoryStat = node('div', 'concierge-stat');
  const memoryStatNum = node('span', 'concierge-stat-num', '0');
  memoryStat.append(memoryStatNum, node('span', 'concierge-stat-label', S.statMemories));
  const docStat = node('div', 'concierge-stat');
  const docStatNum = node('span', 'concierge-stat-num', '0');
  docStat.append(docStatNum, node('span', 'concierge-stat-label', S.statDocs));
  // 界面只统计记忆；知识库是后台派生物，不再单独显示。
  stats.append(memoryStat);
  heroTop.append(brand, stats);

  const searchWrap = node('div', 'concierge-search');
  searchWrap.setAttribute('role', 'search');
  searchWrap.append(makeIcon('search'));
  const searchInput = ui.input({
    type: 'search',
    placeholder: S.searchPlaceholder,
    onInput: (value) => {
      query = value.trim();
      editingMemoryId = null;
      void refreshSearch();
    },
  });
  searchInput.classList.add('concierge-search-input');
  searchInput.setAttribute('aria-label', S.searchPlaceholder);
  const clearSearchButton = ui.button(S.clear, {
    size: 'sm',
    onClick: () => {
      searchInput.value = '';
      query = '';
      editingMemoryId = null;
      void refreshSearch();
    },
  });
  clearSearchButton.classList.add('concierge-search-clear');
  searchWrap.append(searchInput, clearSearchButton);

  const indexInfo = node('span', 'concierge-index-info', S.indexInfo(0, 0));
  const autoIndexState = node('span', 'concierge-auto-index', S.autoIndexSynced);
  autoIndexState.setAttribute('role', 'status');
  autoIndexState.setAttribute('aria-live', 'polite');
  const knowledgeStatus = node('span', 'concierge-auto-index concierge-knowledge-status', '');
  knowledgeStatus.setAttribute('role', 'status');
  const memoryStatus = node('span', 'concierge-auto-index concierge-memory-status', S.autoMemoryIdle);
  memoryStatus.setAttribute('role', 'status');
  memoryStatus.setAttribute('aria-live', 'polite');
  memoryStatus.hidden = true;
  const memoryNowButton = ui.button(S.autoMemoryNow, { size: 'sm', onClick: () => void distillMemoryNow() });
  memoryNowButton.classList.add('concierge-ghost');
  memoryNowButton.hidden = true;
  const indexSettingsButton = ui.button(S.indexSettingsButton, { size: 'sm', onClick: () => openIndexDialog() });
  indexSettingsButton.classList.add('concierge-ghost');
  const toolsLeft = node('div', 'concierge-tools-group');
  toolsLeft.append(indexInfo, autoIndexState, knowledgeStatus, memoryStatus, memoryNowButton, indexSettingsButton);

  const autoRecallBox = ui.checkbox(S.autoRecall, {
    checked: true,
    onChange: (checked) => void saveSettings({ autoRecall: checked }),
  });
  autoRecallBox.el.classList.add('concierge-check');
  const autoMemoryBox = ui.checkbox(S.autoMemory, {
    checked: false,
    onChange: (checked) => void saveSettings({ autoMemory: checked }),
  });
  autoMemoryBox.el.classList.add('concierge-check');
  const exportButton = ui.button(S.exportLabel, { size: 'sm', onClick: () => void exportBackup() });
  exportButton.classList.add('concierge-ghost');
  const importButton = ui.button(S.importLabel, { size: 'sm', onClick: () => importInput.click() });
  importButton.classList.add('concierge-ghost');
  const toolsRight = node('div', 'concierge-tools-group concierge-tools-right');
  toolsRight.append(autoRecallBox.el, autoMemoryBox.el, exportButton, importButton);
  const toolsBar = node('div', 'concierge-tools');
  toolsBar.append(toolsLeft, toolsRight);

  const importInput = node('input', 'concierge-import-input');
  importInput.type = 'file';
  importInput.accept = '.json,application/json';
  importInput.hidden = true;
  importInput.addEventListener('change', () => void importBackup(), { signal: ctx.signal });
  root.append(importInput);

  hero.append(heroTop, searchWrap, toolsBar);

  // ── 弹窗：添加记忆 / 添加知识 / 索引设置 ───────────────────────────────────
  const embedUrlInput = ui.input({ placeholder: S.embeddingUrlPlaceholder });
  embedUrlInput.classList.add('concierge-embed-input');
  embedUrlInput.setAttribute('aria-label', S.embeddingUrl);
  const embedModelInput = ui.input({ placeholder: S.embeddingModelPlaceholder });
  embedModelInput.classList.add('concierge-embed-input');
  embedModelInput.setAttribute('aria-label', S.embeddingModel);
  const embedKeyInput = ui.input({ type: 'password', placeholder: S.embeddingKeyPlaceholder });
  embedKeyInput.classList.add('concierge-embed-input');
  embedKeyInput.setAttribute('aria-label', S.embeddingKey);
  const embedFields = node('div', 'concierge-embed-fields');
  embedFields.append(
    ui.field(S.embeddingUrl, embedUrlInput),
    ui.field(S.embeddingModel, embedModelInput),
    ui.field(S.embeddingKey, embedKeyInput),
  );
  const embedEnabledBox = ui.checkbox(S.embeddingEnable, { checked: false });
  embedEnabledBox.el.classList.add('concierge-check');
  const embedActions = ui.rowbar();
  const embedTestButton = ui.button(S.embeddingTest, { size: 'sm', onClick: () => void testEmbedding() });
  embedTestButton.classList.add('concierge-ghost');
  const embedSaveButton = ui.button(S.embeddingSave, {
    size: 'sm',
    variant: 'primary',
    onClick: () => void saveEmbedding(),
  });
  embedActions.append(embedTestButton, embedSaveButton);
  const embedInfo = node('span', 'concierge-embed-info', S.embeddingNone);
  const embedFooter = node('div', 'concierge-embed-footer');
  embedFooter.append(embedActions, embedInfo);

  const indexDialogInfo = node('span', 'concierge-index-info', S.indexInfo(0, 0));
  const indexDialogAuto = node('span', 'concierge-auto-index', S.autoIndexSynced);
  const reindexButton = ui.button(S.reindex, { size: 'sm', onClick: () => void rebuildIndex() });
  reindexButton.classList.add('concierge-ghost');
  const indexSummary = node('div', 'concierge-index-summary');
  indexSummary.append(indexDialogInfo, indexDialogAuto, reindexButton);
  const indexDialogStatus = ui.msgline('');
  const indexDialog = makeDialog(S.embeddingTitle, S.embeddingDesc, [
    indexSummary,
    embedFields,
    embedEnabledBox.el,
    embedFooter,
    indexDialogStatus,
  ]);
  const indexDialogClose = ui.button(S.cancel, { size: 'sm', onClick: () => indexDialog.dialog.close() });
  indexDialogClose.classList.add('concierge-ghost');
  indexDialog.footer.append(indexDialogClose);
  indexDialog.dialog.classList.add('concierge-dialog-index');

  const memoryDialogInput = ui.textarea({ rows: 4, placeholder: S.memoryPlaceholder });
  memoryDialogInput.classList.add('concierge-dialog-textarea');
  memoryDialogInput.setAttribute('aria-label', S.memoryPlaceholder);
  const memoryDialogError = ui.msgline('');
  const memoryDialog = makeDialog(S.addMemoryButton, S.memoryDesc, [memoryDialogInput, memoryDialogError]);
  const memoryDialogCancel = ui.button(S.cancel, { size: 'sm', onClick: () => memoryDialog.dialog.close() });
  memoryDialogCancel.classList.add('concierge-ghost');
  const memoryDialogSave = ui.button(S.remember, { variant: 'primary', onClick: () => void addMemory() });
  memoryDialogSave.classList.add('concierge-primary');
  memoryDialog.footer.append(memoryDialogCancel, memoryDialogSave);
  memoryDialog.dialog.classList.add('concierge-dialog-memory');

  const docDialogTitle = ui.input({ placeholder: S.titlePlaceholder });
  docDialogTitle.classList.add('concierge-dialog-input');
  docDialogTitle.setAttribute('aria-label', S.titlePlaceholder);
  const docDialogContent = ui.textarea({ rows: 10, placeholder: S.contentPlaceholder });
  docDialogContent.classList.add('concierge-dialog-content');
  docDialogContent.setAttribute('aria-label', S.contentPlaceholder);
  const docDialogError = ui.msgline('');
  const docDialog = makeDialog(S.addDocButton, S.knowledgeDesc, [docDialogTitle, docDialogContent, docDialogError]);
  const docDialogCancel = ui.button(S.cancel, { size: 'sm', onClick: () => docDialog.dialog.close() });
  docDialogCancel.classList.add('concierge-ghost');
  const docDialogSave = ui.button(S.addDoc, { variant: 'primary', onClick: () => void addDoc() });
  docDialogSave.classList.add('concierge-primary');
  docDialog.footer.append(docDialogCancel, docDialogSave);
  docDialog.dialog.classList.add('concierge-dialog-doc');

  const searchSummary = node('div', 'concierge-search-summary');
  searchSummary.hidden = true;
  const status = ui.msgline('');

  // ── 卡片：只显示记忆；知识库只作为后台索引派生文件，不在界面展示 ─────────────
  const grid = node('div', 'concierge-grid');
  grid.classList.add('concierge-grid-single');

  const memoryCard = node('section', 'concierge-card concierge-memory');
  const memoryHead = node('div', 'concierge-card-head');
  const memoryBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  memoryBadge.append(makeIcon('spark'));
  const memoryHeadText = node('div', 'concierge-card-heading');
  memoryHeadText.append(
    node('h3', 'concierge-card-title', S.memoryTitle),
    node('p', 'concierge-card-desc', S.memoryDesc),
  );
  const memoryCount = node('span', 'concierge-count', '0');
  memoryHead.append(memoryBadge, memoryHeadText, memoryCount);

  const memoryAddRow = node('div', 'concierge-card-actions');
  const memoryAddButton = node('button', 'concierge-add-trigger', `＋ ${S.addMemoryButton}`);
  memoryAddButton.type = 'button';
  memoryAddButton.addEventListener('click', () => openMemoryDialog());
  memoryAddRow.append(memoryAddButton);
  memoryCard.append(memoryHead, memoryAddRow, node('div', 'concierge-list'));

  const knowledgeCard = node('section', 'concierge-card concierge-knowledge');
  const knowledgeHead = node('div', 'concierge-card-head');
  const knowledgeBadge = node('div', 'concierge-card-icon concierge-tone-doc');
  knowledgeBadge.append(makeIcon('doc'));
  const knowledgeHeadText = node('div', 'concierge-card-heading');
  knowledgeHeadText.append(
    node('h3', 'concierge-card-title', S.knowledgeTitle),
    node('p', 'concierge-card-desc', S.knowledgeDesc),
  );
  const docCount = node('span', 'concierge-count', '0');
  knowledgeHead.append(knowledgeBadge, knowledgeHeadText, docCount);

  const knowledgeChars = node('span', 'concierge-knowledge-chars', S.chars(0));
  const knowledgeSave = ui.button(S.saveKnowledgeFile, {
    size: 'sm',
    variant: 'primary',
    onClick: () => void saveKnowledgeFile(),
  });
  knowledgeSave.classList.add('concierge-primary');
  const knowledgeMeta = node('div', 'concierge-knowledge-meta');
  knowledgeMeta.append(knowledgeChars, knowledgeSave);
  const knowledgeInput = ui.textarea({
    rows: 14,
    placeholder: S.contentPlaceholder,
    onInput: (value) => {
      knowledgeDirty = true;
      knowledgeChars.textContent = S.chars(Array.from(value).length);
    },
  });
  knowledgeInput.classList.add('concierge-knowledge-input');
  knowledgeInput.setAttribute('aria-label', S.knowledgeTitle);
  const knowledgePath = node('div', 'concierge-knowledge-path', '');
  const knowledgeEditor = node('div', 'concierge-knowledge-editor');
  knowledgeEditor.append(knowledgeInput, knowledgeMeta, knowledgePath);
  const docList = node('div', 'concierge-list concierge-knowledge-results');
  docList.hidden = true;
  knowledgeCard.append(knowledgeHead, knowledgeEditor, docList);

  // knowledgeCard 保留在内存里供旧代码引用，但不挂进页面，界面只显示记忆。
  grid.append(memoryCard);
  const memoryList = memoryCard.querySelector('.concierge-list');

  // ── 资料编辑视图 ─────────────────────────────────────────────────────────
  const editor = node('section', 'concierge-editor');
  editor.hidden = true;
  const editorTop = node('div', 'concierge-editor-top');
  const backButton = ui.button(S.back, {
    onClick: () => {
      openDoc = null;
      render();
    },
  });
  backButton.classList.add('concierge-ghost', 'concierge-back');
  backButton.prepend(makeIcon('back'));
  editorTop.append(backButton, node('span', 'concierge-editor-eyebrow', S.editorEyebrow));

  const editorCard = node('div', 'concierge-editor-card');
  const docTitleEdit = ui.input({ placeholder: S.editorTitlePlaceholder });
  docTitleEdit.classList.add('concierge-editor-title');
  docTitleEdit.setAttribute('aria-label', S.editorTitlePlaceholder);
  const docContentEdit = ui.textarea({ rows: 16, placeholder: S.contentPlaceholder });
  docContentEdit.classList.add('concierge-editor-content');
  docContentEdit.setAttribute('aria-label', S.contentPlaceholder);
  const editorMeta = node('span', 'concierge-editor-meta', '');
  docContentEdit.addEventListener(
    'input',
    () => {
      editorMeta.textContent = S.chars(Array.from(docContentEdit.value).length);
    },
    { signal: ctx.signal },
  );
  const editorFooter = node('div', 'concierge-editor-footer');
  const editorActions = node('div', 'concierge-editor-actions');
  const deleteDocButton = ui.button(S.del, {
    variant: 'danger',
    onClick: () => void deleteOpenDoc(),
  });
  deleteDocButton.classList.add('concierge-ghost');
  const saveDocButton = ui.button(S.save, {
    variant: 'primary',
    onClick: () => void saveDoc(),
  });
  saveDocButton.classList.add('concierge-primary');
  editorActions.append(deleteDocButton, saveDocButton);
  editorFooter.append(editorMeta, editorActions);
  editorCard.append(docTitleEdit, docContentEdit, editorFooter);
  editor.append(editorTop, editorCard);

  shell.append(hero, searchSummary, status, grid, editor);
  root.append(shell);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
    indexDialogStatus.textContent = text;
    indexDialogStatus.classList.toggle('bad', Boolean(bad));
  }

  function setDialogError(element, text) {
    element.textContent = text;
    element.classList.toggle('bad', Boolean(text));
  }

  function makeDialog(titleText, descText, bodyNodes) {
    const dialog = node('dialog', 'concierge-dialog');
    dialog.setAttribute('aria-label', titleText);
    const panel = node('div', 'concierge-dialog-panel');
    const head = node('div', 'concierge-dialog-head');
    const titles = node('div', 'concierge-dialog-titles');
    titles.append(node('h3', 'concierge-dialog-title', titleText));
    if (descText) titles.append(node('p', 'concierge-dialog-desc', descText));
    const close = node('button', 'concierge-dialog-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', S.dialogClose);
    close.addEventListener('click', () => dialog.close());
    head.append(titles, close);
    const body = node('div', 'concierge-dialog-body');
    body.append(...bodyNodes);
    const footer = node('div', 'concierge-dialog-footer');
    panel.append(head, body, footer);
    dialog.append(panel);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    root.append(dialog);
    return { dialog, body, footer };
  }

  function renderAutoIndex(element) {
    const autoStatus = state.index?.autoStatus ?? 'idle';
    element.classList.toggle('is-indexing', autoStatus === 'indexing');
    element.classList.toggle('is-error', autoStatus === 'error');
    element.textContent =
      autoStatus === 'indexing' ? S.autoIndexing : autoStatus === 'error' ? S.autoIndexFailed : S.autoIndexSynced;
    element.title =
      autoStatus === 'error' && state.index?.autoError ? S.autoIndexFailedDetail(state.index.autoError) : '';
  }

  function openMemoryDialog() {
    memoryDialogInput.value = '';
    setDialogError(memoryDialogError, '');
    memoryDialog.dialog.showModal();
    ctx.timeout(() => memoryDialogInput.focus(), 0);
  }

  function openDocDialog() {
    docDialogTitle.value = '';
    docDialogContent.value = '';
    setDialogError(docDialogError, '');
    docDialog.dialog.showModal();
    ctx.timeout(() => docDialogTitle.focus(), 0);
  }

  function openIndexDialog() {
    syncEmbeddingForm();
    setDialogError(indexDialogStatus, '');
    indexDialog.dialog.showModal();
  }

  function emptyState(title, hint, iconName) {
    const box = node('div', 'concierge-empty');
    const glyph = node('div', 'concierge-empty-glyph');
    glyph.append(makeIcon(iconName));
    box.append(glyph, node('div', 'concierge-empty-title', title));
    if (hint) box.append(node('div', 'concierge-empty-hint', hint));
    return box;
  }

  function ghostButton(label, onClick, variant) {
    const button = ui.button(label, { size: 'sm', variant, onClick });
    button.classList.add('concierge-ghost');
    return button;
  }

  function memoryRow(memory) {
    const row = node('div', 'concierge-item concierge-memory-item');
    if (editingMemoryId !== memory.id) {
      row.append(node('div', 'concierge-text', memory.text));
      if (memory.updatedAt) {
        row.append(node('div', 'concierge-item-meta', S.updated(shortTime(memory.updatedAt))));
      }
      const actions = node('div', 'concierge-item-actions');
      actions.append(
        ghostButton(S.edit, () => {
          editingMemoryId = memory.id;
          render();
        }),
        ghostButton(S.del, () => void removeMemory(memory), 'danger'),
      );
      row.append(actions);
      return row;
    }
    let draft = memory.text;
    const area = ui.textarea({
      rows: 2,
      value: memory.text,
      onInput: (value) => {
        draft = value;
      },
    });
    area.classList.add('concierge-memory-edit');
    const actions = node('div', 'concierge-item-actions');
    actions.append(
      ghostButton(S.cancel, () => {
        editingMemoryId = null;
        render();
      }),
      ui.button(S.save, {
        size: 'sm',
        variant: 'primary',
        onClick: () => void saveMemory(memory.id, draft),
      }),
    );
    row.append(area, actions);
    return row;
  }

  function docMain(title, meta, terms) {
    const main = node('div', 'concierge-doc-main');
    const glyph = node('span', 'concierge-doc-glyph');
    glyph.append(makeIcon('doc'));
    const text = node('div', 'concierge-doc-text');
    const titleNode = node('div', 'concierge-doc-title');
    if (terms && terms.length > 0) appendHighlighted(titleNode, title, terms);
    else titleNode.textContent = title;
    text.append(titleNode);
    if (meta) text.append(node('div', 'concierge-doc-meta', meta));
    main.append(glyph, text);
    return main;
  }

  function docRow(doc) {
    const row = node('div', 'concierge-item concierge-doc-item');
    const actions = node('div', 'concierge-item-actions');
    actions.append(
      ghostButton(S.open, () => void openDocById(doc.id)),
      ghostButton(S.del, () => void removeDoc(doc), 'danger'),
    );
    const meta = [S.chars(doc.chars), doc.updatedAt ? S.updated(shortTime(doc.updatedAt)) : '']
      .filter(Boolean)
      .join(' · ');
    row.append(docMain(doc.title, meta), actions);
    return row;
  }

  function docHit(hit) {
    const row = node('div', 'concierge-item concierge-doc-item is-search-hit');
    const terms = searchResult?.terms ?? [];
    row.append(docMain(hit.title, '', terms));
    const snippet = node('div', 'concierge-snippet');
    appendHighlighted(snippet, hit.snippet, terms);
    row.append(snippet);
    return row;
  }

  function render() {
    memoryStatNum.textContent = String(state.memories.length);
    docStatNum.textContent = String(state.knowledgeFile?.chars ?? 0);
    memoryCount.textContent = S.countMemories(state.memories.length);
    docCount.textContent = S.chars(state.knowledgeFile?.chars ?? 0);
    indexInfo.textContent = S.indexInfo(
      state.index?.chunks ?? 0,
      state.index?.terms ?? 0,
      state.embedding?.count ?? 0,
    );
    indexDialogInfo.textContent = indexInfo.textContent;
    renderAutoIndex(autoIndexState);
    renderAutoIndex(indexDialogAuto);
    knowledgeStatus.textContent = S.knowledgeSynced(
      state.memories.length,
      state.knowledgeFile?.chars ?? 0,
    );
    knowledgeStatus.title = state.knowledgeFile?.path ? S.knowledgeFilePath(state.knowledgeFile.path) : '';
    autoRecallBox.setChecked(Boolean(state.settings?.autoRecall));
    autoMemoryBox.setChecked(Boolean(state.settings?.autoMemory));
    const autoMemoryInfo = state.autoMemory ?? {
      pendingTurns: 0,
      idleMinutes: 30,
      digesting: false,
      lastResult: '',
      lastError: '',
    };
    const autoMemoryOn = Boolean(state.settings?.autoMemory);
    memoryStatus.hidden = !autoMemoryOn;
    memoryStatus.classList.remove('is-indexing', 'is-error');
    if (autoMemoryOn) {
      if (autoMemoryInfo.digesting) {
        memoryStatus.textContent = S.autoMemoryDigesting;
        memoryStatus.classList.add('is-indexing');
      } else if (autoMemoryInfo.lastError) {
        memoryStatus.textContent = S.autoMemoryFailed;
        memoryStatus.title = autoMemoryInfo.lastError;
        memoryStatus.classList.add('is-error');
      } else if ((autoMemoryInfo.pendingTurns ?? 0) > 0) {
        memoryStatus.textContent = S.autoMemoryPending(autoMemoryInfo.pendingTurns);
        memoryStatus.title = S.autoMemoryPendingHint(autoMemoryInfo.idleMinutes ?? 30);
        memoryStatus.classList.add('is-indexing');
      } else if (autoMemoryInfo.lastResult) {
        memoryStatus.textContent = autoMemoryInfo.lastResult.includes('没有值得')
          ? S.autoMemoryArchived
          : S.autoMemoryDone;
        memoryStatus.title = autoMemoryInfo.lastResult;
      } else {
        memoryStatus.textContent = S.autoMemoryIdle;
        memoryStatus.title = '';
      }
      memoryNowButton.hidden =
        !(autoMemoryInfo.pendingTurns > 0) || Boolean(autoMemoryInfo.digesting);
    } else {
      memoryNowButton.hidden = true;
    }
    embedInfo.textContent = state.embedding?.count
      ? S.embeddingState(state.embedding.count, state.embedding.dim ?? 0)
      : S.embeddingNone;

    const inDoc = Boolean(openDoc);
    editor.hidden = !inDoc;
    hero.hidden = inDoc;
    grid.hidden = inDoc;
    searchSummary.hidden = inDoc || query.length === 0;
    if (inDoc) return;

    const knowledgeContent = state.knowledgeFile?.content ?? '';
    if (!knowledgeDirty && document.activeElement !== knowledgeInput && knowledgeInput.value !== knowledgeContent) {
      knowledgeInput.value = knowledgeContent;
    }
    if (!knowledgeDirty) knowledgeChars.textContent = S.chars(Array.from(knowledgeInput.value).length);
    knowledgePath.textContent = state.knowledgeFile?.path ? S.knowledgeFilePath(state.knowledgeFile.path) : '';

    clearSearchButton.hidden = query.length === 0;
    if (query.length > 0) {
      searchSummary.textContent = searchResult
        ? S.searchSummary(query, searchResult.memories.length, searchResult.docs.length)
        : S.searching;
    }

    const searching = query.length > 0;
    memoryAddRow.hidden = searching;
    knowledgeEditor.hidden = searching;
    docList.hidden = !searching;

    memoryList.replaceChildren();
    if (searching) {
      if (!searchResult) memoryList.append(emptyState(S.searching, '', 'search'));
      else if (searchResult.memories.length === 0) {
        memoryList.append(emptyState(S.noHitMemory, S.noHitMemoryHint, 'search'));
      } else {
        for (const hit of searchResult.memories) {
          const hitRow = node('div', 'concierge-item concierge-memory-item is-search-hit');
          const hitText = node('div', 'concierge-text');
          appendHighlighted(hitText, hit.text, searchResult.terms ?? []);
          hitRow.append(hitText);
          memoryList.append(hitRow);
        }
      }
    } else if (state.memories.length === 0) {
      memoryList.append(emptyState(S.emptyMemory, S.emptyMemoryHint, 'spark'));
    } else {
      for (const memory of state.memories) memoryList.append(memoryRow(memory));
    }

    docList.replaceChildren();
    if (searching) {
      if (!searchResult) docList.append(emptyState(S.searching, '', 'search'));
      else if (searchResult.docs.length === 0) {
        docList.append(emptyState(S.noHitDocs, S.noHitDocsHint, 'search'));
      } else {
        for (const hit of searchResult.docs) docList.append(docHit(hit));
      }
    }
  }

  function afterStateChange() {
    if (query.length > 0) void refreshSearch();
    else render();
  }

  async function saveKnowledgeFile() {
    try {
      knowledgeSave.disabled = true;
      state = await ctx.invoke('saveKnowledgeFile', [{ content: knowledgeInput.value }]);
      knowledgeDirty = false;
      setStatus(S.knowledgeFileSaved);
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    } finally {
      knowledgeSave.disabled = false;
    }
  }

  async function rebuildIndex() {
    try {
      state = await ctx.invoke('reindex');
      setStatus(S.reindexed);
      afterStateChange();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function distillMemoryNow() {
    memoryNowButton.disabled = true;
    setStatus('');
    try {
      state = await ctx.invoke('runAutoMemory');
      if (state.autoMemory?.lastError) {
        setStatus(S.autoMemoryRunError + state.autoMemory.lastError, true);
      } else {
        const result = String(state.autoMemory?.lastResult ?? '');
        if (result.startsWith('已入记忆：')) {
          setStatus(S.autoMemorySaved(result.slice('已入记忆：'.length)));
        } else if (result === '这段对话没有值得长期保留的内容') {
          setStatus(S.autoMemoryArchivedOnly);
        } else if (result) {
          setStatus(result);
        }
      }
      afterStateChange();
    } catch (error) {
      setStatus(S.autoMemoryRunError + errorText(error), true);
    } finally {
      memoryNowButton.disabled = false;
      render();
    }
  }

  async function saveSettings(patch) {
    try {
      state = await ctx.invoke('saveSettings', [patch]);
      setStatus('');
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
      render();
    }
  }

  function syncEmbeddingForm() {
    embedUrlInput.value = state.settings?.embeddingUrl ?? '';
    embedModelInput.value = state.settings?.embeddingModel ?? '';
    embedEnabledBox.setChecked(Boolean(state.settings?.embeddingEnabled));
    embedKeyInput.value = '';
    embedKeyInput.placeholder = state.settings?.embeddingHasKey ? S.embeddingKeySaved : S.embeddingKeyPlaceholder;
  }

  async function testEmbedding() {
    setStatus(S.embeddingTesting);
    try {
      const result = await ctx.invoke('embeddingTest', [{
        embeddingUrl: embedUrlInput.value,
        embeddingModel: embedModelInput.value,
        embeddingKey: embedKeyInput.value,
      }]);
      setStatus(S.embeddingTestOk(result?.dim ?? 0));
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveEmbedding() {
    try {
      state = await ctx.invoke('saveSettings', [{
        embeddingEnabled: embedEnabledBox.checked,
        embeddingUrl: embedUrlInput.value,
        embeddingModel: embedModelInput.value,
        embeddingKey: embedKeyInput.value,
      }]);
      syncEmbeddingForm();
      setStatus(S.embeddingSaved);
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function exportBackup() {
    try {
      const data = await ctx.invoke('exportData');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      anchor.href = url;
      anchor.download = `concierge-backup-${stamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      ctx.timeout(() => URL.revokeObjectURL(url), 2000);
      setStatus(S.exported);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function importBackup() {
    const file = importInput.files && importInput.files[0];
    importInput.value = '';
    if (!file) return;
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch (error) {
      setStatus(S.importFailed + errorText(error), true);
      return;
    }
    if (!payload || payload.format !== 'concierge-export' || payload.version !== 1) {
      setStatus(S.importFailed + S.importBadFile, true);
      return;
    }
    const memories = Array.isArray(payload.memories) ? payload.memories.length : 0;
    const docs = Array.isArray(payload.docs) ? payload.docs.length : 0;
    const ok = await ui.confirm({ title: S.importTitle, body: S.importBody(memories, docs) });
    if (!ok) return;
    try {
      state = await ctx.invoke('importData', [{ payload }]);
      setStatus(S.imported(state.imported ?? { memories: 0, docs: 0, skipped: 0 }));
      afterStateChange();
    } catch (error) {
      setStatus(S.importFailed + errorText(error), true);
    }
  }

  async function refreshSearch() {
    if (!query) {
      searchResult = null;
      searchSeq += 1;
      render();
      return;
    }
    const mine = ++searchSeq;
    searchResult = null;
    render();
    try {
      const result = await ctx.invoke('search', [{ query }]);
      if (mine !== searchSeq) return;
      searchResult = result;
      setStatus('');
    } catch (error) {
      if (mine !== searchSeq) return;
      searchResult = { memories: [], docs: [] };
      setStatus(S.opError + errorText(error), true);
    }
    render();
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      knowledgeDirty = false;
      knowledgeInput.value = state.knowledgeFile?.content ?? '';
      syncEmbeddingForm();
      render();
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  async function addMemory() {
    const text = memoryDialogInput.value.trim();
    if (!text) {
      setDialogError(memoryDialogError, S.needMemory);
      memoryDialogInput.focus();
      return;
    }
    memoryDialogSave.disabled = true;
    try {
      state = await ctx.invoke('addMemory', [{ text }]);
      memoryDialog.dialog.close();
      setStatus('');
      afterStateChange();
    } catch (error) {
      setDialogError(memoryDialogError, S.opError + errorText(error));
    } finally {
      memoryDialogSave.disabled = false;
    }
  }

  async function saveMemory(id, text) {
    try {
      state = await ctx.invoke('updateMemory', [{ id, text }]);
      editingMemoryId = null;
      setStatus('');
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function removeMemory(memory) {
    const ok = await ui.confirm({ title: S.confirmDelMemory, body: memory.text, danger: true });
    if (!ok) return;
    try {
      state = await ctx.invoke('removeMemory', [{ id: memory.id }]);
      if (editingMemoryId === memory.id) editingMemoryId = null;
      setStatus('');
      afterStateChange();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function addDoc() {
    const content = docDialogContent.value;
    if (!content.trim()) {
      setDialogError(docDialogError, S.needDoc);
      docDialogContent.focus();
      return;
    }
    docDialogSave.disabled = true;
    try {
      state = await ctx.invoke('addDoc', [{ title: docDialogTitle.value, content }]);
      docDialog.dialog.close();
      setStatus('');
      afterStateChange();
    } catch (error) {
      setDialogError(docDialogError, S.opError + errorText(error));
    } finally {
      docDialogSave.disabled = false;
    }
  }

  async function openDocById(id) {
    try {
      const doc = await ctx.invoke('getDoc', [{ id }]);
      openDoc = doc;
      docTitleEdit.value = doc.title;
      docContentEdit.value = doc.content;
      editorMeta.textContent = S.chars(Array.from(doc.content).length);
      editingMemoryId = null;
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveDoc() {
    if (!openDoc) return;
    try {
      state = await ctx.invoke('updateDoc', [{
        id: openDoc.id,
        title: docTitleEdit.value,
        content: docContentEdit.value,
      }]);
      openDoc = null;
      setStatus('');
      afterStateChange();
      ui.toast(S.saved, 'ok');
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function deleteOpenDoc() {
    if (!openDoc) return;
    const ok = await ui.confirm({
      title: S.confirmDelDoc,
      body: S.confirmDelDocBody(openDoc.title),
      danger: true,
    });
    if (!ok) return;
    try {
      state = await ctx.invoke('removeDoc', [{ id: openDoc.id }]);
      openDoc = null;
      setStatus('');
      afterStateChange();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function removeDoc(doc) {
    const ok = await ui.confirm({
      title: S.confirmDelDoc,
      body: S.confirmDelDocBody(doc.title),
      danger: true,
    });
    if (!ok) return;
    try {
      state = await ctx.invoke('removeDoc', [{ id: doc.id }]);
      setStatus('');
      afterStateChange();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  ctx.stream({
    message(text) {
      let message;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!message || message.type !== 'state' || !message.state) return;
      state = message.state;
      if (editingMemoryId) {
        if (!state.memories.some((memory) => memory.id === editingMemoryId)) editingMemoryId = null;
        else return;
      }
      afterStateChange();
    },
  });

  render();
  void load();
}

function mountCompanion(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: {} };
  const shell = node('div', 'concierge-shell concierge-companion');

  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('screen'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE · TOGETHER'),
    node('h2', 'concierge-heading', S.companionTitle),
    node('p', 'concierge-sub', S.companionSub),
  );
  brand.append(mark, brandText);
  heroTop.append(brand);
  hero.append(heroTop);

  const status = ui.msgline('');
  const card = node('section', 'concierge-card concierge-switch-card');
  const head = node('div', 'concierge-card-head');
  const badge = node('div', 'concierge-card-icon concierge-tone-memory');
  badge.append(makeIcon('spark'));
  const heading = node('div', 'concierge-card-heading');
  heading.append(
    node('h3', 'concierge-card-title', S.companionSwitchesTitle),
    node('p', 'concierge-card-desc', S.companionSwitchesDesc),
  );
  head.append(badge, heading);
  const list = node('div', 'concierge-switch-list');
  const rows = [
    { key: 'companionScreen', label: S.companionScreenLabel, desc: S.companionScreenDesc },
    { key: 'companionMedia', label: S.companionMediaLabel, desc: S.companionMediaDesc },
    { key: 'companionFiles', label: S.companionFilesLabel, desc: S.companionFilesDesc },
    { key: 'companionControl', label: S.companionControlLabel, desc: S.companionControlDesc },
  ];
  const boxes = {};
  for (const row of rows) {
    const wrap = node('div', 'concierge-switch-row');
    const box = ui.checkbox(row.label, {
      checked: false,
      onChange: (checked) => void saveSwitch(row.key, checked),
    });
    box.el.classList.add('concierge-check');
    boxes[row.key] = box;
    wrap.append(box.el, node('p', 'concierge-switch-desc', row.desc));
    list.append(wrap);
  }
  card.append(head, list);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  function renderSettings() {
    for (const row of rows) boxes[row.key].setChecked(Boolean(state.settings?.[row.key]));
  }

  async function saveSwitch(key, checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ [key]: checked }]);
      renderSettings();
      setStatus('');
    } catch (error) {
      renderSettings();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      renderSettings();
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  void load();
}

function mountSystem(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: { systemAdmin: false } };
  const shell = node('div', 'concierge-shell concierge-system');

  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('shield'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE · SYSTEM'),
    node('h2', 'concierge-heading', S.systemTitle),
    node('p', 'concierge-sub', S.systemSub),
  );
  brand.append(mark, brandText);
  heroTop.append(brand);
  hero.append(heroTop);

  const status = ui.msgline('');
  const card = node('section', 'concierge-card concierge-switch-card concierge-system-card');
  const head = node('div', 'concierge-card-head');
  const badge = node('div', 'concierge-card-icon concierge-tone-memory');
  badge.append(makeIcon('shield'));
  const heading = node('div', 'concierge-card-heading');
  heading.append(
    node('h3', 'concierge-card-title', S.systemSwitchesTitle),
    node('p', 'concierge-card-desc', S.systemSwitchesDesc),
  );
  head.append(badge, heading);

  const list = node('div', 'concierge-switch-list');
  const companionRows = [
    { key: 'companionScreen', label: S.companionScreenLabel, desc: S.companionScreenDesc },
    { key: 'companionMedia', label: S.companionMediaLabel, desc: S.companionMediaDesc },
    { key: 'companionFiles', label: S.companionFilesLabel, desc: S.companionFilesDesc },
    { key: 'companionControl', label: S.companionControlLabel, desc: S.companionControlDesc },
  ];
  const companionBoxes = {};
  for (const item of companionRows) {
    const itemRow = node('div', 'concierge-switch-row');
    const itemBox = ui.checkbox(item.label, {
      checked: false,
      onChange: (checked) => void saveCompanionSwitch(item.key, checked),
    });
    itemBox.el.classList.add('concierge-check');
    companionBoxes[item.key] = itemBox;
    itemRow.append(itemBox.el, node('p', 'concierge-switch-desc', item.desc));
    list.append(itemRow);
  }
  const row = node('div', 'concierge-switch-row');
  const systemBox = ui.checkbox(S.systemAdminLabel, {
    checked: false,
    onChange: (checked) => {
      if (!checked) {
        void saveSystem(false);
        return;
      }
      systemBox.setChecked(false);
      openConfirm();
    },
  });
  systemBox.el.classList.add('concierge-check');
  row.append(systemBox.el, node('p', 'concierge-switch-desc', S.systemAdminDesc));
  list.append(row);

  const risk = node('div', 'concierge-system-risk');
  risk.append(
    node('strong', 'concierge-system-risk-title', S.systemRiskTitle),
    node('p', 'concierge-system-risk-desc', S.systemRiskDesc),
  );
  card.append(head, list, risk);
  shell.append(hero, status, card);
  root.append(shell);

  const dialog = node('dialog', 'concierge-dialog concierge-system-confirm');
  dialog.setAttribute('aria-label', S.systemConfirmTitle);
  const panel = node('div', 'concierge-dialog-panel');
  const dialogHead = node('div', 'concierge-dialog-head');
  const dialogTitles = node('div', 'concierge-dialog-titles');
  dialogTitles.append(
    node('h3', 'concierge-dialog-title', S.systemConfirmTitle),
    node('p', 'concierge-dialog-desc', S.systemConfirmIntro),
  );
  const close = node('button', 'concierge-dialog-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', S.dialogClose);
  close.addEventListener('click', () => dialog.close());
  dialogHead.append(dialogTitles, close);
  const dialogBody = node('div', 'concierge-dialog-body');
  const warning = node('div', 'concierge-system-warning');
  warning.append(node('strong', 'concierge-system-warning-title', `⚠ ${S.systemRiskTitle}`));
  const bullets = node('ul', 'concierge-system-list');
  for (const item of S.systemConfirmBullets) bullets.append(node('li', '', item));
  warning.append(bullets, node('p', 'concierge-system-warning-note', S.systemConfirmFooter));
  dialogBody.append(warning);
  const dialogFooter = node('div', 'concierge-dialog-footer');
  const cancel = ui.button(S.cancel, { size: 'sm', onClick: () => dialog.close() });
  cancel.classList.add('concierge-ghost');
  const confirm = ui.button(S.systemConfirmDanger, { variant: 'danger', onClick: () => void confirmSystem() });
  dialogFooter.append(cancel, confirm);
  panel.append(dialogHead, dialogBody, dialogFooter);
  dialog.append(panel);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  root.append(dialog);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  function renderSwitch() {
    systemBox.setChecked(Boolean(state.settings?.systemAdmin));
    for (const item of companionRows) {
      companionBoxes[item.key].setChecked(Boolean(state.settings?.[item.key]));
    }
  }

  function openConfirm() {
    if (!dialog.open) dialog.showModal();
  }

  async function confirmSystem() {
    try {
      state = await ctx.invoke('saveSettings', [{ systemAdmin: true }]);
      dialog.close();
      renderSwitch();
      setStatus('');
    } catch (error) {
      dialog.close();
      renderSwitch();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveSystem(value) {
    try {
      state = await ctx.invoke('saveSettings', [{ systemAdmin: value }]);
      renderSwitch();
      setStatus(value ? '' : S.systemDisabled);
    } catch (error) {
      renderSwitch();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveCompanionSwitch(key, checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ [key]: checked }]);
      renderSwitch();
      setStatus('');
    } catch (error) {
      renderSwitch();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      renderSwitch();
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  void load();
}

function mountMedia(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: { mediaEnabled: true, mediaCompanion: false, audioListening: false } };
  const shell = node('div', 'concierge-shell concierge-system concierge-media-panel');

  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('note'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE · AUDIO & VIDEO'),
    node('h2', 'concierge-heading', S.mediaTitle),
    node('p', 'concierge-sub', S.mediaSub),
  );
  brand.append(mark, brandText);
  heroTop.append(brand);
  hero.append(heroTop);

  const status = ui.msgline('');
  const card = node('section', 'concierge-card concierge-switch-card concierge-media-card');
  const head = node('div', 'concierge-card-head');
  const badge = node('div', 'concierge-card-icon concierge-tone-memory');
  badge.append(makeIcon('note'));
  const heading = node('div', 'concierge-card-heading');
  heading.append(
    node('h3', 'concierge-card-title', S.mediaSwitchesTitle),
    node('p', 'concierge-card-desc', S.mediaSwitchesDesc),
  );
  head.append(badge, heading);

  const list = node('div', 'concierge-switch-list');
  const rows = [
    { key: 'mediaEnabled', label: S.mediaEnabledLabel, desc: S.mediaEnabledDesc },
    { key: 'mediaCompanion', label: S.mediaCompanionLabel, desc: S.mediaCompanionDesc },
    { key: 'audioListening', label: S.mediaAudioLabel, desc: S.mediaAudioDesc },
  ];
  const boxes = {};
  for (const item of rows) {
    const itemRow = node('div', 'concierge-switch-row');
    const box = ui.checkbox(item.label, {
      checked: false,
      onChange: (checked) => void saveSwitch(item.key, checked),
    });
    box.el.classList.add('concierge-check');
    boxes[item.key] = box;
    itemRow.append(box.el, node('p', 'concierge-switch-desc', item.desc));
    list.append(itemRow);
  }
  const replyLanguageRow = node('div', 'concierge-voice-picker-row concierge-pace-row concierge-reply-language-row');
  const replyLanguageLabel = node('label', 'concierge-voice-picker-label', S.replyLanguageLabel);
  const replyLanguageSelect = node('select', 'concierge-voice-select concierge-reply-language-select');
  replyLanguageSelect.setAttribute('aria-label', S.replyLanguageLabel);
  for (const [value, label] of [['zh', S.replyLanguageZh], ['en', S.replyLanguageEn], ['auto', S.replyLanguageAuto]]) {
    const option = node('option', '', label);
    option.value = value;
    replyLanguageSelect.append(option);
  }
  replyLanguageSelect.addEventListener('change', () => void saveReplyLanguage(replyLanguageSelect.value));
  replyLanguageRow.append(replyLanguageLabel, replyLanguageSelect);
  const replyLanguageHint = node('p', 'concierge-switch-desc concierge-pace-hint', S.replyLanguageDesc);
  list.append(replyLanguageRow, replyLanguageHint);

  const paceRow = node('div', 'concierge-voice-picker-row concierge-pace-row');
  const paceLabel = node('label', 'concierge-voice-picker-label', S.paceLabel);
  const paceInput = node('input', 'concierge-live-weight-input');
  paceInput.type = 'number';
  paceInput.min = '0';
  paceInput.max = '600';
  paceInput.step = '1';
  paceInput.setAttribute('aria-label', S.paceLabel);
  // 输完直接按回车也能保存（以前只有点「保存间隔」才会写入，按回车看似设置了其实没存）。
  paceInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void savePace();
    }
  });
  const paceUnit = node('span', 'concierge-pace-unit', S.paceUnit);
  const paceButton = ui.button(S.paceSave, { size: 'sm', onClick: () => void savePace() });
  paceRow.append(paceLabel, paceInput, paceUnit, paceButton);
  const paceHint = node('p', 'concierge-switch-desc concierge-pace-hint', S.paceHint);
  list.append(paceRow, paceHint);
  card.append(head, list);

  const asrCard = node('section', 'concierge-card concierge-asr-card');
  const asrHead = node('div', 'concierge-card-head');
  const asrBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  asrBadge.append(makeIcon('note'));
  const asrHeading = node('div', 'concierge-card-heading');
  asrHeading.append(
    node('h3', 'concierge-card-title', S.asrTitle),
    node('p', 'concierge-card-desc', S.asrDesc),
  );
  asrHead.append(asrBadge, asrHeading);

  const asrUrlInput = ui.input({ placeholder: S.asrUrlPlaceholder });
  asrUrlInput.classList.add('concierge-embed-input');
  asrUrlInput.setAttribute('aria-label', S.asrUrlLabel);
  const asrModelInput = ui.input({ placeholder: S.asrModelPlaceholder });
  asrModelInput.classList.add('concierge-embed-input');
  asrModelInput.setAttribute('aria-label', S.asrModelLabel);
  const asrKeyInput = ui.input({ type: 'password', placeholder: S.asrKeyPlaceholder });
  asrKeyInput.classList.add('concierge-embed-input');
  asrKeyInput.setAttribute('aria-label', S.asrKeyLabel);
  const asrFields = node('div', 'concierge-embed-fields');
  asrFields.append(
    ui.field(S.asrUrlLabel, asrUrlInput),
    ui.field(S.asrModelLabel, asrModelInput),
    ui.field(S.asrKeyLabel, asrKeyInput),
  );
  const asrActions = ui.rowbar();
  const asrSaveButton = ui.button(S.asrSave, {
    size: 'sm',
    variant: 'primary',
    onClick: () => void saveAsr(),
  });
  asrActions.append(asrSaveButton);
  asrCard.append(asrHead, asrFields, asrActions);

  const liveCard = node('section', 'concierge-card concierge-live-card');
  const liveHead = node('div', 'concierge-card-head');
  const liveBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  liveBadge.append(makeIcon('note'));
  const liveHeading = node('div', 'concierge-card-heading');
  liveHeading.append(
    node('h3', 'concierge-card-title', S.liveTitle),
    node('p', 'concierge-card-desc', S.liveDesc),
  );
  liveHead.append(liveBadge, liveHeading);
  const liveStatus = node('p', 'concierge-live-status', S.liveNotBound);
  const liveControls = ui.rowbar();
  const liveSelect = node('select', 'concierge-voice-select concierge-live-select');
  liveSelect.setAttribute('aria-label', S.liveWindowLabel);
  const livePlaceholder = node('option', '', S.liveWindowLabel);
  livePlaceholder.value = '';
  liveSelect.append(livePlaceholder);
  const liveRefreshButton = ui.button(S.liveRefresh, { size: 'sm', onClick: () => void refreshLiveWindows() });
  const liveBindButton = ui.button(S.liveBind, { size: 'sm', variant: 'primary', onClick: () => void bindLiveWindow() });
  liveControls.append(liveSelect, liveRefreshButton, liveBindButton);
  const liveActions = ui.rowbar();
  const livePreviewButton = ui.button(S.livePreview, { size: 'sm', onClick: () => void previewLiveWindow() });
  const liveSaveButton = ui.button(S.liveSaveCrop, { size: 'sm', onClick: () => void saveLiveCrop() });
  const liveInspectButton = ui.button(S.liveInspect, { size: 'sm', onClick: () => void inspectLiveWindow() });
  const liveUnbindButton = ui.button(S.liveUnbind, { size: 'sm', onClick: () => void unbindLiveWindow() });
  liveUnbindButton.classList.add('concierge-ghost');
  liveActions.append(livePreviewButton, liveSaveButton, liveInspectButton, liveUnbindButton);
  const liveTip = node('p', 'concierge-live-tip', S.liveCropTip);
  liveTip.hidden = true;
  const livePreviewWrap = node('div', 'concierge-live-preview');
  livePreviewWrap.hidden = true;
  const livePreviewImg = node('img', 'concierge-live-preview-img');
  livePreviewImg.alt = S.livePreview;
  livePreviewImg.draggable = false;
  const liveCropBox = node('div', 'concierge-live-crop');
  liveCropBox.hidden = true;
  livePreviewWrap.append(livePreviewImg, liveCropBox);
  const liveResult = node('pre', 'concierge-live-result');
  liveResult.hidden = true;
  const liveSwitchList = node('div', 'concierge-switch-list concierge-live-switches');
  const liveSwitchBoxes = {};
  for (const item of [
    { key: 'liveAuto', label: S.liveAutoLabel, desc: S.liveAutoDesc },
    { key: 'liveEnabled', label: S.liveEnabledLabel, desc: S.liveEnabledDesc },
    { key: 'liveReplyEnabled', label: S.liveReplyLabel, desc: S.liveReplyDesc },
  ]) {
    const itemRow = node('div', 'concierge-switch-row');
    const box = ui.checkbox(item.label, {
      checked: true,
      onChange: (checked) => void saveLiveSwitch(item.key, checked),
    });
    box.el.classList.add('concierge-check');
    liveSwitchBoxes[item.key] = box;
    itemRow.append(box.el, node('p', 'concierge-switch-desc', item.desc));
    liveSwitchList.append(itemRow);
  }
  const liveWeightsWrap = node('div', 'concierge-live-weights');
  const liveWeightsTitle = node('h4', 'concierge-live-subtitle', S.liveWeightsTitle);
  const liveWeightsRow = node('div', 'concierge-live-weight-row');
  const liveWeightInputs = {};
  for (const [kind, label] of [
    ['chat', S.liveWeightChat],
    ['gift', S.liveWeightGift],
    ['follow', S.liveWeightFollow],
    ['enter', S.liveWeightEnter],
  ]) {
    const input = node('input', 'concierge-live-weight-input');
    input.type = 'number';
    input.min = '0';
    input.max = '10';
    input.step = '0.1';
    input.setAttribute('aria-label', label);
    liveWeightInputs[kind] = input;
    const field = node('label', 'concierge-live-weight-field');
    field.append(node('span', '', label), input);
    liveWeightsRow.append(field);
  }
  const liveSaveWeightsButton = ui.button(S.liveWeightsSave, { size: 'sm', onClick: () => void saveLiveWeights() });
  liveWeightsRow.append(liveSaveWeightsButton);
  liveWeightsWrap.append(liveWeightsTitle, liveWeightsRow);
  const liveNamesRow = node('div', 'concierge-live-names');
  const liveNamesLabel = node('label', 'concierge-live-subtitle', S.liveSelfNamesLabel);
  const liveNamesInput = ui.input({ placeholder: S.liveSelfNamesPlaceholder });
  liveNamesInput.classList.add('concierge-embed-input');
  const liveNamesSave = ui.button(S.liveSaveNames, { size: 'sm', onClick: () => void saveLiveNames() });
  liveNamesRow.append(liveNamesLabel, liveNamesInput, liveNamesSave);
  const liveRowsWrap = node('div', 'concierge-live-rows');
  const liveRowsTitle = node('h4', 'concierge-live-subtitle', S.liveRowsTitle);
  const liveRowsList = node('div', 'concierge-live-row-list');
  liveRowsWrap.append(liveRowsTitle, liveRowsList);
  const liveMemoryWrap = node('div', 'concierge-live-memory');
  const liveMemoryTitle = node('h4', 'concierge-live-subtitle', S.liveMemoryTitle);
  const liveMemoryList = node('div', 'concierge-live-memory-list');
  const liveMemoryClearButton = ui.button(S.liveMemoryClear, { size: 'sm', onClick: () => void clearLiveMemory() });
  liveMemoryClearButton.classList.add('concierge-ghost');
  liveMemoryWrap.append(liveMemoryTitle, liveMemoryList, liveMemoryClearButton);
  const liveManualBody = node('div', 'concierge-live-manual-body');
  liveManualBody.append(liveControls, liveActions, liveTip, livePreviewWrap, liveResult);
  const liveManualDetails = node('details', 'concierge-live-manual');
  liveManualDetails.append(node('summary', '', S.liveManualSummary), liveManualBody);
  const liveMoreDetails = node('details', 'concierge-live-more');
  const liveMoreBody = node('div', 'concierge-live-more-body');
  liveMoreBody.append(liveWeightsWrap, liveNamesRow, liveMemoryWrap, liveManualDetails);
  liveMoreDetails.append(node('summary', '', S.liveMoreSummary), liveMoreBody);
  liveCard.append(liveHead, liveStatus, liveSwitchList, liveRowsWrap, liveMoreDetails);
  shell.append(hero, status, card, asrCard, liveCard);
  root.append(shell);

  function renderSwitch() {
    for (const item of rows) boxes[item.key].setChecked(Boolean(state.settings?.[item.key]));
  }

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  function syncAsrForm() {
    asrUrlInput.value = state.settings?.asrUrl ?? '';
    asrModelInput.value = state.settings?.asrModel ?? '';
    asrKeyInput.value = '';
    asrKeyInput.placeholder = state.settings?.asrHasOwnKey
      ? S.asrKeySaved
      : state.settings?.asrHasKey
        ? S.asrKeyFallback
        : S.asrKeyPlaceholder;
  }

  function syncPaceForm() {
    if (paceInput && document.activeElement !== paceInput) {
      paceInput.value = String(state.settings?.companionIntervalSeconds ?? 0);
    }
  }

  function syncReplyLanguage() {
    replyLanguageSelect.value = state.settings?.replyLanguage ?? 'zh';
  }

  async function saveReplyLanguage(value) {
    try {
      state = await ctx.invoke('saveSettings', [{ replyLanguage: value }]);
      syncReplyLanguage();
      setStatus(S.replyLanguageSaved);
    } catch (error) {
      syncReplyLanguage();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function savePace() {
    const value = Number(paceInput.value);
    if (!Number.isFinite(value) || value < 0 || value > 600) {
      setStatus(S.opError + S.paceLabel + ' (0–600)', true);
      return;
    }
    try {
      state = await ctx.invoke('saveSettings', [{ companionIntervalSeconds: Math.round(value) }]);
      syncPaceForm();
      setStatus(S.paceSaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveAsr() {
    try {
      state = await ctx.invoke('saveSettings', [{
        asrUrl: asrUrlInput.value,
        asrModel: asrModelInput.value,
        asrKey: asrKeyInput.value,
      }]);
      syncAsrForm();
      setStatus(S.asrSaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveSwitch(key, checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ [key]: checked }]);
      renderSwitch();
      setStatus('');
    } catch (error) {
      renderSwitch();
      setStatus(S.opError + errorText(error), true);
    }
  }

  let liveWindows = [];
  let liveSelection = null;
  let liveDragStart = null;

  function setLiveStatus(text, bad) {
    liveStatus.textContent = text;
    liveStatus.classList.toggle('bad', Boolean(bad));
  }

  function drawLiveCropBox() {
    if (!liveSelection || livePreviewWrap.hidden) {
      liveCropBox.hidden = true;
      return;
    }
    liveCropBox.hidden = false;
    liveCropBox.style.left = `${liveSelection.x * 100}%`;
    liveCropBox.style.top = `${liveSelection.y * 100}%`;
    liveCropBox.style.width = `${liveSelection.width * 100}%`;
    liveCropBox.style.height = `${liveSelection.height * 100}%`;
  }

  function previewPoint(event) {
    const rect = livePreviewWrap.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / Math.max(1, rect.height))),
    };
  }

  livePreviewWrap.addEventListener('mousedown', (event) => {
    if (livePreviewWrap.hidden) return;
    event.preventDefault();
    liveDragStart = previewPoint(event);
    liveSelection = { x: liveDragStart.x, y: liveDragStart.y, width: 0.02, height: 0.02 };
    drawLiveCropBox();
  });
  window.addEventListener('mousemove', (event) => {
    if (!liveDragStart) return;
    const point = previewPoint(event);
    const width = Math.max(0.02, Math.abs(point.x - liveDragStart.x));
    const height = Math.max(0.02, Math.abs(point.y - liveDragStart.y));
    liveSelection = {
      x: Math.max(0, Math.min(1 - width, Math.min(liveDragStart.x, point.x))),
      y: Math.max(0, Math.min(1 - height, Math.min(liveDragStart.y, point.y))),
      width: Math.min(1, width),
      height: Math.min(1, height),
    };
    drawLiveCropBox();
  });
  window.addEventListener('mouseup', () => {
    liveDragStart = null;
  });

  function renderLiveState() {
    const live = state.live || {};
    const win = live.window;
    if (win) {
      const crop = win.crop || {};
      const statusMap = {
        watching: S.liveWatching,
        baseline: S.liveBaseline,
        noText: S.liveNoText,
        filtered: S.liveFiltered,
        ended: S.liveEnded,
        paused: S.livePaused,
        error: S.liveError,
        idle: S.liveIdle,
      };
      const at = live.lastAt ? new Date(live.lastAt).toLocaleTimeString() : '';
      let text = `${S.liveBoundPrefix}${win.title || win.processName}（${win.processName}） · ${statusMap[live.status] || S.liveIdle}${at ? ' ' + at : ''} · ${S.liveRegionPrefix}${Math.round((crop.x || 0) * 100)}%, ${Math.round((crop.y || 0) * 100)}%, ${Math.round((crop.width || 0) * 100)}% × ${Math.round((crop.height || 0) * 100)}%`;
      if (live.error) text += ` · ${live.error}`;
      setLiveStatus(text, live.status === 'error' || live.status === 'ended');
      if (liveSelection == null) liveSelection = crop;
    } else {
      setLiveStatus(S.liveNotBound, false);
      liveSelection = null;
    }
    livePreviewButton.disabled = !win;
    liveSaveButton.disabled = !win;
    liveInspectButton.disabled = !win;
    liveUnbindButton.disabled = !win;
    drawLiveCropBox();
    liveManualDetails.hidden = state.settings?.liveAuto !== false;
    renderLiveSwitches();
    syncLiveInputs();
    renderLiveRows();
    renderLiveMemory();
  }

  function renderLiveSwitches() {
    liveSwitchBoxes.liveAuto.setChecked(state.settings?.liveAuto !== false);
    liveSwitchBoxes.liveEnabled.setChecked(state.settings?.liveEnabled !== false);
    liveSwitchBoxes.liveReplyEnabled.setChecked(state.settings?.liveReplyEnabled !== false);
  }

  function syncLiveInputs() {
    const weights = state.settings?.liveWeights || { chat: 1, gift: 3, follow: 1.5, enter: 0 };
    for (const kind of ['chat', 'gift', 'follow', 'enter']) {
      const input = liveWeightInputs[kind];
      if (input && document.activeElement !== input) input.value = String(weights[kind] ?? '');
    }
    if (liveNamesInput && document.activeElement !== liveNamesInput) {
      liveNamesInput.value = state.settings?.liveSelfNames ?? '';
    }
  }

  async function saveLiveSwitch(key, checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ [key]: checked }]);
      renderLiveSwitches();
      renderLiveState();
      setStatus('');
    } catch (error) {
      renderLiveSwitches();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveLiveWeights() {
    const next = {};
    for (const kind of ['chat', 'gift', 'follow', 'enter']) {
      const value = Number(liveWeightInputs[kind].value);
      if (!Number.isFinite(value) || value < 0 || value > 10) {
        setStatus(S.opError + S.liveWeightsTitle, true);
        return;
      }
      next[kind] = value;
    }
    try {
      state = await ctx.invoke('saveSettings', [{ liveWeights: next }]);
      syncLiveInputs();
      setStatus(S.liveWeightsSaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveLiveNames() {
    try {
      state = await ctx.invoke('saveSettings', [{ liveSelfNames: liveNamesInput.value }]);
      syncLiveInputs();
      setStatus(S.liveNamesSaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  const liveKindText = (kind) =>
    kind === 'gift'
      ? S.liveWeightGift
      : kind === 'follow'
        ? S.liveWeightFollow
        : kind === 'enter'
          ? S.liveWeightEnter
          : S.liveWeightChat;

  function renderLiveRows() {
    liveRowsList.innerHTML = '';
    const rows = Array.isArray(state.live?.rows) ? state.live.rows : [];
    if (rows.length === 0) {
      liveRowsList.append(node('p', 'concierge-live-empty', S.liveRowsEmpty));
      return;
    }
    for (const row of [...rows].reverse().slice(0, 14)) {
      const item = node('div', 'concierge-live-row');
      const label = node(
        'span',
        'concierge-live-row-text',
        `${row.sender}：${row.text}（${liveKindText(row.kind)}，${Math.round((row.weight ?? 0) * 10) / 10}）`,
      );
      const button = ui.button(row.delivered ? S.liveDelivered : S.liveDeliver, {
        size: 'sm',
        onClick: () => void deliverLiveRow(row.id),
      });
      button.disabled = row.delivered === true;
      item.append(label, button);
      liveRowsList.append(item);
    }
  }

  async function deliverLiveRow(id) {
    try {
      state = await ctx.invoke('liveDeliver', [{ id }]);
      renderLiveState();
      setStatus(S.liveDeliverRequested);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  function renderLiveMemory() {
    const memory = state.live?.memory || { items: [], size: 0 };
    const items = Array.isArray(memory.items) ? memory.items : [];
    liveMemoryTitle.textContent = `${S.liveMemoryTitle}（${memory.size ?? items.length}）`;
    liveMemoryList.innerHTML = '';
    if (items.length === 0) {
      liveMemoryList.append(node('p', 'concierge-live-empty', S.liveMemoryEmpty));
      return;
    }
    for (const entry of [...items].reverse()) {
      const row = node('div', 'concierge-live-memory-row');
      const head = node(
        'div',
        'concierge-live-memory-head',
        `${entry.sender}（${liveKindText(entry.kind)}）${entry.reply ? ` · 你回过：${entry.reply}` : ''}`,
      );
      const textInput = ui.input({});
      textInput.value = entry.text || '';
      textInput.classList.add('concierge-embed-input');
      const noteInput = ui.input({ placeholder: S.liveMemoryNotePlaceholder || '' });
      noteInput.value = entry.note || '';
      noteInput.classList.add('concierge-embed-input');
      const saveButton = ui.button(S.liveMemorySave, {
        size: 'sm',
        onClick: () => void updateLiveMemory(entry.id, textInput.value, noteInput.value),
      });
      const deleteButton = ui.button(S.liveMemoryDelete, {
        size: 'sm',
        onClick: () => void removeLiveMemory(entry.id),
      });
      const fields = node('div', 'concierge-live-memory-fields');
      fields.append(textInput, noteInput, saveButton, deleteButton);
      row.append(head, fields);
      liveMemoryList.append(row);
    }
  }

  async function updateLiveMemory(id, text, note) {
    try {
      const result = await ctx.invoke('liveMemoryUpdate', [{ id, text, note }]);
      state = { ...state, live: { ...(state.live || {}), memory: result.memory } };
      renderLiveMemory();
      setStatus(S.liveMemorySaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function removeLiveMemory(id) {
    try {
      const result = await ctx.invoke('liveMemoryRemove', [{ id }]);
      state = { ...state, live: { ...(state.live || {}), memory: result.memory } };
      renderLiveMemory();
      setStatus(S.liveMemorySaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function clearLiveMemory() {
    if (!window.confirm(S.liveMemoryClearConfirm)) return;
    try {
      const result = await ctx.invoke('liveMemoryClear', [{ confirm: true }]);
      state = { ...state, live: { ...(state.live || {}), memory: result.memory } };
      renderLiveMemory();
      setStatus(S.liveMemorySaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function refreshLiveWindows() {
    try {
      const result = await ctx.invoke('liveWindows', []);
      liveWindows = Array.isArray(result?.windows) ? result.windows : [];
      liveSelect.innerHTML = '';
      const placeholder = node('option', '', liveWindows.length ? S.liveWindowLabel : S.liveRefresh);
      placeholder.value = '';
      liveSelect.append(placeholder);
      for (const item of liveWindows) {
        const option = node('option', '', `${item.title} · ${item.processName} · ${item.width}×${item.height}`);
        option.value = String(item.hwnd);
        liveSelect.append(option);
      }
      if (state.live?.window) liveSelect.value = String(state.live.window.hwnd);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function bindLiveWindow() {
    const win = liveWindows.find((item) => String(item.hwnd) === liveSelect.value);
    if (!win) {
      setStatus(S.liveWindowLabel, true);
      return;
    }
    try {
      const target = {
        hwnd: String(win.hwnd),
        pid: win.pid,
        processName: win.processName,
        title: win.title,
        startTime: win.startTime,
      };
      state = await ctx.invoke('liveBind', [{ target }]);
      liveSelection = state.live?.window?.crop || null;
      livePreviewWrap.hidden = true;
      liveTip.hidden = true;
      liveResult.hidden = true;
      renderLiveState();
      setStatus(S.liveBoundOk);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function previewLiveWindow() {
    try {
      setStatus(S.liveLoading);
      const result = await ctx.invoke('livePreview', []);
      livePreviewImg.src = result.dataUrl;
      livePreviewWrap.hidden = false;
      liveTip.hidden = false;
      liveSelection = state.live?.window?.crop || null;
      drawLiveCropBox();
      if (result.page === 'ended') {
        setLiveStatus(result.warning || S.liveEndedWarn, true);
      } else {
        setStatus('');
      }
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveLiveCrop() {
    if (!liveSelection) {
      setStatus(S.liveCropTip, true);
      return;
    }
    try {
      state = await ctx.invoke('liveSaveCrop', [{ crop: liveSelection }]);
      renderLiveState();
      setStatus(S.liveCropSaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function inspectLiveWindow() {
    try {
      setStatus(S.liveLoading);
      const result = await ctx.invoke('liveInspect', []);
      const parts = [];
      parts.push(S.liveInspectTitle);
      const comments = Array.isArray(result?.comments) ? result.comments : [];
      parts.push(...(comments.length ? comments : ['-']));
      parts.push('', S.liveRawTitle);
      const rawLines = Array.isArray(result?.rawLines) ? result.rawLines : [];
      parts.push(...rawLines);
      liveResult.textContent = parts.join('\n');
      liveResult.hidden = false;
      setStatus('');
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function unbindLiveWindow() {
    try {
      state = await ctx.invoke('liveClear', []);
      livePreviewWrap.hidden = true;
      liveTip.hidden = true;
      liveResult.hidden = true;
      liveSelection = null;
      renderLiveState();
      setStatus(S.liveUnbound);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      renderSwitch();
      syncAsrForm();
      syncPaceForm();
      syncReplyLanguage();
      renderLiveState();
      void refreshLiveWindows();
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  void load();
}

function mountVoice(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: { voiceEnabled: true, voiceName: 'zh-CN-XiaoxiaoNeural', voiceVolume: 100, voiceSpeed: 1.5 } };
  const shell = node('div', 'concierge-shell concierge-system concierge-voice-panel');

  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('speaker'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE · VOICE'),
    node('h2', 'concierge-heading', S.voiceTitle),
    node('p', 'concierge-sub', S.voiceSub),
  );
  brand.append(mark, brandText);
  heroTop.append(brand);
  hero.append(heroTop);

  const status = ui.msgline('');
  const card = node('section', 'concierge-card concierge-switch-card concierge-voice-card');
  const head = node('div', 'concierge-card-head');
  const badge = node('div', 'concierge-card-icon concierge-tone-memory');
  badge.append(makeIcon('speaker'));
  const heading = node('div', 'concierge-card-heading');
  heading.append(
    node('h3', 'concierge-card-title', S.voiceSwitchesTitle),
    node('p', 'concierge-card-desc', S.voiceSwitchesDesc),
  );
  head.append(badge, heading);

  const list = node('div', 'concierge-switch-list');
  const row = node('div', 'concierge-switch-row');
  const box = ui.checkbox(S.voiceEnabledLabel, {
    checked: true,
    onChange: (checked) => void saveSwitch(checked),
  });
  box.el.classList.add('concierge-check');
  row.append(box.el, node('p', 'concierge-switch-desc', S.voiceEnabledDesc));
  list.append(row);

  const pickerRow = node('div', 'concierge-switch-row concierge-voice-picker-row');
  const pickerLabel = node('label', 'concierge-voice-picker-label', S.voicePickerLabel);
  const picker = node('select', 'concierge-voice-select');
  picker.setAttribute('aria-label', S.voicePickerLabel);
  for (const item of S.voiceChoices) {
    const option = node('option', '', item.label);
    option.value = item.value;
    picker.append(option);
  }
  const previewButton = ui.button(S.voicePreview, { size: 'sm', onClick: () => void previewVoice() });
  previewButton.classList.add('concierge-ghost');
  pickerRow.append(pickerLabel, picker, previewButton);
  list.append(pickerRow);

  const volumeRow = node('div', 'concierge-switch-row concierge-voice-picker-row concierge-voice-volume-row');
  const volumeLabel = node('label', 'concierge-voice-picker-label', S.voiceVolumeLabel);
  const volumeRange = node('input', 'concierge-voice-range');
  volumeRange.type = 'range';
  volumeRange.min = '0';
  volumeRange.max = '100';
  volumeRange.step = '5';
  volumeRange.value = '100';
  volumeRange.setAttribute('aria-label', S.voiceVolumeLabel);
  const volumeValue = node('span', 'concierge-voice-range-value', '100%');
  let volumeSaveTimer = null;
  volumeRange.addEventListener('input', () => {
    volumeValue.textContent = `${volumeRange.value}%`;
    if (volumeSaveTimer) clearTimeout(volumeSaveTimer);
    volumeSaveTimer = setTimeout(() => {
      volumeSaveTimer = null;
      void saveVolume(Number(volumeRange.value));
    }, 250);
  });
  volumeRange.addEventListener('change', () => {
    if (volumeSaveTimer) {
      clearTimeout(volumeSaveTimer);
      volumeSaveTimer = null;
    }
    void saveVolume(Number(volumeRange.value));
  });
  volumeRow.append(volumeLabel, volumeRange, volumeValue);
  list.append(volumeRow);

  const speedRow = node('div', 'concierge-switch-row concierge-voice-picker-row concierge-voice-speed-row');
  const speedLabel = node('label', 'concierge-voice-picker-label', S.voiceSpeedLabel);
  const speedSelect = node('select', 'concierge-voice-select concierge-voice-speed-select');
  speedSelect.setAttribute('aria-label', S.voiceSpeedLabel);
  for (const item of S.voiceSpeedChoices) {
    const option = node('option', '', item.label);
    option.value = item.value;
    speedSelect.append(option);
  }
  speedRow.append(speedLabel, speedSelect);
  list.append(speedRow);

  card.append(head, list);
  shell.append(hero, status, card);
  root.append(shell);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  async function saveSwitch(checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ voiceEnabled: checked }]);
      box.setChecked(Boolean(state.settings?.voiceEnabled));
      setStatus('');
    } catch (error) {
      box.setChecked(!checked);
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveVoice(value) {
    try {
      state = await ctx.invoke('saveSettings', [{ voiceName: value }]);
      picker.value = state.settings?.voiceName || value;
      setStatus('');
    } catch (error) {
      picker.value = state.settings?.voiceName || picker.value;
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveVolume(value) {
    if (!Number.isFinite(value)) return;
    try {
      state = await ctx.invoke('saveSettings', [{ voiceVolume: Math.round(value) }]);
      const saved = Number(state.settings?.voiceVolume ?? value);
      volumeRange.value = String(saved);
      volumeValue.textContent = `${saved}%`;
      setStatus('');
    } catch (error) {
      const saved = Number(state.settings?.voiceVolume ?? 100);
      volumeRange.value = String(saved);
      volumeValue.textContent = `${saved}%`;
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveSpeed(value) {
    if (!Number.isFinite(value)) return;
    try {
      state = await ctx.invoke('saveSettings', [{ voiceSpeed: value }]);
      const saved = Number(state.settings?.voiceSpeed ?? value);
      speedSelect.value = String(saved);
      setStatus('');
    } catch (error) {
      speedSelect.value = String(state.settings?.voiceSpeed ?? 1.5);
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function previewVoice() {
    previewButton.disabled = true;
    setStatus(S.voicePreviewing);
    try {
      await ctx.invoke('previewVoice', [{ voiceName: picker.value }]);
      setStatus('');
    } catch (error) {
      setStatus(S.voicePreviewError + errorText(error), true);
    } finally {
      previewButton.disabled = false;
    }
  }

  picker.addEventListener('change', () => void saveVoice(picker.value));
  speedSelect.addEventListener('change', () => void saveSpeed(Number(speedSelect.value)));

  async function load() {
    try {
      state = await ctx.invoke('load');
      box.setChecked(Boolean(state.settings?.voiceEnabled));
      picker.value = state.settings?.voiceName || 'zh-CN-XiaoxiaoNeural';
      const savedVolume = Number(state.settings?.voiceVolume ?? 100);
      volumeRange.value = String(savedVolume);
      volumeValue.textContent = `${savedVolume}%`;
      const savedSpeed = Number(state.settings?.voiceSpeed ?? 1.5);
      speedSelect.value = String(savedSpeed);
      if (!speedSelect.value) speedSelect.value = '1.5';
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  void load();
}

function mountGame(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: { gameCompanion: false } };
  const shell = node('div', 'concierge-shell concierge-system concierge-game-panel');
  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('gamepad'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE · GAMES'),
    node('h2', 'concierge-heading', S.gameTitle),
    node('p', 'concierge-sub', S.gameSub),
  );
  brand.append(mark, brandText);
  heroTop.append(brand);
  hero.append(heroTop);

  const status = ui.msgline('');
  const card = node('section', 'concierge-card concierge-switch-card concierge-game-card');
  const head = node('div', 'concierge-card-head');
  const badge = node('div', 'concierge-card-icon concierge-tone-memory');
  badge.append(makeIcon('gamepad'));
  const heading = node('div', 'concierge-card-heading');
  heading.append(
    node('h3', 'concierge-card-title', S.gameSwitchesTitle),
    node('p', 'concierge-card-desc', S.gameSwitchesDesc),
  );
  head.append(badge, heading);

  const list = node('div', 'concierge-switch-list');
  const row = node('div', 'concierge-switch-row');
  const box = ui.checkbox(S.gameEnabledLabel, {
    checked: true,
    onChange: (checked) => void saveSwitch(checked),
  });
  box.el.classList.add('concierge-check');
  row.append(box.el, node('p', 'concierge-switch-desc', S.gameEnabledDesc));
  list.append(row);
  card.append(head, list);
  shell.append(hero, status, card);
  root.append(shell);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  async function saveSwitch(checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ gameCompanion: checked }]);
      box.setChecked(Boolean(state.settings?.gameCompanion));
      setStatus('');
    } catch (error) {
      box.setChecked(!checked);
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      box.setChecked(Boolean(state.settings?.gameCompanion));
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  void load();
}

export default {
  panels: {
    notebook: { mount: mountNotebook },
    system: { mount: mountSystem },
    media: { mount: mountMedia },
    voice: { mount: mountVoice },
    game: { mount: mountGame },
  },
};
