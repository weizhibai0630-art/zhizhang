(() => {
  'use strict';

  const records = new WeakMap();
  const selector = 'select:not([multiple], [data-native-select])';
  let panel;
  let heading;
  let list;
  let dismiss;
  let active;
  let typeahead = '';
  let lastKeyTime = 0;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const node = element('i', `icon icon-${name}`);
    node.setAttribute('aria-hidden', 'true');
    return node;
  }

  function fieldName(source) {
    const explicitName = source.getAttribute('aria-label')?.trim();
    if (explicitName) return explicitName;
    const labels = (source.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/).filter(Boolean);
    const named = labels.map((id) => document.getElementById(id)?.textContent.trim()).filter(Boolean).join(' ');
    if (named) return named;
    const label = source.labels?.[0];
    const visibleLabel = label?.querySelector(':scope > span:not(.select-menu-trigger)')?.textContent.trim();
    if (visibleLabel) return visibleLabel;
    const text = label && [...label.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent).join(' ').trim();
    return text || '选择选项';
  }

  function usableOption(option) {
    return !option.disabled && !option.closest('optgroup[disabled]');
  }

  function refresh(record) {
    const { source, trigger, summary } = record;
    const selected = source.selectedOptions[0];
    const name = fieldName(source);
    const value = selected?.label.trim() || '请选择';
    const disabled = source.matches(':disabled');
    summary.textContent = value;
    trigger.setAttribute('aria-label', `${name}，${value}`);
    trigger.setAttribute('aria-disabled', String(disabled));
    trigger.tabIndex = disabled ? -1 : 0;
    trigger.classList.toggle('is-placeholder', !selected?.value);
  }

  function enhance(source) {
    if (source.size > 1) return;
    let record = records.get(source);
    if (!record) {
      const trigger = element('span', 'select-menu-trigger');
      const summary = element('span', 'select-menu-value');
      trigger.append(summary, icon('chevron-down'));
      trigger.setAttribute('role', 'button');
      trigger.setAttribute('aria-haspopup', 'dialog');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-controls', panel.id);
      source.classList.add('select-menu-source');
      source.setAttribute('aria-hidden', 'true');
      source.tabIndex = -1;
      record = { source, trigger, summary };
      records.set(source, record);
      trigger.addEventListener('click', (event) => {
        event.preventDefault();
        open(record);
      });
      trigger.addEventListener('keydown', (event) => {
        if (!['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        open(record);
      });
    }
    if (source.nextElementSibling !== record.trigger) source.after(record.trigger);
    refresh(record);
  }

  function enableInside(root) {
    if (root instanceof HTMLSelectElement && root.matches(selector)) enhance(root);
    root.querySelectorAll?.(selector).forEach(enhance);
  }

  function listOptions() {
    return [...list.querySelectorAll('.select-menu-option:not(:disabled)')];
  }

  function moveFocus(item) {
    if (!item) {
      dismiss.focus({ preventScroll: true });
      return;
    }
    const previous = list.querySelector('[tabindex="0"]');
    if (previous) previous.tabIndex = -1;
    item.tabIndex = 0;
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'nearest' });
  }

  function displayOptions(preferredIndex) {
    const source = active.record.source;
    const name = fieldName(source);
    heading.textContent = name;
    list.setAttribute('aria-label', name);
    list.replaceChildren();
    const groups = new Map();
    const options = Array.from(source.options, (option, index) => [index, option])
      .filter(([, option]) => !option.hidden && !option.closest('optgroup[hidden]'));
    const hasGlyph = options.some(([, option]) => /^[a-z0-9-]+$/.test(option.dataset.icon ?? ''));
    for (const [index, option] of options) {
      const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
      let container = list;
      if (group) {
        if (!groups.has(group)) {
          const holder = element('div', 'select-menu-group');
          holder.setAttribute('role', 'group');
          holder.setAttribute('aria-label', group.label);
          const label = element('div', 'select-menu-group-name', group.label);
          label.setAttribute('aria-hidden', 'true');
          holder.append(label);
          list.append(holder);
          groups.set(group, holder);
        }
        container = groups.get(group);
      }
      const item = element('button', 'select-menu-option');
      const glyph = option.dataset.icon;
      if (hasGlyph) {
        const mark = element('span', 'entry-icon select-menu-option-icon');
        if (/^[a-z0-9-]+$/.test(glyph ?? '')) mark.append(icon(glyph));
        if (/^#[a-f0-9]{6}$/i.test(option.dataset.color ?? '')) mark.style.setProperty('--item-color', option.dataset.color);
        mark.setAttribute('aria-hidden', 'true');
        item.append(mark);
      }
      item.type = 'button';
      item.tabIndex = -1;
      item.dataset.index = index;
      item.disabled = !usableOption(option);
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option.selected));
      const check = icon('check');
      check.classList.add('select-menu-check');
      item.append(element('span', 'select-menu-option-label', option.label), check);
      container.append(item);
    }
    if (!options.length) list.append(element('p', 'select-menu-empty', '暂无选项'));
    const enabled = listOptions();
    return enabled.find((item) => Number(item.dataset.index) === preferredIndex)
      || enabled.find((item) => item.getAttribute('aria-selected') === 'true')
      || enabled[0];
  }

  function open(record) {
    const { source, trigger } = record;
    if (active || !source.isConnected || source.matches(':disabled')) return;
    trigger.focus({ preventScroll: true });
    active = { record, scope: source.closest('dialog, main') || document.body };
    typeahead = '';
    lastKeyTime = 0;
    trigger.setAttribute('aria-expanded', 'true');
    const first = displayOptions();
    try {
      panel.showModal();
    } catch {
      close();
      return;
    }
    moveFocus(first);
  }

  function settle(restoreFocus) {
    const { record } = active;
    active = undefined;
    record.trigger.setAttribute('aria-expanded', 'false');
    if (panel.open) panel.close();
    if (restoreFocus && record.trigger.isConnected) record.trigger.focus({ preventScroll: true });
  }

  function close() {
    if (!active) return false;
    settle(true);
    return true;
  }

  function recoverFocus({ record, scope }) {
    const source = record.source;
    if (source.isConnected || !scope.isConnected || (document.activeElement !== document.body && document.activeElement !== scope)) return;
    const replacement = [...scope.querySelectorAll(selector)].find((candidate) =>
      (source.id && candidate.id === source.id)
      || (source.name && candidate.name === source.name)
      || (source.dataset.filter && candidate.dataset.filter === source.dataset.filter));
    if (replacement && !replacement.matches(':disabled')) {
      enhance(replacement);
      records.get(replacement)?.trigger.focus({ preventScroll: true });
    }
  }

  function choose(index) {
    if (!active) return;
    const choice = active;
    const source = choice.record.source;
    const option = source.options[index];
    if (source.matches(':disabled') || !option || !usableOption(option)) return;
    const changed = index !== source.selectedIndex;
    source.selectedIndex = index;
    refresh(choice.record);
    close();
    if (changed) {
      source.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      source.dispatchEvent(new Event('change', { bubbles: true }));
      recoverFocus(choice);
    }
  }

  function menuKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const items = listOptions();
    if (!items.length) return;
    const current = items.indexOf(document.activeElement);
    let item;
    if (event.key === 'ArrowDown') item = items[(current + 1) % items.length];
    else if (event.key === 'ArrowUp') item = items[current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length];
    else if (event.key === 'Home') item = items[0];
    else if (event.key === 'End') item = items.at(-1);
    else if (event.key.length === 1 && event.key !== ' ') {
      const now = performance.now();
      const character = event.key.toLocaleLowerCase();
      typeahead = now - lastKeyTime < 650 ? typeahead + character : character;
      lastKeyTime = now;
      const ordered = [...items.slice(current + 1), ...items.slice(0, current + 1)];
      const matches = (query) => ordered.find((option) => option.querySelector('.select-menu-option-label').textContent.trim().toLocaleLowerCase().startsWith(query));
      item = matches(typeahead) || matches(character);
    }
    if (item) {
      event.preventDefault();
      event.stopPropagation();
      moveFocus(item);
    }
  }

  function updates(mutations) {
    const dirty = new Set();
    for (const mutation of mutations) {
      const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
      const source = target?.closest('select');
      if (source && records.has(source)) dirty.add(source);
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach((node) => { if (node instanceof Element) enableInside(node); });
      } else if (mutation.attributeName === 'disabled' && target?.matches('fieldset')) {
        target.querySelectorAll(selector).forEach((field) => dirty.add(field));
      }
    }
    for (const source of dirty) {
      const record = records.get(source);
      if (record) refresh(record);
    }
    if (!active) return;
    const { source, trigger } = active.record;
    if (!trigger.isConnected || source.matches(':disabled') || trigger.closest('[hidden], dialog:not([open])')) {
      settle(false);
    } else if (dirty.has(source)) {
      const current = Number(document.activeElement?.dataset.index);
      moveFocus(displayOptions(current));
    }
  }

  function init() {
    const candidate = document.createElement('dialog');
    if (typeof candidate.showModal !== 'function') return;
    panel = candidate;
    panel.className = 'select-menu-dialog';
    panel.id = 'select-menu-dialog';
    panel.setAttribute('aria-labelledby', 'select-menu-title');
    heading = element('h2', 'select-menu-title');
    heading.id = 'select-menu-title';
    dismiss = element('button', 'icon-button select-menu-close');
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', '关闭选项');
    dismiss.append(icon('x'));
    const head = element('header', 'select-menu-head');
    head.append(heading, dismiss);
    list = element('div', 'select-menu-options');
    list.setAttribute('role', 'listbox');
    panel.append(head, list);
    document.body.append(panel);

    dismiss.addEventListener('click', close);
    panel.addEventListener('keydown', menuKey);
    panel.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    panel.addEventListener('close', () => { if (!panel.open && active) settle(true); });
    panel.addEventListener('click', (event) => {
      const item = event.target.closest('.select-menu-option');
      if (item && !item.disabled) { choose(Number(item.dataset.index)); return; }
      if (event.target !== panel) return;
      const rect = panel.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
    });
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented || !(event.target instanceof Element) || event.target.closest('input, button, a, textarea, select')) return;
      const source = event.target.closest('label')?.control;
      const record = records.get(source);
      if (record) { event.preventDefault(); open(record); }
    });
    for (const type of ['input', 'change']) {
      document.addEventListener(type, (event) => {
        const record = records.get(event.target);
        if (record) refresh(record);
      }, true);
    }
    document.addEventListener('reset', (event) => {
      queueMicrotask(() => event.target.querySelectorAll(selector).forEach((source) => {
        const record = records.get(source);
        if (record) refresh(record);
      }));
    }, true);
    enableInside(document);
    new MutationObserver(updates).observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'selected', 'label', 'value', 'hidden', 'open'],
    });
  }

  window.LedgerSelectMenu = Object.freeze({ close });
  if (document.body) init();
  else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
