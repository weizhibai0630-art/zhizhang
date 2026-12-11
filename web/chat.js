(() => {
  'use strict';

  const ai = window.LedgerAIConnection;
  const memory = window.LedgerAIMemory;
  const attachmentPicker = window.LedgerAttachments;
  const historyKey = 'suishou-ai-conversations-v1';
  const limits = { conversations: 100, message: window.LedgerAI.messageLimit ?? 16_000, attachments: attachmentPicker.maxFiles ?? 8, store: 1_700_000 };
  const attachmentPrompt = '请分析这些附件，列出可入账的内容并给出记账预览。';
  const suggestions = [
    ['总结这个月', '本月收入和支出各有多少？支出最多的分类是什么？', 'chart-no-axes-combined'],
    ['用一句话记账', '今天午饭花了 35 元，记到现金。', 'notebook-pen'],
    ['查看账户余额', '现在各个账户的账本余额是多少？', 'wallet'],
    ['查找最近账单', '找出本月最新的 5 笔支出。', 'search'],
  ];
  const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;

  function escape(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function apiKeyIn(value) {
    return String(value ?? '').match(/(?:^|[^a-z0-9_-])(sk-[a-z0-9_-]{12,})/i)?.[1] ?? '';
  }

  function makeId() {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function icon(name) {
    return `<i class="icon icon-${name}" aria-hidden="true"></i>`;
  }

  function button(label, action, glyph = '', style = 'secondary small', attrs = '') {
    return `<button type="button" class="button ${style}" data-ai="${action}" ${attrs}>${glyph ? icon(glyph) : ''}<span>${label}</span></button>`;
  }

  function iconButton(label, action, glyph, attrs = '', style = '') {
    return `<button type="button" class="icon-button ${style}" data-ai="${action}" aria-label="${label}" title="${label}" ${attrs}>${icon(glyph)}</button>`;
  }

  function freshThread() {
    return { id: makeId(), title: '', updatedAt: Date.now(), messages: [], draft: '', files: [],
      active: null, respondingWith: null, batchProgress: '', previewMessages: null,
      plan: null, applying: false, status: '', error: false, edit: null };
  }

  function newBook() {
    const thread = freshThread();
    return { selected: thread.id, threads: [thread] };
  }

  function cleanTitle(value) {
    return [...String(value ?? '').trim().replace(/\s+/g, ' ')].slice(0, 64).join('');
  }

  function titleOf(thread) {
    return thread.title || cleanTitle(thread.messages.find((message) => message.role === 'user' && !message.local)?.content) || '新对话';
  }

  function fileMeta(file) {
    return { id: file.id, name: String(file.name ?? '附件').slice(0, 160), kind: String(file.kind ?? 'file').slice(0, 40) };
  }

  function readMeta(list) {
    if (!Array.isArray(list)) return [];
    return list.filter((entry) => entry && typeof entry.id === 'string' && idPattern.test(entry.id))
      .slice(0, limits.attachments).map(fileMeta);
  }

  function modelOf(settings) {
    const name = typeof settings?.name === 'string' ? settings.name : '';
    const model = typeof settings?.model === 'string' ? settings.model : '';
    if (!model || apiKeyIn(model) || apiKeyIn(name)) return undefined;
    return { name: name.slice(0, 48), model: model.slice(0, 160), icon: ai.iconFor(settings).id };
  }

  function draftKey(id) {
    return `${historyKey}:draft:${id}`;
  }

  function readClarification(value) {
    if (!value || typeof value.request !== 'string' || !value.request.trim() || value.request.length > limits.message
      || apiKeyIn(value.request) || typeof value.userId !== 'string' || !idPattern.test(value.userId)) return undefined;
    return { request: value.request, userId: value.userId };
  }

  function readExecution(value) {
    if (!value || !['applied', 'undone'].includes(value.status)) return undefined;
    const undoId = value.status === 'applied' && typeof value.undoId === 'string' && idPattern.test(value.undoId)
      ? value.undoId : undefined;
    return { status: value.status, locked: value.locked === true, undoId };
  }

  function readBook() {
    try {
      const serialized = localStorage.getItem(historyKey);
      if (!serialized || serialized.length > limits.store) return newBook();
      const value = JSON.parse(serialized);
      if (value?.version !== 1 || !Array.isArray(value.threads)) return newBook();
      const ids = new Set();
      const threads = [];
      for (const row of value.threads.slice(0, limits.conversations)) {
        if (!row || typeof row.id !== 'string' || !idPattern.test(row.id) || ids.has(row.id)) continue;
        ids.add(row.id);
        const thread = freshThread();
        const title = String(row.title ?? '');
        thread.id = row.id;
        thread.title = apiKeyIn(title) ? '' : cleanTitle(title);
        thread.updatedAt = Number.isFinite(row.updatedAt) ? row.updatedAt : 0;
        if (Array.isArray(row.messages)) {
          thread.messages = row.messages.filter((message) => message && typeof message.id === 'string' && idPattern.test(message.id)
            && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string'
            && !apiKeyIn(message.content))
            .map(({ id, role, content, attachments, model, local, clarification, execution }) => ({
              id, role, content, attachments: readMeta(attachments), model: role === 'assistant' ? modelOf(model) : undefined,
              clarification: role === 'assistant' ? readClarification(clarification) : undefined,
              execution: role === 'assistant' ? readExecution(execution) : undefined,
              local: local === true ? true : undefined,
            }));
        }
        try {
          const saved = JSON.parse(localStorage.getItem(draftKey(row.id)) || '{}');
          const text = typeof saved.text === 'string' ? saved.text.slice(0, limits.message) : '';
          thread.draft = apiKeyIn(text) ? '' : text;
          thread.files = readMeta(saved.attachments).map((file) => ({ ...file, missing: true }));
        } catch { /* A damaged draft should not prevent opening history. */ }
        threads.push(thread);
      }
      if (!threads.length) return newBook();
      return { selected: ids.has(value.selected) ? value.selected : threads[0].id, threads };
    } catch {
      return newBook();
    }
  }

  function create({ state, refresh, isVisible, openSettings, openModels, openMemory, getMemories, toast,
    getSettings = () => ({}), applyPlan, getExecutionMode = () => 'preview', setExecutionMode,
    autoExecutePlan, undoExecution, canUndoExecution = () => true }) {
    const real = readBook();
    let sample = newBook();
    const cachedFiles = new Map();
    let storageReported = false;
    let historyIndexed = false;
    let historyOpen = false;
    let historyQuery = '';
    let historyTask = null;
    let attachmentMenu = '';
    let picker = null;
    let scrollToEnd = true;
    let historyFocused = false;
    const dockedHistory = matchMedia('(min-width: 600px)');
    const mobile = () => !dockedHistory.matches;
    const historyOverlay = () => mobile() && historyOpen;
    const book = () => state().demo ? sample : real;
    const current = () => {
      const shelf = book();
      return shelf.threads.find((thread) => thread.id === shelf.selected) ?? shelf.threads[0];
    };
    const sortThreads = (shelf) => [...shelf.threads].sort((left, right) => right.updatedAt - left.updatedAt);

    function saveFailed() {
      if (storageReported) return;
      storageReported = true;
      toast('本机存储空间不足，最新对话可能无法保留。', true);
    }

    function saveHistory(shelf) {
      if (shelf !== real) return;
      try {
        const threads = shelf.threads.map(({ id, title, updatedAt, messages }) => ({ id, title, updatedAt, messages }));
        const value = JSON.stringify({ version: 1, selected: shelf.selected, threads });
        if (value.length > limits.store) throw new Error('History storage limit');
        localStorage.setItem(historyKey, value);
        historyIndexed = true;
        storageReported = false;
      } catch {
        saveFailed();
      }
    }

    function saveDraft(shelf, thread) {
      if (shelf !== real) return;
      if (!historyIndexed) saveHistory(shelf);
      try {
        const text = memory.isMemoryIntent(thread.draft) ? '' : thread.draft;
        if (text || thread.files.length) {
          localStorage.setItem(draftKey(thread.id), JSON.stringify({ text, attachments: thread.files.map(fileMeta) }));
        } else {
          localStorage.removeItem(draftKey(thread.id));
        }
      } catch {
        saveFailed();
      }
    }

    function addMessage(thread, role, content, attachments = [], model) {
      const message = { id: makeId(), role, content, attachments, model };
      thread.messages.push(message);
      thread.updatedAt = Date.now();
      return message;
    }

    function recordExecution(thread, plan, receipt, model) {
      const note = typeof receipt === 'string' ? receipt : receipt?.text;
      const content = String(note || '已执行操作。').replace(/sk-[a-z0-9_-]{12,}/gi, '［密钥已隐藏］');
      const message = addMessage(thread, 'assistant', content, [], model);
      message.execution = readExecution({ status: 'applied', undoId: receipt?.undoId, locked: Boolean(plan.next || receipt?.undoId) });
      if (plan.kind === 'remember_preference') message.local = true;
      return content;
    }

    function needsAppliedHistory(thread, message) {
      const index = thread.messages.indexOf(message);
      return index < 0 || thread.messages.slice(index + 1).some((item) => item.execution?.status === 'applied' && item.execution.locked);
    }

    function stop(thread, note = '') {
      if (!thread.active) return;
      thread.active.abort();
      thread.active = null;
      thread.respondingWith = null;
      thread.batchProgress = '';
      thread.previewMessages = null;
      thread.status = note;
      thread.error = false;
    }

    function moveFocus(selector) {
      if (selector) document.querySelector(selector)?.focus({ preventScroll: true });
    }

    function updateHistoryPresentation() {
      const page = document.querySelector('.chat-page');
      if (!page) return;
      const overlay = historyOverlay();
      page.classList.toggle('history-open', overlay);
      page.querySelector('.chat-main').toggleAttribute('inert', overlay);
      page.querySelector('#chat-history-panel').toggleAttribute('inert', mobile() && !overlay);
      page.querySelector('.chat-history-toggle').setAttribute('aria-expanded', String(overlay));
      page.querySelector('.chat-history-backdrop').hidden = !overlay;
    }

    document.addEventListener('focusin', (event) => {
      historyFocused = Boolean(event.target.closest?.('#chat-history-panel'));
    });
    dockedHistory.addEventListener('change', () => {
      if (!isVisible()) return;
      historyOpen = mobile() && historyFocused;
      updateHistoryPresentation();
      if (historyOverlay() && !document.activeElement?.closest('#chat-history-panel')) moveFocus('#chat-history-panel');
    });

    function repaint(focus = '') {
      if (!isVisible()) return;
      const active = document.activeElement;
      const field = active?.closest?.('[data-chat-form]')?.dataset.chatForm;
      const selection = active && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
      const previous = field === 'composer' && active?.tagName === 'TEXTAREA' ? '.chat-composer textarea'
        : field === 'edit' && active?.tagName === 'TEXTAREA' ? '.chat-edit-form textarea'
          : field === 'history' && active?.tagName === 'INPUT' ? '.chat-history-search input' : '';
      const priorTop = document.querySelector('.chat-feed')?.scrollTop;
      refresh();
      if (!scrollToEnd && Number.isFinite(priorTop)) {
        const feed = document.querySelector('.chat-feed');
        if (feed) feed.scrollTop = priorTop;
      }
      moveFocus(focus || previous);
      if (!focus && previous && selection) document.querySelector(previous)?.setSelectionRange(...selection);
    }

    function afterRender() {
      if (!scrollToEnd) return;
      const feed = document.querySelector('.chat-feed:not(.is-empty)');
      if (!feed) return;
      const plan = feed.querySelector('.chat-plan.is-batch');
      if (plan && plan.offsetHeight > feed.clientHeight - 16) {
        feed.scrollTop += plan.getBoundingClientRect().top - feed.getBoundingClientRect().top - 8;
      } else {
        feed.scrollTop = feed.scrollHeight;
      }
    }

    function getConversations() {
      return sortThreads(book()).map((thread) => ({
        id: thread.id, title: titleOf(thread), updatedAt: thread.updatedAt, count: thread.messages.filter((message) => !message.local).length,
      }));
    }

    function readConversation({ id, offset = 0, limit = 8 } = {}) {
      const thread = book().threads.find((item) => item.id === id);
      if (!thread) return null;
      const start = Number.isSafeInteger(offset) ? Math.max(0, offset) : 0;
      const size = Number.isSafeInteger(limit) ? Math.max(1, Math.min(8, limit)) : 8;
      const available = thread.messages.filter((message) => !message.local);
      const messages = available.slice(start, start + size).map(({ role, content }) => ({ role, content }));
      return { messages, total: available.length };
    }

    function resetControls() {
      historyOpen = false;
      historyQuery = '';
      historyTask = null;
      attachmentMenu = '';
      picker = null;
      scrollToEnd = true;
    }

    function clearSample() {
      for (const shelf of [real, sample]) shelf.threads.forEach((thread) => stop(thread));
      for (const thread of sample.threads) for (const message of thread.messages) cachedFiles.delete(message.id);
      sample = newBook();
      resetControls();
    }

    function settingsChanged() {
      for (const shelf of [real, sample]) {
        for (const thread of shelf.threads) {
          stop(thread);
          thread.plan = null;
        }
      }
    }

    function selectThread(shelf, thread) {
      if (current().id !== thread.id) stop(current(), '请求已停止。');
      shelf.selected = thread.id;
      resetControls();
      saveHistory(shelf);
    }

    function removeThread(shelf, thread) {
      stop(thread);
      for (const message of thread.messages) cachedFiles.delete(message.id);
      shelf.threads = shelf.threads.filter((item) => item !== thread);
      if (!shelf.threads.length) shelf.threads.push(freshThread());
      if (shelf.selected === thread.id) shelf.selected = sortThreads(shelf)[0].id;
      historyTask = null;
      attachmentMenu = '';
      picker = null;
      saveHistory(shelf);
      if (shelf === real) {
        try { localStorage.removeItem(draftKey(thread.id)); } catch { saveFailed(); }
      }
    }

    function rowSelector(id) {
      return `.chat-history-open[data-value="${id}"]`;
    }

    function newConversation(shelf) {
      const now = current();
      if (!now.messages.length && !now.draft && !now.files.length && !now.title) {
        resetControls();
        repaint(mobile() ? '.chat-history-toggle' : '[data-ai="history-new"]');
        return '已打开新对话。';
      }
      if (shelf.threads.length >= limits.conversations) throw new Error('对话数量已达上限，请删除不用的对话。');
      const next = freshThread();
      shelf.threads.push(next);
      selectThread(shelf, next);
      repaint(mobile() ? '.chat-history-toggle' : rowSelector(next.id));
      return '已新建对话。';
    }

    function applyAction(action) {
      const shelf = book();
      const thread = shelf.threads.find((item) => item.id === action.id);
      if (action.type === 'new_conversation') return newConversation(shelf);
      if (!thread) throw new Error('找不到这条对话。');
      switch (action.type) {
        case 'open_conversation':
          selectThread(shelf, thread);
          repaint(mobile() ? '.chat-history-toggle' : rowSelector(thread.id));
          return `已打开「${titleOf(thread)}」。`;
        case 'rename_conversation': {
          const title = cleanTitle(action.title);
          if (!title || apiKeyIn(action.title)) throw new Error('请输入有效的对话名称。');
          thread.title = title;
          thread.updatedAt = Date.now();
          historyTask = null;
          saveHistory(shelf);
          repaint(rowSelector(thread.id));
          return '已重命名对话。';
        }
        case 'delete_conversation':
          removeThread(shelf, thread);
          repaint(mobile() && !historyOpen ? '.chat-history-toggle' : rowSelector(current().id));
          return '已删除对话。';
        default:
          throw new Error('不支持这项对话操作。');
      }
    }

    function renderHistoryList() {
      const needle = historyQuery.trim().toLocaleLowerCase();
      const threads = sortThreads(book()).filter((thread) => !needle || titleOf(thread).toLocaleLowerCase().includes(needle)
        || thread.messages.some(({ content }) => content.toLocaleLowerCase().includes(needle)));
      if (!threads.length) return '<p class="chat-history-empty">没有符合的对话</p>';
      return threads.map((thread) => {
        const title = escape(titleOf(thread));
        const attrs = `data-value="${thread.id}"`;
        const selected = thread.id === current().id;
        return `<div class="chat-history-item${selected ? ' is-current' : ''}">
          <button type="button" class="chat-history-open" data-ai="history-open" ${attrs} title="${title}" ${selected ? 'aria-current="true"' : ''}>${title}</button>
          <div class="chat-history-actions">${iconButton('重命名对话', 'history-rename', 'pencil', attrs)}${iconButton('删除对话', 'history-delete', 'trash-2', attrs)}</div>
          ${historyTask?.id === thread.id ? renderHistoryTask(thread) : ''}
        </div>`;
      }).join('');
    }

    function renderHistoryTask(thread) {
      if (historyTask.kind === 'rename') {
        return `<form class="chat-history-rename" data-chat-form="rename" data-value="${thread.id}">
          <input type="text" name="title" maxlength="64" aria-label="对话名称" value="${escape(historyTask.title)}" required>
          <button type="submit" class="button primary small">保存</button>${button('取消', 'history-task-close', '', 'text small')}
        </form>`;
      }
      return `<div class="chat-history-delete" role="group" aria-label="确认删除对话">
        <p>删除这条对话？</p>${button('删除', 'history-delete-confirm', '', 'danger small', `data-value="${thread.id}"`)}${button('取消', 'history-task-close', '', 'text small')}
      </div>`;
    }

    function renderHistory() {
      return `<aside class="chat-history" id="chat-history-panel" aria-label="对话历史" tabindex="-1" ${mobile() && !historyOverlay() ? 'inert' : ''}>
        <div class="chat-history-head"><h2>对话</h2>${iconButton('关闭对话历史', 'history-close', 'x', '', 'chat-history-close')}</div>
        ${button('新建对话', 'history-new', 'plus', 'secondary chat-history-new')}
        <form class="chat-history-search" data-chat-form="history" role="search">
          ${icon('search')}<input type="search" name="query" aria-label="搜索对话" placeholder="搜索对话" value="${escape(historyQuery)}">
        </form>
        <div class="chat-history-list" role="group" aria-label="最近对话">${renderHistoryList()}</div>
      </aside>`;
    }

    function planMarkup(plan, applying) {
      if (!plan) return '';
      const rows = plan.items ?? [];
      const count = rows.length;
      const batch = count > 1;
      const collapsed = count > 6;
      const summary = plan.summary ?? {};
      const transactionCount = (summary.added ?? 0) + (summary.edited ?? 0) + (summary.deleted ?? 0);
      const unit = transactionCount === count ? '笔' : '项';
      const totals = [['新增', summary.added, '笔'], ['编辑', summary.edited, '笔'], ['删除', summary.deleted, '笔'],
        ['新建分类', summary.createdCategories, '项'], ['新建支付方式', summary.createdAccounts, '项']]
        .filter(([, number]) => number > 0).map(([label, number, unitLabel]) => `<span>${label} ${number} ${unitLabel}</span>`)
        .concat([['新增收入', summary.income], ['新增支出', summary.expense], ['新增转账', summary.transfer]]
          .filter(([, amount]) => amount > 0).map(([label, amount]) => `<span>${label} <strong>${escape(window.Ledger.money(amount))}</strong></span>`));
      const items = rows.map((item, index) => `<div class="chat-plan-item"><strong>${collapsed ? `<span class="chat-plan-item-number">${index + 1}.</span>` : ''}${escape(item.title)}</strong>
        ${item.duplicate ? '<span class="chat-plan-duplicate">疑似重复</span>' : ''}
        <dl>${item.before ? `<div><dt>变更前</dt><dd>${escape(item.before)}</dd></div>` : ''}${item.after ? `<div><dt>变更后</dt><dd>${escape(item.after)}</dd></div>` : ''}</dl>
        ${Array.isArray(item.assumptions) && item.assumptions.length ? `<p>已补齐 ${escape(item.assumptions.join(' · '))}</p>` : ''}</div>`).join('');
      const destructive = plan.kind === 'delete_transaction' || plan.kind === 'delete_conversation' || summary.deleted > 0;
      const remembering = plan.kind === 'remember_preference';
      const linkedSetup = summary.added > 0 && (summary.createdCategories > 0 || summary.createdAccounts > 0);
      const confirm = linkedSetup && !destructive ? `确认入账 ${summary.added} 笔`
        : batch ? `${destructive ? '确认执行' : '确认写入'} ${count} ${unit}`
        : destructive ? '确认删除' : remembering ? '保存记忆' : plan.action ? '确认操作' : '确认写入';
      const disabled = applying ? 'disabled' : '';
      const heading = linkedSetup ? `入账预览 · ${summary.added} 笔` : batch ? `批量账本变更 · ${count} ${unit}`
        : remembering ? '待确认的记忆' : plan.action ? '待确认的操作' : '待确认的账本变更';
      const detail = collapsed ? `<details class="chat-plan-batch"><summary>${icon('list')}<span>查看 ${count} ${unit}明细</span>${icon('chevron-down')}</summary>
        <div class="chat-plan-batch-items" tabindex="0" role="region" aria-label="批量明细">${items}</div></details>` : items;
      const duplicates = batch && summary.duplicates > 0
        ? `<p class="chat-plan-warning">${icon('circle-alert')}${summary.duplicates} 笔新增账单与现有记录相同，请先核对明细。</p>` : '';
      return `<section class="chat-plan${batch ? ' is-batch' : ''}" aria-label="操作预览">
        <div class="chat-plan-heading">${icon(remembering ? 'bookmark' : 'notebook-pen')}<strong>${heading}</strong></div>
        ${batch && totals.length ? `<div class="chat-plan-summary">${totals.join('')}</div>` : ''}${duplicates}${detail}
        <div class="chat-plan-actions">${button('取消', 'decline', '', 'secondary small', disabled)}${button(confirm, 'apply', 'check', destructive ? 'danger small' : 'primary small', disabled)}</div>
      </section>`;
    }

    function attachmentTray(files, scope = '') {
      if (!files.length) return '';
      return `<div class="chat-attachments" aria-label="附件">${files.map((file) => {
        const url = file.images?.[0]?.url ?? '';
        const preview = /^(data:image\/(?:png|jpeg|webp|gif);base64,|blob:)/i.test(url)
          ? `<img src="${escape(url)}" alt="">` : icon(file.images?.length || ['image', 'photo'].includes(file.kind) ? 'image' : 'file-text');
        const attrs = `data-value="${escape(file.id)}" data-scope="${scope}"`;
        return `<span class="chat-attachment${file.missing ? ' is-missing' : ''}">${preview}<span title="${escape(file.name)}">${escape(file.name)}${file.missing ? ' · 待重新添加' : ''}</span>${scope ? iconButton('移除附件', 'attachment-remove', 'x', attrs) : ''}</span>`;
      }).join('')}</div>`;
    }

    function attachmentControl(scope) {
      const shown = attachmentMenu === scope;
      return `<div class="chat-attachment-anchor">
        ${iconButton('添加附件', 'attachment-toggle', 'paperclip', `data-scope="${scope}" aria-expanded="${shown}" ${picker ? 'disabled' : ''}`, 'chat-attachment-trigger')}
        ${shown ? `<div class="chat-attachment-menu" role="group" aria-label="选择附件">
          ${button('相册选图', 'attachment-pick', 'image', 'chat-attachment-option', `data-scope="${scope}" data-value="photo"`)}
          ${button('上传文件', 'attachment-pick', 'file-text', 'chat-attachment-option', `data-scope="${scope}" data-value="file"`)}
          <small class="chat-attachment-hint">可多选，每条消息最多 ${limits.attachments} 项</small>
        </div>` : ''}
      </div>`;
    }

    function editMarkup(thread, message) {
      const edit = thread.edit;
      return `<form class="chat-edit-form" data-chat-form="edit" data-value="${message.id}">
        ${attachmentTray(edit.files, 'edit')}
        <textarea name="message" rows="3" maxlength="${limits.message}" aria-label="编辑消息">${escape(edit.text)}</textarea>
        <div class="chat-composer-tools">${attachmentControl('edit')}${button('取消编辑', 'edit-cancel', '', 'text small')}
          <button type="submit" class="button primary small" ${picker ? 'disabled' : ''}>${edit.retry ? '重新生成' : '保存并重发'}</button>
        </div>
      </form>`;
    }

    function messageMarkup(thread, message, latestUser, canRevise) {
      const fromUser = message.role === 'user';
      const editable = fromUser && canRevise && !thread.active && !thread.plan && !thread.applying;
      const attrs = `data-value="${message.id}"`;
      const actions = fromUser ? editable ? iconButton('编辑并重发', 'edit-start', 'pencil', attrs) : ''
        : iconButton('复制回答', 'copy', 'copy', attrs);
      const retry = fromUser && message.id === latestUser?.id && editable
        ? iconButton('重新生成', 'retry', 'rotate-ccw', attrs) : '';
      const byline = message.model?.name || message.model?.model;
      const execution = message.execution;
      const undo = execution?.undoId && undoExecution && canUndoExecution(execution.undoId)
        ? button('撤销', 'undo-execution', 'rotate-ccw', 'text small chat-undo', `${attrs}${thread.active || thread.plan || thread.applying || thread.edit || picker ? ' disabled' : ''}`)
        : '';
      const content = execution
        ? `<div class="chat-execution-receipt${execution.status === 'undone' ? ' is-undone' : ''}" aria-label="${execution.status === 'undone' ? '已撤销的操作' : '已执行的操作'}">
            ${icon(execution.status === 'undone' ? 'rotate-ccw' : 'check')}<div>${execution.status === 'undone' ? '<span class="chat-receipt-state">已撤销</span>' : ''}<p class="chat-text">${escape(message.content)}</p></div>${undo}
          </div>` : `<p class="chat-text">${escape(message.content)}</p>`;
      return `<article class="chat-message ${fromUser ? 'is-user' : 'is-assistant'}" aria-label="${fromUser ? '你' : '账本助手'}">
        <header class="chat-message-head">${fromUser ? '' : assistantMark(message.model ?? { icon: 'default' })}<span title="${escape(message.model?.model || '')}">${fromUser ? '你' : escape(byline || '助手')}</span></header>
        ${thread.edit?.id === message.id ? editMarkup(thread, message) : `${content}${attachmentTray(cachedFiles.get(message.id) ?? message.attachments)}
          ${actions || retry ? `<div class="chat-message-actions">${actions}${retry}</div>` : ''}`}
      </article>`;
    }

    function view() {
      const thread = current();
      const settings = ai.read();
      const ready = Boolean(settings.model && ai.hasKey(settings.endpoint));
      const provider = ready ? new URL(settings.endpoint).host : '';
      const asset = ai.iconFor?.(settings);
      const connection = settings.model
        ? `<button type="button" class="chat-connection${ready ? ' is-connected' : ''}" data-ai="models" aria-label="选择模型" aria-haspopup="dialog" title="${escape(asset?.src ? asset.name : provider)} · ${escape(settings.model)}">${assistantMark(settings)}<span class="chat-model-label">${escape(settings.name || settings.model)}</span>${icon('chevron-down')}</button>`
        : button('配置 API', 'settings', 'settings', 'text small chat-connection');
      const messages = thread.previewMessages ?? thread.messages;
      const hasMessages = Boolean(messages.length);
      const busy = Boolean(thread.active);
      const canSend = !busy && !thread.plan && !thread.applying && !thread.edit && !picker;
      const empty = `<div class="chat-empty"><span class="chat-emblem">${assistantMark(settings)}</span>
        <h2>今天想记点什么？</h2>
        <div class="chat-suggestions" aria-label="试试这样问">${suggestions.map(([title, prompt, glyph], index) => `
          <button type="button" class="chat-suggestion" data-ai="suggest" data-value="${index}" title="${prompt}">${icon(glyph)}<span>${title}</span>${icon('arrow-right')}</button>`).join('')}</div>
      </div>`;
      const status = thread.status || picker ? `<div class="chat-status chat-message-status${thread.error ? ' is-error' : ''}" role="status">
        ${icon(thread.error ? 'circle-alert' : 'file-text')}<span>${picker ? '正在读取附件…' : escape(thread.status)}</span></div>` : '';
      const thinking = busy ? `<div class="chat-message is-assistant chat-working" role="status"><header class="chat-message-head">${assistantMark(thread.respondingWith ?? settings)}<span>${escape(thread.respondingWith?.name || thread.respondingWith?.model || '助手')}</span></header><p><span class="chat-dots" aria-hidden="true"><i></i><i></i><i></i></span> <span class="chat-thinking-caption">${thread.batchProgress || '正在处理'}</span></p></div>` : '';
      const footer = provider ? `API 服务 ${escape(provider)} 会收到对话和本次查询所需的数据。` : '发送前可配置自己的 API 服务。';
      const automatic = getExecutionMode() === 'auto';
      const executionMode = setExecutionMode ? `<button type="button" class="chat-execution-toggle" data-ai="execution-mode"
        aria-label="自动执行账本操作" aria-pressed="${automatic}" title="${automatic ? '切换为确认后执行' : '切换为自动执行'}"${thread.applying ? ' disabled' : ''}>
        ${icon(automatic ? 'sparkles' : 'eye')}<span>${automatic ? '自动执行' : '确认后执行'}</span>
      </button>` : '';
      const latestUser = messages.findLast((message) => message.role === 'user');
      const revisionBoundary = messages.findLastIndex((message) => message.execution?.status === 'applied' && message.execution.locked);
      const overlay = historyOverlay();
      const pending = pendingClarification(messages);
      const placeholder = pending ? '补充关键信息…' : '问账本，或记一笔…';
      return `<section class="chat-page${overlay ? ' history-open' : ''}" aria-labelledby="assistant-heading">
        ${renderHistory()}
        <div class="chat-main" ${overlay ? 'inert' : ''}>
          <header class="page-heading chat-toolbar">
            ${iconButton('对话历史', 'history-toggle', 'menu', `aria-controls="chat-history-panel" aria-expanded="${overlay}"`, 'chat-history-toggle')}
            <div class="chat-heading-copy"><h1 id="assistant-heading">${hasMessages || thread.title ? escape(titleOf(thread)) : 'AI 账本助手'}</h1>${state().demo ? '<p>示例账本</p>' : ''}</div>
            <div class="heading-actions">${button('新建对话', 'history-new', 'plus', 'text small chat-toolbar-new')}
              ${iconButton('助手记忆', 'memory', 'bookmark', 'aria-haspopup="dialog"', 'chat-memory-link')}${connection}</div>
          </header>
          <div class="chat-frame">
            <div class="chat-feed${hasMessages ? '' : ' is-empty'}" role="log" aria-live="polite" aria-label="对话记录">${hasMessages ? messages.map((message, index) => messageMarkup(thread, message, latestUser, index > revisionBoundary)).join('') : empty}${thinking}${planMarkup(thread.plan, thread.applying)}</div>
            <form class="chat-composer" data-chat-form="composer">
              ${status}${attachmentTray(thread.files, 'composer')}
              <div class="chat-compose-row">${attachmentControl('composer')}<textarea name="message" rows="2" maxlength="${limits.message}" aria-label="输入对话消息" placeholder="${placeholder}">${escape(thread.draft)}</textarea>
                ${busy ? button('停止', 'stop', 'x') : `<button type="submit" class="button primary chat-send" ${canSend ? '' : 'disabled'}>${icon('arrow-up-right')}<span>发送</span></button>`}
              </div><div class="chat-compose-meta">${executionMode}<p class="chat-footnote">${icon('shield-check')}${footer}</p></div>
            </form>
          </div>
        </div>
        <button type="button" class="chat-history-backdrop" data-ai="history-close" aria-label="关闭对话历史" tabindex="-1" ${overlay ? '' : 'hidden'}></button>
      </section>`;
    }

    function assistantMark(settings = ai.read()) {
      const asset = ai.iconFor?.(settings);
      return asset?.src ? `<img class="chat-provider-icon provider-icon--${escape(asset.id)}" src="${escape(asset.src)}" alt="">` : icon('sparkles');
    }

    function showStatus(thread, note, error = false) {
      thread.status = note;
      thread.error = error;
      repaint();
    }

    function keepFiles(id, files) {
      if (!files.length) return;
      cachedFiles.set(id, [...files]);
      // Attachment bytes live only in this session and in a bounded retry window.
      if (cachedFiles.size > 12) cachedFiles.delete(cachedFiles.keys().next().value);
    }

    function interceptKey(value, field) {
      const key = apiKeyIn(value);
      if (!key) return false;
      const thread = current();
      if (field === 'edit' && thread.edit) thread.edit.text = '';
      else if (field === 'rename' && historyTask) historyTask.title = '';
      else {
        thread.draft = '';
        saveDraft(book(), thread);
      }
      openSettings(key.length <= 2048 ? { key } : undefined);
      toast('已转到 API 接入设置，密钥未加入对话。');
      return true;
    }

    function pendingClarification(messages) {
      const marker = messages.findLast((message) => !message.local)?.clarification;
      if (!marker) return null;
      const user = messages.find((message) => message.role === 'user' && message.id === marker.userId);
      if (!user) return null;
      const original = cachedFiles.get(user.id) ?? [];
      return { ...marker, attachments: original, missingAttachments: original.length < user.attachments.length };
    }

    async function tryAutomaticExecution(thread, plan, context) {
      if (!autoExecutePlan || context.mode !== 'auto' || getExecutionMode() !== 'auto' || !context.isCurrent()) return null;
      thread.applying = true;
      try {
        return await autoExecutePlan(plan, context);
      } finally {
        thread.applying = false;
      }
    }

    async function sendResponse(thread, text, files, prepare, entryClarification = pendingClarification(thread.messages)) {
      if (thread.active || thread.plan || thread.applying || picker) return;
      const shelf = book();
      const ledger = state();
      const mode = getExecutionMode();
      const settings = getSettings();
      try {
        const preference = memory.parseIntent(text);
        if (preference) {
          if (files.length) throw new Error('请移除附件后，单独发送要保存的记账习惯。');
          const revision = prepare(shelf);
          if (revision) applyRevision(thread, revision, files);
          thread.messages.at(-1).local = true;
          const plan = { base: ledger, kind: 'remember_preference',
            items: [{ title: '保存到助手记忆', after: preference.text }],
            action: { type: 'remember_preference', text: preference.text } };
          thread.plan = plan;
          thread.status = '';
          thread.error = false;
          scrollToEnd = true;
          try {
            const receipt = await tryAutomaticExecution(thread, plan, {
              text, messages: [{ role: 'user', content: text }], entryClarification: null, settings, mode,
              isCurrent: () => book() === shelf && current() === thread && thread.plan === plan && state() === ledger,
            });
            if (receipt) {
              thread.plan = null;
              if (shelf.threads.includes(thread)) recordExecution(thread, plan, receipt);
            }
          } catch (error) {
            thread.status = error.message || '自动保存失败，请重试。';
            thread.error = true;
          }
          saveHistory(shelf);
          saveDraft(shelf, thread);
          repaint();
          return;
        }
      } catch (error) {
        showStatus(thread, error.message, true);
        return;
      }
      const respondingWith = modelOf(ai.read());
      let call;
      try {
        call = ai.client();
      } catch {
        openSettings();
        return;
      }
      const revision = prepare(shelf);
      const controller = new AbortController();
      thread.active = controller;
      thread.respondingWith = respondingWith;
      thread.previewMessages = revision?.messages ?? null;
      thread.status = '';
      thread.error = false;
      scrollToEnd = true;
      if (!revision) {
        saveHistory(shelf);
        saveDraft(shelf, thread);
      }
      repaint();
      const messages = (revision?.messages ?? thread.messages).filter((message) => !message.local).slice(-39)
        .map(({ role, content }) => ({ role, content }));
      try {
        const result = await window.LedgerAI.reply({
          book: ledger, messages, call, signal: controller.signal, settings, memories: getMemories(),
          conversations: getConversations(), currentConversationId: thread.id, readConversation, attachments: files,
          entryClarification,
          onBatchProgress: ({ processed, total }) => {
            if (thread.active !== controller || !Number.isInteger(processed) || !Number.isInteger(total)) return;
            thread.batchProgress = `已整理 ${processed} / ${total} 笔`;
            if (current() === thread && isVisible()) {
              const caption = document.querySelector('.chat-thinking-caption');
              if (caption) caption.textContent = thread.batchProgress;
            }
          },
        });
        if (thread.active !== controller) return;
        if (result.plan && ledger !== state()) {
          thread.status = '账本已更新，请重新提出这项变更。';
          thread.error = true;
          return;
        }
        let receipt;
        if (result.plan) {
          try {
            receipt = await tryAutomaticExecution(thread, result.plan, {
              text, messages, entryClarification, settings, mode, signal: controller.signal,
              isCurrent: () => thread.active === controller && book() === shelf && current() === thread && state() === ledger,
            });
          } catch (error) {
            if (thread.active !== controller) return;
            if (ledger !== state()) throw error;
            thread.status = error.message || '自动执行失败，可检查预览后重试。';
            thread.error = true;
          }
        }
        if (receipt) {
          if (shelf.threads.includes(thread)) {
            if (revision) applyRevision(thread, revision, files);
            recordExecution(thread, result.plan, receipt, respondingWith);
            saveHistory(shelf);
          }
          return;
        }
        if (thread.active !== controller) return;
        if (revision) applyRevision(thread, revision, files);
        if (result.text) {
          const content = String(result.text).replace(/sk-[a-z0-9_-]{12,}/gi, '［密钥已隐藏］');
          const original = thread.messages.findLast((message) => message.role === 'user' && !message.local);
          const answer = addMessage(thread, 'assistant', content, [], respondingWith);
          if (result.clarification && original) {
            answer.clarification = readClarification({ request: result.clarification.request, userId: original.id });
          } else if (result.clarificationPending && entryClarification) {
            answer.clarification = readClarification(entryClarification);
          }
        }
        thread.plan = result.plan ?? null;
        saveHistory(shelf);
      } catch (error) {
        if (thread.active === controller && error?.name !== 'AbortError') {
          thread.status = error?.message || '请求失败，请重试。';
          thread.error = true;
        }
      } finally {
        if (thread.active === controller) {
          thread.active = null;
          thread.respondingWith = null;
          thread.batchProgress = '';
          thread.previewMessages = null;
          if (current() === thread) repaint();
        }
      }
    }

    function applyRevision(thread, revision, files) {
      for (const message of thread.messages.slice(revision.from)) cachedFiles.delete(message.id);
      thread.messages = revision.messages;
      thread.updatedAt = Date.now();
      thread.edit = null;
      keepFiles(revision.messages.at(-1).id, files);
    }

    function sendComposer(value) {
      const thread = current();
      if (thread.edit || interceptKey(value, 'composer')) return;
      const text = value.trim() || (thread.files.length ? attachmentPrompt : '');
      if (!text || text.length > limits.message) return;
      if (thread.files.some((file) => file.missing)) {
        showStatus(thread, '请重新添加或移除失效的附件后发送。', true);
        return;
      }
      thread.draft = value;
      saveDraft(book(), thread);
      const files = [...thread.files];
      sendResponse(thread, text, files, () => {
        const message = addMessage(thread, 'user', text, files.map(fileMeta));
        keepFiles(message.id, files);
        thread.draft = '';
        thread.files = [];
      });
    }

    function startEdit(thread, message, retry = false) {
      if (!message || message.role !== 'user' || thread.active || thread.plan || thread.applying || needsAppliedHistory(thread, message)) return;
      const files = cachedFiles.get(message.id) ?? message.attachments.map((file) => ({ ...file, missing: true }));
      thread.edit = { id: message.id, text: message.content, files: [...files], retry };
      attachmentMenu = '';
      scrollToEnd = false;
      repaint('.chat-edit-form textarea');
    }

    function replaceFrom(thread, id, text, files) {
      const index = thread.messages.findIndex((message) => message.id === id);
      if (index < 0 || needsAppliedHistory(thread, thread.messages[index])) return;
      const revised = { id: makeId(), role: 'user', content: text, attachments: files.map(fileMeta) };
      const preceding = thread.messages.slice(0, index);
      sendResponse(thread, text, files, () => ({ from: index, messages: [...preceding, revised] }), pendingClarification(preceding));
    }

    function retry(thread, message) {
      if (!message || thread.edit || thread.messages.findLast((item) => item.role === 'user') !== message || needsAppliedHistory(thread, message)) return;
      const cached = cachedFiles.get(message.id);
      if (message.attachments.length && !cached) {
        startEdit(thread, message, true);
        showStatus(thread, '请重新添加附件后再重试。', true);
        return;
      }
      replaceFrom(thread, message.id, message.content, cached ?? []);
    }

    async function apply(thread) {
      const plan = thread.plan;
      if (!plan || thread.applying) return;
      if (plan.base !== state()) {
        thread.plan = null;
        showStatus(thread, '账本已更新，此预览已失效。请重新生成后确认。', true);
        return;
      }
      const shelf = book();
      thread.applying = true;
      repaint();
      try {
        const receipt = await applyPlan(plan);
        thread.plan = null;
        thread.status = '';
        let note = '已确认并应用。';
        if (shelf.threads.includes(thread)) {
          note = recordExecution(thread, plan, receipt || note);
          saveHistory(shelf);
        }
        toast(note);
      } catch (error) {
        thread.status = error.message || '操作失败，请重试。';
        thread.error = true;
      } finally {
        thread.applying = false;
        repaint();
      }
    }

    async function undoReceipt(thread, message) {
      const execution = message?.execution;
      if (!execution?.undoId || !undoExecution || thread.active || thread.plan || thread.applying || thread.edit || picker) return;
      if (!canUndoExecution(execution.undoId)) {
        showStatus(thread, '这项操作已无法撤销。', true);
        return;
      }
      const shelf = book();
      thread.applying = true;
      try {
        const receipt = await undoExecution(execution.undoId);
        message.execution = { status: 'undone', locked: execution.locked };
        const note = typeof receipt === 'string' ? receipt : receipt?.text;
        const result = String(note || '已撤销这项操作。').replace(/sk-[a-z0-9_-]{12,}/gi, '［密钥已隐藏］');
        if (shelf.threads.includes(thread)) {
          const confirmation = addMessage(thread, 'assistant', result);
          if (message.local) confirmation.local = true;
          saveHistory(shelf);
        }
        thread.status = '';
        thread.error = false;
        toast(result);
      } catch (error) {
        thread.status = error.message || '撤销失败，请重试。';
        thread.error = true;
      } finally {
        thread.applying = false;
        repaint();
      }
    }

    function filesFor(thread, scope) {
      return scope === 'edit' ? thread.edit?.files : thread.files;
    }

    async function pickAttachment(scope, kind) {
      if (picker || !['photo', 'file'].includes(kind)) return;
      const thread = current();
      const shelf = book();
      const files = filesFor(thread, scope);
      if (!files) return;
      const remaining = limits.attachments - files.filter((file) => !file.missing).length;
      if (remaining <= 0) {
        attachmentMenu = '';
        showStatus(thread, `每条消息最多可添加 ${limits.attachments} 项附件。`, true);
        return;
      }
      const token = {};
      picker = token;
      attachmentMenu = '';
      thread.status = '';
      thread.error = false;
      repaint();
      try {
        // Invoke the picker in the original click handler so desktop browsers retain user activation.
        const selected = await attachmentPicker.pickMany(kind, remaining);
        if (picker !== token || filesFor(thread, scope) !== files) return;
        const issues = [...selected.issues];
        for (const file of selected.files) {
          const issue = attachmentPicker.attachmentIssue([...files.filter((entry) => !entry.missing), file]);
          if (issue) {
            issues.push(`${file.name}：${issue}`);
            continue;
          }
          const missing = files.findIndex((entry) => entry.missing);
          if (missing >= 0) files.splice(missing, 1, file);
          else files.push(file);
        }
        if (issues.length) {
          const shown = issues.slice(0, 2).join(' ');
          thread.status = shown + (issues.length > 2 ? ` 另有 ${issues.length - 2} 项未添加。` : '');
          thread.error = true;
        }
        if (scope === 'composer') saveDraft(shelf, thread);
      } catch (error) {
        if (picker === token) {
          thread.status = error.message || '无法读取附件，请重试。';
          thread.error = true;
        }
      } finally {
        if (picker === token) {
          picker = null;
          repaint();
        }
      }
    }

    async function copyReply(content) {
      try {
        if (navigator.clipboard?.writeText) {
          try {
            await navigator.clipboard.writeText(content);
            toast('回答已复制。');
            return;
          } catch { /* Android WebView can disallow the asynchronous clipboard API. */ }
        }
        const area = document.createElement('textarea');
        area.readOnly = true;
        area.style.cssText = 'position:fixed;inset:0 auto auto -9999px';
        area.value = content;
        const previous = document.activeElement;
        document.body.append(area);
        area.select();
        let copied;
        try { copied = document.execCommand('copy'); }
        finally { area.remove(); previous?.focus({ preventScroll: true }); }
        if (!copied) throw new Error('Clipboard not available');
        toast('回答已复制。');
      } catch {
        toast('当前无法复制，可长按选取回答文字。', true);
      }
    }

    function handleClick(element) {
      const thread = current();
      const { ai: action, value, scope } = element.dataset;
      const message = thread.messages.find((item) => item.id === value);
      switch (action) {
        case 'settings': openSettings(); break;
        case 'models': openModels(); break;
        case 'memory': openMemory(); break;
        case 'suggest': {
          thread.draft = suggestions[Number(value)]?.[1] ?? '';
          saveDraft(book(), thread);
          const input = document.querySelector('.chat-composer textarea');
          if (input) { input.value = thread.draft; input.focus(); }
          break;
        }
        case 'stop':
          stop(thread, '请求已停止。');
          repaint();
          break;
        case 'history-toggle':
          historyOpen = !historyOpen;
          repaint(historyOpen ? '#chat-history-panel' : '.chat-history-toggle');
          break;
        case 'history-close':
          historyOpen = false;
          historyTask = null;
          repaint('.chat-history-toggle');
          break;
        case 'history-new': applyAction({ type: 'new_conversation' }); break;
        case 'history-open': applyAction({ type: 'open_conversation', id: value }); break;
        case 'history-rename':
        case 'history-delete': {
          const item = book().threads.find((entry) => entry.id === value);
          if (!item) break;
          historyTask = { id: item.id, title: titleOf(item), kind: action === 'history-rename' ? 'rename' : 'delete' };
          repaint(historyTask.kind === 'rename' ? '.chat-history-rename input' : '[data-ai="history-delete-confirm"]');
          break;
        }
        case 'history-task-close': closeHistoryTask(); break;
        case 'history-delete-confirm':
          toast(applyAction({ type: 'delete_conversation', id: value }));
          break;
        case 'copy': if (message?.role === 'assistant') copyReply(message.content); break;
        case 'edit-start': startEdit(thread, message); break;
        case 'edit-cancel': cancelEdit(); break;
        case 'retry': retry(thread, message); break;
        case 'attachment-toggle':
          attachmentMenu = attachmentMenu === scope ? '' : scope;
          repaint(attachmentMenu ? '.chat-attachment-menu button' : attachmentSelector(scope));
          break;
        case 'attachment-pick': pickAttachment(scope, value); break;
        case 'attachment-remove': {
          const files = filesFor(thread, scope);
          const index = files?.findIndex((file) => file.id === value) ?? -1;
          if (index !== -1) files.splice(index, 1);
          if (scope === 'composer') saveDraft(book(), thread);
          repaint();
          break;
        }
        case 'decline':
          if (thread.applying) break;
          thread.plan = null;
          thread.status = '已取消这项操作。';
          thread.error = false;
          repaint();
          break;
        case 'apply': apply(thread); break;
        default: break;
      }
    }

    function attachmentSelector(scope) {
      return `[data-ai="attachment-toggle"][data-scope="${scope}"]`;
    }

    function closeHistoryTask() {
      const id = historyTask?.id;
      historyTask = null;
      repaint(id ? rowSelector(id) : '');
    }

    function cancelEdit() {
      const id = current().edit?.id;
      current().edit = null;
      attachmentMenu = '';
      repaint(id ? `[data-ai="edit-start"][data-value="${id}"]` : '');
    }

    function handleInput(value, element) {
      const kind = element?.closest('[data-chat-form]')?.dataset.chatForm ?? 'composer';
      if (kind !== 'history' && interceptKey(value, kind)) {
        if (element) element.value = '';
        return;
      }
      const thread = current();
      if (kind === 'history') {
        historyQuery = value;
        const list = document.querySelector('.chat-history-list');
        if (list) list.innerHTML = renderHistoryList();
      } else if (kind === 'rename' && historyTask) {
        historyTask.title = value;
      } else if (kind === 'edit' && thread.edit) {
        thread.edit.text = value;
      } else if (kind === 'composer') {
        thread.draft = value;
        saveDraft(book(), thread);
      }
    }

    function handlePaste(event) {
      const form = event.target?.closest?.('[data-chat-form="composer"], [data-chat-form="edit"], [data-chat-form="rename"]');
      if (!form) return;
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (!apiKeyIn(text)) return;
      event.preventDefault();
      if ('value' in event.target) event.target.value = '';
      interceptKey(text, form.dataset.chatForm);
    }

    function handleSubmit(form) {
      const values = new FormData(form);
      const text = String(values.get('message') ?? '');
      const thread = current();
      if (form.dataset.chatForm === 'history') {
        moveFocus('.chat-history-open');
        return;
      }
      if (form.dataset.chatForm === 'rename') {
        const title = String(values.get('title') ?? '');
        if (interceptKey(title, 'rename')) return;
        if (!cleanTitle(title)) {
          toast('请输入对话名称。', true);
          return;
        }
        toast(applyAction({ type: 'rename_conversation', id: form.dataset.value, title }));
      } else if (form.dataset.chatForm === 'edit' && thread.edit) {
        if (interceptKey(text, 'edit')) return;
        if (thread.edit.files.some((file) => file.missing)) {
          showStatus(thread, '请重新添加或移除失效的附件后发送。', true);
          return;
        }
        const next = text.trim() || (thread.edit.files.length ? attachmentPrompt : '');
        if (next && next.length <= limits.message) replaceFrom(thread, thread.edit.id, next, [...thread.edit.files]);
      } else if (form.dataset.chatForm === 'composer') {
        sendComposer(text);
      }
    }

    function handleBack() {
      if (!isVisible()) return false;
      if (attachmentMenu) {
        const scope = attachmentMenu;
        attachmentMenu = '';
        repaint(attachmentSelector(scope));
      } else if (historyTask) {
        closeHistoryTask();
      } else if (historyOverlay()) {
        historyOpen = false;
        repaint('.chat-history-toggle');
      } else if (current().edit) {
        cancelEdit();
      } else {
        return false;
      }
      return true;
    }

    function handleKeydown(event) {
      if (!isVisible() || event.isComposing || document.querySelector('dialog[open]')) return false;
      if (event.key === 'Escape' && handleBack()) { event.preventDefault(); return true; }
      const form = event.target.closest?.('[data-chat-form]');
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && ['composer', 'edit'].includes(form?.dataset.chatForm)) {
        event.preventDefault();
        form.requestSubmit();
        return true;
      }
      if (!event.target.closest?.('.chat-history')) return false;
      const rows = [...document.querySelectorAll('.chat-history-open')];
      if (!rows.length || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return false;
      const active = rows.indexOf(event.target);
      if (active < 0 && (form?.dataset.chatForm !== 'history' || event.key !== 'ArrowDown')) return false;
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
        : Math.min(rows.length - 1, Math.max(0, active + (event.key === 'ArrowDown' ? 1 : -1)));
      event.preventDefault();
      rows[target].focus();
      return true;
    }

    return { view, afterRender, clearSample, settingsChanged, handleClick, handleInput, handlePaste, handleSubmit,
      handleKeydown, handleBack, getConversations, applyAction };
  }

  window.LedgerChat = Object.freeze({ create });
})();
