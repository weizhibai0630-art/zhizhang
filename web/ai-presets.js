(() => {
  'use strict';

  const list = Object.freeze([
    { id: 'deepseek-flash', name: 'DeepSeek Flash', endpoint: 'https://api.deepseek.com/chat/completions',
      model: 'deepseek-flash', icon: 'deepseek' },
    { id: 'deepseek-pro', name: 'DeepSeek V4 Pro', endpoint: 'https://api.deepseek.com/chat/completions',
      model: 'deepseek-v4-pro', icon: 'deepseek' },
    { id: 'openai', name: 'OpenAI GPT-5.4 mini', endpoint: 'https://api.openai.com/v1/chat/completions',
      model: 'gpt-5.4-mini', icon: 'openai' },
    { id: 'gemini', name: 'Gemini 3.8 Flash', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      model: 'gemini-3.8-flash', icon: 'gemini' },
    { id: 'claude', name: 'Claude Sonnet 5.5', endpoint: 'https://api.anthropic.com/v1/chat/completions',
      model: 'claude-sonnet-5-5', icon: 'claude' },
    { id: 'qwen', name: '通义千问 Plus · 北京', endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
      model: 'qwen-plus', icon: 'qwen' },
    { id: 'kimi', name: 'Kimi K3.1 Pro', endpoint: 'https://api.moonshot.ai/v1/chat/completions',
      model: 'kimi-k3.1-pro', icon: 'kimi' },
    { id: 'grok', name: 'Grok 4.3', endpoint: 'https://api.x.ai/v1/chat/completions',
      model: 'grok-4.3', icon: 'grok' },
    { id: 'doubao', name: '豆包 Seed 2.1 Lite', endpoint: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      model: 'doubao-seed-2-1-lite-260915', icon: 'default' },
  ].map((preset) => Object.freeze(preset)));

  function get(id) {
    return list.find((preset) => preset.id === id) ?? null;
  }

  function match(endpoint, model) {
    if (typeof endpoint !== 'string' || typeof model !== 'string') return null;
    try {
      const address = new URL(endpoint.trim());
      if (address.protocol !== 'https:' || address.username || address.password || /[?#]/.test(address.href)) return null;
      const selected = address.origin + address.pathname.replace(/\/+$/, '');
      const modelId = model.trim();
      return list.find((preset) => preset.model === modelId
        && (preset.endpoint === selected || preset.endpoint === selected + '/chat/completions')) ?? null;
    } catch {
      return null;
    }
  }

  window.LedgerAIPresets = Object.freeze({ list, get, match });
})();
