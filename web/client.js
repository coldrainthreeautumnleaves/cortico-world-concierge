/**
 * Concierge · 记忆与知识库 · 浏览器面板。
 * 宿主只发这一个文件：不 imports 别的文件，不直连 /api/，只通过 ctx.invoke 调本面板数据面。
 */

const ZH = {
  summary: (memories, docs) => `记忆 ${memories} 条 · 知识库 ${docs} 篇 · 数据只存在本机`,
  searchTitle: '搜索',
  searchDesc: '在记忆和知识库里按关键词查一查。',
  searchPlaceholder: '输入关键词…',
  memoryTitle: '记忆',
  memoryDesc: '一句话一条，整个 Coo 共用一份。',
  memoryPlaceholder: '记一条，比如：我喜欢喝美式',
  remember: '记下',
  emptyMemory: '还没有记忆。',
  knowledgeTitle: '知识库',
  knowledgeDesc: '存整份资料，Coo 需要时会按关键词查。',
  titlePlaceholder: '标题（可不填）',
  contentPlaceholder: '把资料正文贴在这里…',
  addDoc: '存进知识库',
  emptyDocs: '知识库还是空的。',
  edit: '编辑',
  del: '删除',
  save: '保存',
  cancel: '取消',
  back: '返回',
  open: '打开',
  chars: (n) => `${n} 字`,
  noHit: '没有找到相关内容。',
  searching: '查找中…',
  confirmDelMemory: '删掉这条记忆？',
  confirmDelDoc: '删掉这份资料？',
  confirmDelDocBody: (title) => `《${title}》删掉后就找不回来了。`,
  loadError: '读取失败：',
  opError: '操作失败：',
  needMemory: '先写点要记的内容。',
  saved: '已保存。',
  docTitle: '资料',
};

const EN = {
  summary: (memories, docs) => `${memories} memories · ${docs} documents · stored on this computer only`,
  searchTitle: 'Search',
  searchDesc: 'Search the memories and the knowledge base by keyword.',
  searchPlaceholder: 'Type a keyword…',
  memoryTitle: 'Memories',
  memoryDesc: 'One sentence each, shared by the whole of Coo.',
  memoryPlaceholder: 'Remember something, e.g. I like black coffee',
  remember: 'Remember',
  emptyMemory: 'No memories yet.',
  knowledgeTitle: 'Knowledge base',
  knowledgeDesc: 'Keep whole documents. Coo searches them by keyword when needed.',
  titlePlaceholder: 'Title (optional)',
  contentPlaceholder: 'Paste the document here…',
  addDoc: 'Add to knowledge base',
  emptyDocs: 'The knowledge base is empty.',
  edit: 'Edit',
  del: 'Delete',
  save: 'Save',
  cancel: 'Cancel',
  back: 'Back',
  open: 'Open',
  chars: (n) => `${n} chars`,
  noHit: 'Nothing found.',
  searching: 'Searching…',
  confirmDelMemory: 'Delete this memory?',
  confirmDelDoc: 'Delete this document?',
  confirmDelDocBody: (title) => `"${title}" will be gone for good.`,
  loadError: 'Could not load: ',
  opError: 'Failed: ',
  needMemory: 'Write something to remember first.',
  saved: 'Saved.',
  docTitle: 'Document',
};

