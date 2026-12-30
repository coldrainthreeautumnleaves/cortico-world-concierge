import { ZH, EN } from '../i18n.js';
import { makeIcon, errorText, node, pruneEmptyCopy } from '../dom.js';

function mountSystem(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { settings: { companionScreen: true } };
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
  const row = node('div', 'concierge-switch-row');
  const box = ui.checkbox(S.companionScreenLabel, {
    checked: false,
    onChange: (checked) => void saveSwitch(checked),
  });
  box.el.classList.add('concierge-check');
  row.append(box.el, node('p', 'concierge-switch-desc', S.companionScreenDesc));
  list.append(row);
  card.append(head, list);
  shell.append(hero, status, card);
  root.append(shell);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  function renderSwitch() {
    box.setChecked(Boolean(state.settings?.companionScreen));
  }

  async function saveSwitch(checked) {
    try {
      state = await ctx.invoke('saveSettings', [{ companionScreen: checked }]);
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

  pruneEmptyCopy(root);
  void load();
}

export { mountSystem };
