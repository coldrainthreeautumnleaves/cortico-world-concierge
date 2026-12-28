import { ZH, EN } from '../i18n.js';
import { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime } from '../dom.js';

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

  pruneEmptyCopy(root);
  void load();
}

export { mountSystem };
