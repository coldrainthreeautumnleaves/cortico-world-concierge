import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

function mountProactive(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: {}, life: null };
  const shell = node('div', 'concierge-shell concierge-system concierge-proactive-panel');
  const hero = node('header', 'concierge-hero');
  const heroTop = node('div', 'concierge-hero-top');
  const brand = node('div', 'concierge-brand');
  const mark = node('div', 'concierge-mark');
  mark.append(makeIcon('spark'));
  const brandText = node('div', 'concierge-brand-text');
  brandText.append(
    node('div', 'concierge-eyebrow', 'CONCIERGE · PROACTIVE'),
    node('h2', 'concierge-heading', S.proactiveTitle),
    node('p', 'concierge-sub', S.proactiveSub),
  );
  brand.append(mark, brandText);
  heroTop.append(brand);
  hero.append(heroTop);
  const status = ui.msgline('');
  shell.append(hero, status);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  // 开关
  const switchesCard = node('section', 'concierge-card concierge-switch-card concierge-proactive-switches');
  const swHead = node('div', 'concierge-card-head');
  const swBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  swBadge.append(makeIcon('spark'));
  const swHeading = node('div', 'concierge-card-heading');
  swHeading.append(
    node('h3', 'concierge-card-title', S.proactiveSwitchesTitle),
    node('p', 'concierge-card-desc', S.proactiveSwitchesDesc),
  );
  swHead.append(swBadge, swHeading);
  const swList = node('div', 'concierge-switch-list');
  const rows = [
    { key: 'proactiveEnabled', label: S.proactiveEnabledLabel, desc: S.proactiveEnabledDesc },
    { key: 'proactiveScreen', label: S.proactiveScreenLabel, desc: S.proactiveScreenDesc },
    { key: 'rhythmEnabled', label: S.rhythmEnabledLabel, desc: S.rhythmEnabledDesc },
    { key: 'emotionEnabled', label: S.emotionEnabledLabel, desc: S.emotionEnabledDesc },
  ];
  const boxes = {};
  for (const item of rows) {
    const row = node('div', 'concierge-switch-row');
    const box = ui.checkbox(item.label, {
      checked: false,
      onChange: (checked) => void saveSwitch(item.key, checked),
    });
    box.el.classList.add('concierge-check');
    boxes[item.key] = box;
    row.append(box.el, node('p', 'concierge-switch-desc', item.desc));
    swList.append(row);
  }
  switchesCard.append(swHead, swList);
  shell.append(switchesCard);

  // 频率与时段
  const settingsCard = node('section', 'concierge-card concierge-proactive-settings');
  const setHead = node('div', 'concierge-card-head');
  const setBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  setBadge.append(makeIcon('spark'));
  const setHeading = node('div', 'concierge-card-heading');
  setHeading.append(
    node('h3', 'concierge-card-title', S.proactiveSettingsTitle),
    node('p', 'concierge-card-desc', S.proactiveSettingsDesc),
  );
  setHead.append(setBadge, setHeading);
  const setList = node('div', 'concierge-switch-list');

  function numberRow(label, unit, min, max) {
    const row = node('div', 'concierge-voice-picker-row concierge-pace-row');
    row.append(node('label', 'concierge-voice-picker-label', label));
    const input = node('input', 'concierge-live-weight-input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.setAttribute('aria-label', label);
    row.append(input, node('span', 'concierge-pace-unit', unit));
    setList.append(row);
    return input;
  }
  const intervalInput = numberRow(S.proactiveIntervalLabel, '分钟', 1, 240);
  const probabilityInput = numberRow(S.proactiveProbabilityLabel, '%', 0, 100);

  function timeRow(label) {
    const row = node('div', 'concierge-voice-picker-row concierge-pace-row');
    row.append(node('label', 'concierge-voice-picker-label', label));
    const from = node('input', 'concierge-live-weight-input');
    from.type = 'time';
    from.setAttribute('aria-label', label);
    const to = node('input', 'concierge-live-weight-input');
    to.type = 'time';
    to.setAttribute('aria-label', label);
    row.append(from, node('span', 'concierge-pace-unit', '–'), to);
    setList.append(row);
    return { from, to };
  }
  const quietRange = timeRow(S.proactiveQuietLabel);
  const sleepRange = timeRow(S.proactiveSleepLabel);

  const promptLabel = node('p', 'concierge-switch-desc', S.proactivePromptLabel);
  const promptInput = node('textarea', 'concierge-proactive-prompt');
  promptInput.rows = 3;
  promptInput.placeholder = S.proactivePromptPlaceholder;
  promptInput.setAttribute('aria-label', S.proactivePromptLabel);
  const saveButton = ui.button(S.proactiveSave, { size: 'sm', onClick: () => void saveAll() });
  const saveRow = node('div', 'concierge-voice-picker-row concierge-pace-row');
  saveRow.append(saveButton);
  setList.append(promptLabel, promptInput, saveRow);
  settingsCard.append(setHead, setList);
  shell.append(settingsCard);

  // 现在的状态
  const lifeCard = node('section', 'concierge-card concierge-life-card');
  const lifeHead = node('div', 'concierge-card-head');
  const lifeBadge = node('div', 'concierge-card-icon concierge-tone-memory');
  lifeBadge.append(makeIcon('spark'));
  const lifeHeading = node('div', 'concierge-card-heading');
  lifeHeading.append(
    node('h3', 'concierge-card-title', S.proactiveStatusTitle),
    node('p', 'concierge-card-desc', S.proactiveStatusDesc),
  );
  lifeHead.append(lifeBadge, lifeHeading);

  const lifeStats = node('div', 'concierge-life-stats');
  function statTile(label) {
    const tile = node('div', 'concierge-life-stat');
    const labelEl = node('span', 'concierge-life-stat-label', label);
    const valueEl = node('span', 'concierge-life-stat-value', '—');
    tile.append(labelEl, valueEl);
    lifeStats.append(tile);
    return valueEl;
  }
  const moodValue = statTile(S.proactiveMoodLabel);
  const energyValue = statTile(S.proactiveEnergyLabel);
  const bondValue = statTile(S.proactiveBondLabel);
  const nextValue = statTile(S.proactiveNextLabel);

  const lifeRows = node('div', 'concierge-life-rows');
  function lifeRow(label) {
    const row = node('div', 'concierge-life-row');
    const labelEl = node('span', 'concierge-life-row-label', label);
    const valueEl = node('span', 'concierge-life-row-value', '—');
    row.append(labelEl, valueEl);
    lifeRows.append(row);
    return valueEl;
  }
  const togetherValue = lifeRow(S.proactiveTogetherLabel);
  const screenValue = lifeRow(S.proactiveScreenMemoryLabel);
  const dreamValue = lifeRow(S.proactiveDreamLabel);

  lifeCard.append(lifeHead, lifeStats, lifeRows);
  shell.append(lifeCard);
  root.append(shell);

  function clockOf(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  function listText(items) {
    if (!Array.isArray(items) || items.length === 0) return S.proactiveNoneText;
    return items.slice().reverse().map((item) => `${clockOf(item.at)} ${item.text}`).join('；');
  }

  function sync() {
    const settings = state.settings ?? {};
    for (const item of rows) boxes[item.key].setChecked(Boolean(settings[item.key]));
    intervalInput.value = String(settings.proactiveIntervalMinutes ?? 15);
    probabilityInput.value = String(settings.proactiveProbability ?? 60);
    quietRange.from.value = settings.proactiveQuietStart ?? '23:00';
    quietRange.to.value = settings.proactiveQuietEnd ?? '08:00';
    sleepRange.from.value = settings.rhythmSleepStart ?? '23:00';
    sleepRange.to.value = settings.rhythmSleepEnd ?? '07:00';
    promptInput.value = settings.proactivePrompt ?? '';
    const life = state.life;
    const statEls = [moodValue, energyValue, bondValue, nextValue];
    const rowEls = [togetherValue, screenValue, dreamValue];
    if (!life) {
      for (const el of [...statEls, ...rowEls]) el.textContent = '—';
      return;
    }
    const dominant =
      Array.isArray(life.dominant) && life.dominant.length > 0
        ? life.dominant.map((item) => `${item.label} ${Math.round(item.value)}`).join(' · ')
        : S.proactiveCalmText;
    moodValue.textContent = dominant;
    energyValue.textContent = `${Math.round(life.emotion?.energy ?? 0)}/100`;
    bondValue.textContent = `${life.bondLevel} · ${life.bond}`;
    nextValue.textContent = life.sleeping
      ? S.proactiveSleepingText
      : life.nextProactiveAt
        ? `${clockOf(life.nextProactiveAt)}${life.backoffRound > 0 ? ` · ${S.proactiveBackoffText} ${life.backoffRound}` : ''}`
        : S.proactiveWaitingText;
    togetherValue.textContent = listText(life.sharedMoments);
    screenValue.textContent = listText(life.screenMemory);
    dreamValue.textContent = life.dream && life.dream.text ? life.dream.text : S.proactiveNoneText;
  }

  async function saveSwitch(key, checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ [key]: checked }]);
      sync();
      setStatus('');
    } catch (error) {
      sync();
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function saveAll() {
    const interval = Number(intervalInput.value);
    const probability = Number(probabilityInput.value);
    if (!Number.isFinite(interval) || interval < 1 || interval > 240 || !Number.isFinite(probability) || probability < 0 || probability > 100) {
      setStatus(S.opError + S.proactiveRangeError, true);
      return;
    }
    try {
      state = await ctx.invoke('saveSettings', [{
        proactiveIntervalMinutes: Math.round(interval),
        proactiveProbability: Math.round(probability),
        proactiveQuietStart: quietRange.from.value,
        proactiveQuietEnd: quietRange.to.value,
        rhythmSleepStart: sleepRange.from.value,
        rhythmSleepEnd: sleepRange.to.value,
        proactivePrompt: promptInput.value,
      }]);
      sync();
      setStatus(S.proactiveSaved);
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function load() {
    try {
      state = await ctx.invoke('load');
      sync();
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  // 不调用 pruneEmptyCopy：状态行要等 load 回来才有字，提前删掉就空了。
  void load();
  // 状态每 15 秒刷新一次（心情、下次时间、最近一起做的事）。
  const timer = setInterval(() => void load(), 15_000);
  if (ctx.signal) ctx.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}

export { mountProactive };