function errorText(error) {
  return String(error && error.message ? error.message : error ?? '');
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function mountNotebook(ctx) {
  const S = String(ctx.language ?? '').startsWith('zh') ? ZH : EN;
  const { ui, root } = ctx;
  root.classList.add('concierge-panel');

  let state = { memories: [], docs: [] };
  let query = '';
  let searchResult = null;
  let searchSeq = 0;
  let editingMemoryId = null;
  let openDoc = null;

  const summary = node('p', 'concierge-summary', S.summary(0, 0));
  const status = ui.msgline('');

  // ── 搜索 ────────────────────────────────────────────────────────────────
  const searchCard = ui.sheet({ title: S.searchTitle, desc: S.searchDesc });
  const searchInput = ui.input({
    type: 'search',
    placeholder: S.searchPlaceholder,
    onInput: (value) => {
      query = value.trim();
      editingMemoryId = null;
      void refreshSearch();
    },
  });
  searchInput.style.width = '100%';
  searchCard.body.append(searchInput);

  // ── 记忆 ────────────────────────────────────────────────────────────────
  const memoryCard = ui.sheet({ title: S.memoryTitle, desc: S.memoryDesc });
  const memoryAdd = node('div', 'concierge-add');
  const memoryInput = ui.input({
    placeholder: S.memoryPlaceholder,
    onCommit: () => {
      void addMemory();
    },
  });
  memoryInput.style.flex = '1 1 240px';
  const rememberButton = ui.button(S.remember, { variant: 'primary', onClick: () => void addMemory() });
  memoryAdd.append(memoryInput, rememberButton);
  const memoryList = node('div', 'concierge-list');
  memoryCard.body.append(memoryAdd, memoryList);

  // ── 知识库 ──────────────────────────────────────────────────────────────
  const knowledgeCard = ui.sheet({ title: S.knowledgeTitle, desc: S.knowledgeDesc });
  const docAdd = node('div', 'concierge-add concierge-add-doc');
  const docTitleInput = ui.input({ placeholder: S.titlePlaceholder });
  const docContentInput = ui.textarea({ rows: 4, placeholder: S.contentPlaceholder });
  const addDocButton = ui.button(S.addDoc, { variant: 'primary', onClick: () => void addDoc() });
  const addDocBar = ui.rowbar();
  addDocBar.append(addDocButton);
  docAdd.append(docTitleInput, docContentInput, addDocBar);
  const docList = node('div', 'concierge-list');
  knowledgeCard.body.append(docAdd, docList);

  // ── 资料编辑 ────────────────────────────────────────────────────────────
  const docCard = ui.sheet({ title: S.docTitle });
  const docTitleEdit = ui.input({ placeholder: S.titlePlaceholder });
  const docContentEdit = ui.textarea({ rows: 14, placeholder: S.contentPlaceholder });
  const docActions = ui.rowbar();
  docActions.classList.add('concierge-actions');
  docActions.append(
    ui.button(S.back, { size: 'sm', onClick: () => { openDoc = null; render(); } }),
    ui.button(S.save, { size: 'sm', variant: 'primary', onClick: () => void saveDoc() }),
    ui.button(S.del, { size: 'sm', variant: 'danger', onClick: () => void deleteOpenDoc() }),
  );
  docCard.body.append(docTitleEdit, docContentEdit, docActions);

  root.append(summary, status, searchCard.el, memoryCard.el, knowledgeCard.el, docCard.el);

  function setStatus(text, bad) {
    status.textContent = text;
    status.classList.toggle('bad', Boolean(bad));
  }

  function memoryRow(memory) {
    const row = node('div', 'concierge-item');
    if (editingMemoryId !== memory.id) {
      row.append(node('div', 'concierge-text', memory.text));
      const actions = ui.rowbar();
      actions.classList.add('concierge-actions');
      actions.append(
        ui.button(S.edit, {
          size: 'sm',
          onClick: () => {
            editingMemoryId = memory.id;
            render();
          },
        }),
        ui.button(S.del, { size: 'sm', variant: 'danger', onClick: () => void removeMemory(memory) }),
      );
      row.append(actions);
      return row;
    }
    let draft = memory.text;
    const editor = ui.textarea({
      rows: 2,
      value: memory.text,
      onInput: (value) => {
        draft = value;
      },
    });
    const actions = ui.rowbar();
    actions.classList.add('concierge-actions');
    actions.append(
      ui.button(S.save, {
        size: 'sm',
        variant: 'primary',
        onClick: () => void saveMemory(memory.id, draft),
      }),
      ui.button(S.cancel, {
        size: 'sm',
        onClick: () => {
          editingMemoryId = null;
          render();
        },
      }),
    );
    row.append(editor, actions);
    return row;
  }

  function render() {
    summary.textContent = S.summary(state.memories.length, state.docs.length);

    const inDoc = Boolean(openDoc);
    searchCard.el.hidden = inDoc;
    memoryCard.el.hidden = inDoc;
    knowledgeCard.el.hidden = inDoc;
    docCard.el.hidden = !inDoc;
    if (inDoc) return;

    const searching = query.length > 0;
    memoryAdd.hidden = searching;
    docAdd.hidden = searching;

    memoryList.replaceChildren();
    if (searching) {
      if (!searchResult) memoryList.append(ui.placeholder(S.searching));
      else if (searchResult.memories.length === 0) memoryList.append(ui.placeholder(S.noHit));
      else {
        for (const hit of searchResult.memories) {
          memoryList.append(node('div', 'concierge-text concierge-hit', hit.text));
        }
      }
    } else if (state.memories.length === 0) {
      memoryList.append(ui.placeholder(S.emptyMemory));
    } else {
      for (const memory of state.memories) memoryList.append(memoryRow(memory));
    }

    docList.replaceChildren();
    if (searching) {
      if (!searchResult) docList.append(ui.placeholder(S.searching));
      else if (searchResult.docs.length === 0) docList.append(ui.placeholder(S.noHit));
      else {
        for (const hit of searchResult.docs) {
          const row = node('div', 'concierge-item');
          const head = node('div', 'concierge-item-head');
          head.append(node('div', 'concierge-title', hit.title));
          head.append(ui.button(S.open, { size: 'sm', onClick: () => void openDocById(hit.id) }));
          row.append(head, node('div', 'concierge-snippet', hit.snippet));
          docList.append(row);
        }
      }
    } else if (state.docs.length === 0) {
      docList.append(ui.placeholder(S.emptyDocs));
    } else {
      for (const doc of state.docs) {
        const row = node('div', 'concierge-item');
        const head = node('div', 'concierge-item-head');
        head.append(node('div', 'concierge-title', doc.title));
        head.append(node('div', 'concierge-meta', S.chars(doc.chars)));
        const actions = ui.rowbar();
        actions.classList.add('concierge-actions');
        actions.append(
          ui.button(S.open, { size: 'sm', onClick: () => void openDocById(doc.id) }),
          ui.button(S.del, { size: 'sm', variant: 'danger', onClick: () => void removeDoc(doc) }),
        );
        row.append(head, actions);
        docList.append(row);
      }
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
      render();
    } catch (error) {
      setStatus(S.loadError + errorText(error), true);
    }
  }

  async function addMemory() {
    const text = memoryInput.value.trim();
    if (!text) {
      setStatus(S.needMemory, true);
      return;
    }
    try {
      state = await ctx.invoke('addMemory', [{ text }]);
      memoryInput.value = '';
      setStatus('');
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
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
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function addDoc() {
    try {
      state = await ctx.invoke('addDoc', [{ title: docTitleInput.value, content: docContentInput.value }]);
      docTitleInput.value = '';
      docContentInput.value = '';
      setStatus('');
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  async function openDocById(id) {
    try {
      const doc = await ctx.invoke('getDoc', [{ id }]);
      openDoc = doc;
      docTitleEdit.value = doc.title;
      docContentEdit.value = doc.content;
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
      render();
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
      render();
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
      render();
    } catch (error) {
      setStatus(S.opError + errorText(error), true);
    }
  }

  render();
  void load();
}

export default {
  panels: {
    notebook: { mount: mountNotebook },
  },
};
