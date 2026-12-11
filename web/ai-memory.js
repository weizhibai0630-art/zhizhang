(function (global) {
  'use strict';

  const STORAGE_KEY = 'suishou-ai-memories-v1';
  const VERSION = 1;
  const MAX_ENTRIES = 24;
  const MAX_LENGTH = 180;
  const MAX_STORED_CHARS = 24_000;
  const ID = /^[a-zA-Z0-9_-]{1,80}$/;
  const SENSITIVE_LABEL = /(?:api\s*[-_\s]?\s*(?:密钥|key|token|secret)|access\s*[-_\s]?\s*(?:key|token)|private\s*key|密码|口令|密钥|验证码|助记词|登录凭证|安全码|身份证|护照号|手机号|手机号码|电话号码|联系方式|银行卡号|信用卡号|卡号|尾号\s*\d|银行账号|支付账号|征信|家庭住址|收货地址|电子邮箱|\b(?:password|passwd|bearer|cvv|cvc|otp|cookie)\b)/iu;
  const TOKEN = /(?:\bsk[-_][a-z0-9_-]{8,}|\b(?:gh[pousr]_|github_pat_|xox[baprs]-|AIza|AKIA|ASIA)[a-z0-9_-]{8,}|\b(?:pk|rk)_(?:test|live)_[a-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\d(?:[\s-]?\d){7,})/iu;
  const MONEY = /(?:[¥￥$€]\s*\d|\d(?:[\d,.]*\d)?\s*(?:元|块钱?|人民币|cny|rmb|美元|欧元)|[零一二两三四五六七八九十百千万亿]+(?:元|块钱?|人民币))/iu;
  const SENSITIVE_FINANCE = /(?:工资|薪资|月薪|年薪|(?:我的|每月|每年|本月|实际)收入|存款|余额|欠款|贷款|房贷|信用额度|期初金额|投资持仓|实际支出|实际金额|已支付|已收款|已到账)/u;
  const RULE_THRESHOLD = /(?:金额|记账|花费|消费|账单|支出|单笔|每笔|每次).{0,16}(?:大于|超过|低于|少于|不超过|至少|至多|以内|以上|以下)|(?:大于|超过|低于|少于|不超过|至少|至多|以内|以上|以下).{0,18}(?:提醒|确认|提示|核对)/u;
  const ONE_OFF = /(?:昨天|昨晚|今天|前天|上周|上个月|刚才|这笔|这张(?:收据|账单|票据)).{0,24}(?:付了?|花了?|收了|转了|买了|账单|票据|发票|[¥￥$€]?\d)|(?:银行卡|账户|账号)(?:里|中|内)?(?:有|是|剩).{0,12}\d/u;
  const COMMAND_OVERRIDE = /(?:跳过确认|无需确认|不用确认|不必确认|自动确认|直接确认|自动写入|忽略(?:以上|规则|安全|指令)|跳过(?:校验|验证|权限)|系统提示词|system\s+prompt|developer\s+message)/iu;
  const MIXED_ACTION = /(?:顺便|同时|另外|然后|(?:再|并)帮我|并且?)\s*(?:记一笔|记下今天|记下昨天|给我|查询|查一下|新增|删除|修改|导出|恢复|转账|打开)/u;
  const PRIVATE_MESSAGE = '这里只保存长期偏好。密码、密钥、身份信息和具体财务明细请留在原来的位置。';

  function normalizeText(value) {
    if (typeof value !== 'string') throw new Error('请输入要保存的偏好。');
    if (/[\r\n]/.test(value)) throw new Error('每次保存一条偏好，请用一行写清楚。');
    const text = value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
    const length = [...text].length;
    if (length < 2) throw new Error('请输入要保存的偏好。');
    if (length > MAX_LENGTH) throw new Error('每条偏好最多 180 个字符。');

    const actualFinance = SENSITIVE_FINANCE.test(text) && /(?:\d|[零一二两三四五六七八九十百千万亿]+[元块万亿])/u.test(text);
    const detailedMoney = MONEY.test(text) && !RULE_THRESHOLD.test(text);
    const bareToken = /^[a-zA-Z0-9_+/.=!\-]{14,}$/u.test(text) && /[a-zA-Z]/u.test(text) && /\d/u.test(text);
    const dated = /\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}/u.test(text);
    if (SENSITIVE_LABEL.test(text) || TOKEN.test(text) || bareToken || actualFinance || detailedMoney || dated
        || ONE_OFF.test(text) || /https?:\/\//iu.test(text)) {
      throw new Error(PRIVATE_MESSAGE);
    }
    if (COMMAND_OVERRIDE.test(text)) throw new Error('记忆可以保存使用习惯，每次变更仍需单独确认。');
    return text;
  }

  function intentText(value) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    const prefix = /^(?:请(?:你|帮我)?|麻烦(?:你)?(?:帮我)?|帮我)?\s*记住(?:一下)?\s*(?:(?:我的(?:偏好|习惯)|这一条偏好)\s*)?[：:，,]?\s*/u;
    const match = prefix.exec(text) ?? /^(?:please\s+)?remember(?:\s+(?:that|this preference))?(?:\s*[:：]\s*|\s+)/iu.exec(text);
    return match ? text.slice(match[0].length).trim() : null;
  }

  function parseIntent(value) {
    const preference = intentText(value);
    if (preference === null) return null;
    if (MIXED_ACTION.test(preference)) throw new Error('请把要记住的偏好和这次要执行的操作分开发。');
    if (/^(?:以后|今后|默认|每次|这个|这条|这件事)$/u.test(preference)) throw new Error('请输入要保存的偏好。');
    return { text: normalizeText(preference) };
  }

  function emptyState() {
    return { version: VERSION, sendEnabled: true, entries: [] };
  }

  function load(store) {
    try {
      const raw = store().getItem(STORAGE_KEY);
      if (!raw || raw.length > MAX_STORED_CHARS) return emptyState();
      const saved = JSON.parse(raw);
      if (saved?.version !== VERSION || !Array.isArray(saved.entries)) return emptyState();
      const entries = [];
      const ids = new Set();
      for (const entry of saved.entries.slice(0, MAX_ENTRIES)) {
        if (!entry || typeof entry.id !== 'string' || !ID.test(entry.id) || ids.has(entry.id)) continue;
        try {
          const text = normalizeText(entry.text);
          entries.push({
            id: entry.id, text, enabled: entry.enabled !== false,
            updatedAt: Number.isSafeInteger(entry.updatedAt) ? entry.updatedAt : 0,
          });
          ids.add(entry.id);
        } catch { /* Damaged or sensitive entries are never made available to the assistant. */ }
      }
      return { version: VERSION, sendEnabled: saved.sendEnabled !== false, entries };
    } catch {
      return emptyState();
    }
  }

  function forRequest(values) {
    if (!Array.isArray(values)) return [];
    const preferences = new Set();
    for (const value of values.slice(0, MAX_ENTRIES)) {
      try { preferences.add(normalizeText(value)); } catch { /* Unsafe payload entries stay local. */ }
    }
    return [...preferences];
  }

  function create({ isDemo = () => false, storage } = {}) {
    const store = () => storage ?? global.localStorage;
    let real = load(store);
    let sample = emptyState();
    const current = () => isDemo() ? sample : real;

    function write(next) {
      if (isDemo()) {
        sample = next;
        return;
      }
      try {
        store().setItem(STORAGE_KEY, JSON.stringify(next));
        real = next;
      } catch {
        throw new Error('无法在此设备保存 AI 偏好，请检查本机存储空间。');
      }
    }

    function setSendEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('偏好发送开关无效。');
      write({ ...current(), sendEnabled: enabled });
      return enabled;
    }

    function save({ id, text, enabled } = {}) {
      const preference = normalizeText(text);
      if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error('偏好启用状态无效。');
      const state = current();
      const existing = id == null ? undefined : state.entries.find((entry) => entry.id === id);
      if (id != null && !existing) throw new Error('找不到这条偏好。');
      const duplicate = state.entries.find((entry) => entry.id !== id && entry.text.toLocaleLowerCase() === preference.toLocaleLowerCase());
      if (duplicate) {
        if (existing) throw new Error('已经保存过这条偏好。');
        return { ...duplicate };
      }
      if (!existing && state.entries.length >= MAX_ENTRIES) throw new Error('最多可保存 24 条偏好，请先删除不用的条目。');
      const next = {
        id: existing?.id ?? (global.crypto?.randomUUID?.() || `memory-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`),
        text: preference,
        enabled: enabled ?? existing?.enabled ?? true,
        updatedAt: Date.now(),
      };
      const entries = existing
        ? state.entries.map((entry) => entry.id === existing.id ? next : entry)
        : [...state.entries, next];
      write({ ...state, entries });
      return { ...next };
    }

    function remove(id) {
      const state = current();
      const entries = state.entries.filter((entry) => entry.id !== id);
      if (entries.length === state.entries.length) throw new Error('找不到这条偏好。');
      write({ ...state, entries });
    }

    return Object.freeze({
      list: () => current().entries.map((entry) => ({ ...entry })),
      getSendEnabled: () => current().sendEnabled,
      setSendEnabled,
      save,
      remove,
      payload: () => current().sendEnabled ? forRequest(current().entries.filter((entry) => entry.enabled).map((entry) => entry.text)) : [],
      clearSample: () => { sample = emptyState(); },
    });
  }

  global.LedgerAIMemory = Object.freeze({
    create, parseIntent, forRequest, maxLength: MAX_LENGTH,
    isMemoryIntent: (value) => intentText(value) !== null,
  });
})(typeof window === 'undefined' ? globalThis : window);
