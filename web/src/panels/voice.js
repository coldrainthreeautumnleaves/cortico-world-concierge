import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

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

  pruneEmptyCopy(root);
  void load();
}

export { mountVoice };
