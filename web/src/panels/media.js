import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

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
    { key: 'smartThinking', label: S.smartThinkingLabel, desc: S.smartThinkingDesc },
    { key: 'awayGreeting', label: S.awayGreetingLabel, desc: S.awayGreetingDesc },
    { key: 'touchReply', label: S.touchReplyLabel, desc: S.touchReplyDesc },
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

  const gapRow = node('div', 'concierge-voice-picker-row concierge-pace-row');
  const gapLabel = node('label', 'concierge-voice-picker-label', S.gapLabel);
  const gapInput = node('input', 'concierge-live-weight-input');
  gapInput.type = 'number';
  gapInput.min = '0';
  gapInput.max = '600';
  gapInput.step = '1';
  gapInput.setAttribute('aria-label', S.gapLabel);
  gapInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveGap();
    }
  });
  const gapUnit = node('span', 'concierge-pace-unit', S.gapUnit);
  const gapButton = ui.button(S.gapSave, { size: 'sm', onClick: () => void saveGap() });
  gapRow.append(gapLabel, gapInput, gapUnit, gapButton);
  const gapHint = node('p', 'concierge-switch-desc concierge-pace-hint', S.gapHint);
  list.append(gapRow, gapHint);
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
  const advanced = node('details', 'concierge-advanced');
  advanced.append(node('summary', 'concierge-advanced-summary', S.mediaAdvancedTitle), asrCard, liveCard);
  shell.append(hero, status, card, advanced);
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
    if (gapInput && document.activeElement !== gapInput) {
      gapInput.value = String(state.settings?.companionGapSeconds ?? 0);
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

  async function saveGap() {
    const value = Number(gapInput.value);
    if (!Number.isFinite(value) || value < 0 || value > 600) {
      setStatus(S.opError + S.gapLabel + ' (0–600)', true);
      return;
    }
    try {
      state = await ctx.invoke('saveSettings', [{ companionGapSeconds: Math.round(value) }]);
      syncPaceForm();
      setStatus(S.gapSaved);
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

  pruneEmptyCopy(root);
  void load();
}

export { mountMedia };
