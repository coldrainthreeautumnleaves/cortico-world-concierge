import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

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

  pruneEmptyCopy(root);
  void load();
}

export { mountCompanion };
