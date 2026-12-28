import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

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

  pruneEmptyCopy(root);
  void load();
}

export { mountGame };
