(function (global) {
  'use strict';

  const VERSION = 1;
  const STORAGE_KEY = 'suishou-ledger-v1';
  const MAX_AMOUNT = 99_999_999_999;
  const MAX_TRANSACTIONS = 50_000;
  const MAX_TRANSACTION_BATCH = 500;
  const MAX_OPTIONS = 200;
  const MAX_BACKUP_LENGTH = 20_000_000;
  const ASSISTANT_UNDO_VERSION = 1;
  const ASSISTANT_UNDO_ERROR = '这次助手变更已无法撤销。';
  const TRANSACTION_TYPES = ['expense', 'income', 'transfer'];
  const CATEGORY_TYPES = ['expense', 'income'];
  const CARD_KINDS = ['debit', 'credit', 'prepaid'];
  const CARD_THEMES = ['jade', 'graphite', 'champagne', 'ocean', 'plum'];
  const TYPE_LABELS = { expense: '支出', income: '收入', transfer: '转账' };
  const DEFAULT_ACCOUNTS = [
    { id: 'cash', name: '现金', icon: 'wallet', color: '#AE673D', openingBalance: 0 },
    { id: 'wechat', name: '微信', icon: 'message-circle', color: '#378569', openingBalance: 0 },
    { id: 'alipay', name: '支付宝', icon: 'smartphone', color: '#527DC7', openingBalance: 0 },
    { id: 'bank', name: '银行卡', icon: 'credit-card', color: '#596DB3', openingBalance: 0 },
  ];
  const DEFAULT_CATEGORIES = [
    { id: 'food', name: '餐饮', type: 'expense', icon: 'utensils', color: '#D98150' },
    { id: 'shopping', name: '购物', type: 'expense', icon: 'shopping-bag', color: '#776DC3' },
    { id: 'transport', name: '交通', type: 'expense', icon: 'bus', color: '#4C8BC7' },
    { id: 'living', name: '居住', type: 'expense', icon: 'house', color: '#AE7251' },
    { id: 'entertainment', name: '娱乐', type: 'expense', icon: 'gamepad', color: '#C56692' },
    { id: 'essentials', name: '日用', type: 'expense', icon: 'package', color: '#5C977C' },
    { id: 'health', name: '医疗', type: 'expense', icon: 'heart-pulse', color: '#CF6376' },
    { id: 'education', name: '学习', type: 'expense', icon: 'book-open', color: '#7087B4' },
    { id: 'others', name: '其他', type: 'expense', icon: 'ellipsis', color: '#79856F' },
    { id: 'salary', name: '工资', type: 'income', icon: 'briefcase', color: '#3F8969' },
    { id: 'bonus', name: '奖金', type: 'income', icon: 'gift', color: '#D5874E' },
    { id: 'freelance', name: '兼职', type: 'income', icon: 'laptop', color: '#6483BD' },
    { id: 'income-other', name: '其他收入', type: 'income', icon: 'ellipsis', color: '#718671' },
  ];

  const formatter = new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function validId(value) {
    return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value)
      && value !== 'all' && value !== 'constructor' && value !== 'prototype';
  }

  function identifier(prefix) {
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      const bytes = global.crypto.getRandomValues(new Uint8Array(16));
      const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
      return prefix + '-' + suffix;
    }
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }

  function today(value = new Date()) {
    const year = String(value.getFullYear()).padStart(4, '0');
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return [year, month, day].join('-');
  }

  function validMonth(value) {
    return typeof value === 'string' && /^(19\d{2}|[2-9]\d{3})-(0[1-9]|1[0-2])$/.test(value);
  }

  function daysInMonth(value) {
    const [year, month] = value.split('-').map(Number);
    return new Date(year, month, 0).getDate();
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const month = value.slice(0, 7);
    const day = Number(value.slice(8));
    return validMonth(month) && day >= 1 && day <= daysInMonth(month);
  }

  function month(value = today()) {
    if (value instanceof Date) value = today(value);
    if (validDate(value)) return value.slice(0, 7);
    check(validMonth(value), '请选择有效的月份。');
    return value;
  }

  function addMonths(value, offset) {
    const [year, monthNumber] = month(value).split('-').map(Number);
    check(Number.isSafeInteger(offset), '月份偏移量无效。');
    return month(today(new Date(year, monthNumber - 1 + offset, 1)));
  }

  function validAmount(value, { allowNegative = false, allowZero = true } = {}) {
    const minimum = allowNegative ? -MAX_AMOUNT : (allowZero ? 0 : 1);
    return Number.isSafeInteger(value) && value >= minimum && value <= MAX_AMOUNT
      && (allowZero || value !== 0);
  }

  function parseAmount(value, { allowNegative = false } = {}) {
    const entered = String(value ?? '').normalize('NFKC').trim().replace(/^−/, '-');
    const commaDecimal = /^-?(?:\d+|\d{1,3}(?:\.\d{3})+),\d{0,2}$|^-?,\d{1,2}$/;
    const normalized = commaDecimal.test(entered) ? entered.replace(/\./g, '').replace(',', '.') : entered;
    const pattern = /^(-)?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,2})?$|^(-)?\.\d{1,2}$/;
    check(pattern.test(normalized), '请输入有效金额，最多两位小数。');
    const negative = normalized.startsWith('-');
    check(allowNegative || !negative, '金额不能为负数。');
    const [yuan, fraction = ''] = normalized.replace(/[-,]/g, '').split('.');
    const amount = Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
    check(validAmount(amount), '金额超出可记账范围。');
    return negative && amount ? -amount : amount;
  }

  function money(value) {
    return (value < 0 ? '-' : '') + '¥' + formatter.format(Math.abs(value) / 100);
  }

  function empty() {
    return {
      version: VERSION,
      demo: false,
      transactions: [],
      accounts: DEFAULT_ACCOUNTS.map((account) => ({ ...account })),
      categories: DEFAULT_CATEGORIES.map((category) => ({ ...category })),
      budgets: {},
    };
  }

  function demo(value = new Date()) {
    const state = empty();
    state.demo = true;
    const currentMonth = month(value);
    const currentDay = Number(today(value).slice(8));
    const opening = { cash: 32_000, wechat: 772_820, alipay: 828_015, bank: 496_360 };
    const historical = [
      [34_000, 112_400, 88_900, 54_500, 39_200, 12_500, 935_000, 95_000],
      [48_900, 98_600, 74_200, 43_800, 53_400, 28_000, 935_000, 60_000],
      [37_700, 161_200, 57_600, 69_900, 51_800, 40_300, 935_000, 155_000],
      [43_200, 102_700, 67_900, 54_200, 35_100, 42_000, 935_000, 80_000],
      [67_500, 145_600, 72_800, 62_400, 36_900, 18_100, 935_000, 120_000],
    ];

    function make(id, period, day, type, amount, categoryId, accountId, note, toAccountId = '') {
      const date = period + '-' + String(day).padStart(2, '0');
      return { id: 'demo-' + id, type, amount, date, accountId, categoryId, toAccountId, note };
    }

    state.accounts = state.accounts.map((account) => ({ ...account, openingBalance: opening[account.id] }));
    state.accounts.push(
      {
        id: 'demo-debit', name: '青禾银行借记卡', icon: 'credit-card', color: '#378569',
        openingBalance: 0,
        card: {
          issuer: '青禾银行（示例）', network: '中国银联', name: '青禾储蓄卡', tier: '金卡',
          kind: 'debit', last4: '3628', theme: 'jade', creditLimit: 0, statementDay: 0, dueDay: 0,
        },
      },
      {
        id: 'demo-credit', name: '山岚银行信用卡', icon: 'credit-card', color: '#65598C',
        openingBalance: 0,
        card: {
          issuer: '山岚银行（示例）', network: 'Visa', name: '山岚行旅卡', tier: '白金卡',
          kind: 'credit', last4: '7316', theme: 'graphite', creditLimit: 1_800_000,
          statementDay: 10, dueDay: 28,
        },
      },
    );
    const rows = [
      [1, 'expense', 1850, 'food', 'wechat', '街角咖啡'],
      [2, 'expense', 18600, 'essentials', 'alipay', '周末超市'],
      [3, 'expense', 3250, 'transport', 'alipay', '打车回家'],
      [6, 'expense', 12800, 'entertainment', 'wechat', '周末电影'],
      [8, 'expense', 32800, 'shopping', 'demo-credit', '生活好物'],
      [10, 'expense', 8650, 'food', 'wechat', '朋友聚餐'],
      [13, 'expense', 12400, 'essentials', 'alipay', '日用品补货'],
      [15, 'expense', 16800, 'shopping', 'demo-credit', '换季衣物'],
      [17, 'expense', 8500, 'health', 'wechat', '药店'],
      [19, 'expense', 13600, 'food', 'wechat', '晚餐'],
      [20, 'expense', 30000, 'transport', 'alipay', '通勤充值'],
      [22, 'expense', 24800, 'shopping', 'alipay', '办公用品'],
      [24, 'expense', 63500, 'living', 'demo-debit', '水电与物业'],
      [25, 'expense', 42500, 'food', 'bank', '聚餐'],
      [26, 'expense', 12400, 'entertainment', 'wechat', '周末展览'],
      [27, 'income', 120000, 'freelance', 'alipay', '设计稿酬'],
      [29, 'income', 935000, 'salary', 'bank', '本月工资'],
    ];
    const transactions = rows.map(([daysAgo, ...row], index) => {
      const day = Math.max(1, currentDay - daysAgo + 1);
      return make('current-' + index, currentMonth, day, ...row);
    });

    historical.forEach((amounts, index) => {
      const period = addMonths(currentMonth, index - historical.length);
      const entries = [
        [3, 'income', amounts[6], 'salary',
          index === historical.length - 1 ? 'demo-debit' : 'bank', '本月工资'],
        [5, 'expense', amounts[1], 'living', 'bank', '居住支出'],
        [6, 'expense', amounts[0], 'food', 'wechat', '餐饮'],
        [9, 'expense', amounts[2], 'shopping', 'alipay', '购物'],
        [12, 'expense', amounts[3], 'transport', 'alipay', '通勤'],
        [19, 'expense', amounts[4], 'essentials', 'wechat', '日用品'],
        [23, 'expense', amounts[5], 'entertainment', 'wechat', '休闲娱乐'],
        [26, 'income', amounts[7], 'freelance', 'bank', '兼职收入'],
      ];
      entries.forEach(([day, ...row], itemIndex) => {
        transactions.push(make(index + '-' + itemIndex, period, day, ...row));
      });
    });
    transactions.push(make('transfer', currentMonth, Math.max(1, currentDay - 12),
      'transfer', 30_000, '', 'bank', '钱包充值', 'wechat'));
    state.transactions = transactions.sort((first, second) => second.date.localeCompare(first.date));
    state.budgets[currentMonth] = {
      total: 500_000,
      categories: { food: 120_000, shopping: 100_000, transport: 60_000, living: 100_000, entertainment: 40_000 },
    };
    return state;
  }

  function cleanName(value) {
    check(typeof value === 'string' && value.trim() && value.trim().length <= 20,
      '名称须为 1 至 20 个字符。');
    return value.trim();
  }

  function cleanStyle(value) {
    check(typeof value.icon === 'string' && /^[a-z][a-z0-9-]{0,29}$/.test(value.icon),
      '图标无效。');
    check(typeof value.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color),
      '颜色无效。');
    return { icon: value.icon, color: value.color.toUpperCase() };
  }

  function cleanCardText(value, label, maxLength, required = false) {
    const source = value ?? '';
    check(typeof source === 'string', label + '无效。');
    const text = source.trim();
    check(!required || text.length > 0, '请输入' + label + '。');
    check(text.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(text),
      label + '须在 ' + maxLength + ' 个字符内。');
    check(!/(?:\d[ -]*){11}\d/.test(text.normalize('NFKC')),
      label + '中请勿填写完整卡号。');
    return text;
  }

  function cleanCard(value) {
    check(isRecord(value), '银行卡资料无效。');
    const issuer = cleanCardText(value.issuer, '发卡银行', 32, true);
    const network = cleanCardText(value.network, '卡组织', 24);
    const name = cleanCardText(value.name, '卡面名称', 40);
    const tier = cleanCardText(value.tier, '卡等级', 24);
    const kind = value.kind ?? 'debit';
    const theme = value.theme ?? 'jade';
    check(CARD_KINDS.includes(kind), '请选择有效的卡片类型。');
    check(CARD_THEMES.includes(theme), '请选择有效的卡面配色。');
    check(value.last4 == null || typeof value.last4 === 'string', '卡号尾号须为 4 位数字。');
    const last4 = (value.last4 ?? '').normalize('NFKC').trim();
    check(last4 === '' || /^\d{4}$/.test(last4), '卡号尾号须为 4 位数字。');

    let creditLimit = 0;
    let statementDay = 0;
    let dueDay = 0;
    if (kind === 'credit') {
      creditLimit = value.creditLimit ?? 0;
      statementDay = value.statementDay ?? 0;
      dueDay = value.dueDay ?? 0;
      check(validAmount(creditLimit), '信用额度须为零或正金额，并在可记账范围内。');
      check(Number.isInteger(statementDay) && statementDay >= 0 && statementDay <= 31,
        '账单日须为 1 至 31 日。');
      check(Number.isInteger(dueDay) && dueDay >= 0 && dueDay <= 31,
        '还款日须为 1 至 31 日。');
    }
    return { issuer, network, name, tier, kind, last4, theme, creditLimit, statementDay, dueDay };
  }

  function cleanAccount(value) {
    check(isRecord(value) && validId(value.id), '账户编号无效。');
    check(validAmount(value.openingBalance, { allowNegative: true }), '初始余额无效。');
    const account = {
      id: value.id,
      name: cleanName(value.name),
      ...cleanStyle(value),
      openingBalance: value.openingBalance,
    };
    if (value.card != null) {
      cleanCardText(account.name, '账户名称', 20, true);
      account.card = cleanCard(value.card);
    }
    return account;
  }

  function cleanCategory(value) {
    check(isRecord(value) && validId(value.id), '分类编号无效。');
    check(CATEGORY_TYPES.includes(value.type), '分类类型无效。');
    return { id: value.id, name: cleanName(value.name), type: value.type, ...cleanStyle(value) };
  }

  function cleanTransaction(value, accounts, categories) {
    check(isRecord(value) && validId(value.id), '账单编号无效。');
    check(TRANSACTION_TYPES.includes(value.type), '账单类型无效。');
    check(validAmount(value.amount, { allowZero: false }), '金额须大于零并在可记账范围内。');
    check(validDate(value.date), '请选择有效的日期。');
    check(accounts.has(value.accountId), '请选择有效的账户。');
    check(typeof value.note === 'string' && value.note.length <= 200, '备注不能超过 200 个字符。');
    if (value.type === 'transfer') {
      check(accounts.has(value.toAccountId), '请选择转入账户。');
      check(value.toAccountId !== value.accountId, '转出和转入账户不能相同。');
      check(value.categoryId === '', '转账账单不能设置收支分类。');
    } else {
      check(categories.get(value.categoryId)?.type === value.type, '请选择有效的分类。');
      check(value.toAccountId === '', '收支账单不能设置转入账户。');
    }
    return {
      id: value.id,
      type: value.type,
      amount: value.amount,
      date: value.date,
      accountId: value.accountId,
      categoryId: value.categoryId,
      toAccountId: value.toAccountId,
      note: value.note.trim(),
    };
  }

  function recordMap(records, message) {
    const map = new Map(records.map((record) => [record.id, record]));
    check(map.size === records.length, message);
    return map;
  }

  function nameKey(name) {
    return name.normalize('NFKC').toLocaleLowerCase('zh-CN');
  }

  function checkUniqueNames(accounts, categories) {
    const accountNames = new Set(accounts.map((account) => nameKey(account.name)));
    check(accountNames.size === accounts.length, '账户名称已存在。');
    const categoryNames = new Set(categories.map((category) => category.type + ':' + nameKey(category.name)));
    check(categoryNames.size === categories.length, '该类型的分类名称已存在。');
  }

  function cleanBudgets(value, categories) {
    check(isRecord(value), '预算资料无效。');
    const budgets = {};
    for (const [period, budget] of Object.entries(value)) {
      check(validMonth(period) && isRecord(budget), '预算月份无效。');
      check(validAmount(budget.total) && isRecord(budget.categories), '预算金额无效。');
      const limits = {};
      for (const [id, limit] of Object.entries(budget.categories)) {
        check(categories.get(id)?.type === 'expense' && validAmount(limit, { allowZero: false }),
          '分类预算无效。');
        limits[id] = limit;
      }
      if (budget.total > 0 || Object.keys(limits).length > 0) {
        budgets[period] = { total: budget.total, categories: limits };
      }
    }
    return budgets;
  }

  function validateState(value) {
    check(isRecord(value) && value.version === VERSION && typeof value.demo === 'boolean',
      '文件不是此版本的智账备份。');
    check(Array.isArray(value.accounts) && value.accounts.length >= 1
      && value.accounts.length <= MAX_OPTIONS, '备份中的账户数量无效。');
    check(Array.isArray(value.categories) && value.categories.length <= MAX_OPTIONS,
      '备份中的分类数量无效。');
    check(Array.isArray(value.transactions) && value.transactions.length <= MAX_TRANSACTIONS,
      '备份中的账单数量无效。');

    const accounts = value.accounts.map(cleanAccount);
    const categories = value.categories.map(cleanCategory);
    checkUniqueNames(accounts, categories);
    check(CATEGORY_TYPES.every((type) => categories.some((category) => category.type === type)),
      '每种收支类型至少需要一个分类。');

    const accountMap = recordMap(accounts, '备份中存在重复的账户编号。');
    const categoryMap = recordMap(categories, '备份中存在重复的分类编号。');
    const transactions = value.transactions.map((transaction) => cleanTransaction(transaction, accountMap, categoryMap));
    recordMap(transactions, '备份中存在重复的账单编号。');
    const budgets = cleanBudgets(value.budgets, categoryMap);
    return { version: VERSION, demo: value.demo, transactions, accounts, categories, budgets };
  }

  function parseLedgerJson(text) {
    check(typeof text === 'string' && text.length <= MAX_BACKUP_LENGTH, '备份文件过大或无效。');
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('备份文件无法读取，请选择智账导出的 JSON 文件。');
    }
  }

  function parseBackup(text) {
    return validateState(parseLedgerJson(text));
  }

  function serializeBackup(state) {
    return JSON.stringify(validateState(state), null, 2);
  }

  function load() {
    let value;
    try {
      value = global.localStorage.getItem(STORAGE_KEY);
    } catch {
      throw new Error('本地存储不可用，无法读取账本。');
    }
    return value === null ? null : parseBackup(value);
  }

  function assistantUndoFingerprint(state) {
    // Budget keys can be reinserted in a different order during an undo.
    const sortedBudgets = Object.keys(state.budgets).sort().map((period) => {
      const { total, categories } = state.budgets[period];
      return [period, total, Object.entries(categories).sort(([left], [right]) => left.localeCompare(right))];
    });
    const text = JSON.stringify({ ...state, budgets: sortedBudgets });
    let first = 0x811c9dc5;
    let second = 0x9e3779b9;
    for (let index = 0; index < text.length; index += 1) {
      const unit = text.charCodeAt(index);
      first = Math.imul(first ^ unit, 0x01000193);
      second = Math.imul(second ^ unit, 0x85ebca6b);
    }
    return `${text.length}:${first >>> 0}:${second >>> 0}`;
  }

  function createRecordUndo(before, after) {
    const oldIds = new Set(before.map(({ id }) => id));
    const newRecords = new Map(after.map((record) => [record.id, record]));
    const remove = after.filter(({ id }) => !oldIds.has(id)).map(({ id }) => id);
    const restore = [];
    before.forEach((record, index) => {
      if (JSON.stringify(record) !== JSON.stringify(newRecords.get(record.id))) {
        restore.push([index, record]);
      }
    });
    return { remove, restore };
  }

  function reverseRecordUndo(current, patch, maximum) {
    check(isRecord(patch) && Array.isArray(patch.remove) && Array.isArray(patch.restore)
      && patch.remove.length <= maximum && patch.restore.length <= maximum, ASSISTANT_UNDO_ERROR);
    const currentIds = new Set(current.map(({ id }) => id));
    const removedIds = new Set();
    for (const id of patch.remove) {
      check(validId(id) && currentIds.has(id) && !removedIds.has(id), ASSISTANT_UNDO_ERROR);
      removedIds.add(id);
    }
    let priorIndex = -1;
    for (const entry of patch.restore) {
      check(Array.isArray(entry) && entry.length === 2, ASSISTANT_UNDO_ERROR);
      const [index, record] = entry;
      check(Number.isInteger(index) && index > priorIndex && index < maximum
        && isRecord(record) && validId(record.id) && !removedIds.has(record.id), ASSISTANT_UNDO_ERROR);
      priorIndex = index;
      removedIds.add(record.id);
    }
    const retained = current.filter(({ id }) => !removedIds.has(id));
    const result = [];
    let next = 0;
    for (const [index, record] of patch.restore) {
      check(index - result.length <= retained.length - next, ASSISTANT_UNDO_ERROR);
      while (result.length < index) result.push(retained[next++]);
      result.push(record);
    }
    while (next < retained.length) result.push(retained[next++]);
    return result;
  }

  function createAssistantUndo(before, after, id) {
    check(validId(id), ASSISTANT_UNDO_ERROR);
    const source = validateState(before);
    const target = validateState(after);
    check(source.demo === target.demo, ASSISTANT_UNDO_ERROR);
    const beforeFingerprint = assistantUndoFingerprint(source);
    const afterFingerprint = assistantUndoFingerprint(target);
    check(beforeFingerprint !== afterFingerprint, ASSISTANT_UNDO_ERROR);
    const budgets = [];
    const periods = new Set([...Object.keys(source.budgets), ...Object.keys(target.budgets)]);
    for (const period of periods) {
      if (JSON.stringify(source.budgets[period]) !== JSON.stringify(target.budgets[period])) {
        budgets.push([period, source.budgets[period] ?? null]);
      }
    }
    return {
      version: ASSISTANT_UNDO_VERSION, id, before: beforeFingerprint, after: afterFingerprint,
      transactions: createRecordUndo(source.transactions, target.transactions),
      accounts: createRecordUndo(source.accounts, target.accounts),
      categories: createRecordUndo(source.categories, target.categories),
      budgets,
    };
  }

  function reverseAssistantUndo(current, frame) {
    const state = validateState(current);
    check(isRecord(frame) && frame.version === ASSISTANT_UNDO_VERSION && validId(frame.id)
      && typeof frame.before === 'string' && frame.before !== frame.after
      && frame.after === assistantUndoFingerprint(state) && Array.isArray(frame.budgets), ASSISTANT_UNDO_ERROR);
    const budgets = { ...state.budgets };
    const periods = new Set();
    for (const entry of frame.budgets) {
      check(Array.isArray(entry) && entry.length === 2, ASSISTANT_UNDO_ERROR);
      const [period, budget] = entry;
      check(validMonth(period) && !periods.has(period), ASSISTANT_UNDO_ERROR);
      periods.add(period);
      if (budget === null) delete budgets[period];
      else budgets[period] = budget;
    }
    const restored = validateState({
      ...state, budgets,
      transactions: reverseRecordUndo(state.transactions, frame.transactions, MAX_TRANSACTIONS),
      accounts: reverseRecordUndo(state.accounts, frame.accounts, MAX_OPTIONS),
      categories: reverseRecordUndo(state.categories, frame.categories, MAX_OPTIONS),
    });
    check(frame.before === assistantUndoFingerprint(restored), ASSISTANT_UNDO_ERROR);
    return restored;
  }

  function readAssistantUndo(expectedState) {
    try {
      const stored = global.localStorage.getItem(STORAGE_KEY);
      if (stored === null) return null;
      const parsed = parseLedgerJson(stored);
      if (!parsed?.assistantUndo) return null;
      const state = validateState(parsed);
      if (expectedState !== undefined && JSON.stringify(expectedState) !== JSON.stringify(state)) return null;
      reverseAssistantUndo(state, parsed.assistantUndo);
      return parsed.assistantUndo;
    } catch {
      return null;
    }
  }

  function save(state, previous, assistantUndo) {
    const validated = validateState(state);
    if (assistantUndo != null) {
      reverseAssistantUndo(validated, assistantUndo);
      if (previous != null) {
        check(assistantUndo.before === assistantUndoFingerprint(previous), ASSISTANT_UNDO_ERROR);
      }
    }
    const data = JSON.stringify(assistantUndo == null ? validated : { ...validated, assistantUndo });
    check(data.length <= MAX_BACKUP_LENGTH, '账本超过可保存大小。');
    const previousData = previous === undefined || previous === null ? previous : JSON.stringify(previous);
    let current;
    try {
      if (previous !== undefined) current = global.localStorage.getItem(STORAGE_KEY);
    } catch {
      throw new Error('本地存储不可用，无法保存账本。');
    }
    if (previous !== undefined) {
      const currentData = current === null ? null : JSON.stringify(parseBackup(current));
      check(currentData === previousData,
        '另一处已更新账本，请重新打开后再试。');
    }
    try {
      global.localStorage.setItem(STORAGE_KEY, data);
    } catch {
      throw new Error('账本未保存，本地空间可能不足或存储权限不可用。');
    }
    return validated;
  }

  function replaceRecord(list, record) {
    return list.map((item) => item.id === record.id ? record : item);
  }

  function buildTransaction(value, old, accounts, categories, defaultDate) {
    const update = {
      date: defaultDate,
      note: '',
      ...old,
      ...value,
      id: old?.id || identifier('txn'),
    };
    update.categoryId = update.type === 'transfer' ? '' : (update.categoryId ?? '');
    update.toAccountId = update.type === 'transfer' ? (update.toAccountId ?? '') : '';
    return cleanTransaction(update, accounts, categories);
  }

  function upsertTransaction(state, value) {
    const old = value.id && state.transactions.find((transaction) => transaction.id === value.id);
    check(!value.id || old, '找不到要修改的账单。');
    check(old || state.transactions.length < MAX_TRANSACTIONS, '账单数量已达上限。');
    const accounts = recordMap(state.accounts, '账户编号重复。');
    const categories = recordMap(state.categories, '分类编号重复。');
    const transaction = buildTransaction(value, old, accounts, categories, today());
    const transactions = old
      ? replaceRecord(state.transactions, transaction)
      : [transaction, ...state.transactions];
    return { ...state, transactions };
  }

  function removeTransaction(state, id) {
    check(state.transactions.some((transaction) => transaction.id === id), '找不到账单。');
    return { ...state, transactions: state.transactions.filter((transaction) => transaction.id !== id) };
  }

  function applyTransactionBatch(state, operations) {
    check(Array.isArray(operations) && operations.length > 0 && operations.length <= MAX_TRANSACTION_BATCH,
      '每次可批量处理 1 至 500 笔账单。');
    const indexed = recordMap(state.transactions, '账单编号重复。');
    const accounts = recordMap(state.accounts, '账户编号重复。');
    const categories = recordMap(state.categories, '分类编号重复。');
    const additions = [];
    const changes = [];
    const defaultDate = today();

    for (const [index, row] of operations.entries()) {
      try {
        check(isRecord(row), '账单操作无效。');
        const { operation, id, value } = row;
        if (operation === 'add_transaction') {
          check(isRecord(value) && !id && !value.id, '新增账单不能指定已有账单编号。');
          check(indexed.size < MAX_TRANSACTIONS, '账单数量已达上限。');
          const after = buildTransaction(value, null, accounts, categories, defaultDate);
          check(!indexed.has(after.id), '无法生成唯一账单编号，请重试。');
          indexed.set(after.id, after);
          additions.push(after.id);
          changes.push({ operation, before: null, after });
        } else if (operation === 'edit_transaction' || operation === 'delete_transaction') {
          const before = indexed.get(id);
          check(before, operation === 'edit_transaction' ? '找不到要修改的账单。' : '找不到账单。');
          let after = null;
          if (operation === 'edit_transaction') {
            check(isRecord(value) && (!value.id || value.id === id), '修改账单资料无效。');
            after = buildTransaction(value, before, accounts, categories, defaultDate);
            indexed.set(id, after);
          } else {
            indexed.delete(id);
          }
          changes.push({ operation, before, after });
        } else {
          throw new Error('不支持这项批量账单操作。');
        }
      } catch (error) {
        const line = index + 1;
        const detail = error instanceof Error ? error.message : '账单资料无效。';
        const invalid = new Error('第 ' + line + ' 笔账单未通过校验。' + detail);
        invalid.name = 'TransactionBatchError';
        invalid.row = line;
        throw invalid;
      }
    }

    const transactions = [];
    for (const id of additions.reverse()) {
      const addition = indexed.get(id);
      if (addition) transactions.push(addition);
    }
    for (const original of state.transactions) {
      const current = indexed.get(original.id);
      if (current) transactions.push(current);
    }
    return { next: { ...state, transactions }, changes };
  }

  function upsertAccount(state, value) {
    const old = value.id && state.accounts.find((account) => account.id === value.id);
    check(!value.id || old, '找不到要修改的账户。');
    check(old || state.accounts.length < MAX_OPTIONS, '账户数量已达上限。');
    const account = cleanAccount({
      icon: 'wallet', color: '#378569', openingBalance: 0,
      ...old,
      ...value,
      id: old?.id || identifier('acct'),
      card: value.card === undefined ? old?.card : value.card,
    });
    const accounts = old ? replaceRecord(state.accounts, account) : [...state.accounts, account];
    checkUniqueNames(accounts, state.categories);
    return { ...state, accounts };
  }

  function removeAccount(state, id) {
    check(state.accounts.some((account) => account.id === id), '找不到该账户。');
    check(state.accounts.length > 1, '至少保留一个账户。');
    check(!state.transactions.some((transaction) => transaction.accountId === id || transaction.toAccountId === id),
      '该账户有账单，请先修改或删除关联账单。');
    return { ...state, accounts: state.accounts.filter((account) => account.id !== id) };
  }

  function upsertCategory(state, value) {
    const old = value.id && state.categories.find((category) => category.id === value.id);
    check(!value.id || old, '找不到要修改的分类。');
    check(!old || value.type === undefined || value.type === old.type, '已有分类的收支类型不可修改。');
    check(old || state.categories.length < MAX_OPTIONS, '分类数量已达上限。');
    const category = cleanCategory({
      icon: 'ellipsis', color: '#79856F',
      ...old,
      ...value,
      id: old?.id || identifier('cat'),
    });
    const categories = old ? replaceRecord(state.categories, category) : [...state.categories, category];
    checkUniqueNames(state.accounts, categories);
    return { ...state, categories };
  }

  function removeCategory(state, id) {
    const category = state.categories.find((item) => item.id === id);
    check(category, '找不到该分类。');
    check(state.categories.filter((item) => item.type === category.type).length > 1,
      '每种收支类型至少保留一个分类。');
    check(!state.transactions.some((transaction) => transaction.categoryId === id),
      '该分类有账单，请先修改或删除关联账单。');
    const categories = state.categories.filter((item) => item.id !== id);
    const budgets = Object.fromEntries(Object.entries(state.budgets).flatMap(([period, budget]) => {
      const limits = { ...budget.categories };
      delete limits[id];
      return budget.total > 0 || Object.keys(limits).length > 0
        ? [[period, { total: budget.total, categories: limits }]] : [];
    }));
    return { ...state, categories, budgets };
  }

  function setBudget(state, value, limit, categoryId = '') {
    const period = month(value);
    check(validAmount(limit), '预算须为零或正金额，并在可记账范围内。');
    const previous = state.budgets[period] || { total: 0, categories: {} };
    const budget = { total: previous.total, categories: { ...previous.categories } };
    if (categoryId) {
      const category = state.categories.find((item) => item.id === categoryId);
      check(category?.type === 'expense', '请选择有效的支出分类。');
      if (limit > 0) budget.categories[categoryId] = limit;
      else delete budget.categories[categoryId];
    } else {
      budget.total = limit;
    }
    const budgets = { ...state.budgets };
    if (budget.total > 0 || Object.keys(budget.categories).length > 0) budgets[period] = budget;
    else delete budgets[period];
    return { ...state, budgets };
  }

  function addToTotals(totals, transaction) {
    const { type, amount } = transaction;
    if (type === 'income') totals.income += amount;
    if (type === 'expense') totals.expense += amount;
    totals.balance = totals.income - totals.expense;
    totals.count += 1;
  }

  function blankTotals() {
    return { income: 0, expense: 0, balance: 0, count: 0 };
  }

  function monthly(state, value = month()) {
    const period = month(value);
    const totals = blankTotals();
    for (const transaction of state.transactions) {
      if (transaction.date.startsWith(period)) addToTotals(totals, transaction);
    }
    return totals;
  }

  function trend(state, value = month(), months = 6) {
    check(Number.isInteger(months) && months >= 1 && months <= 120, '统计月份数量无效。');
    const end = month(value);
    const [year, monthNumber] = end.split('-').map(Number);
    const count = Math.min(months, (year - 1900) * 12 + monthNumber);
    const periods = Array.from({ length: count }, (_, index) => addMonths(end, index + 1 - count));
    const totals = new Map(periods.map((period) => [period, { month: period, ...blankTotals() }]));
    for (const transaction of state.transactions) {
      const periodTotals = totals.get(transaction.date.slice(0, 7));
      if (periodTotals) addToTotals(periodTotals, transaction);
    }
    return [...totals.values()];
  }

  function daily(state, value = month()) {
    const period = month(value);
    const days = Array.from({ length: daysInMonth(period) }, (_, index) => ({
      date: period + '-' + String(index + 1).padStart(2, '0'),
      ...blankTotals(),
    }));
    for (const transaction of state.transactions) {
      if (transaction.date.startsWith(period)) {
        addToTotals(days[Number(transaction.date.slice(8)) - 1], transaction);
      }
    }
    return days;
  }

  function breakdown(state, value = month(), type = 'expense') {
    const period = month(value);
    check(CATEGORY_TYPES.includes(type), '请选择收入或支出分类。');
    const totals = new Map();
    for (const transaction of state.transactions) {
      const { amount, date, categoryId } = transaction;
      if (transaction.type !== type || !date.startsWith(period)) continue;
      const entry = totals.get(categoryId) || { categoryId, amount: 0, count: 0 };
      entry.amount += amount;
      entry.count += 1;
      totals.set(categoryId, entry);
    }
    return [...totals.values()].sort((first, second) => second.amount - first.amount);
  }

  function budgetStatus(state, value = month()) {
    const period = month(value);
    const budget = state.budgets[period] || { total: 0, categories: {} };
    const selected = breakdown(state, period);
    const spent = selected.reduce((sum, category) => sum + category.amount, 0);
    const categoryTotals = new Map(selected.map((category) => [category.categoryId, category.amount]));
    const categories = Object.entries(budget.categories).map(([categoryId, limit]) => {
      const spending = categoryTotals.get(categoryId) || 0;
      return { categoryId, limit, spent: spending, remaining: limit - spending };
    });
    return { total: budget.total, spent, remaining: budget.total - spent, categories };
  }

  function accountBalances(state) {
    const balances = Object.fromEntries(state.accounts.map((account) => [account.id, account.openingBalance]));
    for (const { type, amount, accountId, toAccountId } of state.transactions) {
      balances[accountId] += type === 'income' ? amount : -amount;
      if (type === 'transfer') balances[toAccountId] += amount;
    }
    return balances;
  }

  function filterTransactions(state, filters = {}) {
    const { month: period, type, accountId, categoryId, query, from, to } = filters;
    const contains = typeof query === 'string' ? nameKey(query.trim()) : '';
    const accounts = new Map(state.accounts.map(({ id, name, card }) => [
      id,
      card ? [name, card.issuer, card.network, card.name, card.tier, card.last4] : [name],
    ]));
    const categories = new Map(state.categories.map((category) => [category.id, category.name]));
    return state.transactions.filter((transaction) => {
      if (period && period !== 'all' && !transaction.date.startsWith(period)) return false;
      if (type && type !== 'all' && transaction.type !== type) return false;
      if (accountId && accountId !== 'all' && transaction.accountId !== accountId
          && transaction.toAccountId !== accountId) return false;
      if (categoryId && categoryId !== 'all' && transaction.categoryId !== categoryId) return false;
      if ((from && transaction.date < from) || (to && transaction.date > to)) return false;
      if (!contains) return true;
      const searchable = [
        transaction.note,
        categories.get(transaction.categoryId),
        ...(accounts.get(transaction.accountId) || []),
        ...(accounts.get(transaction.toAccountId) || []),
        TYPE_LABELS[transaction.type],
        transaction.date,
        String(transaction.amount / 100),
      ].filter(Boolean);
      return searchable.some((label) => nameKey(label).includes(contains));
    }).sort((first, second) => second.date.localeCompare(first.date));
  }

  function csvText(value = '') {
    // Excel may parse text that begins with a formula character after whitespace.
    const text = /^[\s\u0000-\u001F]*[=+\-@＝＋－＠]/u.test(value) || /^[\t\r\n]/.test(value)
      ? "'" + value : value;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function exportCsv(state, filters = {}) {
    const accounts = new Map(state.accounts.map((account) => [account.id, account.name]));
    const categories = new Map(state.categories.map((category) => [category.id, category.name]));
    const transactions = Array.isArray(filters) ? filters : filterTransactions(state, filters);
    const rows = transactions.map((transaction) => [
      transaction.date,
      TYPE_LABELS[transaction.type],
      (transaction.amount / 100).toFixed(2),
      csvText(categories.get(transaction.categoryId)),
      csvText(accounts.get(transaction.accountId)),
      csvText(accounts.get(transaction.toAccountId)),
      csvText(transaction.note),
    ].join(','));
    return '\uFEFF' + ['日期,类型,金额（元）,分类,账户,转入账户,备注', ...rows].join('\r\n') + '\r\n';
  }

  global.Ledger = Object.freeze({
    STORAGE_KEY, MAX_TRANSACTION_BATCH, TYPE_LABELS: Object.freeze(TYPE_LABELS),
    today, month, addMonths, parseAmount, money,
    empty, demo, load, save, parseBackup, serializeBackup, exportCsv,
    createAssistantUndo, readAssistantUndo, reverseAssistantUndo,
    upsertTransaction, removeTransaction, applyTransactionBatch, upsertAccount, removeAccount, upsertCategory, removeCategory,
    setBudget, budgetStatus, monthly, trend, daily, breakdown, accountBalances, filterTransactions,
  });
})(window);
