/**
 * Pure, zero-dependency Slack Block Kit -> HTML renderer.
 * Supports Message, Modal, and App Home surfaces, plus legacy attachments.
 * Safe to run in both browser and Node.js.
 */

import {
  EMOJI_MAP,
  escapeHtml,
  formatRichTextDate,
  isSafeUrl,
  isValidActionUrl,
  isValidHttpUrl,
  renderMrkdwn,
  renderPlainText,
  renderStandardMarkdown
} from './mrkdwn.js';
import {
  analyzeSectionCollapse,
  getRichTextStyle,
  inferSurface,
  isTopLevelAutoLinkEnabled,
  isTopLevelMrkdwnEnabled,
  MAX_BLOCK_NESTING_DEPTH,
  MAX_MARKDOWN_BLOCK_CHARS,
  SECTION_COLLAPSE_CHAR_LIMIT
} from './validator.js';

function toFiniteNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function normalizeOptionValue(val) {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return null;
}

function isPlainObj(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function nonEmptyString(val, fallback = '') {
  return typeof val === 'string' && val.length > 0 ? val : fallback;
}

function renderTextObj(obj, { plainOnly = false } = {}) {
  if (!obj || typeof obj !== 'object') return '';
  const text = typeof obj.text === 'string' ? obj.text : '';
  if (!plainOnly && obj.type === 'mrkdwn') {
    return renderMrkdwn(text, { verbatim: obj.verbatim === true });
  }
  return renderPlainText(text, { emoji: obj.emoji !== false });
}

function truncateTextForCollapse(textObj) {
  const raw = typeof textObj?.text === 'string' ? textObj.text : '';
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let out = '';
  let lineCount = 0;
  const maxChars = SECTION_COLLAPSE_CHAR_LIMIT;
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    const est = Math.max(1, Math.ceil(ln.length / 72));
    if (lineCount + est > 4 && out.length > 0) {
      const remainingLines = Math.max(1, 4 - lineCount);
      const budget = Math.min(maxChars - out.length, remainingLines * 72);
      if (budget > 12) {
        const piece = ln.slice(0, budget).replace(/\s+\S*$/, '');
        out = `${out}\n${piece || ln.slice(0, budget)}`;
      }
      break;
    }
    const candidate = out ? `${out}\n${ln}` : ln;
    if (candidate.length > maxChars) {
      const budget = Math.max(20, maxChars - (out ? out.length + 1 : 0));
      const piece = ln.slice(0, budget).replace(/\s+\S*$/, '');
      out = out ? `${out}\n${piece || ln.slice(0, budget)}` : piece || ln.slice(0, budget);
      break;
    }
    out = candidate;
    lineCount += est;
  }
  out = out.trimEnd();
  // Close any dangling mrkdwn emphasis markers so truncated preview doesn't bleed raw asterisks
  if (textObj?.type === 'mrkdwn') {
    for (const marker of ['*', '~', '`']) {
      const count = out.split(marker).length - 1;
      if (count % 2 === 1) {
        out = out.replace(new RegExp(`\\${marker}([^\\${marker}]*)$`), '$1');
      }
    }
    // Only strip dangling italic _ when preceded by start/whitespace/open-paren (never snake_case like 7d_click)
    const italicMatches = out.match(/(^|[\s(])_(?=\S)/g) || [];
    const italicCloseMatches = out.match(/(?<=\S)_(?=$|[\s).,!?:;])/g) || [];
    if (italicMatches.length > italicCloseMatches.length) {
      out = out.replace(/(^|[\s(])_([^_\n]*)$/, '$1$2');
    }
  }
  return renderTextObj({ ...textObj, text: `${out}...` });
}

function renderRichTextInline(node) {
  if (!node || typeof node !== 'object') return '';
  const style = getRichTextStyle(node);
  const wrapStyles = (html) => {
    let out = html;
    if (style.code) out = `<code class="sk-code">${out}</code>`;
    if (style.strike) out = `<del>${out}</del>`;
    if (style.italic) out = `<em>${out}</em>`;
    if (style.bold) out = `<strong>${out}</strong>`;
    return out;
  };

  switch (node.type) {
    case 'text': {
      const raw = typeof node.text === 'string' ? node.text : '';
      const escaped = escapeHtml(raw).replace(/\r\n?|\n/g, '<br>');
      return raw.trim().length > 0 ? wrapStyles(escaped) : escaped;
    }
    case 'link': {
      const url = isSafeUrl(node.url) ? node.url : '#';
      const rawLabel =
        typeof node.text === 'string' && node.text.length > 0
          ? node.text
          : typeof node.url === 'string'
            ? node.url
            : '';
      const label = escapeHtml(rawLabel);
      const html = `<a class="sk-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      return rawLabel.trim().length > 0 ? wrapStyles(html) : html;
    }
    case 'emoji': {
      const name = (typeof node.name === 'string' ? node.name : '').toLowerCase();
      if (typeof node.unicode === 'string' && node.unicode.length > 0) {
        try {
          const cp = node.unicode
            .split('-')
            .map((hex) => String.fromCodePoint(parseInt(hex, 16)))
            .join('');
          return `<span class="sk-emoji" title=":${escapeHtml(name)}:">${escapeHtml(cp)}</span>`;
        } catch {
          // fallback below
        }
      }
      const mapped = Object.hasOwn(EMOJI_MAP, name) ? EMOJI_MAP[name] : null;
      if (mapped) {
        return `<span class="sk-emoji" title=":${escapeHtml(name)}:">${mapped}</span>`;
      }
      return `<span class="sk-emoji-code">:${escapeHtml(name)}:</span>`;
    }
    case 'user': {
      const id =
        typeof node.user_id === 'string' && node.user_id.length > 0
          ? node.user_id
          : typeof node.user_id === 'number' && Number.isFinite(node.user_id)
            ? String(node.user_id)
            : 'user';
      return wrapStyles(`<span class="sk-mention">@${escapeHtml(id)}</span>`);
    }
    case 'channel': {
      const id =
        typeof node.channel_id === 'string' && node.channel_id.length > 0
          ? node.channel_id
          : typeof node.channel_id === 'number' && Number.isFinite(node.channel_id)
            ? String(node.channel_id)
            : 'channel';
      return wrapStyles(`<span class="sk-mention">#${escapeHtml(id)}</span>`);
    }
    case 'usergroup': {
      const id =
        typeof node.usergroup_id === 'string' && node.usergroup_id.length > 0
          ? node.usergroup_id
          : typeof node.usergroup_id === 'number' && Number.isFinite(node.usergroup_id)
            ? String(node.usergroup_id)
            : 'team';
      return wrapStyles(`<span class="sk-mention">@${escapeHtml(id)}</span>`);
    }
    case 'broadcast': {
      const range =
        typeof node.range === 'string' && node.range.length > 0 ? node.range : 'here';
      return wrapStyles(`<span class="sk-mention sk-mention-broadcast">@${escapeHtml(range)}</span>`);
    }
    case 'date': {
      let fallback = '';
      if (typeof node.fallback === 'string') {
        fallback = node.fallback;
      } else if (typeof node.fallback === 'number' && Number.isFinite(node.fallback)) {
        fallback = String(node.fallback);
      }
      if (!fallback && (typeof node.timestamp === 'number' || (typeof node.timestamp === 'string' && node.timestamp.trim() !== ''))) {
        const ts = Number(node.timestamp);
        if (Number.isFinite(ts)) {
          fallback = formatRichTextDate(ts);
        }
      }
      const html = `<span class="sk-date">${escapeHtml(fallback)}</span>`;
      return fallback.trim().length > 0 ? wrapStyles(html) : html;
    }
    case 'color': {
      const val = typeof node.value === 'string' ? node.value : '';
      const safeColor = /^#[0-9a-f]{3,8}$/i.test(val) ? val : '#888';
      return `<span class="sk-color-chip"><span class="sk-color-swatch" style="background:${safeColor}"></span><code>${escapeHtml(val)}</code></span>`;
    }
    default:
      return '';
  }
}

function renderRichTextElement(el) {
  if (!el || typeof el !== 'object') return '';
  const items = Array.isArray(el.elements) ? el.elements : [];

  switch (el.type) {
    case 'rich_text_section':
      return `<div class="sk-rt-section">${items.map(renderRichTextInline).join('')}</div>`;

    case 'rich_text_list': {
      const tag = el.style === 'ordered' ? 'ol' : 'ul';
      const indentNum = toFiniteNumber(el.indent);
      const indent = Number.isFinite(indentNum) ? Math.max(0, Math.min(8, indentNum)) : 0;
      const offsetNum = toFiniteNumber(el.offset);
      const startAttr =
        el.style === 'ordered' && Number.isInteger(offsetNum) && offsetNum > 0
          ? ` start="${offsetNum + 1}"`
          : '';
      const borderClass =
        (typeof el.border === 'number' && Number.isFinite(el.border) && el.border > 0) ||
        el.border === true
          ? ' sk-rt-border'
          : '';
      const liHtml = items
        .map((sub) => {
          const inner =
            sub?.type === 'rich_text_section' && Array.isArray(sub.elements)
              ? sub.elements.map(renderRichTextInline).join('')
              : '';
          return `<li>${inner}</li>`;
        })
        .join('');
      return `<${tag} class="sk-rt-list${borderClass}"${startAttr} style="--sk-indent:${indent}">${liHtml}</${tag}>`;
    }

    case 'rich_text_preformatted': {
      const raw = items
        .map((n) => escapeHtml(typeof n?.text === 'string' ? n.text : ''))
        .join('');
      const borderClass =
        (typeof el.border === 'number' && Number.isFinite(el.border) && el.border > 0) ||
        el.border === true
          ? ' sk-rt-border'
          : '';
      return `<pre class="sk-pre${borderClass}"><code>${raw}</code></pre>`;
    }

    case 'rich_text_quote': {
      const inner = items.map(renderRichTextInline).join('');
      return `<blockquote class="sk-quote">${inner}</blockquote>`;
    }

    default:
      return `<div class="sk-unknown">Unsupported rich_text element: <code>${escapeHtml(el.type || 'unknown')}</code></div>`;
  }
}

function renderActionDataAttrs(el) {
  const attrs = [];
  const actionId = normalizeOptionValue(el.action_id);
  if (actionId) attrs.push(`data-action-id="${escapeHtml(actionId)}"`);
  const actionValue = normalizeOptionValue(el.value);
  if (actionValue !== null) {
    attrs.push(`data-action-value="${escapeHtml(String(actionValue))}"`);
  }
  if (el.type) attrs.push(`data-element-type="${escapeHtml(el.type)}"`);
  return attrs.join(' ');
}

const ENTITY_SINGLE_SELECT_META = {
  users_select: { field: 'initial_user', prefix: '@' },
  conversations_select: { field: 'initial_conversation', prefix: '#' },
  channels_select: { field: 'initial_channel', prefix: '#' }
};
const ENTITY_MULTI_SELECT_META = {
  multi_users_select: { field: 'initial_users', prefix: '@' },
  multi_conversations_select: { field: 'initial_conversations', prefix: '#' },
  multi_channels_select: { field: 'initial_channels', prefix: '#' }
};

function renderSelectOptions(el) {
  const options = [];
  let hasSelected = false;
  if (Object.hasOwn(ENTITY_SINGLE_SELECT_META, el.type)) {
    const { field, prefix } = ENTITY_SINGLE_SELECT_META[el.type];
    const id = el[field];
    if (typeof id === 'string' && id.length > 0) {
      hasSelected = true;
      options.push(
        `<option value="${escapeHtml(id)}" selected>${escapeHtml(`${prefix}${id}`)}</option>`
      );
    }
    return { html: options.join(''), hasSelected };
  }
  if (Object.hasOwn(ENTITY_MULTI_SELECT_META, el.type)) {
    const { field, prefix } = ENTITY_MULTI_SELECT_META[el.type];
    if (Array.isArray(el[field])) {
      el[field].forEach((id) => {
        if (typeof id !== 'string' || id.length === 0) return;
        hasSelected = true;
        options.push(
          `<option value="${escapeHtml(id)}" selected>${escapeHtml(`${prefix}${id}`)}</option>`
        );
      });
    }
    return { html: options.join(''), hasSelected };
  }
  const isMulti = typeof el.type === 'string' && el.type.startsWith('multi_');
  const initialVals = new Set();
  if (isMulti) {
    if (Array.isArray(el.initial_options)) {
      el.initial_options.forEach((o) => {
        const val = normalizeOptionValue(o?.value);
        if (val !== null) initialVals.add(val);
      });
    }
  } else if (isPlainObj(el.initial_option)) {
    const val = normalizeOptionValue(el.initial_option.value);
    if (val !== null) initialVals.add(val);
  }
  if (Array.isArray(el.options)) {
    el.options.forEach((opt) => {
      const optVal = normalizeOptionValue(opt?.value);
      const label = typeof opt?.text?.text === 'string' ? opt.text.text : (optVal ?? '');
      const isSelected = optVal !== null && initialVals.has(optVal);
      if (isSelected) hasSelected = true;
      const selected = isSelected ? ' selected' : '';
      options.push(
        `<option value="${escapeHtml(optVal ?? '')}"${selected}>${escapeHtml(label)}</option>`
      );
    });
  } else if (Array.isArray(el.option_groups)) {
    el.option_groups.forEach((group) => {
      const groupLabel = nonEmptyString(group?.label?.text);
      const groupOptions = Array.isArray(group?.options) ? group.options : [];
      const inner = groupOptions
        .map((opt) => {
          const optVal = normalizeOptionValue(opt?.value);
          const label = typeof opt?.text?.text === 'string' ? opt.text.text : (optVal ?? '');
          const isSelected = optVal !== null && initialVals.has(optVal);
          if (isSelected) hasSelected = true;
          const selected = isSelected ? ' selected' : '';
          return `<option value="${escapeHtml(optVal ?? '')}"${selected}>${escapeHtml(label)}</option>`;
        })
        .join('');
      options.push(`<optgroup label="${escapeHtml(groupLabel)}">${inner}</optgroup>`);
    });
  } else if (isMulti && Array.isArray(el.initial_options)) {
    el.initial_options.forEach((opt) => {
      if (!isPlainObj(opt)) return;
      const optVal = normalizeOptionValue(opt?.value);
      const label = typeof opt?.text?.text === 'string' ? opt.text.text : (optVal ?? '');
      hasSelected = true;
      options.push(`<option value="${escapeHtml(optVal ?? '')}" selected>${escapeHtml(label)}</option>`);
    });
  } else if (!isMulti && isPlainObj(el.initial_option)) {
    const opt = el.initial_option;
    const optVal = normalizeOptionValue(opt?.value);
    const label = typeof opt?.text?.text === 'string' ? opt.text.text : (optVal ?? '');
    hasSelected = true;
    options.push(`<option value="${escapeHtml(optVal ?? '')}" selected>${escapeHtml(label)}</option>`);
  }
  return { html: options.join(''), hasSelected };
}

function renderElement(el, { inInput = false } = {}) {
  if (!el || typeof el !== 'object') return '';
  const dataAttrs = renderActionDataAttrs(el);

  switch (el.type) {
    case 'button':
    case 'workflow_button': {
      const styleClass =
        el.style === 'primary'
          ? ' sk-btn-primary'
          : el.style === 'danger'
            ? ' sk-btn-danger'
            : '';
      const label = renderTextObj(el.text, { plainOnly: true });
      const isWorkflow = el.type === 'workflow_button';
      const targetUrl = isWorkflow ? el.workflow?.trigger?.url : el.url;
      const hasValidUrl = isWorkflow
        ? isValidHttpUrl(targetUrl)
        : isValidActionUrl(targetUrl);
      const extIcon = hasValidUrl
        ? '<span class="sk-btn-ext" aria-hidden="true">↗</span>'
        : '';
      if (hasValidUrl) {
        return `<a class="sk-btn${styleClass}" href="${escapeHtml(targetUrl)}" target="_blank" rel="noopener noreferrer" ${dataAttrs}>${label}${extIcon}</a>`;
      }
      return `<button type="button" class="sk-btn${styleClass}" ${dataAttrs}>${label}</button>`;
    }

    case 'image': {
      const src = el.image_url && isSafeUrl(el.image_url) ? el.image_url : '';
      const alt = escapeHtml(el.alt_text || '');
      if (!src) {
        return `<div class="sk-img-fallback sk-accessory-img" title="${alt}"><span>Image</span></div>`;
      }
      return `<img class="sk-accessory-img" src="${escapeHtml(src)}" alt="${alt}" loading="lazy" data-sk-img="1">`;
    }

    case 'static_select':
    case 'external_select':
    case 'users_select':
    case 'conversations_select':
    case 'channels_select':
    case 'multi_static_select':
    case 'multi_external_select':
    case 'multi_users_select':
    case 'multi_conversations_select':
    case 'multi_channels_select': {
      const placeholder = nonEmptyString(
        el.placeholder?.text,
        defaultPlaceholderForSelect(el.type)
      );
      const isMulti = el.type.startsWith('multi_');
      const fullClass = inInput ? ' sk-control-full' : '';
      const { html: optionHtml, hasSelected } = renderSelectOptions(el);
      const defaultOpt = !hasSelected
        ? `<option value="" disabled selected>${escapeHtml(placeholder)}</option>`
        : '';
      const fallbackOpts =
        !optionHtml && !el.type.includes('static')
          ? `<option value="sample_1">${escapeHtml(sampleOptionForSelect(el.type))}</option>`
          : '';
      const selectClass = isMulti ? 'sk-select sk-select-multi' : 'sk-select';
      const multiAttr = isMulti ? ' multiple' : '';
      return `
        <div class="sk-select-wrap${fullClass}">
          <select class="${selectClass}"${multiAttr} ${dataAttrs} aria-label="${escapeHtml(placeholder)}">
            ${defaultOpt}${optionHtml}${fallbackOpts}
          </select>
          ${isMulti ? '<span class="sk-multi-badge" title="Multi-select">multi</span>' : ''}
        </div>
      `;
    }

    case 'overflow': {
      const opts = Array.isArray(el.options) ? el.options : [];
      const actionId = normalizeOptionValue(el.action_id) || '';
      const menuItems = opts
        .map((opt) => {
          const optVal = normalizeOptionValue(opt?.value);
          const text = escapeHtml(
            typeof opt?.text?.text === 'string' ? opt.text.text : (optVal ?? '')
          );
          const val = escapeHtml(optVal ?? '');
          if (isValidActionUrl(opt?.url)) {
            return `<a class="sk-overflow-item" href="${escapeHtml(opt.url)}" target="_blank" rel="noopener noreferrer" data-action-id="${escapeHtml(actionId)}" data-action-value="${val}">${text} ↗</a>`;
          }
          return `<button type="button" class="sk-overflow-item" data-action-id="${escapeHtml(actionId)}" data-action-value="${val}">${text}</button>`;
        })
        .join('');
      return `
        <details class="sk-overflow" ${dataAttrs}>
          <summary class="sk-btn sk-overflow-btn" aria-label="More actions">⋯</summary>
          <div class="sk-overflow-menu">${menuItems || '<div class="sk-overflow-empty">No options</div>'}</div>
        </details>
      `;
    }

    case 'datepicker': {
      const val = escapeHtml(el.initial_date || '');
      const fullClass = inInput ? ' sk-control-full' : '';
      return `<input type="date" class="sk-input sk-picker${fullClass}" value="${val}" ${dataAttrs}>`;
    }

    case 'timepicker': {
      const val = escapeHtml(el.initial_time || '');
      const fullClass = inInput ? ' sk-control-full' : '';
      return `<input type="time" class="sk-input sk-picker${fullClass}" value="${val}" ${dataAttrs}>`;
    }

    case 'datetimepicker': {
      const fullClass = inInput ? ' sk-control-full' : '';
      let val = '';
      const dtNum = toFiniteNumber(el.initial_date_time);
      if (Number.isFinite(dtNum)) {
        try {
          val = new Date(dtNum * 1000).toISOString().slice(0, 16);
        } catch {
          val = '';
        }
      }
      return `<input type="datetime-local" class="sk-input sk-picker${fullClass}" value="${escapeHtml(val)}" ${dataAttrs}>`;
    }

    case 'checkboxes': {
      const initialVals = new Set(
        (Array.isArray(el.initial_options) ? el.initial_options : [])
          .map((o) => normalizeOptionValue(o?.value))
          .filter((v) => v !== null)
      );
      const items = (Array.isArray(el.options) ? el.options : [])
        .map((opt) => {
          const optVal = normalizeOptionValue(opt?.value);
          const checked = optVal !== null && initialVals.has(optVal) ? ' checked' : '';
          const desc = isPlainObj(opt?.description)
            ? `<div class="sk-choice-desc">${renderTextObj(opt.description)}</div>`
            : '';
          return `
            <label class="sk-choice">
              <input type="checkbox" value="${escapeHtml(optVal ?? '')}"${checked} ${dataAttrs}>
              <span class="sk-choice-body">
                <span class="sk-choice-label">${renderTextObj(opt?.text)}</span>
                ${desc}
              </span>
            </label>
          `;
        })
        .join('');
      return `<div class="sk-choices">${items}</div>`;
    }

    case 'radio_buttons': {
      const name = escapeHtml(
        normalizeOptionValue(el.action_id) || `radio_${Math.random().toString(36).slice(2, 8)}`
      );
      const initialVal = normalizeOptionValue(el.initial_option?.value);
      const items = (Array.isArray(el.options) ? el.options : [])
        .map((opt) => {
          const optVal = normalizeOptionValue(opt?.value);
          const checked = initialVal !== null && initialVal === optVal ? ' checked' : '';
          const desc = isPlainObj(opt?.description)
            ? `<div class="sk-choice-desc">${renderTextObj(opt.description)}</div>`
            : '';
          return `
            <label class="sk-choice">
              <input type="radio" name="${name}" value="${escapeHtml(optVal ?? '')}"${checked} ${dataAttrs}>
              <span class="sk-choice-body">
                <span class="sk-choice-label">${renderTextObj(opt?.text)}</span>
                ${desc}
              </span>
            </label>
          `;
        })
        .join('');
      return `<div class="sk-choices">${items}</div>`;
    }

    case 'plain_text_input':
    case 'rich_text_input': {
      const placeholder = escapeHtml(nonEmptyString(el.placeholder?.text));
      const initial = escapeHtml(nonEmptyString(el.initial_value));
      if (el.multiline === true || el.type === 'rich_text_input') {
        return `<textarea class="sk-textarea sk-control-full" rows="3" placeholder="${placeholder}" ${dataAttrs}>${initial}</textarea>`;
      }
      return `<input type="text" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'email_text_input': {
      const placeholder = escapeHtml(nonEmptyString(el.placeholder?.text, 'name@example.com'));
      const initial = escapeHtml(nonEmptyString(el.initial_value));
      return `<input type="email" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'url_text_input': {
      const placeholder = escapeHtml(nonEmptyString(el.placeholder?.text, 'https://example.com'));
      const initial = escapeHtml(nonEmptyString(el.initial_value));
      return `<input type="url" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'number_input': {
      const placeholder = escapeHtml(nonEmptyString(el.placeholder?.text, '0'));
      const initial = escapeHtml(el.initial_value ?? '');
      const step = el.is_decimal_allowed === true ? 'any' : '1';
      return `<input type="number" step="${step}" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'file_input':
      return `<div class="sk-file-drop" ${dataAttrs}>📎 Choose file(s) to upload</div>`;

    default:
      return `<span class="sk-unknown-inline">[${escapeHtml(el.type || 'unknown')}]</span>`;
  }
}

function defaultPlaceholderForSelect(type) {
  switch (type) {
    case 'users_select':
    case 'multi_users_select':
      return 'Select a user';
    case 'channels_select':
    case 'multi_channels_select':
      return 'Select a channel';
    case 'conversations_select':
    case 'multi_conversations_select':
      return 'Select a conversation';
    default:
      return 'Select an item';
  }
}

function sampleOptionForSelect(type) {
  if (type.includes('users')) return '@rico';
  if (type.includes('channels')) return '#general';
  if (type.includes('conversations')) return '#ops-alerts';
  return 'Sample item';
}

function renderTableCell(cell) {
  if (!cell || typeof cell !== 'object') return '';
  if (cell.type === 'raw_text') {
    // Real Slack does NOT parse :emoji: shortcodes inside table raw_text cells.
    return renderPlainText(typeof cell.text === 'string' ? cell.text : '', { emoji: false });
  }
  if (cell.type === 'rich_text' && Array.isArray(cell.elements)) {
    return cell.elements.map(renderRichTextElement).join('');
  }
  return escapeHtml(cell.text ?? '');
}

export function renderBlock(block, idx, depth = 0) {
  if (depth > MAX_BLOCK_NESTING_DEPTH) {
    return `<div class="sk-block sk-unknown" data-block-index="${idx}">Maximum block nesting depth (${MAX_BLOCK_NESTING_DEPTH}) exceeded</div>`;
  }
  if (!block || typeof block !== 'object') {
    return `<div class="sk-block sk-unknown" data-block-index="${idx}">Invalid block (not an object)</div>`;
  }

  const blockId = normalizeOptionValue(block.block_id);
  const blockAttr = `data-block-type="${escapeHtml(block.type || 'unknown')}" data-block-index="${idx}"${
    blockId ? ` data-block-id="${escapeHtml(blockId)}"` : ''
  }`;

  switch (block.type) {
    case 'header':
      return `<div class="sk-block sk-header" ${blockAttr}>${renderTextObj(block.text, { plainOnly: true })}</div>`;

    case 'section': {
      let textHtml = '';
      if (isPlainObj(block.text)) {
        const collapse = analyzeSectionCollapse(block);
        if (collapse.collapses) {
          const collapsedHtml = truncateTextForCollapse(block.text);
          const expandedHtml = renderTextObj(block.text);
          textHtml = `
            <div class="sk-section-text sk-section-collapsible is-collapsed" data-sk-collapsible="1">
              <div class="sk-section-collapsed-view">${collapsedHtml}</div>
              <div class="sk-section-expanded-view" hidden>${expandedHtml}</div>
              <button type="button" class="sk-show-more-btn" data-sk-toggle="expand" aria-expanded="false">Show more</button>
            </div>
          `;
        } else {
          textHtml = `<div class="sk-section-text">${renderTextObj(block.text)}</div>`;
        }
      }
      const fieldsHtml =
        Array.isArray(block.fields) && block.fields.length > 0
          ? `<div class="sk-fields">${block.fields
              .map((f) => `<div class="sk-field">${renderTextObj(f)}</div>`)
              .join('')}</div>`
          : '';
      const hasAccessoryObj = isPlainObj(block.accessory);
      const accessoryHtml = hasAccessoryObj
        ? `<div class="sk-section-accessory">${renderElement(block.accessory)}</div>`
        : '';
      const hasAccessory = hasAccessoryObj ? ' sk-section-has-accessory' : '';
      return `
        <div class="sk-block sk-section${hasAccessory}" ${blockAttr}>
          <div class="sk-section-body">${textHtml}${fieldsHtml}</div>
          ${accessoryHtml}
        </div>
      `;
    }

    case 'divider':
      return `<div class="sk-block sk-divider-wrap" ${blockAttr}><hr class="sk-divider"></div>`;

    case 'context': {
      const items = (Array.isArray(block.elements) ? block.elements : [])
        .map((el) => {
          if (el?.type === 'image') {
            const src = el.image_url && isSafeUrl(el.image_url) ? el.image_url : '';
            const alt = escapeHtml(el.alt_text || '');
            return src
              ? `<img class="sk-context-img" src="${escapeHtml(src)}" alt="${alt}" loading="lazy" data-sk-img="1">`
              : `<span class="sk-context-img-fallback" title="${alt}">🖼</span>`;
          }
          return `<span class="sk-context-text">${renderTextObj(el)}</span>`;
        })
        .join('');
      return `<div class="sk-block sk-context" ${blockAttr}>${items}</div>`;
    }

    case 'actions': {
      const items = (Array.isArray(block.elements) ? block.elements : [])
        .map((el) => renderElement(el))
        .join('');
      return `<div class="sk-block sk-actions" ${blockAttr}>${items}</div>`;
    }

    case 'image': {
      const titleHtml = isPlainObj(block.title)
        ? `<div class="sk-image-title">${renderTextObj(block.title, { plainOnly: true })}</div>`
        : '';
      const src = block.image_url && isSafeUrl(block.image_url) ? block.image_url : '';
      const alt = escapeHtml(block.alt_text || '');
      const imgHtml = src
        ? `<div class="sk-image-frame"><img class="sk-image" src="${escapeHtml(src)}" alt="${alt}" loading="lazy" data-sk-img="1"></div>`
        : `<div class="sk-img-fallback sk-image-missing">Missing image_url — alt: ${alt || '(none)'}</div>`;
      return `<div class="sk-block sk-image-block" ${blockAttr}>${titleHtml}${imgHtml}</div>`;
    }

    case 'input': {
      const labelHtml = renderTextObj(block.label, { plainOnly: true });
      const optionalBadge =
        block.optional === true ? ' <span class="sk-optional">(optional)</span>' : '';
      const elementHtml = renderElement(block.element, { inInput: true });
      const hintHtml = isPlainObj(block.hint)
        ? `<div class="sk-input-hint">${renderTextObj(block.hint, { plainOnly: true })}</div>`
        : '';
      return `
        <div class="sk-block sk-input-block" ${blockAttr}>
          <label class="sk-input-label">${labelHtml}${optionalBadge}</label>
          ${elementHtml}
          ${hintHtml}
        </div>
      `;
    }

    case 'rich_text': {
      const inner = (Array.isArray(block.elements) ? block.elements : [])
        .map(renderRichTextElement)
        .join('');
      return `<div class="sk-block sk-rich-text" ${blockAttr}>${inner}</div>`;
    }

    case 'table': {
      const rows = Array.isArray(block.rows) ? block.rows : [];
      const colSettings = Array.isArray(block.column_settings) ? block.column_settings : [];
      const renderRow = (row, isHeader) => {
        if (!Array.isArray(row)) return '';
        const tag = isHeader ? 'th' : 'td';
        const cells = row
          .map((cell, cIdx) => {
            const cfg = colSettings[cIdx] || {};
            const align = ['left', 'center', 'right'].includes(cfg.align) ? cfg.align : 'left';
            const wrapClass = cfg.is_wrapped === true ? ' sk-cell-wrap' : '';
            return `<${tag} class="sk-table-cell${wrapClass}" style="text-align:${align}">${renderTableCell(cell)}</${tag}>`;
          })
          .join('');
        return `<tr>${cells}</tr>`;
      };
      const headHtml = rows.length > 0 ? `<thead>${renderRow(rows[0], true)}</thead>` : '';
      const bodyHtml =
        rows.length > 1
          ? `<tbody>${rows.slice(1).map((r) => renderRow(r, false)).join('')}</tbody>`
          : '';
      return `
        <div class="sk-block sk-table-wrap" ${blockAttr}>
          <table class="sk-table">${headHtml}${bodyHtml}</table>
        </div>
      `;
    }

    case 'markdown': {
      const mdText = typeof block.text === 'string' ? block.text : '';
      if (mdText.length > MAX_MARKDOWN_BLOCK_CHARS) {
        return `<div class="sk-block sk-unknown" ${blockAttr}>Markdown block exceeds 12,000 characters (${mdText.length})</div>`;
      }
      return `<div class="sk-block sk-markdown" ${blockAttr}>${renderStandardMarkdown(mdText)}</div>`;
    }

    case 'context_actions': {
      const items = (Array.isArray(block.elements) ? block.elements : [])
        .map((el) => {
          if (el?.type === 'feedback_buttons') {
            const pos = nonEmptyString(el.positive_button?.text?.text, '👍');
            const neg = nonEmptyString(el.negative_button?.text?.text, '👎');
            const fbId = nonEmptyString(el.action_id, 'feedback');
            return `<span class="sk-feedback-group"><button type="button" class="sk-btn sk-btn-xs" data-action-id="${escapeHtml(fbId)}">${escapeHtml(pos)}</button><button type="button" class="sk-btn sk-btn-xs" data-action-id="${escapeHtml(fbId)}">${escapeHtml(neg)}</button></span>`;
          }
          if (el?.type === 'icon_button') {
            const iconId = nonEmptyString(el.action_id, 'icon_button');
            const iconLabel = nonEmptyString(el.text?.text) || nonEmptyString(el.icon, '•');
            return `<button type="button" class="sk-btn sk-btn-xs" data-action-id="${escapeHtml(iconId)}">${escapeHtml(iconLabel)}</button>`;
          }
          return '';
        })
        .join('');
      return `<div class="sk-block sk-context-actions" ${blockAttr}>${items}</div>`;
    }

    case 'plan': {
      const tasks = Array.isArray(block.tasks)
        ? block.tasks.map((t, i) => renderBlock(t, i, depth + 1)).join('')
        : '';
      return `
        <div class="sk-block sk-plan" ${blockAttr}>
          <div class="sk-plan-title">${escapeHtml(nonEmptyString(block.title, 'Plan'))}</div>
          <div class="sk-plan-tasks">${tasks}</div>
        </div>
      `;
    }

    case 'task_card': {
      const statusIcons = {
        pending: '○',
        in_progress: '◐',
        complete: '●',
        error: '✕'
      };
      const status = typeof block.status === 'string' && block.status ? block.status : 'pending';
      const icon = Object.hasOwn(statusIcons, status) ? statusIcons[status] : '○';
      const details = isPlainObj(block.details) ? renderBlock(block.details, 0, depth + 1) : '';
      const output = isPlainObj(block.output) ? renderBlock(block.output, 1, depth + 1) : '';
      return `
        <div class="sk-block sk-task-card sk-task-${escapeHtml(status)}" ${blockAttr}>
          <div class="sk-task-head">
            <span class="sk-task-icon" aria-hidden="true">${icon}</span>
            <span class="sk-task-title">${escapeHtml(nonEmptyString(block.title, 'Task'))}</span>
            <span class="sk-task-status">${escapeHtml(status)}</span>
          </div>
          ${details ? `<div class="sk-task-details">${details}</div>` : ''}
          ${output ? `<div class="sk-task-output">${output}</div>` : ''}
        </div>
      `;
    }

    case 'alert':
    case 'card':
    case 'carousel':
    case 'container':
    case 'data_table':
    case 'auth_provider': {
      const titleText =
        typeof block.title === 'string'
          ? escapeHtml(block.title)
          : isPlainObj(block.title)
            ? renderTextObj(block.title)
            : escapeHtml(block.type);
      const innerBlocks = Array.isArray(block.blocks)
        ? block.blocks.map((b, i) => renderBlock(b, i, depth + 1)).join('')
        : Array.isArray(block.elements)
          ? block.elements.map((b, i) => renderBlock(b, i, depth + 1)).join('')
          : '';
      return `
        <div class="sk-block sk-generic-card" ${blockAttr}>
          <div class="sk-generic-card-head">${titleText} <span class="sk-app-badge">${escapeHtml(block.type)}</span></div>
          ${innerBlocks}
        </div>
      `;
    }

    case 'video': {
      const titleText = renderTextObj(block.title, { plainOnly: true });
      const titleUrl = block.title_url && isSafeUrl(block.title_url) ? block.title_url : null;
      const heading = titleUrl
        ? `<a class="sk-link sk-video-title" href="${escapeHtml(titleUrl)}" target="_blank" rel="noopener noreferrer">${titleText}</a>`
        : `<div class="sk-video-title">${titleText}</div>`;
      const meta = [block.provider_name, block.author_name]
        .filter((v) => typeof v === 'string' && v.length > 0)
        .map(escapeHtml)
        .join(' • ');
      const desc = isPlainObj(block.description)
        ? `<div class="sk-video-desc">${renderTextObj(block.description, { plainOnly: true })}</div>`
        : '';
      const thumb = block.thumbnail_url && isSafeUrl(block.thumbnail_url)
        ? `<img class="sk-video-thumb" src="${escapeHtml(block.thumbnail_url)}" alt="${escapeHtml(block.alt_text || '')}" data-sk-img="1">`
        : '<div class="sk-video-thumb-placeholder">Video</div>';
      return `
        <div class="sk-block sk-video" ${blockAttr}>
          ${meta ? `<div class="sk-video-meta">${meta}</div>` : ''}
          ${heading}
          ${desc}
          <div class="sk-video-frame">
            ${thumb}
            <div class="sk-video-play" aria-hidden="true">▶</div>
          </div>
        </div>
      `;
    }

    case 'file':
      return `
        <div class="sk-block sk-file-card" ${blockAttr}>
          <span class="sk-file-icon" aria-hidden="true">📄</span>
          <div>
            <div class="sk-file-name">Slack File (${escapeHtml(nonEmptyString(block.external_id) || nonEmptyString(block.source, 'remote'))})</div>
            <div class="sk-file-meta">Attached remote file block</div>
          </div>
        </div>
      `;

    case 'call':
      return `
        <div class="sk-block sk-call-card" ${blockAttr}>
          <span class="sk-file-icon" aria-hidden="true">📞</span>
          <div>
            <div class="sk-file-name">Slack Call (${escapeHtml(nonEmptyString(block.call_id, 'call'))})</div>
            <div class="sk-file-meta">Active call block</div>
          </div>
        </div>
      `;

    default:
      return `<div class="sk-block sk-unknown" ${blockAttr}>Unsupported block type: <code>${escapeHtml(block.type || 'unknown')}</code></div>`;
  }
}

function normalizeAttachmentColor(color) {
  if (typeof color !== 'string' || !color) return '#DDDDDD';
  if (color === 'good') return '#2EB67D';
  if (color === 'warning') return '#ECB22E';
  if (color === 'danger') return '#E01E5A';
  if (/^#?[0-9a-f]{3,6}$/i.test(color)) {
    return color.startsWith('#') ? color : `#${color}`;
  }
  return '#DDDDDD';
}

function renderAttachment(att, idx) {
  if (!att || typeof att !== 'object') return '';
  const barColor = normalizeAttachmentColor(att.color);
  const mrkdwnIn = new Set(Array.isArray(att.mrkdwn_in) ? att.mrkdwn_in : []);
  const renderFieldText = (val, key) => {
    if (typeof val !== 'string') return '';
    return mrkdwnIn.has(key) ? renderMrkdwn(val) : renderPlainText(val, { emoji: false });
  };
  const pretext =
    typeof att.pretext === 'string' && att.pretext.length > 0
      ? `<div class="sk-att-pretext">${renderFieldText(att.pretext, 'pretext')}</div>`
      : '';
  const blocksHtml = Array.isArray(att.blocks)
    ? att.blocks.map((b, i) => renderBlock(b, i)).join('')
    : '';
  const authorHtml =
    typeof att.author_name === 'string' && att.author_name.length > 0
      ? `<div class="sk-att-author">${escapeHtml(att.author_name)}</div>`
      : '';
  const titleHtml =
    typeof att.title === 'string' && att.title.length > 0
      ? att.title_link && isSafeUrl(att.title_link)
        ? `<a class="sk-link sk-att-title" href="${escapeHtml(att.title_link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(att.title)}</a>`
        : `<div class="sk-att-title">${escapeHtml(att.title)}</div>`
      : '';
  const textHtml =
    typeof att.text === 'string' && att.text.length > 0
      ? `<div class="sk-att-text">${renderFieldText(att.text, 'text')}</div>`
      : '';
  const fieldsHtml =
    Array.isArray(att.fields) && att.fields.length > 0
      ? `<div class="sk-fields">${att.fields
          .map((f) => {
            if (!f || typeof f !== 'object') return '';
            const fieldTitle =
              typeof f.title === 'string' && f.title.length > 0
                ? `<div class="sk-att-field-title">${escapeHtml(f.title)}</div>`
                : '';
            return `<div class="sk-field${f.short === false ? ' sk-field-full' : ''}">${fieldTitle}<div>${renderFieldText(f.value, 'fields')}</div></div>`;
          })
          .join('')}</div>`
      : '';
  const footerHtml =
    typeof att.footer === 'string' && att.footer.length > 0
      ? `<div class="sk-att-footer">${renderFieldText(att.footer, 'footer')}</div>`
      : '';

  return `
    <div class="sk-attachment-wrap" data-attachment-index="${idx}">
      ${pretext}
      <div class="sk-attachment" style="--sk-att-color:${barColor}">
        ${authorHtml}${titleHtml}${textHtml}${fieldsHtml}${blocksHtml}${footerHtml}
      </div>
    </div>
  `;
}

const BOT_AVATAR_SVG = `
  <svg viewBox="0 0 36 36" width="36" height="36" class="sk-avatar-svg" aria-hidden="true">
    <rect width="36" height="36" rx="6" fill="#4A154B"/>
    <rect x="9" y="10" width="7" height="7" rx="2" fill="#36C5F0"/>
    <rect x="20" y="10" width="7" height="7" rx="2" fill="#2EB67D"/>
    <rect x="9" y="19" width="7" height="7" rx="2" fill="#E01E5A"/>
    <rect x="20" y="19" width="7" height="7" rx="2" fill="#ECB22E"/>
  </svg>
`;

/**
 * Render a complete Slack Block Kit surface.
 * @param {object} payload
 * @param {{ surface?: 'auto' | 'message' | 'modal' | 'home', theme?: 'light' | 'dark', width?: string, botName?: string }} [options]
 */
export function renderPayload(
  payload,
  { surface: requestedSurface = 'auto', theme = 'light', width = 'desktop', botName = 'Unblock Agent' } = {}
) {
  if (!payload || typeof payload !== 'object') {
    return `<div class="sk-surface sk-theme-${escapeHtml(theme)} sk-empty">Invalid or empty JSON payload.</div>`;
  }

  const surface = inferSurface(payload, requestedSurface);
  const blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : [];
  const blocksHtml = blocks.map((b, i) => renderBlock(b, i)).join('');
  const attachmentsHtml = attachments.map((a, i) => renderAttachment(a, i)).join('');

  const widthClass =
    width === 'mobile' ? ' sk-width-mobile' : width === 'wide' ? ' sk-width-wide' : ' sk-width-desktop';
  const widthStyle =
    width && !['desktop', 'mobile', 'wide'].includes(width)
      ? ` style="--sk-custom-width:${escapeHtml(width)}"`
      : '';

  if (surface === 'modal') {
    const title = isPlainObj(payload.title)
      ? renderTextObj(payload.title, { plainOnly: true })
      : 'Modal Title';
    const closeLabel = isPlainObj(payload.close)
      ? renderTextObj(payload.close, { plainOnly: true })
      : 'Cancel';
    const submitHtml = isPlainObj(payload.submit)
      ? `<button type="button" class="sk-btn sk-btn-primary sk-modal-btn" data-action-id="__modal_submit">${renderTextObj(payload.submit, { plainOnly: true })}</button>`
      : '';
    return `
      <div class="sk-surface sk-theme-${escapeHtml(theme)} sk-surface-modal${widthClass}"${widthStyle}>
        <div class="sk-modal" role="dialog" aria-label="${escapeHtml(nonEmptyString(payload.title?.text, 'Modal'))}">
          <div class="sk-modal-header">
            <div class="sk-modal-title-wrap">
              <span class="sk-modal-app-icon">${BOT_AVATAR_SVG}</span>
              <div class="sk-modal-title">${title}</div>
            </div>
            <button type="button" class="sk-modal-close" aria-label="Close" data-action-id="__modal_close">×</button>
          </div>
          <div class="sk-modal-body">
            ${blocksHtml || '<div class="sk-muted-empty">No blocks in modal.</div>'}
          </div>
          <div class="sk-modal-footer">
            <button type="button" class="sk-btn sk-modal-btn" data-action-id="__modal_cancel">${closeLabel}</button>
            ${submitHtml}
          </div>
        </div>
      </div>
    `;
  }

  if (surface === 'home') {
    return `
      <div class="sk-surface sk-theme-${escapeHtml(theme)} sk-surface-home${widthClass}"${widthStyle}>
        <div class="sk-home">
          <div class="sk-home-header">
            <div class="sk-home-app">
              ${BOT_AVATAR_SVG}
              <div>
                <div class="sk-home-app-name">${escapeHtml(botName)} <span class="sk-app-badge">APP</span></div>
              </div>
            </div>
            <div class="sk-home-tabs">
              <span class="sk-home-tab sk-home-tab-active">Home</span>
              <span class="sk-home-tab">Messages</span>
              <span class="sk-home-tab">About</span>
            </div>
          </div>
          <div class="sk-home-body">
            ${blocksHtml || '<div class="sk-muted-empty">No blocks in App Home view.</div>'}
          </div>
        </div>
      </div>
    `;
  }

  // Default: Slack message surface
  const topLevelTextHtml =
    blocks.length === 0 && typeof payload.text === 'string' && payload.text.length > 0
      ? `<div class="sk-block sk-section-text">${
          isTopLevelMrkdwnEnabled(payload)
            ? renderMrkdwn(payload.text, { verbatim: !isTopLevelAutoLinkEnabled(payload) })
            : renderPlainText(payload.text, {
                emoji: false,
                autoLink: isTopLevelAutoLinkEnabled(payload)
              })
        }</div>`
      : '';

  return `
    <div class="sk-surface sk-theme-${escapeHtml(theme)} sk-surface-message${widthClass}"${widthStyle}>
      <div class="sk-message">
        <div class="sk-avatar">${BOT_AVATAR_SVG}</div>
        <div class="sk-message-content">
          <div class="sk-message-header">
            <span class="sk-sender">${escapeHtml(botName)}</span>
            <span class="sk-app-badge">APP</span>
            <span class="sk-timestamp">9:41 AM</span>
          </div>
          <div class="sk-message-blocks">
            ${topLevelTextHtml}${blocksHtml}${attachmentsHtml || ''}
            ${!topLevelTextHtml && !blocksHtml && !attachmentsHtml ? '<div class="sk-muted-empty">Empty message payload.</div>' : ''}
          </div>
        </div>
      </div>
    </div>
  `;
}
