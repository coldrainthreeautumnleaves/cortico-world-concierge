/**
 * Concierge · 记忆与知识库 · 浏览器面板。
 * 宿主只发这一个文件：不 import 别的文件，不直连 /api/，只通过 ctx.invoke 调本面板数据面。
 */

const ZH = {
  heroTitle: '记忆与知识库',
  heroSub: '把想让我记住的事和资料放在这里。整个 Coo 共用一份，只存在这台电脑上。',
  statMemories: '条记忆',
  statDocs: '篇资料',
  searchPlaceholder: '在记忆和知识库里搜一搜…',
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
  knowledgeTitle: '知识库',
  knowledgeDesc: '存整份资料，需要的时候我按关键词查。',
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
  searchSummary: (q, memories, docs) => `搜索「${q}」：记忆 ${memories} 条 · 资料 ${docs} 篇`,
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
  companionSub: '让 Coo 看见你的屏幕、文件和视频，一起看、一起聊。',
  companionControlLabel: '允许 Coo 操控电脑',
  companionControlHint: '打开后 Coo 可以移动、点击鼠标和输入文字；关闭时只能看，不能动。',
  companionScreenTitle: '屏幕',
  companionScreenDesc: '实时看当前屏幕，Coo 也能通过自己的工具看。',
  companionStartWatch: '开始看屏',
  companionStopWatch: '暂停看屏',
  companionScreenHint: '点「开始看屏」加载当前画面',
  companionScreenError: '屏幕画面加载失败：',
  companionFileTitle: '本地文件',
  companionFileDesc: '选一张图片或一个本地视频在这里看。',
  companionChooseFile: '选择图片 / 视频',
  companionFileHint: '图片或视频只在这台电脑上打开，不会上传。',
  companionFileUnsupported: '目前只能预览图片或视频文件。',
  companionToolsTitle: 'Coo 能用的能力',
};

const EN = {
  heroTitle: 'Memory & Knowledge',
  heroSub: 'Keep the things worth remembering and the documents worth keeping. One shared copy for all of Coo, on this computer only.',
  statMemories: 'memories',
  statDocs: 'documents',
  searchPlaceholder: 'Search memories and documents…',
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
  knowledgeTitle: 'Knowledge base',
  knowledgeDesc: 'Keep whole documents. Coo searches them by keyword when needed.',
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
  searchSummary: (q, memories, docs) => `Search "${q}": ${memories} memories · ${docs} documents`,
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
  companionSub: 'Let Coo see your screen, files and videos — watch and chat together.',
  companionControlLabel: 'Allow Coo to control the computer',
  companionControlHint: 'When on, Coo can move and click the mouse and type. When off, it can look but not act.',
  companionScreenTitle: 'Screen',
  companionScreenDesc: 'Live view of the current screen; Coo can also look through its own tool.',
  companionStartWatch: 'Start watching',
  companionStopWatch: 'Pause watching',
  companionScreenHint: 'Click “Start watching” to load the screen',
  companionScreenError: 'Could not load the screen: ',
  companionFileTitle: 'Local files',
  companionFileDesc: 'Pick an image or a local video to view here.',
  companionChooseFile: 'Choose image / video',
  companionFileHint: 'Images and videos open on this computer only and are not uploaded.',
  companionFileUnsupported: 'Only image and video files can be previewed here.',
  companionToolsTitle: 'Tools Coo can use',
};

