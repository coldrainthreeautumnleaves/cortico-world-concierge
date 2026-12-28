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
/** 去掉文案为空的分隔段落，让页面保持精简。 */
function pruneEmptyCopy(root) {
  for (const el of root.querySelectorAll('.concierge-card-desc, .concierge-sub, .concierge-switch-desc')) {
    if (!el.textContent.trim()) el.remove();
  }
}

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

export { ICONS, makeIcon, errorText, node, pruneEmptyCopy, appendHighlighted, shortTime };
