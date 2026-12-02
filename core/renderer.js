/**
 * Pure, zero-dependency Slack Block Kit -> HTML renderer.
 * Supports Message, Modal, and App Home surfaces, plus legacy attachments.
 * Safe to run in both browser and Node.js.
 */

import {
  EMOJI_MAP,
  escapeHtml,
  isSafeUrl,
  renderMrkdwn,
  renderPlainText,
  renderStandardMarkdown
} from './mrkdwn.js';
import { analyzeSectionCollapse, inferSurface, SECTION_COLLAPSE_CHAR_LIMIT } from './validator.js';

function renderTextObj(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (obj.type === 'mrkdwn') {
    return renderMrkdwn(obj.text ?? '', { verbatim: Boolean(obj.verbatim) });
  }
  return renderPlainText(obj.text ?? '', { emoji: obj.emoji !== false });
}

function truncateTextForCollapse(textObj) {
  const raw = String(textObj?.text ?? '');
  const lines = raw.split('\n');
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
  const style = node.style || {};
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
      const escaped = escapeHtml(node.text ?? '').replace(/\n/g, '<br>');
      return wrapStyles(escaped);
    }
    case 'link': {
      const url = isSafeUrl(node.url) ? node.url : '#';
      const label = escapeHtml(node.text || node.url || '');
      const html = `<a class="sk-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      return wrapStyles(html);
    }
    case 'emoji': {
      const name = String(node.name || '').toLowerCase();
      if (node.unicode) {
        try {
          const cp = node.unicode
            .split('-')
            .map((hex) => String.fromCodePoint(parseInt(hex, 16)))
            .join('');
          return `<span class="sk-emoji" title=":${escapeHtml(name)}:">${cp}</span>`;
        } catch {
          // fallback below
        }
      }
      const mapped = EMOJI_MAP[name];
      if (mapped) {
        return `<span class="sk-emoji" title=":${escapeHtml(name)}:">${mapped}</span>`;
      }
      return `<span class="sk-emoji-code">:${escapeHtml(name)}:</span>`;
    }
    case 'user':
      return wrapStyles(`<span class="sk-mention">@${escapeHtml(node.user_id || 'user')}</span>`);
    case 'channel':
      return wrapStyles(`<span class="sk-mention">#${escapeHtml(node.channel_id || 'channel')}</span>`);
    case 'usergroup':
      return wrapStyles(`<span class="sk-mention">@${escapeHtml(node.usergroup_id || 'team')}</span>`);
    case 'broadcast':
      return wrapStyles(`<span class="sk-mention sk-mention-broadcast">@${escapeHtml(node.range || 'here')}</span>`);
    case 'date': {
      const ts = Number(node.timestamp);
      const fallback = node.fallback || (Number.isFinite(ts) ? new Date(ts * 1000).toLocaleDateString() : '');
      return wrapStyles(`<span class="sk-date">${escapeHtml(fallback)}</span>`);
    }
    case 'color': {
      const val = String(node.value || '');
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
      const indent = Math.max(0, Math.min(8, Number(el.indent || 0)));
      const offsetNum = Number(el.offset);
      const startAttr =
        el.style === 'ordered' && Number.isInteger(offsetNum) && offsetNum > 0
          ? ` start="${offsetNum + 1}"`
          : '';
      const borderClass = el.border ? ' sk-rt-border' : '';
      const liHtml = items
        .map((sub) => {
          const inner = Array.isArray(sub?.elements)
            ? sub.elements.map(renderRichTextInline).join('')
            : '';
          return `<li>${inner}</li>`;
        })
        .join('');
      return `<${tag} class="sk-rt-list${borderClass}"${startAttr} style="--sk-indent:${indent}">${liHtml}</${tag}>`;
    }

    case 'rich_text_preformatted': {
      const raw = items.map((n) => escapeHtml(n?.text ?? '')).join('');
      const borderClass = el.border ? ' sk-rt-border' : '';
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
  if (el.action_id) attrs.push(`data-action-id="${escapeHtml(el.action_id)}"`);
  if (el.value !== undefined) attrs.push(`data-action-value="${escapeHtml(String(el.value))}"`);
  if (el.type) attrs.push(`data-element-type="${escapeHtml(el.type)}"`);
  return attrs.join(' ');
}

function renderSelectOptions(el) {
  const options = [];
  if (Array.isArray(el.options)) {
    el.options.forEach((opt) => {
      const label = opt?.text?.text ?? opt?.value ?? '';
      const selected =
        el.initial_option && el.initial_option.value === opt?.value ? ' selected' : '';
      options.push(
        `<option value="${escapeHtml(opt?.value ?? '')}"${selected}>${escapeHtml(label)}</option>`
      );
    });
  } else if (Array.isArray(el.option_groups)) {
    el.option_groups.forEach((group) => {
      const groupLabel = group?.label?.text ?? '';
      const inner = (group?.options || [])
        .map((opt) => {
          const label = opt?.text?.text ?? opt?.value ?? '';
          const selected =
            el.initial_option && el.initial_option.value === opt?.value ? ' selected' : '';
          return `<option value="${escapeHtml(opt?.value ?? '')}"${selected}>${escapeHtml(label)}</option>`;
        })
        .join('');
      options.push(`<optgroup label="${escapeHtml(groupLabel)}">${inner}</optgroup>`);
    });
  }
  return options.join('');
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
      const label = renderTextObj(el.text);
      const extIcon = el.url
        ? '<span class="sk-btn-ext" aria-hidden="true">↗</span>'
        : '';
      if (el.url && isSafeUrl(el.url)) {
        return `<a class="sk-btn${styleClass}" href="${escapeHtml(el.url)}" target="_blank" rel="noopener noreferrer" ${dataAttrs}>${label}${extIcon}</a>`;
      }
      return `<button type="button" class="sk-btn${styleClass}" ${dataAttrs}>${label}${extIcon}</button>`;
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
      const placeholder = el.placeholder?.text || defaultPlaceholderForSelect(el.type);
      const isMulti = el.type.startsWith('multi_');
      const fullClass = inInput ? ' sk-control-full' : '';
      const optionHtml = renderSelectOptions(el);
      const defaultOpt = !el.initial_option
        ? `<option value="" disabled selected>${escapeHtml(placeholder)}</option>`
        : '';
      const fallbackOpts =
        !optionHtml && !el.type.includes('static')
          ? `<option value="sample_1">${escapeHtml(sampleOptionForSelect(el.type))}</option>`
          : '';
      return `
        <div class="sk-select-wrap${fullClass}">
          <select class="sk-select" ${dataAttrs} aria-label="${escapeHtml(placeholder)}">
            ${defaultOpt}${optionHtml}${fallbackOpts}
          </select>
          ${isMulti ? '<span class="sk-multi-badge" title="Multi-select">multi</span>' : ''}
        </div>
      `;
    }

    case 'overflow': {
      const opts = Array.isArray(el.options) ? el.options : [];
      const menuItems = opts
        .map((opt) => {
          const text = escapeHtml(opt?.text?.text ?? opt?.value ?? '');
          const val = escapeHtml(opt?.value ?? '');
          if (opt?.url && isSafeUrl(opt.url)) {
            return `<a class="sk-overflow-item" href="${escapeHtml(opt.url)}" target="_blank" rel="noopener noreferrer" data-action-id="${escapeHtml(el.action_id || '')}" data-action-value="${val}">${text} ↗</a>`;
          }
          return `<button type="button" class="sk-overflow-item" data-action-id="${escapeHtml(el.action_id || '')}" data-action-value="${val}">${text}</button>`;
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
      if (Number.isFinite(Number(el.initial_date_time))) {
        try {
          val = new Date(Number(el.initial_date_time) * 1000).toISOString().slice(0, 16);
        } catch {
          val = '';
        }
      }
      return `<input type="datetime-local" class="sk-input sk-picker${fullClass}" value="${escapeHtml(val)}" ${dataAttrs}>`;
    }

    case 'checkboxes': {
      const initialVals = new Set((el.initial_options || []).map((o) => o?.value));
      const items = (el.options || [])
        .map((opt) => {
          const checked = initialVals.has(opt?.value) ? ' checked' : '';
          const desc = opt?.description
            ? `<div class="sk-choice-desc">${renderTextObj(opt.description)}</div>`
            : '';
          return `
            <label class="sk-choice">
              <input type="checkbox" value="${escapeHtml(opt?.value ?? '')}"${checked} ${dataAttrs}>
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
      const name = escapeHtml(el.action_id || `radio_${Math.random().toString(36).slice(2, 8)}`);
      const initialVal = el.initial_option?.value;
      const items = (el.options || [])
        .map((opt) => {
          const checked = initialVal !== undefined && initialVal === opt?.value ? ' checked' : '';
          const desc = opt?.description
            ? `<div class="sk-choice-desc">${renderTextObj(opt.description)}</div>`
            : '';
          return `
            <label class="sk-choice">
              <input type="radio" name="${name}" value="${escapeHtml(opt?.value ?? '')}"${checked} ${dataAttrs}>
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
      const placeholder = escapeHtml(el.placeholder?.text || '');
      const initial = escapeHtml(el.initial_value || '');
      if (el.multiline || el.type === 'rich_text_input') {
        return `<textarea class="sk-textarea sk-control-full" rows="3" placeholder="${placeholder}" ${dataAttrs}>${initial}</textarea>`;
      }
      return `<input type="text" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'email_text_input': {
      const placeholder = escapeHtml(el.placeholder?.text || 'name@example.com');
      const initial = escapeHtml(el.initial_value || '');
      return `<input type="email" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'url_text_input': {
      const placeholder = escapeHtml(el.placeholder?.text || 'https://example.com');
      const initial = escapeHtml(el.initial_value || '');
      return `<input type="url" class="sk-input sk-control-full" placeholder="${placeholder}" value="${initial}" ${dataAttrs}>`;
    }

    case 'number_input': {
      const placeholder = escapeHtml(el.placeholder?.text || '0');
      const initial = escapeHtml(el.initial_value ?? '');
      const step = el.is_decimal_allowed ? 'any' : '1';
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
    return renderPlainText(cell.text ?? '', { emoji: false });
  }
  if (cell.type === 'rich_text' && Array.isArray(cell.elements)) {
    return cell.elements.map(renderRichTextElement).join('');
  }
  return escapeHtml(cell.text ?? '');
}

export function renderBlock(block, idx) {
  if (!block || typeof block !== 'object') {
    return `<div class="sk-block sk-unknown" data-block-index="${idx}">Invalid block (not an object)</div>`;
  }

  const blockAttr = `data-block-type="${escapeHtml(block.type || 'unknown')}" data-block-index="${idx}"${
    block.block_id ? ` data-block-id="${escapeHtml(block.block_id)}"` : ''
  }`;

  switch (block.type) {
    case 'header':
      return `<div class="sk-block sk-header" ${blockAttr}>${renderTextObj(block.text)}</div>`;

    case 'section': {
      let textHtml = '';
      if (block.text) {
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
      const accessoryHtml = block.accessory
        ? `<div class="sk-section-accessory">${renderElement(block.accessory)}</div>`
        : '';
      const hasAccessory = block.accessory ? ' sk-section-has-accessory' : '';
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
      const items = (block.elements || [])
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
      const items = (block.elements || []).map((el) => renderElement(el)).join('');
      return `<div class="sk-block sk-actions" ${blockAttr}>${items}</div>`;
    }

    case 'image': {
      const titleHtml = block.title
        ? `<div class="sk-image-title">${renderTextObj(block.title)}</div>`
        : '';
      const src = block.image_url && isSafeUrl(block.image_url) ? block.image_url : '';
      const alt = escapeHtml(block.alt_text || '');
      const imgHtml = src
        ? `<div class="sk-image-frame"><img class="sk-image" src="${escapeHtml(src)}" alt="${alt}" loading="lazy" data-sk-img="1"></div>`
        : `<div class="sk-img-fallback sk-image-missing">Missing image_url — alt: ${alt || '(none)'}</div>`;
      return `<div class="sk-block sk-image-block" ${blockAttr}>${titleHtml}${imgHtml}</div>`;
    }

    case 'input': {
      const labelHtml = renderTextObj(block.label);
      const optionalBadge = block.optional
        ? ' <span class="sk-optional">(optional)</span>'
        : '';
      const elementHtml = renderElement(block.element, { inInput: true });
      const hintHtml = block.hint
        ? `<div class="sk-input-hint">${renderTextObj(block.hint)}</div>`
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
      const inner = (block.elements || []).map(renderRichTextElement).join('');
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
            const wrapClass = cfg.is_wrapped ? ' sk-cell-wrap' : '';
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

    case 'markdown':
      return `<div class="sk-block sk-markdown" ${blockAttr}>${renderStandardMarkdown(block.text ?? '')}</div>`;

    case 'context_actions': {
      const items = (block.elements || [])
        .map((el) => {
          if (el?.type === 'feedback_buttons') {
            const pos = el.positive_button?.text?.text || '👍';
            const neg = el.negative_button?.text?.text || '👎';
            return `<span class="sk-feedback-group"><button type="button" class="sk-btn sk-btn-xs" data-action-id="${escapeHtml(el.action_id || 'feedback')}">${escapeHtml(pos)}</button><button type="button" class="sk-btn sk-btn-xs" data-action-id="${escapeHtml(el.action_id || 'feedback')}">${escapeHtml(neg)}</button></span>`;
          }
          if (el?.type === 'icon_button') {
            return `<button type="button" class="sk-btn sk-btn-xs" data-action-id="${escapeHtml(el.action_id || 'icon_button')}">${escapeHtml(el.text?.text || el.icon || '•')}</button>`;
          }
          return '';
        })
        .join('');
      return `<div class="sk-block sk-context-actions" ${blockAttr}>${items}</div>`;
    }

    case 'plan': {
      const tasks = Array.isArray(block.tasks)
        ? block.tasks.map((t, i) => renderBlock(t, i)).join('')
        : '';
      return `
        <div class="sk-block sk-plan" ${blockAttr}>
          <div class="sk-plan-title">${escapeHtml(block.title || 'Plan')}</div>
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
      const status = block.status || 'pending';
      const icon = statusIcons[status] || '○';
      const details = block.details ? renderBlock(block.details, 0) : '';
      const output = block.output ? renderBlock(block.output, 1) : '';
      return `
        <div class="sk-block sk-task-card sk-task-${escapeHtml(status)}" ${blockAttr}>
          <div class="sk-task-head">
            <span class="sk-task-icon" aria-hidden="true">${icon}</span>
            <span class="sk-task-title">${escapeHtml(block.title || 'Task')}</span>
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
          : block.title
            ? renderTextObj(block.title)
            : escapeHtml(block.type);
      const innerBlocks = Array.isArray(block.blocks)
        ? block.blocks.map((b, i) => renderBlock(b, i)).join('')
        : Array.isArray(block.elements)
          ? block.elements.map((b, i) => renderBlock(b, i)).join('')
          : '';
      return `
        <div class="sk-block sk-generic-card" ${blockAttr}>
          <div class="sk-generic-card-head">${titleText} <span class="sk-app-badge">${escapeHtml(block.type)}</span></div>
          ${innerBlocks}
        </div>
      `;
    }

    case 'video': {
      const titleText = renderTextObj(block.title);
      const titleUrl = block.title_url && isSafeUrl(block.title_url) ? block.title_url : null;
      const heading = titleUrl
        ? `<a class="sk-link sk-video-title" href="${escapeHtml(titleUrl)}" target="_blank" rel="noopener noreferrer">${titleText}</a>`
        : `<div class="sk-video-title">${titleText}</div>`;
      const meta = [block.provider_name, block.author_name].filter(Boolean).map(escapeHtml).join(' • ');
      const desc = block.description ? `<div class="sk-video-desc">${renderTextObj(block.description)}</div>` : '';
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
            <div class="sk-file-name">Slack File (${escapeHtml(block.external_id || block.source || 'remote')})</div>
            <div class="sk-file-meta">Attached remote file block</div>
          </div>
        </div>
      `;

    case 'call':
      return `
        <div class="sk-block sk-call-card" ${blockAttr}>
          <span class="sk-file-icon" aria-hidden="true">📞</span>
          <div>
            <div class="sk-file-name">Slack Call (${escapeHtml(block.call_id || 'call')})</div>
            <div class="sk-file-meta">Active call block</div>
          </div>
        </div>
      `;

    default:
      return `<div class="sk-block sk-unknown" ${blockAttr}>Unsupported block type: <code>${escapeHtml(block.type || 'unknown')}</code></div>`;
  }
}

function normalizeAttachmentColor(color) {
  if (!color) return '#DDDDDD';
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
  const pretext = att.pretext
    ? `<div class="sk-att-pretext">${renderMrkdwn(att.pretext)}</div>`
    : '';
  const blocksHtml = Array.isArray(att.blocks)
    ? att.blocks.map((b, i) => renderBlock(b, i)).join('')
    : '';
  const authorHtml = att.author_name
    ? `<div class="sk-att-author">${escapeHtml(att.author_name)}</div>`
    : '';
  const titleHtml = att.title
    ? att.title_link && isSafeUrl(att.title_link)
      ? `<a class="sk-link sk-att-title" href="${escapeHtml(att.title_link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(att.title)}</a>`
      : `<div class="sk-att-title">${escapeHtml(att.title)}</div>`
    : '';
  const textHtml = att.text
    ? `<div class="sk-att-text">${renderMrkdwn(att.text)}</div>`
    : '';
  const fieldsHtml =
    Array.isArray(att.fields) && att.fields.length > 0
      ? `<div class="sk-fields">${att.fields
          .map(
            (f) =>
              `<div class="sk-field${f.short === false ? ' sk-field-full' : ''}">${
                f.title ? `<div class="sk-att-field-title">${escapeHtml(f.title)}</div>` : ''
              }<div>${renderMrkdwn(f.value ?? '')}</div></div>`
          )
          .join('')}</div>`
      : '';
  const footerHtml = att.footer
    ? `<div class="sk-att-footer">${renderMrkdwn(att.footer)}</div>`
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
    const title = payload.title ? renderTextObj(payload.title) : 'Modal Title';
    const closeLabel = payload.close ? renderTextObj(payload.close) : 'Cancel';
    const submitHtml = payload.submit
      ? `<button type="button" class="sk-btn sk-btn-primary sk-modal-btn" data-action-id="__modal_submit">${renderTextObj(payload.submit)}</button>`
      : '';
    return `
      <div class="sk-surface sk-theme-${escapeHtml(theme)} sk-surface-modal${widthClass}"${widthStyle}>
        <div class="sk-modal" role="dialog" aria-label="${escapeHtml(payload.title?.text || 'Modal')}">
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
  const textOnlyFallback =
    blocks.length === 0 && attachments.length === 0 && typeof payload.text === 'string'
      ? `<div class="sk-block sk-section-text">${renderMrkdwn(payload.text)}</div>`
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
            ${textOnlyFallback}${blocksHtml}${attachmentsHtml || ''}
            ${!textOnlyFallback && !blocksHtml && !attachmentsHtml ? '<div class="sk-muted-empty">Empty message payload.</div>' : ''}
          </div>
        </div>
      </div>
    </div>
  `;
}
