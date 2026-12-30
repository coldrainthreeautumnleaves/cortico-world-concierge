import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

function mountNotebook(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = {
    memories: [],
    knowledgeFile: { path: '', content: '', chars: 0, updatedAt: '' },
    autoMemory: { pendingTurns: 0, idleMinutes: 30, digesting: false, lastResult: '', lastError: '' },
    index: { chunks: 0, terms: 0, builtAt: '' },
    settings: { autoRecall: true, autoMemory: false },
  };
  let query = '';
  let searchResult = null;
  let searchSeq = 0;
  let editingMemoryId = null;
  /** 上次渲染记忆列表时的内容签名：状态推送里记忆没变就不重建整列 DOM。 */
  let lastMemoryListKey = '';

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

  grid.append(memoryCard);
  const memoryList = memoryCard.querySelector('.concierge-list');

  shell.append(hero, searchSummary, status, grid);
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

  /** 记忆是 Markdown 风格文本：把标题和关键词排好，其余按原样保留，避免整块原始符号直接堆在卡片里。 */
  function appendMemoryBody(container, text) {
    const lines = String(text ?? '').split(/\r?\n/);
    for (const line of lines) {
      const heading = /^#{1,3}\s+(.+)$/.exec(line);
      if (heading) {
        container.append(node('div', 'concierge-memory-heading', heading[1]));
        continue;
      }
      const keywords = /^关键词[：:]\s*(.+)$/.exec(line);
      if (keywords) {
        const row = node('div', 'concierge-memory-keywords');
        row.append(node('span', 'concierge-memory-keywords-label', S.memoryKeywordsLabel));
        const chips = node('span', 'concierge-memory-keyword-chips');
        for (const word of keywords[1].split(/[、,，]\s*/).map((item) => item.trim()).filter(Boolean)) {
          chips.append(node('span', 'concierge-memory-keyword', word));
        }
        row.append(chips);
        container.append(row);
        continue;
      }
      if (line.trim() === '') continue;
      container.append(node('div', 'concierge-memory-line', line));
    }
  }

  function memoryRow(memory) {
    const row = node('div', 'concierge-item concierge-memory-item');
    if (editingMemoryId !== memory.id) {
      const text = node('div', 'concierge-text');
      appendMemoryBody(text, memory.text);
      row.append(text);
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

  function render() {
    memoryStatNum.textContent = String(state.memories.length);
    memoryCount.textContent = S.countMemories(state.memories.length);
    indexInfo.textContent = S.indexInfo(
      state.index?.items ?? 0,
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

    searchSummary.hidden = query.length === 0;

    clearSearchButton.hidden = query.length === 0;
    if (query.length > 0) {
      searchSummary.textContent = searchResult
        ? S.searchSummary(query, searchResult.memories.length)
        : S.searching;
    }

    const searching = query.length > 0;
    memoryAddRow.hidden = searching;

    const memoryKey = searching
      ? ''
      : `${editingMemoryId ?? ''}|${state.memories
          .map((memory) => `${memory.id}:${memory.updatedAt ?? ''}:${memory.text.length}`)
          .join('|')}`;
    if (searching || memoryKey !== lastMemoryListKey) {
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
      lastMemoryListKey = memoryKey;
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
      searchResult = { memories: [] };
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
  pruneEmptyCopy(root);
  void load();
}

export { mountNotebook };