const ICONS = {
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6.4C10.4 5.2 8.4 4.6 6 4.6c-.8 0-1.4.1-2 .2v13c.6-.1 1.2-.2 2-.2 2.4 0 4.4.6 6 1.8 1.6-1.2 3.6-1.8 6-1.8.8 0 1.4.1 2 .2v-13c-.6-.1-1.2-.2-2-.2-2.4 0-4.4.6-6 1.8Z"/><path d="M12 6.4v13"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m20 20-3.7-3.7"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M12 3.6 13.7 8.5 18.6 10.2 13.7 11.9 12 16.8 10.3 11.9 5.4 10.2 10.3 8.5 12 3.6Z"/><path d="m18.6 15.2.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/></svg>',
  doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5v4h4"/><path d="M9 12h6M9 16h6"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m14 6-6 6 6 6"/></svg>',
  screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="11" rx="2"/><path d="M9 20h6M12 15.5V20"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z"/></svg>',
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
    index: { chunks: 0, terms: 0, builtAt: '' },
    settings: { autoRecall: true, autoMemory: false },
  };
  let query = '';
  let searchResult = null;
  let searchSeq = 0;
  let editingMemoryId = null;
  let openDoc = null;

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
  stats.append(memoryStat, docStat);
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
  const indexSettingsButton = ui.button(S.indexSettingsButton, { size: 'sm', onClick: () => openIndexDialog() });
  indexSettingsButton.classList.add('concierge-ghost');
  const toolsLeft = node('div', 'concierge-tools-group');
  toolsLeft.append(indexInfo, autoIndexState, indexSettingsButton);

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

  // ── 卡片：记忆 + 知识库 ───────────────────────────────────────────────────
  const grid = node('div', 'concierge-grid');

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

  const docAddRow = node('div', 'concierge-card-actions');
  const docAddButton = node('button', 'concierge-add-trigger', `＋ ${S.addDocButton}`);
  docAddButton.type = 'button';
  docAddButton.addEventListener('click', () => openDocDialog());
  docAddRow.append(docAddButton);
  knowledgeCard.append(knowledgeHead, docAddRow, node('div', 'concierge-list'));

  grid.append(memoryCard, knowledgeCard);
  const memoryList = memoryCard.querySelector('.concierge-list');
  const docList = knowledgeCard.querySelector('.concierge-list');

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
    const actions = node('div', 'concierge-item-actions');
    actions.append(ghostButton(S.open, () => void openDocById(hit.id)));
    const terms = searchResult?.terms ?? [];
    row.append(docMain(hit.title, '', terms), actions);
    const snippet = node('div', 'concierge-snippet');
    appendHighlighted(snippet, hit.snippet, terms);
    row.append(snippet);
    return row;
  }

  function render() {
    memoryStatNum.textContent = String(state.memories.length);
    docStatNum.textContent = String(state.docs.length);
    memoryCount.textContent = S.countMemories(state.memories.length);
    docCount.textContent = S.countDocs(state.docs.length);
    indexInfo.textContent = S.indexInfo(
      state.index?.chunks ?? 0,
      state.index?.terms ?? 0,
      state.embedding?.count ?? 0,
    );
    indexDialogInfo.textContent = indexInfo.textContent;
    renderAutoIndex(autoIndexState);
    renderAutoIndex(indexDialogAuto);
    autoRecallBox.setChecked(Boolean(state.settings?.autoRecall));
    autoMemoryBox.setChecked(Boolean(state.settings?.autoMemory));
    embedInfo.textContent = state.embedding?.count
      ? S.embeddingState(state.embedding.count, state.embedding.dim ?? 0)
      : S.embeddingNone;

    const inDoc = Boolean(openDoc);
    editor.hidden = !inDoc;
    hero.hidden = inDoc;
    grid.hidden = inDoc;
    searchSummary.hidden = inDoc || query.length === 0;
    if (inDoc) return;

    clearSearchButton.hidden = query.length === 0;
    if (query.length > 0) {
      searchSummary.textContent = searchResult
        ? S.searchSummary(query, searchResult.memories.length, searchResult.docs.length)
        : S.searching;
    }

    const searching = query.length > 0;
    memoryAddRow.hidden = searching;
    docAddRow.hidden = searching;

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
    } else if (state.docs.length === 0) {
      docList.append(emptyState(S.emptyDocs, S.emptyDocsHint, 'doc'));
    } else {
      for (const doc of state.docs) docList.append(docRow(doc));
    }
  }

  function afterStateChange() {
    if (query.length > 0) void refreshSearch();
    else render();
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

  let state = { settings: { companionControl: false } };
  let watching = false;
  let screenBusy = false;
  let screenTimer = null;
  let screenUrl = '';
  let fileUrl = '';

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

  const controlBox = ui.checkbox(S.companionControlLabel, {
    checked: false,
    onChange: (checked) => void saveControl(checked),
  });
  controlBox.el.classList.add('concierge-check');
  const watchButton = ui.button(S.companionStartWatch, {
    size: 'sm',
    variant: 'primary',
    onClick: () => toggleWatching(),
  });
  const toolsLeft = node('div', 'concierge-tools-group');
  toolsLeft.append(controlBox.el, watchButton);
  const toolsBar = node('div', 'concierge-tools');
  toolsBar.append(toolsLeft);
  hero.append(heroTop, toolsBar);

  const status = ui.msgline('');
  const grid = node('div', 'concierge-grid concierge-companion-grid');

  const screenCard = node('section', 'concierge-card concierge-watch-screen');
  const screenHead = node('div', 'concierge-card-head');
  const screenBadge = node('div', 'concierge-card-icon concierge-tone-doc');
  screenBadge.append(makeIcon('screen'));
  const screenHeading = node('div', 'concierge-card-heading');
  screenHeading.append(
    node('h3', 'concierge-card-title', S.companionScreenTitle),
    node('p', 'concierge-card-desc', S.companionScreenDesc),
  );
  screenHead.append(screenBadge, screenHeading);
  const screenFrame = node('div', 'concierge-screen-frame');
  const screenImg = node('img', 'concierge-screen-img');
  screenImg.alt = S.companionScreenTitle;
  screenImg.hidden = true;
  const screenPlaceholder = node('div', 'concierge-screen-placeholder', S.companionScreenHint);
  screenFrame.append(screenImg, screenPlaceholder);
  screenCard.append(screenHead, screenFrame, node('p', 'concierge-companion-hint', S.companionControlHint));

  const fileCard = node('section', 'concierge-card concierge-watch-file');
  const fileHead = node('div', 'concierge-card-head');
  const fileBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  fileBadge.append(makeIcon('folder'));
  const fileHeading = node('div', 'concierge-card-heading');
  fileHeading.append(
    node('h3', 'concierge-card-title', S.companionFileTitle),
    node('p', 'concierge-card-desc', S.companionFileDesc),
  );
  fileHead.append(fileBadge, fileHeading);
  const fileActions = node('div', 'concierge-card-actions');
  const chooseButton = ui.button(S.companionChooseFile, {
    size: 'sm',
    onClick: () => void chooseLocalFile(),
  });
  chooseButton.classList.add('concierge-ghost');
  fileActions.append(chooseButton);
  const fileStage = node('div', 'concierge-file-stage');
  const fileImg = node('img', 'concierge-file-img');
  fileImg.alt = S.companionFileTitle;
  fileImg.hidden = true;
  const video = node('video', 'concierge-file-video');
  video.controls = true;
  video.preload = 'metadata';
  video.hidden = true;
  const filePlaceholder = node('div', 'concierge-file-placeholder', S.companionFileHint);
  fileStage.append(fileImg, video, filePlaceholder);
  const fileName = node('div', 'concierge-file-name', '');
  fileCard.append(fileHead, fileActions, fileStage, fileName);

  grid.append(screenCard, fileCard);
  shell.append(hero, status, grid);
  root.append(shell);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  function stopTimer() {
    if (screenTimer) {
      screenTimer.dispose();
      screenTimer = null;
    }
  }

  async function refreshScreen() {
    if (!watching || screenBusy) return;
    screenBusy = true;
    try {
      const blob = await ctx.invokeBinary('screenFrame');
      if (!watching) return;
      const url = URL.createObjectURL(blob);
      if (screenUrl) URL.revokeObjectURL(screenUrl);
      screenUrl = url;
      screenImg.src = url;
      screenImg.hidden = false;
      screenPlaceholder.hidden = true;
    } catch (error) {
      setStatus(S.companionScreenError + errorText(error), true);
      setWatching(false);
    } finally {
      screenBusy = false;
    }
  }

  function setWatching(next) {
    watching = next;
    watchButton.textContent = watching ? S.companionStopWatch : S.companionStartWatch;
    if (watching) {
      setStatus('');
      void refreshScreen();
      if (!screenTimer) screenTimer = ctx.interval(() => void refreshScreen(), 1200);
    } else {
      stopTimer();
    }
  }

  function toggleWatching() {
    setWatching(!watching);
  }

  async function saveControl(checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ companionControl: checked }]);
      controlBox.setChecked(Boolean(state.settings?.companionControl));
      setStatus('');
    } catch (error) {
      controlBox.setChecked(!checked);
      setStatus(S.opError + errorText(error), true);
    }
  }

  function clearFilePreview() {
    if (fileUrl) {
      URL.revokeObjectURL(fileUrl);
      fileUrl = '';
    }
    fileImg.hidden = true;
    fileImg.removeAttribute('src');
    video.pause();
    video.hidden = true;
    video.removeAttribute('src');
    video.load();
    fileName.textContent = '';
    filePlaceholder.hidden = false;
  }

  async function chooseLocalFile() {
    let path;
    try {
      path = await ctx.pickPath({ kind: 'file', title: S.companionChooseFile });
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
      return;
    }
    if (!path) return;
    try {
      const blob = await ctx.invokeBinary('companionFile', [{ path }]);
      const mime = blob.type || '';
      if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
        setStatus(S.companionFileUnsupported, true);
        return;
      }
      clearFilePreview();
      const url = URL.createObjectURL(blob);
      fileUrl = url;
      if (mime.startsWith('image/')) {
        fileImg.src = url;
        fileImg.hidden = false;
        filePlaceholder.hidden = true;
      } else {
        video.src = url;
        video.hidden = false;
        filePlaceholder.hidden = true;
        video.load();
      }
      fileName.textContent = path.split(/[\\/]/).pop() || path;
      setStatus('');
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      controlBox.setChecked(Boolean(state.settings?.companionControl));
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  ctx.signal.addEventListener(
    'abort',
    () => {
      stopTimer();
      if (screenUrl) URL.revokeObjectURL(screenUrl);
      if (fileUrl) URL.revokeObjectURL(fileUrl);
    },
    { once: true },
  );

  void load();
}

export default {
  panels: {
    notebook: { mount: mountNotebook },
    companion: { mount: mountCompanion },
  },
};
