(() => {
  'use strict';

  const legacySettingsKey = 'suishou-ai-connection-v1';
  const profilesKey = 'suishou-ai-profiles-v2';
  const defaultEndpoint = 'https://api.openai.com/v1/chat/completions';
  const profileLimit = 40;
  const profileNameLimit = 40;
  const timeoutMs = 45_000;
  const reasoningTimeoutMs = 180_000;
  const maximumBody = 1024 * 1024;
  const providerOptions = Object.freeze({
    auto: '自动匹配', default: '智账', deepseek: 'DeepSeek', openai: 'OpenAI',
    claude: 'Claude', gemini: 'Gemini', qwen: '通义千问', kimi: 'Kimi', grok: 'Grok', ollama: 'Ollama',
  });
  const reasoningOptions = Object.freeze({ off: '关闭', low: '低', medium: '中', high: '高' });
  const lowHighMaxEfforts = Object.freeze({ low: 'low', medium: 'high', high: 'max' });
  const deepSeekModels = /^(?:deepseek-flash|deepseek-v4-(?:flash(?:-vision-exp)?|pro)|deepseek-chat|deepseek-reasoner)$/i;
  const kimiEffortModels = /^kimi-k(?:3|3\.1-pro(?:-highspeed)?)$/i;
  const kimiToggleModels = /^kimi-k2\.[56]$/i;
  const geminiEffortModels = /^gemini-(?:3(?:\.\d+)?-(?:flash(?:-lite)?|pro)(?:-preview)?|4-(?:neon|hydrogen))(?:-\d{2}-\d{2})?$/i;
  const claudeModelsWithAutomaticTools = /^claude-(?:fable-5-[12]|mythos-5-[12]|opus-5-5|sonnet-5-5)(?:-\d{8})?$/i;
  const openAiReasoningModels = /^(?:gpt-5(?:-mini|-nano|\.[12])?|o1|o3(?:-mini)?|o4-mini)(?:-\d{4}-\d{2}-\d{2})?$/i;
  const openAiDisableModels = /^gpt-5\.[12](?:-\d{4}-\d{2}-\d{2})?$/i;
  const openAiNoReasoningForTools = /^gpt-5\.[456](?:-mini|-nano|-sol|-terra|-luna)?(?:-\d{4}-\d{2}-\d{2})?$/i;
  const nativeRequests = new Map();
  const browserCredentials = new Map();
  const credentialVersions = new Map();
  let requestNumber = 0;

  function android() {
    const bridge = window.LedgerAndroid;
    return typeof bridge?.requestAI === 'function' ? bridge : null;
  }

  function normalizeEndpoint(value) {
    let address;
    try {
      address = new URL(String(value).trim());
    } catch {
      throw new Error('请输入有效的 API 地址。');
    }
    const local = !android() && address.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(address.hostname);
    if (address.protocol !== 'https:' && !local) throw new Error('API 地址须使用 HTTPS。');
    if (address.username || address.password || /[?#]/.test(address.href)) {
      throw new Error('API 地址中请勿填写密钥、查询参数或书签。');
    }
    const path = address.pathname.replace(/\/+$/, '');
    if (!path) address.pathname = address.hostname === 'api.deepseek.com' ? '/chat/completions' : '/v1/chat/completions';
    else if (!path.endsWith('/chat/completions')) address.pathname = `${path}/chat/completions`;
    else address.pathname = path;
    if (address.href.length > 2048) throw new Error('API 地址过长。');
    return address.href;
  }

  function defaultProfile() {
    return { id: '', name: '', endpoint: defaultEndpoint, model: '', icon: 'auto', reasoningEffort: 'off' };
  }

  function nameKey(name) {
    return name.normalize('NFKC').toLocaleLowerCase('zh-CN');
  }

  function isReasoningEffort(value) {
    return typeof value === 'string' && Object.hasOwn(reasoningOptions, value);
  }

  function sensitive(value) {
    return /\b(?:sk|rk|pk)-(?:proj-|live-|test-)?[a-z0-9_-]{12,}\b|\bBearer[ \t]+[a-z0-9_.-]{12,}/i.test(value);
  }

  function profileData(value) {
    if (typeof value?.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(value.id)) {
      throw new Error('模型配置编号无效。');
    }
    const name = typeof value.name === 'string' ? value.name.trim() : '';
    const model = typeof value.model === 'string' ? value.model.trim() : '';
    if (!name || name.length > profileNameLimit || /[\u0000-\u001f\u007f]/u.test(name)) {
      throw new Error('配置名称须为 1 至 40 个字符。');
    }
    if (!model || model.length > 160 || /[\u0000-\u001f\u007f]/u.test(model)) {
      throw new Error('请填写 API 服务提供的模型名称。');
    }
    if (!Object.hasOwn(providerOptions, value.icon)) throw new Error('请选择有效的 AI 图标。');
    const endpoint = normalizeEndpoint(value.endpoint);
    if (sensitive(name) || sensitive(model) || sensitive(endpoint)) {
      throw new Error('请将密钥仅填入 API 密钥栏。');
    }
    const reasoningEffort = isReasoningEffort(value.reasoningEffort) ? value.reasoningEffort : 'off';
    return { id: value.id, name, endpoint, model, icon: value.icon, reasoningEffort };
  }

  function legacyProfiles() {
    try {
      const stored = JSON.parse(localStorage.getItem(legacySettingsKey));
      if (stored?.model) {
        const profile = profileData({ ...stored, id: 'legacy-default', name: String(stored.model).trim().slice(0, profileNameLimit),
          icon: Object.hasOwn(providerOptions, stored.icon) ? stored.icon : 'auto' });
        return { version: 2, activeId: profile.id, profiles: [profile] };
      }
    } catch {
      // An incomplete legacy configuration stays untouched; the setup form remains available.
    }
    return { version: 2, activeId: '', profiles: [] };
  }

  function checkCatalog(profiles) {
    if (new Set(profiles.map((profile) => profile.id)).size !== profiles.length) {
      throw new Error('检测到重复的模型配置编号。');
    }
    if (new Set(profiles.map((profile) => nameKey(profile.name))).size !== profiles.length) {
      throw new Error('已有同名模型配置，请换一个名称。');
    }
  }

  function loadProfiles(writing = false) {
    try {
      const raw = localStorage.getItem(profilesKey);
      if (raw === null) return legacyProfiles();
      const stored = JSON.parse(raw);
      if (stored?.version !== 2 || !Array.isArray(stored.profiles) || stored.profiles.length > profileLimit) {
        throw new Error('invalid profile catalog');
      }
      const profiles = stored.profiles.map(profileData);
      checkCatalog(profiles);
      const selected = profiles.find((profile) => profile.id === stored.activeId) ?? profiles[0];
      return { version: 2, activeId: selected?.id ?? '', profiles };
    } catch {
      if (writing) throw new Error('无法读取本机模型配置，原有设置已保留。');
      return legacyProfiles();
    }
  }

  function selectedProfile(catalog) {
    return catalog.profiles.find((profile) => profile.id === catalog.activeId) ?? defaultProfile();
  }

  function read() {
    return selectedProfile(loadProfiles());
  }

  function listProfiles() {
    const known = new Map();
    return loadProfiles().profiles.map((profile) => {
      if (!known.has(profile.endpoint)) known.set(profile.endpoint, hasKey(profile.endpoint));
      return { ...profile, configured: known.get(profile.endpoint) };
    });
  }

  function profileId() {
    return 'profile-' + (window.crypto?.randomUUID?.() ?? (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)));
  }

  function persistProfiles(catalog, setupCredential) {
    const raw = JSON.stringify(catalog);
    let previous;
    try {
      previous = localStorage.getItem(profilesKey);
      localStorage.setItem(profilesKey, raw);
    } catch {
      throw new Error('无法在此设备保存 API 设置。');
    }
    if (!setupCredential) return;
    try {
      if (setupCredential()) return;
    } catch {
      // Leave the former profiles and selection intact when the native key does not save.
    }
    try {
      if (localStorage.getItem(profilesKey) === raw) {
        if (previous === null) localStorage.removeItem(profilesKey);
        else localStorage.setItem(profilesKey, previous);
      }
    } catch {
      // A storage failure still cannot put a secret in the web configuration.
    }
    throw new Error('无法保存密钥，请重新打开应用后再试。');
  }

  function iconFor(settings = read()) {
    let id = Object.hasOwn(providerOptions, settings.icon) ? settings.icon : 'auto';
    if (id === 'auto') {
      let host = '';
      try { host = new URL(settings.endpoint).hostname; } catch { /* The address can be incomplete while editing. */ }
      const model = String(settings.model || '');
      const candidates = [
        ['deepseek', /deepseek/i], ['claude', /anthropic|claude/i], ['gemini', /googleapis|gemini|generativelanguage/i],
        ['qwen', /qwen|dashscope|aliyun|tongyi/i], ['kimi', /kimi|moonshot/i], ['grok', /grok|(?:^|\.)x\.ai$/i],
        ['ollama', /ollama/i], ['openai', /openai|(?:^|\W)gpt-|^o[1-9](?:-|$)/i],
      ];
      id = candidates.find(([, match]) => match.test(host))?.[0]
        || candidates.find(([, match]) => match.test(model))?.[0] || 'default';
      if (!settings.model && id === 'openai') id = 'default';
    }
    return { id, name: providerOptions[id], src: id === 'default' ? '' : `assets/providers/${id}.png` };
  }

  function reasoningSupport(settings = read()) {
    let host = '';
    try { host = new URL(settings?.endpoint).hostname; } catch { /* The setting form may still be incomplete. */ }
    const model = String(settings?.model ?? '').trim();
    if (host === 'api.deepseek.com') {
      const supported = deepSeekModels.test(model);
      return { provider: 'deepseek', supported, canDisable: supported };
    }
    if (host === 'api.moonshot.ai' || host === 'api.moonshot.cn') {
      return { provider: 'kimi', supported: kimiEffortModels.test(model), canDisable: false };
    }
    if (host === 'generativelanguage.googleapis.com') {
      return { provider: 'gemini', supported: geminiEffortModels.test(model), canDisable: false };
    }
    if (host === 'api.anthropic.com') {
      return { provider: 'claude', supported: false, canDisable: false };
    }
    if (host === 'ark.cn-beijing.volces.com') {
      return { provider: 'doubao', supported: false, canDisable: false };
    }
    if (host === 'api.openai.com') {
      return { provider: 'openai', supported: openAiReasoningModels.test(model), canDisable: openAiDisableModels.test(model) };
    }
    return { provider: '', supported: false, canDisable: false };
  }

  function reasoningParameters(profile, support, usesTools) {
    const effort = support.supported ? profile.reasoningEffort : 'off';
    if (support.provider === 'deepseek') {
      if (effort === 'off') return { thinking: { type: 'disabled' } };
      return { thinking: { type: 'enabled' }, reasoning_effort: lowHighMaxEfforts[effort] };
    }
    if (support.provider === 'kimi') {
      if (support.supported) return { reasoning_effort: lowHighMaxEfforts[effort] ?? 'max' };
      if (kimiToggleModels.test(profile.model)) return { thinking: { type: 'disabled' } };
    }
    if (support.provider === 'gemini' && effort !== 'off') {
      const level = effort === 'medium' && /^gemini-3-pro(?:-|$)/i.test(profile.model) ? 'high' : effort;
      return { reasoning_effort: level };
    }
    if (support.provider === 'doubao' && /^doubao-seed-2-[01]-/i.test(profile.model)) {
      return { thinking: { type: 'disabled' } };
    }
    if (support.provider === 'openai') {
      if (effort !== 'off') return { reasoning_effort: effort };
      // GPT-5.4 and later require non-reasoning mode for Chat Completions tool calls.
      if (support.canDisable || (usesTools && openAiNoReasoningForTools.test(profile.model))) {
        return { reasoning_effort: 'none' };
      }
    }
    return {};
  }

  function withoutGoogleThoughtSignature(value) {
    if (typeof value?.extra_content?.google?.thought_signature !== 'string') return value;
    const { extra_content, ...rest } = value;
    const { google, ...otherContent } = extra_content;
    const { thought_signature, ...otherGoogle } = google;
    if (Object.keys(otherGoogle).length) otherContent.google = otherGoogle;
    if (Object.keys(otherContent).length) rest.extra_content = otherContent;
    return rest;
  }

  function scopedGeminiMessages(messages, replayToolMetadata) {
    if (!Array.isArray(messages)) return messages;
    const latest = messages.findLastIndex((message) => message?.role === 'user');
    return messages.map((message, index) => {
      if (message?.role !== 'assistant' || (replayToolMetadata === 'gemini' && latest >= 0 && index > latest)) return message;
      const plain = withoutGoogleThoughtSignature(message);
      if (!Array.isArray(plain.tool_calls)) return plain;
      const toolCalls = plain.tool_calls.map((tool) => {
        const safeTool = withoutGoogleThoughtSignature(tool);
        const fn = withoutGoogleThoughtSignature(tool?.function);
        return fn === tool?.function ? safeTool : { ...safeTool, function: fn };
      });
      return { ...plain, tool_calls: toolCalls };
    });
  }

  function reasoningMessages(messages, replayReasoning, usesTools) {
    if (!Array.isArray(messages)) return messages;
    if (!replayReasoning) {
      return messages.map((message) => {
        if (message?.role !== 'assistant' || !Object.hasOwn(message, 'reasoning_content')) return message;
        const { reasoning_content, ...plainMessage } = message;
        return plainMessage;
      });
    }
    if (!usesTools) return messages;

    // Saved history contains visible text only. A fresh tool turn can use that
    // history as context while retaining exact reasoning from the current turn.
    const current = messages.findLastIndex((message) => message?.role === 'user');
    const start = messages.findIndex((message) => ['user', 'assistant'].includes(message?.role));
    if (start < 0 || current <= start) return messages;
    const history = messages.slice(start, current);
    if (!history.some((message) => message?.role === 'assistant' && typeof message.reasoning_content !== 'string')) return messages;
    const transcript = history.filter((message) => ['user', 'assistant'].includes(message?.role))
      .map(({ role, content }) => ({ role, content }));
    const context = {
      role: 'user',
      content: '以下是先前的对话记录，仅供参考。以最后一条用户消息作为本次请求。\n' + JSON.stringify(transcript),
    };
    return [...messages.slice(0, start), context, ...messages.slice(current)];
  }

  function hasKey(endpoint) {
    try {
      const address = normalizeEndpoint(endpoint);
      const bridge = android();
      return bridge ? bridge.hasAIKey(address) : browserCredentials.has(address);
    } catch {
      return false;
    }
  }

  function credentialVersion(endpoint) {
    return credentialVersions.get(endpoint) ?? 0;
  }

  function updateCredentialVersion(endpoint) {
    credentialVersions.set(endpoint, credentialVersion(endpoint) + 1);
  }

  function saveProfile({ id, name, endpoint, model, key, icon, reasoningEffort, select = true }) {
    const catalog = loadProfiles(true);
    const previous = id ? catalog.profiles.find((profile) => profile.id === id) : null;
    if (id && !previous) throw new Error('找不到要修改的模型配置。');
    if (!previous && catalog.profiles.length >= profileLimit) throw new Error('最多可保存 40 个模型配置。');
    if (reasoningEffort !== undefined && !isReasoningEffort(reasoningEffort)) {
      throw new Error('请选择有效的思考程度。');
    }
    const next = profileData({ id: previous?.id ?? profileId(), name: name ?? previous?.name,
      endpoint: endpoint ?? previous?.endpoint, model: model ?? previous?.model, icon: icon ?? previous?.icon ?? 'auto',
      reasoningEffort: reasoningEffort ?? previous?.reasoningEffort });
    const secret = String(key ?? '').trim();
    if (secret && (secret.length > 2048 || /[^\x21-\x7e]/.test(secret))) throw new Error('API 密钥格式不正确，请重新复制。');
    if (secret && (secret === next.name || secret === next.model
      || (secret.length >= 12 && [next.name, next.model, next.endpoint].some((part) => part.includes(secret))))) {
      throw new Error('请将密钥仅填入 API 密钥栏。');
    }
    const profiles = previous
      ? catalog.profiles.map((profile) => profile.id === id ? next : profile)
      : [...catalog.profiles, next];
    checkCatalog(profiles);
    const bridge = android();
    if (secret && bridge && typeof bridge.clearAIKeyForEndpoint !== 'function'
      && catalog.profiles.some((profile) => profile.endpoint !== next.endpoint && hasKey(profile.endpoint))) {
      throw new Error('请升级智账后再保存多个 API 地址的密钥。');
    }
    const newCatalog = { version: 2, profiles, activeId: select || !catalog.activeId ? next.id : catalog.activeId };
    const setupCredential = secret ? () => {
      if (bridge) {
        if (!bridge.setAIKey(next.endpoint, secret)) return false;
      } else {
        browserCredentials.set(next.endpoint, secret);
      }
      updateCredentialVersion(next.endpoint);
      return true;
    } : undefined;
    persistProfiles(newCatalog, setupCredential);
    return next;
  }

  function save({ endpoint, model, key, icon }) {
    const current = read();
    const address = normalizeEndpoint(endpoint);
    if (!String(key ?? '').trim() && !hasKey(address)) throw new Error('请输入与该 API 地址对应的密钥。');
    return saveProfile({ id: current.id || undefined, name: current.name || '默认模型',
      endpoint: address, model, key, icon: icon ?? current.icon });
  }

  function selectProfile(id) {
    const catalog = loadProfiles(true);
    const target = catalog.profiles.find((profile) => profile.id === id);
    if (!target) throw new Error('找不到要切换的模型配置。');
    if (catalog.activeId !== id) persistProfiles({ ...catalog, activeId: id });
    return target;
  }

  function removeProfile(id) {
    const catalog = loadProfiles(true);
    if (!catalog.profiles.some((profile) => profile.id === id)) throw new Error('找不到要删除的模型配置。');
    const profiles = catalog.profiles.filter((profile) => profile.id !== id);
    const next = { ...catalog, profiles,
      activeId: catalog.activeId === id ? profiles[0]?.id ?? '' : catalog.activeId };
    persistProfiles(next);
    return selectedProfile(next);
  }

  function clearKey(endpoint = read().endpoint) {
    const address = normalizeEndpoint(endpoint);
    const bridge = android();
    if (bridge) {
      const remove = typeof bridge.clearAIKeyForEndpoint === 'function'
        ? () => bridge.clearAIKeyForEndpoint(address) : () => !bridge.hasAIKey(address) || bridge.clearAIKey();
      try {
        if (remove()) {
          updateCredentialVersion(address);
          return;
        }
      } catch {
        // The current configuration remains unchanged on a native failure.
      }
      throw new Error('暂时无法清除密钥，请重试。');
    }
    browserCredentials.delete(address);
    updateCredentialVersion(address);
  }

  function providerError(status, note) {
    if (status === 401 || status === 403) return 'API 服务未授权，请核对密钥和模型权限。';
    if (status === 404) return 'API 未找到接口或模型，请核对地址与模型名称。';
    if (status === 429) return 'API 请求受限，请稍后重试或检查服务额度。';
    if (status === 400 || status === 422) return 'API 拒绝了请求，请检查模型是否支持 Chat Completions 工具调用。';
    if (status === 402) return 'API 服务提示额度或余额不足。';
    if (status >= 300 && status < 400) return 'API 地址发生跳转，请填写服务的实际接口地址。';
    if (status >= 500) return `API 服务暂时不可用（HTTP ${status}）。`;
    return Number.isInteger(status) && status > 0 ? `API 请求未成功（HTTP ${status}）。` : note || '无法连接 API 服务。';
  }

  function parseResponse(raw) {
    if (typeof raw !== 'string' || raw.length > maximumBody) throw new Error('API 响应过大或格式不正确。');
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error('API 响应不是 JSON，请检查接口地址。');
    }
    if (!Array.isArray(data?.choices) || !data.choices.length) throw new Error('API 响应缺少对话内容，请检查模型或接口地址。');
    return data;
  }

  window.ledgerAIResult = (result) => {
    const pending = nativeRequests.get(result?.id);
    if (!pending) return;
    if (result.status === 'cancel') {
      pending.fail(new DOMException('已停止请求', 'AbortError'));
      return;
    }
    if (result.status !== 'success') {
      pending.fail(new Error(providerError(result.code, result.message)));
      return;
    }
    try {
      pending.complete(parseResponse(result.body));
    } catch (error) {
      pending.fail(error);
    }
  };

  function nativeCall(bridge, endpoint, body, signal, longRequest) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const id = `ai-${Date.now()}-${++requestNumber}`;
      const finish = (complete, value) => {
        if (!nativeRequests.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        complete(value);
      };
      const cancel = (reason) => {
        finish(reject, reason);
        try { bridge.cancelAI(id); } catch { /* The request is already detached from the UI. */ }
      };
      const stop = () => cancel(signal.reason || new DOMException('已停止请求', 'AbortError'));
      const timer = setTimeout(() => cancel(timeoutError(longRequest)), longRequest ? reasoningTimeoutMs : timeoutMs);
      nativeRequests.set(id, {
        complete: (data) => finish(resolve, data),
        fail: (error) => finish(reject, error),
      });
      signal?.addEventListener('abort', stop, { once: true });
      try {
        bridge.requestAI(id, endpoint, body);
      } catch {
        finish(reject, new Error('无法发起 API 请求。'));
      }
    });
  }

  async function readBrowserBody(response) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('API 未返回对话内容。');
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return text + decoder.decode();
        size += value.byteLength;
        if (size > maximumBody) throw new Error('API 响应过大。');
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  function timeoutError(longRequest) {
    return new Error(longRequest ? '思考超时，请降低思考程度或重试。' : '请求超时，请检查网络后重试。');
  }

  async function browserCall(endpoint, secret, body, signal, longRequest) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const stop = () => controller.abort(signal.reason);
    const timer = setTimeout(() => controller.abort(timeoutError(longRequest)), longRequest ? reasoningTimeoutMs : timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      let response;
      try {
        response = await fetch(endpoint, {
          method: 'POST', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
          body, signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw new Error('无法连接 API。电脑预览还需要服务允许浏览器跨域请求。');
      }
      if (!response.ok) throw new Error(providerError(response.status));
      try {
        return parseResponse(await readBrowserBody(response));
      } catch (error) {
        if (controller.signal.aborted) throw controller.signal.reason;
        throw error;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  function client(profileId) {
    const chosen = profileId ? loadProfiles().profiles.find((profile) => profile.id === profileId) : read();
    if (!chosen) throw new Error('找不到该模型配置。');
    const { endpoint, model } = chosen;
    if (!model || !hasKey(endpoint)) throw new Error('请先配置 API 地址、模型和密钥。');
    const bridge = android();
    const browserSecret = browserCredentials.get(endpoint);
    const keyVersion = credentialVersion(endpoint);
    const support = reasoningSupport(chosen);
    const replayToolMetadata = support.provider === 'gemini' && /^gemini-[34](?:[.-]|$)/i.test(model) ? 'gemini' : '';
    const longRequest = replayToolMetadata === 'gemini'
      || (support.supported && (chosen.reasoningEffort !== 'off' || support.provider === 'kimi'));
    const replayReasoning = support.supported && (support.provider === 'kimi' || (support.provider === 'deepseek' && longRequest));
    const useAutomaticTools = (support.provider === 'deepseek' && replayReasoning)
      || (support.provider === 'claude' && claudeModelsWithAutomaticTools.test(model));
    const call = (payload, { signal } = {}) => {
      if (keyVersion !== credentialVersion(endpoint)) throw new Error('API 密钥已更新，请重新发起请求。');
      const usesTools = Array.isArray(payload.tools) && payload.tools.length > 0;
      const toolChoice = useAutomaticTools && usesTools && payload.tool_choice !== undefined && payload.tool_choice !== 'none'
        ? { tool_choice: 'auto' } : {};
      const messages = scopedGeminiMessages(reasoningMessages(payload.messages, replayReasoning, usesTools), replayToolMetadata);
      const body = JSON.stringify({ ...payload, model, stream: false, ...toolChoice,
        messages, ...reasoningParameters(chosen, support, usesTools) });
      if (new TextEncoder().encode(body).length > maximumBody) throw new Error('对话太长，请新建对话后再试。');
      return bridge ? nativeCall(bridge, endpoint, body, signal, longRequest) : browserCall(endpoint, browserSecret, body, signal, longRequest);
    };
    return Object.defineProperties(call, {
      replayReasoning: { value: replayReasoning },
      replayToolMetadata: { value: replayToolMetadata },
    });
  }

  window.LedgerAIConnection = Object.freeze({ read, save, clearKey, hasKey, client, normalizeEndpoint, iconFor, providerOptions,
    listProfiles, saveProfile, selectProfile, removeProfile, reasoningOptions, reasoningSupport,
    onAndroid: () => Boolean(android()) });
})();
