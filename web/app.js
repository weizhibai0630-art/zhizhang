(() => {
  'use strict';

  const L = window.Ledger;
  const main = document.querySelector('#main');
  const dialog = document.querySelector('#dialog');
  const fileInput = document.querySelector('#file-input');
  const toast = document.querySelector('#toast');
  const types = { expense: '支出', income: '收入', transfer: '转账' };
  const connection = window.LedgerAIConnection;
  const presets = window.LedgerAIPresets;
  const pages = {
    home: ['总览', 'layout-dashboard'],
    ledger: ['明细', 'list'],
    reports: ['统计', 'chart-no-axes-combined'],
    chat: ['对话', 'sparkles'],
    budgets: ['预算', 'target'],
    accounts: ['账户', 'wallet'],
    accountDetail: ['账户账单', 'credit-card'],
    settings: ['设置', 'settings'],
    more: ['更多', 'ellipsis'],
  };
  const groupIcons = {
    expense: ['utensils', 'coffee', 'shopping-bag', 'bus', 'house', 'gamepad', 'package', 'heart-pulse', 'book-open', 'car', 'plane', 'tag', 'ellipsis'],
    income: ['briefcase', 'gift', 'laptop', 'banknote', 'piggy-bank', 'heart', 'ellipsis'],
    account: ['wallet', 'credit-card', 'message-circle', 'smartphone', 'banknote', 'piggy-bank'],
  };
  const iconNames = {
    utensils: '餐饮', coffee: '咖啡', 'shopping-bag': '购物', bus: '公交', house: '居住',
    gamepad: '娱乐', package: '日用', 'heart-pulse': '健康', 'book-open': '阅读', car: '汽车',
    plane: '旅行', tag: '标签', ellipsis: '其他', briefcase: '工作', gift: '礼物', laptop: '电脑',
    banknote: '现金', 'piggy-bank': '储蓄', heart: '爱心', wallet: '钱包', 'credit-card': '银行卡',
    'message-circle': '聊天', smartphone: '手机',
  };
  const colors = {
    '#238269': '松绿', '#438776': '青绿', '#CB7B4B': '陶橙', '#B08A37': '金棕',
    '#5A7FAF': '湖蓝', '#826DA9': '浅紫', '#BB6A80': '玫瑰', '#6B7D78': '灰绿',
  };
  const colorDefault = '#238269';
  const bankCardKinds = { debit: '借记卡', credit: '信用卡', prepaid: '预付卡' };
  const bankCardThemes = { jade: '深松绿', graphite: '石墨黑', champagne: '香槟金', ocean: '深海蓝', plum: '深梅紫' };
  const maximumBackupSize = 12 * 1024 * 1024;
  const executionModeKey = 'suishou-ai-execution-mode';
  const automaticViewActions = new Set(['set_amount_visibility', 'set_month', 'open_page']);
  const automaticAppActions = new Set([...automaticViewActions, 'remember_preference', 'rename_conversation']);
  const pageState = {
    page: 'chat', month: L.month(), hidden: false, filters: defaultFilters(),
    reportType: 'expense', ledgerLimit: 60, detailLimit: 60, accountId: '',
  };
  let realState;
  let storedState = null;
  let demoState = null;
  let realUndo = null;
  let demoUndo = null;
  let executionMode = 'auto';
  let storageIssue = '';
  let toastTimer;
  let dialogSubmit;
  let dialogReturnFocus;
  let nativeFilePending = false;
  let connectionTest;
  const memories = window.LedgerAIMemory.create({ isDemo: () => Boolean(demoState) });
  const chat = window.LedgerChat.create({
    state, applyPlan, getSettings, refresh: render, isVisible: () => pageState.page === 'chat', openSettings: connectionDialog,
    openModels: modelsDialog, openMemory: memoryDialog, getMemories: memories.payload, toast: showToast,
    getExecutionMode, setExecutionMode, autoExecutePlan, undoExecution, canUndoExecution,
  });

  try {
    storedState = L.load();
    realState = storedState || L.empty();
    const frame = storedState && L.readAssistantUndo(storedState);
    if (frame) realUndo = { frame, ledger: realState };
  } catch (error) {
    realState = L.empty();
    storageIssue = error.message;
  }
  try {
    if (localStorage.getItem(executionModeKey) === 'preview') executionMode = 'preview';
    pageState.hidden = localStorage.getItem('suishou-amounts-hidden') === 'yes';
  } catch {
    // Amount visibility is a convenience preference and can still be used for this session.
  }

  function defaultFilters() {
    return { type: '', categoryId: '', accountId: '', query: '', from: '', to: '', allMonths: false };
  }

  function state() {
    return demoState || realState;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
  }

  function icon(name) {
    const token = name === 'home' ? 'house' : String(name);
    const glyph = /^[a-z0-9-]+$/.test(token) ? token : 'ellipsis';
    return `<i class="icon icon-${glyph}" aria-hidden="true"></i>`;
  }

  function color(value) {
    return /^#[a-f\d]{6}$/i.test(value) ? value : colorDefault;
  }

  function money(fen) {
    return pageState.hidden ? '•••••' : L.money(fen);
  }

  function amountValue(fen) {
    return fen === undefined ? '' : (fen / 100).toFixed(2);
  }

  function monthLabel(value) {
    const [year, month] = value.split('-');
    return `${year} 年 ${Number(month)} 月`;
  }

  function dayLabel(date, includeYear = false) {
    const [year, month, day] = date.split('-');
    return `${includeYear ? `${year}年` : ''}${Number(month)}月${Number(day)}日`;
  }

  function idOf(list, id) {
    return list.find((item) => item.id === id);
  }

  function commit(next, frame = null) {
    if (demoState) {
      demoState = next;
      demoUndo = frame ? { frame, ledger: demoState } : null;
      return;
    }
    if (storageIssue) throw new Error('本地账本无法读取，请先在设置中恢复一份正常的备份。');
    storedState = L.save(next, storedState, frame);
    realState = storedState;
    realUndo = frame ? { frame, ledger: realState } : null;
  }

  function showToast(message, error = false) {
    clearTimeout(toastTimer);
    toast.classList.toggle('is-error', error);
    toast.innerHTML = `${icon(error ? 'circle-alert' : 'check')}<span>${esc(message)}</span>`;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 6500 : 3300);
  }

  function actionButton(label, action, glyph, variant = 'secondary', extra = '') {
    return `<button type="button" class="button ${variant}" data-action="${action}" ${extra}>${glyph ? icon(glyph) : ''}<span>${label}</span></button>`;
  }

  function pageButton(label, page, glyph, variant = 'text') {
    return `<button type="button" class="button ${variant}" data-page="${page}"><span>${label}</span>${glyph ? icon(glyph) : ''}</button>`;
  }

  function submenuBack(label, page, extra = '') {
    return `<button type="button" class="button text small submenu-back ${extra}" data-page="${page}">${icon('chevron-left')}<span>${label}</span></button>`;
  }

  function iconButton(label, action, glyph, extra = '') {
    return `<button type="button" class="icon-button" data-action="${action}" aria-label="${label}" title="${label}" ${extra}>${icon(glyph)}</button>`;
  }

  function heading(title, description, actions = '') {
    return `<div class="page-heading"><div><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div>${actions ? `<div class="heading-actions">${actions}</div>` : ''}</div>`;
  }

  function cardHead(title, description = '', actions = '') {
    return `<header class="card-head"><div><h2>${title}</h2>${description ? `<p>${description}</p>` : ''}</div>${actions}</header>`;
  }

  function empty(glyph, title, description, actions = '') {
    return `<div class="empty-state"><span class="empty-icon">${icon(glyph)}</span><strong>${title}</strong>${description ? `<p>${description}</p>` : ''}${actions}</div>`;
  }

  function renderChrome() {
    const isChat = pageState.page === 'chat';
    document.documentElement.classList.toggle('is-chat-route', isChat);
    const navItem = (key, mobile = false) => {
      const [label, glyph] = pages[key];
      const active = key === pageState.page || (key === 'accounts' && pageState.page === 'accountDetail')
        || (key === 'more' && ['reports', 'budgets', 'settings'].includes(pageState.page));
      return `<button type="button" class="${mobile ? 'mobile-nav-item' : 'nav-item'}${active ? ' is-active' : ''}" data-page="${key}" ${active ? 'aria-current="page"' : ''}>${icon(glyph)}<span>${label}</span></button>`;
    };
    document.querySelector('#side-nav').innerHTML = `
      <div class="nav-group">${navItem('chat')}</div>
      <div class="nav-group">${['home', 'ledger', 'reports', 'budgets', 'accounts', 'settings'].map((key) => navItem(key)).join('')}</div>`;
    document.querySelector('#mobile-nav').innerHTML = `
      ${navItem('home', true)}${navItem('ledger', true)}
      <button type="button" class="mobile-add chat-home-link${isChat ? ' is-active' : ''}" data-page="chat" ${isChat ? 'aria-current="page"' : ''}><span class="mobile-add-icon">${icon('sparkles')}</span><span>对话</span></button>
      ${navItem('accounts', true)}${navItem('more', true)}`;
    const account = pageState.page === 'accountDetail' ? idOf(state().accounts, pageState.accountId) : null;
    document.querySelector('#breadcrumb').innerHTML = account
      ? `<span>账户 / ${esc(account.name)}</span>` : `<span>${pages[pageState.page][0]}</span>`;
    const showMonth = ['home', 'ledger', 'reports', 'budgets', 'accountDetail'].includes(pageState.page);
    const monthControl = showMonth ? `<div class="month-control" aria-label="账本月份">
      ${iconButton('上个月', 'previous-month', 'chevron-left')}
      <button type="button" class="month-display" data-action="choose-month" aria-label="切换月份，当前${monthLabel(pageState.month)}">${icon('calendar-days')}<span>${monthLabel(pageState.month)}</span>${icon('chevron-down')}</button>
      ${iconButton('下个月', 'next-month', 'chevron-right')}
    </div>` : '';
    document.querySelector('#top-actions').innerHTML = `
      ${demoState ? '<button type="button" class="sample-chip" data-action="exit-demo">退出示例</button>' : ''}
      ${monthControl}
      ${isChat ? '' : actionButton('记一笔', 'new-transaction', 'plus', 'primary desktop-add')}`;
  }

  function render(transition = false) {
    renderChrome();
    const screens = { home: homeView, ledger: ledgerView, reports: reportsView, chat: chat.view, budgets: budgetsView, accounts: accountsView, accountDetail: accountDetailView, settings: settingsView, more: moreView };
    const warning = storageIssue && !demoState ? `<div class="banner" role="alert">${icon('circle-alert')}<span>${esc(storageIssue)}</span>${pageButton('前往恢复', 'settings', 'arrow-right')}</div>` : '';
    const showBack = ['reports', 'budgets', 'accounts', 'settings'].includes(pageState.page);
    const markup = warning + (showBack ? submenuBack('更多', 'more', 'mobile-submenu-back') : '') + screens[pageState.page]();
    main.innerHTML = transition ? `<div class="page-transition">${markup}</div>` : markup;
    if (pageState.page === 'chat') chat.afterRender();
  }

  function go(page) {
    if (!Object.hasOwn(pages, page)) return;
    const changed = pageState.page !== page;
    pageState.page = page;
    render(changed);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function changeMonth(value) {
    pageState.month = value;
    pageState.ledgerLimit = 60;
    pageState.detailLimit = 60;
    pageState.filters.allMonths = false;
    pageState.filters.from = '';
    pageState.filters.to = '';
    render();
  }

  function metric(type, amount, detail) {
    return `<article class="metric-card"><span class="metric-icon ${type}">${icon(type === 'income' ? 'arrow-down-left' : 'arrow-up-right')}</span>
      <div class="metric-copy"><div class="metric-label">本月${types[type]}</div><div class="metric-value">${money(amount)}</div><div class="metric-caption">${detail}</div></div></article>`;
  }

  function homeView() {
    const book = state();
    const month = pageState.month;
    const totals = L.monthly(book, month);
    const recent = L.filterTransactions(book, { month });
    const incomeCount = recent.filter((item) => item.type === 'income').length;
    const expenseCount = recent.filter((item) => item.type === 'expense').length;
    const hiddenLabel = pageState.hidden ? '显示金额' : '隐藏金额';
    const sampleAction = !demoState && !book.transactions.length && !storageIssue ? actionButton('查看示例', 'start-demo', 'sparkles', 'secondary small') : '';
    return `
      ${heading('账本总览', '查看这个月的收支、结余和最近账单。', sampleAction)}
      <div class="summary-grid">
        <article class="balance-card">
          <div class="balance-title"><span>${icon('wallet')}本月结余</span>${iconButton(hiddenLabel, 'toggle-amounts', pageState.hidden ? 'eye-off' : 'eye', `aria-pressed="${pageState.hidden}"`)}</div>
          <div class="balance-amount">${money(totals.balance)}</div>
          <div class="balance-footer"><span>${icon('calendar-days')}${monthLabel(month)}</span><span>${recent.length} 笔记账</span></div>
        </article>
        ${metric('income', totals.income, `${incomeCount} 笔收入记录`)}
        ${metric('expense', totals.expense, `${expenseCount} 笔支出记录`)}
      </div>
      <div class="analytics-grid">
        ${trendCard()}
        ${breakdownCard('expense')}
      </div>
      <section class="card recent-card">
        ${cardHead('最近记账', '', pageButton('全部明细', 'ledger', 'arrow-right'))}
        ${recent.length ? `<div class="ledger-list">${recent.slice(0, 4).map((item) => ledgerRow(item)).join('')}</div>` : empty('receipt', '这个月还没有记录', '添加一笔收支，账单会出现在这里。', actionButton('记一笔', 'new-transaction', 'plus', 'secondary small'))}
      </section>`;
  }

  function trendCard() {
    const points = L.trend(state(), pageState.month, 6);
    const max = Math.max(0, ...points.map((point) => Math.max(point.income, point.expense)));
    const scale = max ? Math.pow(10, Math.floor(Math.log10(max / 4))) : 100;
    const step = max ? Math.ceil(max / (scale * 4)) * scale : 25000;
    const axis = [4, 3, 2, 1, 0].map((tick) => `<span>${pageState.hidden ? '···' : compactYuan(tick * step)}</span>`).join('');
    const groups = points.map((point) => {
      const label = `${Number(point.month.slice(5))}月`;
      const description = `${monthLabel(point.month)}，收入 ${money(point.income)}，支出 ${money(point.expense)}`;
      const height = (value) => value ? (pageState.hidden ? 0 : Math.max(2, value * 25 / step)) : 0;
      return `<button class="bar-group${point.month === pageState.month ? ' is-current' : ''}" type="button" data-action="chart-month" data-value="${point.month}" aria-label="${description}" title="${description}">
        <span class="bar-pair"><span class="bar income" style="--height:${height(point.income)}%"></span><span class="bar expense" style="--height:${height(point.expense)}%"></span></span>
        <span class="bar-label">${label}</span></button>`;
    }).join('');
    const legend = '<div class="legend" aria-label="图例"><span><i class="income"></i>收入</span><span><i class="expense"></i>支出</span></div>';
    return `<section class="card trend-card">${cardHead('收支趋势', '最近 6 个月', legend)}
      <div class="bar-chart" aria-label="近六个月收支柱状图"><div class="chart-axis" aria-hidden="true">${axis}</div><div class="plot"><div class="plot-grid" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div><div class="bar-groups">${groups}</div></div></div>
      ${!max ? '<div class="chart-note">记下收支后，可在这里比较各月金额。</div>' : ''}
    </section>`;
  }

  function compactYuan(fen) {
    const yuan = fen / 100;
    if (yuan >= 100000000) return `${Number((yuan / 100000000).toFixed(1))}亿`;
    if (yuan >= 10000) return `${Number((yuan / 10000).toFixed(1))}万`;
    return String(Number(yuan.toFixed(2)));
  }

  function breakdownCard(type, showAll = false) {
    const breakdown = L.breakdown(state(), pageState.month, type);
    const total = breakdown.reduce((sum, item) => sum + item.amount, 0);
    const rows = breakdown.map((item) => {
      const category = idOf(state().categories, item.categoryId);
      return { ...item, name: category?.name ?? '其他', color: color(category?.color) };
    });
    const visible = showAll || rows.length <= 6 ? rows : rows.slice(0, 5).concat({
      name: '其余分类', amount: rows.slice(5).reduce((sum, item) => sum + item.amount, 0), color: '#9BAAA3',
    });
    let offset = 0;
    const stops = visible.map((item) => {
      const start = offset;
      offset += item.amount / total * 100;
      return `${item.color} ${start.toFixed(3)}% ${Math.min(100, offset).toFixed(3)}%`;
    });
    const chartStyle = total && !pageState.hidden ? ` style="background:conic-gradient(${stops.join(',')})"` : '';
    const legend = visible.map((item) => {
      const num = pageState.hidden ? '•••••' : `${(item.amount / total * 100).toFixed(0)}%`;
      const values = `<span class="color-dot" style="--item-color:${item.color}"></span><span>${esc(item.name)}</span><strong>${num}</strong>`;
      return item.categoryId ? `<button class="category-row" type="button" data-action="category-ledger" data-value="${esc(item.categoryId)}" aria-label="查看${esc(item.name)}明细，${money(item.amount)}">${values}</button>` : `<div class="category-row">${values}</div>`;
    }).join('');
    return `<section class="card breakdown-card">
      ${cardHead(`${types[type]}构成`, '按分类统计', showAll ? '' : pageButton('查看统计', 'reports', 'arrow-right'))}
      <div class="breakdown-body"><div class="donut"${chartStyle} role="img" aria-label="${types[type]}构成，合计${money(total)}"><div class="donut-inner"><span>总${types[type]}</span><strong>${money(total)}</strong></div></div>
      <div class="category-list">${legend || `<p class="muted">本月暂无${types[type]}记录</p>`}</div></div>
    </section>`;
  }

  function ledgerRow(item, withDate = true, perspectiveAccount = '') {
    const book = state();
    const category = idOf(book.categories, item.categoryId);
    const account = idOf(book.accounts, item.accountId);
    const destination = idOf(book.accounts, item.toAccountId);
    const isTransfer = item.type === 'transfer';
    const name = isTransfer ? '账户转账' : category?.name ?? types[item.type];
    const accountText = isTransfer ? `${account?.name ?? '账户'} → ${destination?.name ?? '账户'}` : account?.name ?? '';
    const title = item.note || name;
    const details = [item.note ? name : '', accountText].filter(Boolean).join(' · ');
    const incoming = isTransfer ? item.toAccountId === perspectiveAccount : item.type === 'income';
    const showDirection = !isTransfer || perspectiveAccount;
    const prefix = pageState.hidden || !showDirection ? '' : incoming ? '+' : '−';
    const valueClass = !showDirection ? 'neutral' : incoming ? 'positive' : 'negative';
    return `<button type="button" class="ledger-row" data-action="edit-transaction" data-value="${esc(item.id)}">
      <span class="entry-icon" style="--item-color:${color(category?.color ?? '#5A7FAF')}">${icon(isTransfer ? 'arrow-left-right' : category?.icon ?? 'receipt')}</span>
      <span class="entry-main"><strong>${esc(title)}</strong><small>${esc(details)}</small></span>
      ${withDate ? `<span class="entry-date">${dayLabel(item.date)}</span>` : ''}
      <strong class="entry-amount ${valueClass}">${prefix}${money(item.amount)}</strong>
    </button>`;
  }

  function ledgerView() {
    const book = state();
    const filters = pageState.filters;
    const categories = book.categories.filter((item) => !filters.type || item.type === filters.type);
    const tab = (value, label) => `<button type="button" class="tab${filters.type === value ? ' is-active' : ''}" data-action="ledger-type" data-value="${value}" aria-pressed="${filters.type === value}">${label}</button>`;
    const advanced = Boolean(filters.allMonths || filters.from || filters.to);
    return `
      ${heading('账单明细', '搜索、筛选或编辑已记录的账单。', actionButton('记一笔', 'new-transaction', 'plus', 'primary small'))}
      <section class="card ledger-card" aria-label="账单列表">
        <div class="list-toolbar">
          <div class="tabs" aria-label="账单类型">${tab('', '全部')}${Object.entries(types).map(([value, label]) => tab(value, label)).join('')}</div>
          <label class="search-box">${icon('search')}<input id="ledger-search" type="search" name="query" aria-label="搜索账单" placeholder="搜索备注、分类或账户" value="${esc(filters.query)}"></label>
        </div>
        <div class="filters">
          <label class="field"><span>分类</span><select data-filter="categoryId">${options(categories, filters.categoryId, '全部分类')}</select></label>
          <label class="field"><span>账户</span><select data-filter="accountId">${accountOptions(book.accounts, filters.accountId, '全部账户')}</select></label>
          ${actionButton(advanced ? '日期已筛选' : '日期范围', 'ledger-dates', 'calendar-days', 'secondary small')}
          ${filters.categoryId || filters.accountId || filters.type || filters.query || advanced ? actionButton('清除筛选', 'clear-filters', 'x', 'text small') : ''}
        </div>
        <div id="ledger-results">${ledgerResults()}</div>
      </section>`;
  }

  function ledgerResults() {
    const filters = pageState.filters;
    const items = L.filterTransactions(state(), { ...filters, month: filters.allMonths ? '' : pageState.month });
    const visible = items.slice(0, pageState.ledgerLimit);
    const grouped = [];
    for (const item of visible) {
      const last = grouped[grouped.length - 1];
      if (last && last.date === item.date) last.items.push(item);
      else grouped.push({ date: item.date, items: [item] });
    }
    const customRange = [filters.from && dayLabel(filters.from, true), filters.to && dayLabel(filters.to, true)].filter(Boolean).join(' – ');
    const range = filters.from && !filters.to ? `${customRange}起` : filters.to && !filters.from ? `截至${customRange}` : customRange;
    const label = filters.allMonths ? range || '全部月份' : monthLabel(pageState.month);
    const rows = grouped.map((group) => `<h3 class="date-divider">${dayLabel(group.date, filters.allMonths)}</h3>${group.items.map((item) => ledgerRow(item, false, filters.accountId)).join('')}`).join('');
    return `<div class="list-meta" aria-live="polite"><span>${label}</span><span>共 ${items.length} 笔</span></div>
      ${visible.length ? `<div class="ledger-list">${rows}</div>` : empty('receipt', '没有符合条件的账单', '可以调整筛选条件，或添加一笔新的记录。')}
      ${items.length > visible.length ? `<div class="list-more">${actionButton('加载更多', 'load-more', 'chevron-down', 'secondary')}</div>` : ''}`;
  }

  function options(items, selected = '', placeholder = '') {
    return `${placeholder ? `<option value="">${esc(placeholder)}</option>` : ''}${items.map((item) => {
      const decoration = item.icon ? ` data-icon="${esc(item.icon)}" data-color="${color(item.color)}"` : '';
      return `<option value="${esc(item.id)}"${item.id === selected ? ' selected' : ''}${decoration}>${esc(item.name)}</option>`;
    }).join('')}`;
  }

  function accountOptions(accounts, selected = '', placeholder = '') {
    return options(accounts.map((account) => ({ id: account.id,
      name: account.card?.last4 ? `${account.name} · ${account.card.last4}` : account.name,
      icon: account.card ? 'credit-card' : account.icon, color: account.color,
    })), selected, placeholder);
  }

  function reportsView() {
    const totals = L.monthly(state(), pageState.month);
    const reportType = pageState.reportType;
    const tab = (type) => `<button type="button" class="tab${reportType === type ? ' is-active' : ''}" data-action="report-type" data-value="${type}" aria-pressed="${reportType === type}">${types[type]}</button>`;
    const categoryRows = L.breakdown(state(), pageState.month, reportType).map((item) => {
      const category = idOf(state().categories, item.categoryId);
      return `<button type="button" class="ledger-row" data-action="category-ledger" data-value="${esc(item.categoryId)}"><span class="entry-icon" style="--item-color:${color(category?.color)}">${icon(category?.icon ?? 'tag')}</span><span class="entry-main"><strong>${esc(category?.name ?? '其他')}</strong><small>${item.count} 笔</small></span><strong class="entry-amount neutral">${money(item.amount)}</strong>${icon('chevron-right')}</button>`;
    }).join('');
    return `
      ${heading('收支统计', '回顾每月变化，按分类查看资金流向。', `<div class="tabs" aria-label="统计类型">${tab('expense')}${tab('income')}</div>`)}
      <div class="section-grid report-metrics">
        ${metric('income', totals.income, monthLabel(pageState.month))}
        ${metric('expense', totals.expense, monthLabel(pageState.month))}
      </div>
      <div class="analytics-grid">${trendCard()}${breakdownCard(reportType, true)}</div>
      <section class="card recent-card">${cardHead(`${types[reportType]}分类排行`, '点选分类查看账单')}${categoryRows ? `<div class="ledger-list">${categoryRows}</div>` : empty('chart-pie', '暂无分类统计', '添加记录后，这里会显示各分类的金额与笔数。')}</section>`;
  }

  function budgetProgress(title, limit, spent, glyph, shade, target = '') {
    const remaining = limit - spent;
    const percentage = limit ? Math.round(spent * 100 / limit) : 0;
    const ratio = pageState.hidden ? 0 : Math.min(100, percentage);
    const figures = limit ? `${money(spent)} <span>/ ${money(limit)}</span>` : `${money(spent)} <span>已支出</span>`;
    const updateLabel = limit ? '编辑' : '设置';
    return `<article class="card budget-card${limit && remaining < 0 ? ' is-over' : ''}">
      <header class="card-head"><div class="budget-heading"><span class="entry-icon" style="--item-color:${color(shade)}">${icon(glyph)}</span><div><h2>${esc(title)}</h2><p>${limit ? (remaining < 0 ? `已超出 ${money(-remaining)}` : `剩余 ${money(remaining)}`) : '尚未设置预算'}</p></div></div>${actionButton(updateLabel, 'edit-budget', 'pencil', 'text small', `data-value="${esc(target)}"`)}</header>
      <div class="budget-figures"><strong>${figures}</strong>${limit && !pageState.hidden ? `<span>${percentage}%</span>` : ''}</div>
      <div class="progress-track" role="progressbar" aria-label="${esc(title)}使用进度" aria-valuenow="${ratio}" aria-valuemin="0" aria-valuemax="100"><div class="progress-fill" style="--progress:${ratio}%;--item-color:${color(shade)}"></div></div>
    </article>`;
  }

  function budgetsView() {
    const status = L.budgetStatus(state(), pageState.month);
    const detailed = status.categories.map((item) => {
      const category = idOf(state().categories, item.categoryId);
      return budgetProgress(category?.name ?? '分类预算', item.limit, item.spent, category?.icon ?? 'tag', category?.color, item.categoryId);
    }).join('');
    return `
      ${heading('月度预算', '为整月或单个支出分类设定额度。', actionButton('添加分类预算', 'new-category-budget', 'plus', 'primary small'))}
      ${budgetProgress('全月总预算', status.total, status.spent, 'target', colorDefault)}
      <div class="settings-heading"><h2>分类预算</h2></div>
      ${detailed ? `<div class="section-grid">${detailed}</div>` : `<div class="card">${empty('target', '暂无分类预算', '可以单独为餐饮、购物等分类设定额度。', actionButton('添加分类预算', 'new-category-budget', 'plus', 'secondary small'))}</div>`}`;
  }

  function accountsView() {
    const book = state();
    const balances = L.accountBalances(book);
    const total = Object.values(balances).reduce((sum, value) => sum + value, 0);
    const bankCards = book.accounts.filter((account) => account.card);
    const wallets = book.accounts.filter((account) => !account.card);
    const cardSection = bankCards.length
      ? `<div class="bank-card-grid">${bankCards.map((account) => bankCardAccount(account, balances[account.id] ?? 0)).join('')}</div>`
      : `<div class="card">${empty('credit-card', '还没有添加银行卡', '为每张卡建立独立账单，也可以把原有银行卡账户升级成一张卡。', actionButton('添加银行卡', 'new-bank-card', 'plus', 'secondary small'))}</div>`;
    const cards = wallets.map((account) => `<article class="card account-card">
      <header class="card-head"><div class="budget-heading"><span class="entry-icon" style="--item-color:${color(account.color)}">${icon(account.icon)}</span><h2>${esc(account.name)}</h2></div>${iconButton(`编辑${esc(account.name)}`, 'edit-account', 'pencil', `data-value="${esc(account.id)}"`)}</header>
      <div class="account-balance"><span>当前余额</span><strong>${money(balances[account.id] ?? 0)}</strong></div>
      <div class="line-footer"><span>期初 ${money(account.openingBalance)}</span>${actionButton('看明细', 'open-account', 'arrow-right', 'text small', `data-value="${esc(account.id)}"`)}</div>
    </article>`).join('');
    return `
      ${heading('账户余额', '银行卡、现金和支付账户各自记账。', `${actionButton('添加银行卡', 'new-bank-card', 'credit-card', 'primary small')}${actionButton('添加账户', 'new-account', 'plus', 'secondary small')}`)}
      <div class="card account-total"><div><span>账户合计</span><strong>${money(total)}</strong></div>${actionButton('账户转账', 'new-transfer', 'arrow-left-right', 'secondary small')}</div>
      <section class="bank-cards-section" aria-labelledby="bank-cards-title"><div class="settings-heading"><h2 id="bank-cards-title">银行卡</h2></div>${cardSection}</section>
      ${cards ? `<section aria-labelledby="wallets-title"><div class="settings-heading"><h2 id="wallets-title">其他账户</h2></div><div class="account-grid">${cards}</div></section>` : ''}`;
  }

  function bankCardFace(card) {
    const theme = Object.hasOwn(bankCardThemes, card.theme) ? card.theme : 'jade';
    const kind = bankCardKinds[card.kind] || '银行卡';
    const issuer = esc(card.issuer || '发卡银行');
    const name = esc(card.name || kind);
    const tier = esc(card.tier || kind);
    const hasLast4 = /^\d{4}$/.test(card.last4);
    const digits = hasLast4 ? esc(card.last4) : '••••';
    const network = esc(card.network || '');
    return `<div class="bank-card-face theme-${theme}">
      <div class="bank-card-topline"><div class="bank-card-issuer">${icon('banknote')}<strong>${issuer}</strong></div><span class="bank-card-tier">${tier}</span></div>
      <div class="bank-card-name">${name}</div>
      <div class="bank-card-bottomline"><span class="bank-card-chip" aria-hidden="true"></span><span class="bank-card-last4" aria-label="${hasLast4 ? `尾号${digits}` : '未设置尾号'}">•••• ${digits}</span>${network ? `<span class="bank-card-network">${network}</span>` : ''}</div>
    </div>`;
  }

  function bankCardBalance(account, balance) {
    const credit = account.card.kind === 'credit';
    const due = credit && balance < 0;
    return `<div class="bank-card-balance"><span>${due ? '账本欠款' : '账本余额'}</span><strong>${money(due ? -balance : balance)}</strong></div>`;
  }

  function bankCardAccount(account, balance) {
    const ref = `data-value="${esc(account.id)}"`;
    const kind = bankCardKinds[account.card.kind];
    return `<article class="card bank-card-account">
      ${bankCardFace(account.card)}
      <div class="bank-card-info"><div class="bank-card-meta"><h3>${esc(account.name)}</h3><span>${kind}</span></div>${bankCardBalance(account, balance)}</div>
      <div class="card-account-actions">
        ${actionButton('卡片账单', 'open-account', 'list', 'text small', ref)}
        ${actionButton('记一笔', 'new-account-entry', 'plus', 'secondary small', ref)}
        ${iconButton(`编辑${esc(account.name)}`, 'edit-account', 'pencil', ref)}
      </div>
    </article>`;
  }

  function accountDetailView() {
    const book = state();
    const account = idOf(book.accounts, pageState.accountId);
    if (!account) return accountsView();
    const balance = L.accountBalances(book)[account.id] ?? 0;
    const period = pageState.month;
    const entries = L.filterTransactions(book, { month: period, accountId: account.id });
    const ref = `data-value="${esc(account.id)}"`;
    const visible = entries.slice(0, pageState.detailLimit);
    const { incoming, outgoing } = entries.reduce((totals, item) => {
      const isIncoming = item.type === 'income' || item.toAccountId === account.id;
      totals[isIncoming ? 'incoming' : 'outgoing'] += item.amount;
      return totals;
    }, { incoming: 0, outgoing: 0 });
    const card = account.card;
    const billing = card?.kind === 'credit' ? bankCardCreditMeta(card, balance) : '';
    const cardSummary = card ? `<div class="account-detail-identity">${bankCardFace(card)}
      <div class="card bank-card-credit">${bankCardBalance(account, balance)}<small>${bankCardKinds[card.kind]} · 期初 ${money(account.openingBalance)}</small>${billing}</div></div>`
      : `<div class="card account-total"><div><span>账本余额</span><strong>${money(balance)}</strong></div><span>期初 ${money(account.openingBalance)}</span></div>`;
    const summaryMetric = (title, value, glyph) => `<article class="metric-card"><span class="metric-icon ${glyph === 'arrow-down-left' ? 'income' : 'expense'}">${icon(glyph)}</span><div class="metric-copy"><div class="metric-label">${title}</div><div class="metric-value">${money(value)}</div></div></article>`;
    const repay = card?.kind === 'credit' ? actionButton('还款', 'repay-card', 'arrow-left-right', 'secondary small', ref) : '';
    return `<section class="account-detail">
      ${submenuBack('全部账户', 'accounts')}
      ${heading(esc(account.name), `账户账单 · ${monthLabel(period)}`, `${actionButton('记一笔', 'new-account-entry', 'plus', 'primary small', ref)}${repay}${actionButton('编辑', 'edit-account', 'pencil', 'secondary small', ref)}`)}
      ${cardSummary}
      <div class="account-detail-metrics">${summaryMetric('本月入账', incoming, 'arrow-down-left')}${summaryMetric('本月出账', outgoing, 'arrow-up-right')}</div>
      <section class="card recent-card">
        ${cardHead('账户流水', `本月共 ${entries.length} 笔`, actionButton('筛选历史账单', 'account-ledger', 'search', 'text small', ref))}
        ${visible.length ? `<div class="ledger-list">${visible.map((item) => ledgerRow(item, true, account.id)).join('')}</div>` : empty('receipt', '这个月还没有账单', '记到此账户的收支和转账会显示在这里。')}
        ${entries.length > visible.length ? `<div class="list-more">${actionButton('加载更多', 'load-more-account', 'chevron-down', 'secondary')}</div>` : ''}
      </section>
    </section>`;
  }

  function bankCardCreditMeta(card, balance) {
    const limit = card.creditLimit ? `<span>信用额度 ${money(card.creditLimit)}</span><span>估算剩余额度 ${money(Math.max(0, card.creditLimit + Math.min(0, balance)))}</span>` : '';
    const dates = `${card.statementDay ? `<span>账单日 ${card.statementDay} 日</span>` : ''}${card.dueDay ? `<span>还款日 ${card.dueDay} 日</span>` : ''}`;
    return limit || dates ? `<div class="bank-card-credit-lines">${limit}${dates}</div>` : '';
  }

  function settingsRow(glyph, title, detail, action, options = {}) {
    const attr = options.page ? `data-page="${options.page}"` : `data-action="${action}"`;
    return `<button type="button" class="settings-row" ${attr}${options.disabled ? ' disabled' : ''}><span class="entry-icon">${icon(glyph)}</span><span class="entry-main"><strong>${title}</strong><small>${detail}</small></span>${icon('chevron-right')}</button>`;
  }

  function moreView() {
    return `${heading('更多', '管理账本、账户和应用偏好。')}
      <section class="card section-card" aria-label="账本管理">
        ${cardHead('账本管理')}
        <div class="settings-list">
        ${settingsRow('notebook-pen', '手动记一笔', '打开收入、支出和转账表单', 'new-transaction')}
        ${settingsRow('chart-no-axes-combined', '收支统计', '查看分类排行和月度趋势', '', { page: 'reports' })}
        ${settingsRow('target', '月度预算', '设置额度并查看剩余', '', { page: 'budgets' })}
        ${settingsRow('wallet', '账户余额', '银行卡、独立账单和账户转账', '', { page: 'accounts' })}
        ${settingsRow('settings', '设置', '分类管理、备份和导出', '', { page: 'settings' })}
        </div>
      </section>`;
  }

  function settingsView() {
    const locked = Boolean(demoState || storageIssue);
    return `${heading('设置', '管理记账分类和本地数据。')}
      <div class="section-grid">
        <section class="card section-card">${cardHead('账本偏好')}
          <div class="settings-list">
            ${settingsRow('tags', '分类管理', '新增或编辑收支分类', 'manage-categories')}
            ${settingsRow('sparkles', 'AI 接入设置', '管理模型和深度思考设置', 'ai-settings')}
            ${settingsRow('bookmark', '助手记忆', '查看、编辑或暂停使用记账习惯', 'ai-memory')}
            ${settingsRow('shield-check', 'AI 执行权限', executionMode === 'auto' ? '自动执行可撤销的账本操作，点按切换' : '先显示变更预览，点按切换', 'toggle-ai-execution')}
            ${settingsRow(pageState.hidden ? 'eye-off' : 'eye', '金额显示', pageState.hidden ? '当前已隐藏，点按显示' : '当前已显示，点按隐藏', 'toggle-amounts')}
            ${settingsRow('sparkles', demoState ? '退出示例账本' : '查看示例账本', '可以独立体验记账、预算和图表', demoState ? 'exit-demo' : 'start-demo')}
          </div>
        </section>
        <section class="card section-card">${cardHead('备份与导出')}
          <div class="settings-list">
            ${settingsRow('download', '备份账本', '保存完整 JSON，适合换机或恢复', 'export-backup', { disabled: locked })}
            ${settingsRow('folder-open', '恢复备份', '从智账的 JSON 备份恢复', 'import-backup')}
            ${settingsRow('file-spreadsheet', '导出全部账单', '保存 CSV，可用表格软件打开', 'export-csv', { disabled: locked })}
          </div>
        </section>
      </div>
      <div class="side-note settings-note">${icon('shield-check')}<span>数据保存在这台设备。换机可用 JSON 备份迁移。</span></div>`;
  }

  function openDialog({ title, description = '', body, submitLabel = '', onSubmit, actions = '', primary = 'primary' }) {
    connectionTest?.abort();
    if (!dialog.open) dialogReturnFocus = document.activeElement;
    dialogSubmit = onSubmit;
    const closeButton = actionButton(submitLabel ? '取消' : '完成', 'close-dialog', '', 'secondary');
    const submit = submitLabel ? `<button type="submit" class="button ${primary}">${submitLabel}</button>` : '';
    dialog.innerHTML = `<form id="dialog-form" novalidate>
      <header class="dialog-head"><div><h2 id="dialog-title">${esc(title)}</h2>${description ? `<p>${esc(description)}</p>` : ''}</div>${iconButton('关闭', 'close-dialog', 'x')}</header>
      <div class="dialog-body">${body}<p class="field-error" role="alert" hidden></p></div>
      <footer class="dialog-actions">${actions}${closeButton}${submit}</footer>
    </form>`;
    if (!dialog.open) {
      dialog.showModal();
    } else {
      dialog.scrollTop = 0;
      dialog.querySelector('.dialog-head button').focus();
    }
    if (onSubmit && matchMedia('(pointer: fine)').matches) {
      dialog.querySelector('[data-autofocus]')?.focus({ preventScroll: true });
    }
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  function showDialogError(message) {
    const error = dialog.querySelector('.field-error');
    error.textContent = message;
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  }

  dialog.addEventListener('close', () => {
    connectionTest?.abort();
    dialogSubmit = undefined;
    if (dialogReturnFocus?.isConnected) dialogReturnFocus.focus({ preventScroll: true });
    dialogReturnFocus = undefined;
  });

  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!dialogSubmit) return;
    try {
      dialogSubmit(new FormData(event.target));
    } catch (error) {
      showDialogError(error.message);
    }
  });

  function finish(message) {
    closeDialog();
    render();
    showToast(message);
  }

  function confirmAction(title, message, label, perform) {
    openDialog({
      title, body: `<p>${esc(message)}</p>`, submitLabel: label, primary: 'danger',
      onSubmit: perform,
    });
  }

  function modelsDialog() {
    const current = connection.read();
    const profiles = connection.listProfiles();
    const rows = profiles.map((profile) => {
      const value = esc(profile.id);
      const active = profile.id === current.id;
      const provider = connection.iconFor(profile);
      const mark = provider.src ? `<img class="provider-icon provider-icon--${provider.id}" src="${provider.src}" alt="">` : icon('sparkles');
      const detail = [profile.name !== profile.model ? profile.model : '', new URL(profile.endpoint).host,
        profile.configured ? '' : '待配置密钥'].filter(Boolean).join(' · ');
      return `<li class="ai-model-row${active ? ' is-selected' : ''}">
        <button type="button" class="ai-model-choice" data-action="select-ai-model" data-value="${value}" aria-pressed="${active}">
          <span class="ai-model-icon">${mark}</span><span class="ai-item-copy"><strong>${esc(profile.name || profile.model)}</strong><small>${esc(detail)}</small></span>
          ${active ? `<span class="ai-model-current" aria-label="当前模型">${icon('check')}</span>` : ''}
        </button>${iconButton('编辑模型', 'edit-ai-model', 'pencil', `data-value="${value}"`)}
      </li>`;
    }).join('');
    openDialog({
      title: '选择模型',
      description: '新消息会发给这里选中的模型。',
      body: profiles.length ? `<ul class="ai-model-list" aria-label="已保存的模型">${rows}</ul>
        ${reasoningField(current, 'activeReasoning')}`
        : `<div class="ai-preferences-empty">${icon('sparkles')}<p>添加模型后，可在这里快速切换。</p></div>`,
      actions: actionButton('添加模型', 'add-ai-model', 'plus', 'primary'),
    });
  }

  function chooseModel(id) {
    const profile = connection.selectProfile(id);
    finish(`已切换到 ${profile.name || profile.model}`);
    if (pageState.page === 'chat') document.querySelector('[data-ai="models"]')?.focus({ preventScroll: true });
  }

  function reasoningHint(support) {
    if (!support.supported) return '此模型暂无可用的深度思考设置。';
    return support.canDisable ? '程度越高，复杂账单通常需要更长处理时间。'
      : '选择「模型默认」时，由服务决定思考程度。';
  }

  function reasoningField(settings, name = 'apiReasoning') {
    const support = connection.reasoningSupport(settings);
    const effort = settings.reasoningEffort ?? 'off';
    const options = Object.entries(connection.reasoningOptions).map(([id, text]) => {
      const label = id === 'off' && support.supported && !support.canDisable ? '模型默认' : text;
      return `<option value="${id}"${effort === id ? ' selected' : ''}>${label}</option>`;
    }).join('');
    return `<label class="field ai-reasoning-field"><span>深度思考</span>
      <select name="${name}" aria-describedby="ai-reasoning-hint"${support.supported ? '' : ' disabled'}>${options}</select>
      <small id="ai-reasoning-hint">${reasoningHint(support)}</small></label>`;
  }

  function connectionDialog(prefill = {}, profileId = connection.read().id) {
    const initialized = connection.read();
    const saved = profileId ? idOf(connection.listProfiles(), profileId) : { endpoint: initialized.endpoint, model: '', icon: 'auto' };
    if (!saved) throw new Error('此模型已移除。');
    const chosen = !profileId && !prefill.endpoint && !prefill.model ? presets.get('deepseek-flash') : null;
    const settings = { endpoint: prefill.endpoint ?? chosen?.endpoint ?? saved.endpoint,
      model: prefill.model ?? chosen?.model ?? saved.model,
      icon: prefill.icon ?? chosen?.icon ?? saved.icon, reasoningEffort: saved.reasoningEffort };
    const matched = presets.match(settings.endpoint, settings.model);
    const presetOptions = presets.list.map((item) =>
      `<option value="${esc(item.id)}"${item.id === matched?.id ? ' selected' : ''}>${esc(item.name)}</option>`).join('');
    const savedKey = connection.hasKey(settings.endpoint);
    const keyHint = savedKey ? '留空以使用此地址的密钥' : '粘贴 API 密钥';
    const keyStorage = connection.onAndroid() ? '密钥加密保存在当前设备。' : '电脑预览在刷新或关闭后会清除密钥。';
    const value = esc(profileId || '');
    openDialog({
      title: profileId ? '编辑模型' : '添加模型',
      description: '选择预设模型，填写该服务的 API 密钥。',
      body: `<label class="field"><span>模型预设</span><select name="apiPreset">${presetOptions}<option value="custom"${matched ? '' : ' selected'}>自定义服务</option></select></label>
        <label class="field"><span>API 密钥</span><input type="password" name="apiKey" placeholder="${keyHint}" maxlength="2048" autocapitalize="off" autocomplete="new-password" spellcheck="false"></label>
        ${reasoningField(settings)}
        <details class="ai-advanced-settings"${matched ? '' : ' open'}><summary>连接详情</summary>
          <div class="ai-advanced-fields">
            <label class="field"><span>显示名称</span><input name="apiName" value="${esc(saved.name || '')}" placeholder="例如 DeepSeek 日常" maxlength="40" autocomplete="off"></label>
            <label class="field"><span>API 地址</span><input type="url" name="apiEndpoint" value="${esc(settings.endpoint)}" placeholder="https://api.example.com/v1" inputmode="url" maxlength="2048" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
            <label class="field"><span>模型名称</span><input type="text" name="apiModel" value="${esc(settings.model)}" placeholder="填写服务提供的模型 ID" maxlength="160" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
            <label class="field"><span>对话图标</span><select name="apiIcon">${Object.entries(connection.providerOptions).map(([id, name]) => `<option value="${id}"${id === settings.icon ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
            <div class="provider-preview" data-provider-preview>${providerPreview(settings)}</div>
          </div>
        </details>
        <p class="connection-description">${keyStorage} 使用相同 API 地址的模型共用一把密钥。所选服务会收到对话和回答所需的数据。</p>
        ${profileId ? `<div class="connection-tools">${saved.configured ? actionButton('测试已保存配置', 'test-ai-connection', 'check', 'secondary small', `data-value="${value}"`) : ''}
          ${connection.hasKey(saved.endpoint) ? actionButton('移除密钥', 'clear-ai-key', 'shield-check', 'text small', `data-value="${value}"`) : ''}
          ${actionButton('删除模型', 'remove-ai-model', 'trash-2', 'text small', `data-value="${value}"`)}<span class="connection-test-result" role="status"></span></div>` : ''}`,
      submitLabel: '保存模型',
      actions: actionButton('模型列表', 'ai-settings', 'chevron-left', 'text small'),
      onSubmit: (values) => {
        const model = String(values.get('apiModel')).trim();
        const preset = presets.match(values.get('apiEndpoint'), model);
        const name = String(values.get('apiName')).trim() || (preset?.name ?? model).slice(0, 40);
        const current = connection.read();
        connection.saveProfile({ id: profileId || undefined, name, endpoint: values.get('apiEndpoint'), model,
          key: values.get('apiKey'), icon: values.get('apiIcon'), reasoningEffort: values.get('apiReasoning') ?? settings.reasoningEffort,
          select: !profileId || current.id === profileId });
        if (current.id && (current.id === profileId || values.get('apiKey'))) chat.settingsChanged();
        finish('模型已保存');
      },
    });
    if (typeof prefill.key === 'string') dialog.querySelector('[name="apiKey"]').value = prefill.key;
  }

  function fillModelPreset(select) {
    const form = select.form;
    const chosen = presets.get(select.value);
    const details = form.querySelector('.ai-advanced-settings');
    if (!chosen) {
      details.open = true;
      return;
    }
    const { apiEndpoint, apiModel, apiIcon, apiName, apiKey } = form.elements;
    const former = presets.match(apiEndpoint.value, apiModel.value);
    let sameEndpoint = false;
    try { sameEndpoint = connection.normalizeEndpoint(apiEndpoint.value) === chosen.endpoint; } catch { /* An unfinished address has no key binding. */ }
    if (!sameEndpoint && apiKey.value) {
      apiKey.value = '';
      showToast('已清空此前填写的密钥，请输入所选服务的密钥。');
    }
    if (apiName.value === former?.name || apiName.value === apiModel.value) apiName.value = '';
    apiEndpoint.value = chosen.endpoint;
    apiModel.value = chosen.model;
    apiIcon.value = chosen.icon;
    apiIcon.dispatchEvent(new Event('input', { bubbles: true }));
    details.open = false;
    updateProviderPreview();
  }

  function providerPreview(settings) {
    const provider = connection.iconFor(settings);
    const picture = provider.src ? `<img class="provider-icon provider-icon--${provider.id}" src="${provider.src}" alt="">` : icon('sparkles');
    return `${picture}<span>${provider.name}</span>`;
  }

  function updateProviderPreview() {
    const preview = dialog.querySelector('[data-provider-preview]');
    if (!preview) return;
    const values = new FormData(dialog.querySelector('form'));
    const settings = { endpoint: values.get('apiEndpoint'), model: values.get('apiModel'), icon: values.get('apiIcon') };
    preview.innerHTML = providerPreview(settings);
    const preset = dialog.querySelector('[name="apiPreset"]');
    const matched = presets.match(settings.endpoint, settings.model)?.id ?? 'custom';
    if (preset.value !== matched) {
      preset.value = matched;
      preset.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const support = connection.reasoningSupport(settings);
    const difficulty = dialog.querySelector('[name="apiReasoning"]');
    difficulty.disabled = !support.supported;
    const off = difficulty.querySelector('[value="off"]');
    const offLabel = support.supported && !support.canDisable ? '模型默认' : connection.reasoningOptions.off;
    if (off.textContent !== offLabel) off.textContent = offLabel;
    dialog.querySelector('#ai-reasoning-hint').textContent = reasoningHint(support);
    dialog.querySelector('[name="apiKey"]').placeholder = connection.hasKey(values.get('apiEndpoint'))
      ? '留空以使用此地址的密钥' : '粘贴 API 密钥';
  }

  async function testConnection(profileId) {
    const status = dialog.querySelector('.connection-test-result');
    const button = dialog.querySelector('[data-action="test-ai-connection"]');
    if (!status || !button) return;
    const controller = new AbortController();
    connectionTest?.abort();
    connectionTest = controller;
    button.disabled = true;
    status.textContent = '正在连接…';
    try {
      const call = connection.client(profileId || undefined);
      await call({ messages: [{ role: 'user', content: '请回复 OK，确认接口可用。' }] }, { signal: controller.signal });
      if (status.isConnected) status.textContent = '接口已响应。';
    } catch (error) {
      if (status.isConnected && error.name !== 'AbortError') status.textContent = error.message;
    } finally {
      if (connectionTest === controller) connectionTest = undefined;
      if (button.isConnected) button.disabled = false;
    }
  }

  function memoryDialog() {
    const items = memories.list();
    const rows = items.map((item) => {
      const value = esc(item.id);
      return `<li class="ai-memory-row">
        <span class="ai-item-copy">${esc(item.text)}</span>
        <div class="ai-memory-actions">
          <label class="ai-inline-toggle"><input type="checkbox" name="memoryItem" value="${value}" aria-label="使用记忆：${esc(item.text)}" ${item.enabled ? 'checked' : ''}></label>
          ${iconButton('编辑记忆', 'edit-ai-memory', 'pencil', `data-value="${value}"`)}
          ${iconButton('删除记忆', 'remove-ai-memory', 'trash-2', `data-value="${value}"`)}
        </div>
      </li>`;
    }).join('');
    openDialog({
      title: '助手记忆',
      description: demoState ? '示例账本的记忆在退出示例时清除。' : '保存常用记账习惯，让助手在新对话中也能参考。',
      body: `<label class="ai-memory-switch"><span><strong>在对话中使用记忆</strong><small>启用的记忆会随消息发送给当前选中的模型。</small></span>
        <input type="checkbox" name="memoryEnabled" ${memories.getSendEnabled() ? 'checked' : ''}></label>
        ${items.length ? `<ul class="ai-memory-list" aria-label="已保存的记忆">${rows}</ul>`
          : `<div class="ai-preferences-empty">${icon('bookmark')}<p>还没有记忆。可以添加一条，或在对话中说「记住：咖啡通常归到餐饮」。</p></div>`}`,
      actions: actionButton('添加记忆', 'add-ai-memory', 'plus', 'primary'),
    });
  }

  function editMemory(id) {
    const item = id ? idOf(memories.list(), id) : null;
    if (id && !item) throw new Error('此记忆已删除。');
    openDialog({
      title: item ? '编辑记忆' : '添加记忆',
      body: `<label class="field"><span>记账习惯</span><textarea name="memoryText" rows="3" maxlength="${window.LedgerAIMemory.maxLength}" placeholder="例如：分类解释时，先给结论，再列明细。">${esc(item?.text || '')}</textarea></label>`,
      submitLabel: '保存记忆',
      actions: actionButton('记忆列表', 'ai-memory', 'chevron-left', 'text small'),
      onSubmit: (values) => {
        memories.save({ id: item?.id, text: values.get('memoryText') });
        memoryDialog();
        showToast('记忆已保存');
      },
    });
  }

  function moneyField(label, value, placeholder = '0.00', name = 'amount') {
    return `<label class="field"><span>${label}</span><div class="amount-input"><span aria-hidden="true">¥</span><input name="${name}" value="${esc(value)}" placeholder="${placeholder}" type="text" inputmode="decimal" maxlength="18" autocomplete="off" ${name === 'amount' ? 'data-autofocus' : ''}></div></label>`;
  }

  function transactionTypeTabs(selected) {
    return Object.entries(types).map(([type, label]) => `<button type="button" class="tab${selected === type ? ' is-active' : ''}" data-action="transaction-type" data-value="${type}" aria-pressed="${selected === type}">${label}</button>`).join('');
  }

  function transactionFields(type, values = {}) {
    const book = state();
    const from = idOf(book.accounts, values.accountId)?.id ?? book.accounts[0].id;
    const accountLabel = type === 'transfer' ? '转出账户' : '账户';
    const categoryItems = book.categories.filter((item) => item.type === type);
    const to = idOf(book.accounts, values.toAccountId)?.id ?? '';
    const selected = idOf(categoryItems, values.categoryId)?.id ?? '';
    const related = type === 'transfer'
      ? `<label class="field"><span>转入账户</span><select name="toAccountId">${accountOptions(book.accounts.filter((account) => account.id !== from), to, '请选择账户')}</select></label>`
      : `<label class="field"><span>分类</span><select name="categoryId">${options(categoryItems, selected, '请选择分类')}</select></label>`;
    return `<label class="field"><span>${accountLabel}</span><select name="accountId">${accountOptions(book.accounts, from)}</select></label>${related}`;
  }

  function transactionDialog(existing, defaultType = 'expense', defaults = {}) {
    if (!existing && defaultType === 'transfer' && state().accounts.length < 2) {
      showToast('转账至少需要两个账户。', true);
      return;
    }
    let selectedType = existing?.type ?? defaultType;
    const today = L.today();
    const date = existing?.date ?? (L.month() === pageState.month ? today : `${pageState.month}-01`);
    openDialog({
      title: existing ? '编辑账单' : defaults.repayment ? '信用卡还款' : '记一笔',
      body: `<div class="tabs transaction-tabs" aria-label="记账类型">${transactionTypeTabs(selectedType)}</div>${moneyField('金额', amountValue(existing?.amount))}
        <div class="field-grid transaction-fields">${transactionFields(selectedType, existing ?? defaults)}</div>
        <label class="field"><span>日期</span><input type="date" name="date" value="${date}"></label>
        <label class="field"><span>备注 <small>选填</small></span><input type="text" name="note" value="${esc(existing?.note ?? defaults.note ?? '')}" placeholder="例如 午餐、工资或车费" maxlength="200"></label>`,
      submitLabel: '保存账单',
      actions: existing ? actionButton('删除', 'delete-transaction', 'trash-2', 'danger small', `data-value="${esc(existing.id)}"`) : '',
      onSubmit: (values) => {
        selectedType = dialog.querySelector('.transaction-tabs .is-active').dataset.value;
        const change = {
          id: existing?.id, type: selectedType, amount: L.parseAmount(values.get('amount')),
          date: values.get('date'), accountId: values.get('accountId'),
          categoryId: values.get('categoryId') || '', toAccountId: values.get('toAccountId') || '',
          note: values.get('note'),
        };
        commit(L.upsertTransaction(state(), change));
        if (!pageState.filters.allMonths && L.month(change.date) !== pageState.month) {
          pageState.month = L.month(change.date);
        }
        finish(existing ? '账单已更新' : '已记一笔');
      },
    });
  }

  function updateTransactionFields(type) {
    if (type === 'transfer' && state().accounts.length < 2) {
      showDialogError('转账至少需要两个账户。');
      return;
    }
    const old = Object.fromEntries(new FormData(dialog.querySelector('form')));
    dialog.querySelector('.transaction-tabs').innerHTML = transactionTypeTabs(type);
    dialog.querySelector('.transaction-fields').innerHTML = transactionFields(type, old);
    dialog.querySelector('.field-error').hidden = true;
    dialog.querySelector('.transaction-tabs .is-active').focus();
  }

  function monthDialog() {
    openDialog({
      title: '切换账本月份',
      body: `<label class="field"><span>选择月份</span><input type="month" name="month" value="${pageState.month}"></label>`,
      submitLabel: '确定',
      actions: actionButton('回到本月', 'current-month', 'calendar-days', 'text small'),
      onSubmit: (values) => { changeMonth(L.month(values.get('month'))); closeDialog(); },
    });
  }

  function datesDialog() {
    const filters = pageState.filters;
    openDialog({
      title: '日期范围', description: '按当前月份，或在全部月份中按日期筛选。',
      body: `<label class="field"><span>查找范围</span><select name="scope"><option value="month">当前月份</option><option value="all"${filters.allMonths ? ' selected' : ''}>全部月份</option></select></label>
        <div class="field-grid date-range"${filters.allMonths ? '' : ' hidden'}><label class="field"><span>起始日期</span><input type="date" name="from" value="${filters.from}"></label>
        <label class="field"><span>结束日期</span><input type="date" name="to" value="${filters.to}"></label></div>`,
      submitLabel: '应用',
      onSubmit: (values) => {
        const allMonths = values.get('scope') === 'all';
        const from = allMonths ? values.get('from') : '';
        const to = allMonths ? values.get('to') : '';
        if (from && to && from > to) throw new Error('结束日期不能早于起始日期。');
        Object.assign(filters, { allMonths, from, to });
        pageState.ledgerLimit = 60;
        closeDialog();
        render();
      },
    });
  }

  function budgetDialog(categoryId, addCategory = false) {
    const data = L.budgetStatus(state(), pageState.month);
    const category = idOf(state().categories, categoryId);
    const limit = category ? data.categories.find((item) => item.categoryId === categoryId)?.limit : data.total;
    const categories = state().categories.filter((item) => item.type === 'expense' && !data.categories.some((budget) => budget.categoryId === item.id));
    if (addCategory && !categories.length) {
      showToast('所有支出分类都已设置预算。');
      return;
    }
    openDialog({
      title: addCategory ? '添加分类预算' : category ? `编辑${category.name}预算` : '编辑全月总预算',
      description: monthLabel(pageState.month),
      body: `${addCategory ? `<label class="field"><span>选择分类</span><select name="categoryId">${options(categories, '', '请选择分类')}</select></label>` : ''}${moneyField('预算额度', amountValue(addCategory || !limit ? undefined : limit))}`,
      submitLabel: '保存预算',
      actions: !addCategory && limit ? actionButton('移除预算', 'remove-budget', 'trash-2', 'danger small', `data-value="${esc(categoryId)}"`) : '',
      onSubmit: (values) => {
        const target = addCategory ? values.get('categoryId') : categoryId;
        if (addCategory && !target) throw new Error('请选择需要设置预算的分类。');
        const amount = L.parseAmount(values.get('amount'));
        if (!amount) throw new Error('预算额度须大于零。');
        commit(L.setBudget(state(), pageState.month, amount, target));
        finish('预算已保存');
      },
    });
  }

  function appearanceFields(kind, record) {
    const currentIcon = record?.icon === 'home' ? 'house' : record?.icon ?? groupIcons[kind][0];
    const currentColor = color(record?.color);
    const icons = [...new Set([currentIcon, ...groupIcons[kind]])];
    const swatches = [...new Set([currentColor, ...Object.keys(colors)])];
    return `
      <fieldset class="option-field"><legend>图标</legend><div class="choice-grid icon-choices">${icons.map((glyph) => `<label class="choice" title="${iconNames[glyph] ?? '原图标'}"><input type="radio" name="recordIcon" value="${esc(glyph)}" aria-label="${iconNames[glyph] ?? '原图标'}" ${glyph === currentIcon ? 'checked' : ''}>${icon(glyph)}</label>`).join('')}</div></fieldset>
      <fieldset class="option-field"><legend>颜色</legend><div class="choice-grid color-choices">${swatches.map((shade) => `<label class="choice color-choice" style="--item-color:${shade}" title="${colors[shade] ?? '原颜色'}"><input type="radio" name="recordColor" value="${shade}" aria-label="${colors[shade] ?? '原颜色'}" ${shade === currentColor ? 'checked' : ''}><span class="color-dot" aria-hidden="true"></span></label>`).join('')}</div></fieldset>`;
  }

  function bankCardEditor(card, visible) {
    const kind = Object.entries(bankCardKinds).map(([value, name]) => `<option value="${value}" ${value === card?.kind ? 'selected' : ''}>${name}</option>`).join('');
    const theme = card?.theme ?? 'jade';
    const themes = Object.entries(bankCardThemes).map(([value, label]) => `<label class="card-theme-option theme-${value}" title="${label}"><input type="radio" name="cardTheme" value="${value}" aria-label="${label}" ${theme === value ? 'checked' : ''}><span class="card-theme-swatch" aria-hidden="true"></span><span>${label}</span></label>`).join('');
    return `<div class="card-editor-fields" ${visible ? '' : 'hidden'}>
      <div class="bank-card-preview" aria-label="卡面预览">${bankCardFace(card ?? { theme })}</div>
      <div class="field-grid">
        <label class="field"><span>发卡银行</span><input type="text" name="cardIssuer" maxlength="32" value="${esc(card?.issuer ?? '')}" placeholder="例如 中国银行"></label>
        <label class="field"><span>卡组织 <small>选填</small></span><input type="text" name="cardNetwork" maxlength="24" value="${esc(card?.network ?? '')}" placeholder="例如 中国银联" list="card-networks"></label>
        <label class="field"><span>卡种</span><select name="cardKind">${kind}</select></label>
        <label class="field"><span>卡等级 <small>选填</small></span><input type="text" name="cardTier" maxlength="24" value="${esc(card?.tier ?? '')}" placeholder="例如 白金卡、World Elite" list="card-tiers"></label>
        <label class="field"><span>卡产品名称 <small>选填</small></span><input type="text" name="cardName" maxlength="40" value="${esc(card?.name ?? '')}" placeholder="卡面上的产品名称"></label>
        <label class="field"><span>卡尾号 <small>选填</small></span><input type="text" name="cardLast4" inputmode="numeric" maxlength="24" autocomplete="off" value="${esc(card?.last4 ?? '')}" placeholder="只填最后四位"></label>
      </div>
      <datalist id="card-networks"><option value="中国银联"><option value="Visa"><option value="Mastercard"><option value="American Express"><option value="JCB"><option value="Discover"><option value="Diners Club"></datalist>
      <datalist id="card-tiers"><option value="普卡"><option value="金卡"><option value="白金卡"><option value="钻石卡"><option value="Signature"><option value="Infinite"><option value="World"><option value="World Elite"></datalist>
      <fieldset class="option-field"><legend>卡面颜色</legend><div class="card-theme-options">${themes}</div></fieldset>
      <div class="card-credit-fields" ${card?.kind === 'credit' ? '' : 'hidden'}>
        ${moneyField('信用额度（选填）', amountValue(card?.creditLimit || undefined), '0.00', 'cardCreditLimit')}
        <div class="field-grid">
          <label class="field"><span>账单日 <small>选填</small></span><input type="text" name="cardStatementDay" inputmode="numeric" maxlength="2" placeholder="1–31" value="${card?.statementDay || ''}"></label>
          <label class="field"><span>还款日 <small>选填</small></span><input type="text" name="cardDueDay" inputmode="numeric" maxlength="2" placeholder="1–31" value="${card?.dueDay || ''}"></label>
        </div>
      </div>
    </div>`;
  }

  function cardFormFace(values) {
    return {
      issuer: values.get('cardIssuer').trim(), network: values.get('cardNetwork').trim(),
      name: values.get('cardName').trim(), tier: values.get('cardTier').trim(), kind: values.get('cardKind'),
      last4: values.get('cardLast4').normalize('NFKC').trim(), theme: values.get('cardTheme'),
    };
  }

  function dayOfMonth(value) {
    const text = value.normalize('NFKC').trim();
    if (text === '') return 0;
    if (!/^\d{1,2}$/.test(text) || Number(text) < 1 || Number(text) > 31) {
      throw new Error('账单日和还款日请输入 1 至 31 之间的日期。');
    }
    return Number(text);
  }

  function bankCardFromForm(values) {
    const face = cardFormFace(values);
    if (face.kind !== 'credit') return face;
    const creditLimit = values.get('cardCreditLimit').trim();
    return { ...face, creditLimit: creditLimit ? L.parseAmount(creditLimit) : 0,
      statementDay: dayOfMonth(values.get('cardStatementDay')), dueDay: dayOfMonth(values.get('cardDueDay')) };
  }

  function syncBankCardEditor(form) {
    const values = new FormData(form);
    const showCard = values.get('accountMode') === 'card';
    const face = cardFormFace(values);
    form.querySelector('.card-editor-fields').hidden = !showCard;
    form.querySelector('.wallet-appearance').hidden = showCard;
    const balanceHelp = form.querySelector('.card-balance-note');
    const credit = showCard && face.kind === 'credit';
    form.querySelector('.card-credit-fields').hidden = !credit;
    balanceHelp.hidden = !credit;
    if (showCard) form.querySelector('.bank-card-preview').innerHTML = bankCardFace(face);
  }

  function accountDialog(account, addCard = false) {
    const card = account?.card;
    const isCard = Boolean(card || addCard);
    const body = `<label class="field"><span>账户类型</span><select name="accountMode"><option value="wallet">普通账户</option><option value="card" ${isCard ? 'selected' : ''}>银行卡</option></select></label>
      <label class="field"><span>账户昵称</span><input type="text" name="name" maxlength="20" placeholder="例如 日常储蓄卡" value="${esc(account?.name ?? '')}" data-autofocus></label>
      ${moneyField('期初余额', amountValue(account?.openingBalance))}
      <div class="card-balance-note" ${card?.kind === 'credit' ? '' : 'hidden'}><label><input type="checkbox" name="openingDebt"> 将期初金额记为信用卡欠款</label></div>
      <div class="wallet-appearance" ${isCard ? 'hidden' : ''}>${appearanceFields('account', account)}</div>
      ${bankCardEditor(card, isCard)}`;
    openDialog({
      title: account ? (isCard ? '编辑银行卡' : '编辑账户') : (isCard ? '添加银行卡' : '添加账户'),
      description: account ? '切换账户类型时，该账户已有的账单会保留。' : '',
      body, submitLabel: isCard ? '保存银行卡' : '保存账户',
      actions: account ? actionButton('删除', 'delete-account', 'trash-2', 'danger small', `data-value="${esc(account.id)}"`) : '',
      onSubmit: (values) => {
        const amount = values.get('amount').trim();
        const nextCard = values.get('accountMode') === 'card' ? bankCardFromForm(values) : null;
        const opening = amount ? L.parseAmount(amount, { allowNegative: true }) : 0;
        const openingBalance = nextCard?.kind === 'credit' && values.has('openingDebt') ? -Math.abs(opening) : opening;
        const next = L.upsertAccount(state(), { id: account?.id, name: values.get('name'),
          openingBalance,
          icon: nextCard ? 'credit-card' : values.get('recordIcon'),
          color: values.get('recordColor'), card: nextCard });
        commit(next);
        finish(nextCard ? '银行卡已保存' : '账户已保存');
      },
    });
  }

  function categoryManager() {
    const groups = ['expense', 'income'].map((type) => `<div class="category-manage-group"><h3>${types[type]}分类</h3>
      ${state().categories.filter((category) => category.type === type).map((category) => `<button type="button" class="settings-row" data-action="edit-category" data-value="${esc(category.id)}"><span class="entry-icon" style="--item-color:${color(category.color)}">${icon(category.icon)}</span><span class="entry-main"><strong>${esc(category.name)}</strong></span>${icon('pencil')}</button>`).join('')}
    </div>`).join('');
    openDialog({ title: '分类管理', body: groups, actions: actionButton('添加分类', 'new-category', 'plus', 'primary') });
  }

  function categoryDialog(category) {
    const kind = category?.type ?? 'expense';
    openDialog({
      title: category ? '编辑分类' : '添加分类',
      body: `<label class="field"><span>分类名称</span><input type="text" name="name" maxlength="20" placeholder="例如 通勤、稿费" value="${esc(category?.name ?? '')}" data-autofocus></label>
        ${category ? '' : '<label class="field"><span>收支类型</span><select name="categoryType"><option value="expense">支出</option><option value="income">收入</option></select></label>'}
        <div class="category-appearance">${appearanceFields(kind, category)}</div>`,
      submitLabel: '保存分类',
      actions: category ? actionButton('删除', 'delete-category', 'trash-2', 'danger small', `data-value="${esc(category.id)}"`) : '',
      onSubmit: (values) => {
        const next = L.upsertCategory(state(), { id: category?.id, name: values.get('name'), type: category?.type ?? values.get('categoryType'),
          icon: values.get('recordIcon'), color: values.get('recordColor') });
        commit(next);
        categoryManager();
      },
    });
  }

  function exportFile(extension) {
    if (storageIssue || demoState) return;
    const file = extension === 'json'
      ? { mime: 'application/json', contents: L.serializeBackup(realState), label: '备份' }
      : { mime: 'text/csv', contents: L.exportCsv(realState), label: '账单' };
    const filename = `智账-${file.label}-${L.today()}.${extension}`;
    if (typeof window.LedgerAndroid?.exportFile === 'function') {
      withNativePicker(() => window.LedgerAndroid.exportFile(filename, file.mime, file.contents));
      return;
    }
    const url = URL.createObjectURL(new Blob([file.contents], { type: file.mime }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`已导出${file.label}`);
  }

  function withNativePicker(open) {
    if (nativeFilePending) return;
    nativeFilePending = true;
    try {
      open();
    } catch {
      nativeFilePending = false;
      throw new Error('无法打开系统文件选择器。');
    }
  }

  function chooseBackup() {
    if (typeof window.LedgerAndroid?.importBackup === 'function') {
      withNativePicker(() => window.LedgerAndroid.importBackup());
    } else {
      fileInput.value = '';
      fileInput.click();
    }
  }

  function restoreBackup(text) {
    const restored = L.parseBackup(text);
    if (restored.demo) throw new Error('请选择从正式账本导出的备份。');
    const records = restored.transactions.length;
    confirmAction('恢复账本备份', `备份包含 ${records} 笔账单和 ${restored.accounts.length} 个账户。恢复后将替换本机已有的账单、账户、分类和预算。`, '确认恢复', () => {
      storedState = L.save(restored);
      realState = storedState;
      realUndo = null;
      storageIssue = '';
      demoState = null;
      demoUndo = null;
      pageState.filters = defaultFilters();
      finish('账本已恢复');
    });
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    try {
      if (file.size > maximumBackupSize) throw new Error('备份文件过大。');
      restoreBackup(await file.text());
    } catch (error) {
      showToast(error.message, true);
    } finally {
      fileInput.value = '';
    }
  });

  window.ledgerAndroidResult = (result) => {
    nativeFilePending = false;
    if (result?.status === 'cancel') return;
    try {
      if (result?.status !== 'success') throw new Error(result?.message || result?.text || '文件操作未完成，请重试。');
      if (result.action === 'import') restoreBackup(result.text);
      if (result.action === 'export') showToast('文件已保存');
    } catch (error) {
      showToast(error.message, true);
    }
  };

  function drillDown(filters) {
    pageState.filters = { ...defaultFilters(), ...filters };
    pageState.ledgerLimit = 60;
    go('ledger');
  }

  function setAmountsHidden(hidden) {
    pageState.hidden = hidden;
    try {
      localStorage.setItem('suishou-amounts-hidden', pageState.hidden ? 'yes' : 'no');
    } catch {
      // The preference will still apply for this session.
    }
    render();
    showToast(pageState.hidden ? '金额已隐藏' : '金额已显示');
  }

  function toggleAmounts() {
    setAmountsHidden(!pageState.hidden);
  }

  function setDemo(enabled) {
    chat.clearSample();
    memories.clearSample();
    demoState = enabled ? L.demo() : null;
    demoUndo = null;
    pageState.month = L.month();
    pageState.filters = defaultFilters();
    pageState.ledgerLimit = 60;
    go(pageState.page === 'home' ? 'home' : 'chat');
    showToast(enabled ? '正在体验示例账本，操作与正式账本独立' : '已返回正式账本');
  }

  function getSettings() {
    const api = connection.read();
    return {
      amountsHidden: pageState.hidden, demo: Boolean(demoState), month: pageState.month,
      page: pageState.page, theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      executionMode,
      api: { ...api, configured: Boolean(api.model && connection.hasKey(api.endpoint)) },
    };
  }

  function getExecutionMode() {
    return executionMode;
  }

  function setExecutionMode(mode) {
    if (!['auto', 'preview'].includes(mode)) throw new Error('无效的执行权限。');
    if (mode === executionMode) return;
    localStorage.setItem(executionModeKey, mode);
    executionMode = mode;
    render();
    showToast(mode === 'auto' ? '已开启 AI 自动执行' : '已切换为先预览');
  }

  function autoExecutePlan(plan, context) {
    if (executionMode !== 'auto' || context.mode !== 'auto' || context.signal?.aborted
      || (context.isCurrent && !context.isCurrent()) || plan.execution?.request === 'preview') return null;
    if (plan.summary?.duplicates > 0) return null;
    const actions = plan.actions ?? (plan.action ? [plan.action] : []);
    if (actions.some(({ type }) => !automaticAppActions.has(type))) return null;
    if (plan.next && !plan.execution?.operations?.length) return null;
    if (!plan.next && !plan.execution && actions[0]?.type !== 'remember_preference') return null;
    return applyPlan(plan);
  }

  function canUndoExecution(id) {
    const undo = demoState ? demoUndo : realUndo;
    return Boolean(id && undo?.frame.id === id && undo.ledger === state());
  }

  function undoExecution(id) {
    if (!canUndoExecution(id)) throw new Error('这个操作已无法撤销。');
    const frame = demoState ? demoUndo.frame : L.readAssistantUndo(storedState);
    if (frame?.id !== id) throw new Error('账本已更新，此撤销已失效。');
    commit(L.reverseAssistantUndo(state(), frame));
    return '已撤销这次账本变更。';
  }

  function checkViewAction(action) {
    if (action.type === 'set_amount_visibility' && typeof action.hidden !== 'boolean') throw new Error('金额显示设置无效。');
    if (action.type === 'set_month') L.month(action.month);
    if (action.type === 'open_page' && (!Object.hasOwn(pages, action.page) || action.page === 'accountDetail')) throw new Error('找不到该页面。');
  }

  function applyPlan(plan) {
    if (plan.base !== state()) throw new Error('账本已经变化，请重新生成这项操作。');
    const actions = plan.actions ?? (plan.action ? [plan.action] : []);
    if (!plan.next && !actions.length) throw new Error('当前预览没有可以执行的操作。');
    if (plan.settingsBase && JSON.stringify(plan.settingsBase) !== JSON.stringify(getSettings())) {
      throw new Error('设置已经变化，请重新生成这项操作。');
    }
    if ((actions.length > 1 || plan.next) && actions.some(({type}) => !automaticViewActions.has(type))) {
      throw new Error('这组应用操作需要单独执行。');
    }
    actions.forEach(checkViewAction);
    let receipt;
    if (plan.next) {
      const id = globalThis.crypto?.randomUUID?.() ?? `undo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      const frame = L.createAssistantUndo(plan.base, plan.next, id);
      commit(plan.next, frame);
      receipt = { text: plan.items?.length > 1 ? `已写入账本，共处理 ${plan.items.length - actions.length} 项变更。` : '已写入账本。', undoId: id };
    }
    const notes = actions.map((action) => applyAssistantAction(action, plan.conversationsBase));
    if (!receipt) return notes.length === 1 ? notes[0] : { text: notes.join('。') + '。' };
    if (notes.length) receipt.text += notes.join('。') + '。';
    return receipt;
  }

  function applyAssistantAction(action, conversationsBase) {
    const conversation = action.id && conversationsBase?.find((item) => item.id === action.id);
    if (conversation && chat.getConversations().find((item) => item.id === action.id)?.title !== conversation.title) {
      throw new Error('对话已经变化，请重新生成这项操作。');
    }
    switch (action.type) {
      case 'set_amount_visibility':
        if (typeof action.hidden !== 'boolean') throw new Error('金额显示设置无效。');
        setAmountsHidden(action.hidden);
        return action.hidden ? '已隐藏界面金额' : '已显示界面金额';
      case 'set_demo':
        if (typeof action.enabled !== 'boolean') throw new Error('账本模式无效。');
        if (Boolean(demoState) !== action.enabled) setDemo(action.enabled);
        return action.enabled ? '已打开示例账本' : '已返回正式账本';
      case 'set_month':
        changeMonth(L.month(action.month));
        return `账本月份已切换到 ${monthLabel(pageState.month)}`;
      case 'open_page':
        if (!Object.hasOwn(pages, action.page) || action.page === 'accountDetail') throw new Error('找不到该页面。');
        go(action.page);
        return `已打开${pages[action.page][0]}`;
      case 'set_ai_connection': {
        const current = connection.read();
        const endpoint = action.endpoint === undefined ? current.endpoint : connection.normalizeEndpoint(action.endpoint);
        const model = action.model ?? current.model;
        const iconId = action.icon ?? current.icon;
        if (endpoint === current.endpoint && connection.hasKey(endpoint)) {
          connection.save({ endpoint, model, icon: iconId });
          chat.settingsChanged();
          return 'AI 接入配置已更新';
        }
        connectionDialog({ endpoint, model, icon: iconId });
        return '已填写接入配置，请在本机密钥栏完成保存';
      }
      case 'manage_ai_key':
        if (action.operation === 'remove') {
          connection.clearKey();
          chat.settingsChanged();
          return '已移除本机保存的密钥';
        }
        if (!['configure', 'test'].includes(action.operation)) throw new Error('密钥操作无效。');
        connectionDialog();
        if (action.operation === 'test') testConnection();
        return action.operation === 'test' ? '已打开连接测试' : '已打开本机密钥设置';
      case 'remember_preference':
        memories.save({ text: action.text });
        return '已保存这条记忆。';
      case 'export_backup':
      case 'export_csv':
        if (demoState || storageIssue) throw new Error('请先切换到可读取的正式账本。');
        exportFile(action.type === 'export_csv' ? 'csv' : 'json');
        return '已开始生成导出文件';
      case 'restore_backup':
        chooseBackup();
        return '请选择要恢复的本机备份文件';
      case 'new_conversation':
      case 'open_conversation':
      case 'rename_conversation':
      case 'delete_conversation':
        return chat.applyAction(action) || '对话已更新';
      default:
        throw new Error('当前应用不支持这项操作。');
    }
  }

  function openAccount(value) {
    if (!idOf(state().accounts, value)) return;
    pageState.accountId = value;
    pageState.detailLimit = 60;
    go('accountDetail');
  }

  function newAccountEntry(value) {
    transactionDialog(undefined, 'expense', { accountId: value });
  }

  function repayCard(value) {
    const accounts = state().accounts;
    const other = accounts.find((account) => account.id !== value && account.card?.kind !== 'credit')
      || accounts.find((account) => account.id !== value);
    transactionDialog(undefined, 'transfer', {
      accountId: other?.id, toAccountId: value, repayment: true, note: '信用卡还款',
    });
  }

  const actions = {
    'previous-month': () => changeMonth(L.addMonths(pageState.month, -1)),
    'next-month': () => changeMonth(L.addMonths(pageState.month, 1)),
    'chart-month': (value) => changeMonth(value),
    'choose-month': monthDialog,
    'current-month': () => { changeMonth(L.month()); closeDialog(); },
    'new-transaction': () => pageState.page === 'accountDetail' ? newAccountEntry(pageState.accountId) : transactionDialog(),
    'new-transfer': () => transactionDialog(undefined, 'transfer'),
    'new-account-entry': newAccountEntry,
    'repay-card': repayCard,
    'edit-transaction': (value) => {
      const item = idOf(state().transactions, value);
      if (item) transactionDialog(item);
    },
    'transaction-type': updateTransactionFields,
    'delete-transaction': (value) => confirmAction('删除这笔账单？', '此操作将更新账户余额及相关统计。', '删除账单', () => {
      commit(L.removeTransaction(state(), value));
      finish('账单已删除');
    }),
    'category-ledger': (value) => drillDown({ categoryId: value, type: idOf(state().categories, value)?.type ?? '' }),
    'account-ledger': (value) => drillDown({ accountId: value, allMonths: true }),
    'open-account': openAccount,
    'load-more-account': () => { pageState.detailLimit += 60; render(); },
    'ledger-type': (value) => {
      const filters = pageState.filters;
      filters.type = value;
      if (value && idOf(state().categories, filters.categoryId)?.type !== value) filters.categoryId = '';
      pageState.ledgerLimit = 60;
      render();
    },
    'ledger-dates': datesDialog,
    'clear-filters': () => { pageState.filters = defaultFilters(); pageState.ledgerLimit = 60; render(); },
    'load-more': () => { pageState.ledgerLimit += 60; document.querySelector('#ledger-results').innerHTML = ledgerResults(); },
    'report-type': (value) => { pageState.reportType = value; render(); },
    'edit-budget': (value) => budgetDialog(value),
    'new-category-budget': () => budgetDialog('', true),
    'remove-budget': (value) => confirmAction('移除此预算？', '已记录的账单会保留，可以重新设置预算额度。', '移除预算', () => {
      commit(L.setBudget(state(), pageState.month, 0, value));
      finish('预算已移除');
    }),
    'new-account': () => accountDialog(),
    'new-bank-card': () => accountDialog(undefined, true),
    'edit-account': (value) => accountDialog(idOf(state().accounts, value)),
    'delete-account': (value) => confirmAction('删除此账户？', '只能删除没有关联账单的账户。', '删除账户', () => {
      commit(L.removeAccount(state(), value));
      if (pageState.filters.accountId === value) pageState.filters.accountId = '';
      if (pageState.accountId === value) {
        pageState.accountId = '';
        if (pageState.page === 'accountDetail') pageState.page = 'accounts';
      }
      finish('账户已删除');
    }),
    'manage-categories': categoryManager,
    'ai-settings': modelsDialog,
    'toggle-ai-execution': () => setExecutionMode(executionMode === 'auto' ? 'preview' : 'auto'),
    'add-ai-model': () => connectionDialog({}, ''),
    'edit-ai-model': (value) => connectionDialog({}, value),
    'select-ai-model': chooseModel,
    'test-ai-connection': testConnection,
    'clear-ai-key': (value) => {
      const profile = idOf(connection.listProfiles(), value);
      if (!profile) throw new Error('此模型已移除。');
      confirmAction('移除 API 密钥？', '使用此 API 地址的模型都需要重新配置密钥。', '移除密钥', () => {
        connection.clearKey(profile.endpoint);
        if (profile.endpoint === connection.read().endpoint) chat.settingsChanged();
        render();
        modelsDialog();
        showToast('API 密钥已移除');
      });
    },
    'remove-ai-model': (value) => {
      const profile = idOf(connection.listProfiles(), value);
      if (!profile) throw new Error('此模型已移除。');
      confirmAction('删除模型？', `将「${profile.name}」从模型列表移除。此 API 地址的密钥可在编辑模型时单独移除。`, '删除模型', () => {
        connection.removeProfile(value);
        render();
        modelsDialog();
        showToast('模型已删除');
      });
    },
    'ai-memory': memoryDialog,
    'add-ai-memory': editMemory,
    'edit-ai-memory': editMemory,
    'remove-ai-memory': (value) => confirmAction('删除这条记忆？', '删除后，助手将停止把这条记账习惯作为长期记忆使用。', '删除记忆', () => {
      memories.remove(value);
      memoryDialog();
      showToast('记忆已删除');
    }),
    'new-category': () => categoryDialog(),
    'edit-category': (value) => categoryDialog(idOf(state().categories, value)),
    'delete-category': (value) => confirmAction('删除此分类？', '只能删除没有关联账单的分类。删除也会移除此分类的预算。', '删除分类', () => {
      commit(L.removeCategory(state(), value));
      if (pageState.filters.categoryId === value) pageState.filters.categoryId = '';
      categoryManager();
    }),
    'toggle-amounts': toggleAmounts,
    'start-demo': () => setDemo(true),
    'exit-demo': () => setDemo(false),
    'export-backup': () => exportFile('json'),
    'export-csv': () => exportFile('csv'),
    'import-backup': chooseBackup,
    'close-dialog': closeDialog,
  };

  document.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action], button[data-page], button[data-ai]');
    if (!button || button.disabled) return;
    try {
      if (button.dataset.page) go(button.dataset.page);
      else if (button.dataset.ai) chat.handleClick(button);
      else actions[button.dataset.action]?.(button.dataset.value || '');
    } catch (error) {
      if (dialog.open) showDialogError(error.message);
      else showToast(error.message, true);
    }
  });

  document.addEventListener('input', (event) => {
    if (event.target.matches('[data-chat-form] textarea, [data-chat-form] input')) {
      chat.handleInput(event.target.value, event.target);
      return;
    }
    if (dialog.open && /^(cardIssuer|cardNetwork|cardName|cardTier|cardLast4|cardTheme)$/.test(event.target.name)) {
      syncBankCardEditor(event.target.form);
      return;
    }
    if (dialog.open && ['apiEndpoint', 'apiModel'].includes(event.target.name)) updateProviderPreview();
    if (event.target.id !== 'ledger-search') return;
    pageState.filters.query = event.target.value;
    pageState.ledgerLimit = 60;
    document.querySelector('#ledger-results').innerHTML = ledgerResults();
    const clear = document.querySelector('.filters [data-action="clear-filters"]');
    if (!clear && pageState.filters.query) {
      document.querySelector('.filters').insertAdjacentHTML('beforeend', actionButton('清除筛选', 'clear-filters', 'x', 'text small'));
    }
  });

  document.addEventListener('change', (event) => {
    const input = event.target;
    if (dialog.open && (input.name === 'memoryEnabled' || input.name === 'memoryItem')) {
      try {
        if (input.name === 'memoryEnabled') memories.setSendEnabled(input.checked);
        else {
          const item = idOf(memories.list(), input.value);
          if (!item) throw new Error('此记忆已删除。');
          memories.save({ id: item.id, text: item.text, enabled: input.checked });
        }
        dialog.querySelector('.field-error').hidden = true;
      } catch (error) {
        input.checked = !input.checked;
        showDialogError(error.message);
      }
    } else if (dialog.open && input.name === 'apiPreset') {
      fillModelPreset(input);
    } else if (dialog.open && input.name === 'activeReasoning') {
      const current = connection.read();
      try {
        connection.saveProfile({ id: current.id, reasoningEffort: input.value });
        dialog.querySelector('.field-error').hidden = true;
        showToast('深度思考设置已保存');
      } catch (error) {
        input.value = current.reasoningEffort ?? 'off';
        showDialogError(error.message);
      }
    } else if (input.dataset.filter) {
      pageState.filters[input.dataset.filter] = input.value;
      pageState.ledgerLimit = 60;
      render();
    } else if (input.name === 'scope') {
      dialog.querySelector('.date-range').hidden = input.value !== 'all';
    } else if (input.name === 'accountId' && dialog.querySelector('[name="toAccountId"]')) {
      const destination = dialog.querySelector('[name="toAccountId"]');
      destination.innerHTML = accountOptions(state().accounts.filter((account) => account.id !== input.value), destination.value, '请选择账户');
    } else if (input.name === 'categoryType') {
      dialog.querySelector('.category-appearance').innerHTML = appearanceFields(input.value);
    } else if (input.name === 'accountMode' || input.name === 'cardKind' || input.name === 'cardTheme') {
      syncBankCardEditor(input.form);
    } else if (input.name === 'apiIcon') {
      updateProviderPreview();
    }
  });

  document.addEventListener('submit', (event) => {
    if (!event.target.matches('[data-chat-form]')) return;
    event.preventDefault();
    chat.handleSubmit(event.target);
  });

  document.addEventListener('keydown', (event) => {
    if (chat.handleKeydown) { chat.handleKeydown(event); return; }
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || !event.target.matches('[data-chat-form] textarea')) return;
    event.preventDefault();
    event.target.form.requestSubmit();
  });

  document.addEventListener('paste', (event) => chat.handlePaste?.(event));

  window.appBack = () => {
    if (window.LedgerSelectMenu?.close()) return true;
    if (dialog.open) { closeDialog(); return true; }
    if (pageState.page === 'chat' && chat.handleBack?.()) return true;
    if (pageState.page === 'accountDetail') { go('accounts'); return true; }
    if (['reports', 'budgets', 'accounts', 'settings'].includes(pageState.page) && matchMedia('(max-width: 900px)').matches) {
      go('more');
      return true;
    }
    if (pageState.page === 'chat') return false;
    go('chat');
    return true;
  };

  function watchKeyboard() {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    const editableInputTypes = ['text', 'search', 'email', 'number', 'tel', 'url', 'password'];
    let receivesNativeState = false;
    let restingHeight = window.innerHeight;
    let restingWidth = window.innerWidth;

    function showKeyboardLayout(visible, viewportHeight) {
      if (viewportHeight) root.style.setProperty('--keyboard-viewport-height', `${Math.round(viewportHeight)}px`);
      else root.style.removeProperty('--keyboard-viewport-height');
      if (root.hasAttribute('data-keyboard-visible') === visible) return;
      root.toggleAttribute('data-keyboard-visible', visible);
      if (pageState.page === 'chat') requestAnimationFrame(chat.afterRender);
    }

    window.ledgerKeyboardChanged = (visible) => {
      receivesNativeState = true;
      showKeyboardLayout(visible === true);
    };

    function updateFromViewport() {
      if (receivesNativeState) return;
      const active = document.activeElement;
      const isTextField = active instanceof HTMLTextAreaElement
        || (active instanceof HTMLInputElement && editableInputTypes.includes(active.type));
      const editing = isTextField && !active.disabled && !active.readOnly;
      const width = window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      if (!editing || restingWidth !== width) restingHeight = window.innerHeight;
      restingWidth = width;
      const visible = editing && (viewport?.scale ?? 1) === 1
        && Math.max(restingHeight, window.innerHeight) - height > 115;
      showKeyboardLayout(visible, visible ? height : undefined);
    }

    viewport?.addEventListener('resize', updateFromViewport, { passive: true });
    window.addEventListener('resize', updateFromViewport, { passive: true });
    for (const event of ['focusin', 'focusout']) {
      document.addEventListener(event, () => requestAnimationFrame(updateFromViewport));
    }
  }

  watchKeyboard();
  render();
})();
