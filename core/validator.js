/**
 * Slack Block Kit structural validator + LLM/agent bug linter.
 * Produces deterministic, machine-readable diagnostics for both humans and agents.
 */

import {
  formatRichTextDate,
  isValidActionUrl,
  isValidHttpUrl,
  maskBareUrlsForLint,
  renderMrkdwnWithMeta,
  renderStandardMarkdownWithMeta,
  trimEdgeEmoji
} from './mrkdwn.js';

export const KNOWN_BLOCK_TYPES = new Set([
  'actions',
  'alert',
  'auth_provider',
  'call',
  'card',
  'carousel',
  'container',
  'context',
  'context_actions',
  'data_table',
  'divider',
  'file',
  'header',
  'image',
  'input',
  'markdown',
  'plan',
  'rich_text',
  'section',
  'table',
  'task_card',
  'video'
]);

export const KNOWN_CONTEXT_ACTION_ELEMENTS = new Set([
  'feedback_buttons',
  'icon_button'
]);

export const KNOWN_ACTION_ELEMENTS = new Set([
  'button',
  'checkboxes',
  'datepicker',
  'datetimepicker',
  'multi_channels_select',
  'multi_conversations_select',
  'multi_external_select',
  'multi_static_select',
  'multi_users_select',
  'overflow',
  'radio_buttons',
  'rich_text_input',
  'static_select',
  'external_select',
  'users_select',
  'conversations_select',
  'channels_select',
  'timepicker',
  'workflow_button'
]);

export const KNOWN_INPUT_ELEMENTS = new Set([
  ...KNOWN_ACTION_ELEMENTS,
  'plain_text_input',
  'email_text_input',
  'url_text_input',
  'number_input',
  'file_input'
]);

export const KNOWN_ACCESSORY_ELEMENTS = new Set([
  'button',
  'checkboxes',
  'datepicker',
  'image',
  'multi_channels_select',
  'multi_conversations_select',
  'multi_external_select',
  'multi_static_select',
  'multi_users_select',
  'overflow',
  'radio_buttons',
  'static_select',
  'external_select',
  'users_select',
  'conversations_select',
  'channels_select',
  'timepicker',
  'workflow_button'
]);

export const KNOWN_RICH_TEXT_ELEMENTS = new Set([
  'broadcast',
  'channel',
  'color',
  'date',
  'emoji',
  'link',
  'rich_text_list',
  'rich_text_preformatted',
  'rich_text_quote',
  'rich_text_section',
  'team',
  'text',
  'user',
  'usergroup'
]);

export const KNOWN_ELEMENT_TYPES = new Set([
  ...KNOWN_ACTION_ELEMENTS,
  ...KNOWN_INPUT_ELEMENTS,
  ...KNOWN_ACCESSORY_ELEMENTS,
  ...KNOWN_CONTEXT_ACTION_ELEMENTS,
  ...KNOWN_RICH_TEXT_ELEMENTS,
  'url'
]);

export const SECTION_COLLAPSE_CHAR_LIMIT = 280;
export const SECTION_COLLAPSE_LINE_LIMIT = 5;

function stripMrkdwnForLength(text) {
  return String(text || '')
    .replace(/<[^|<>\s]+\|([^<>]+)>/g, '$1')
    .replace(/<(https?:\/\/[^<>\s]+)>/g, '$1')
    .replace(/```([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1$2')
    .replace(/~([^~\n]+)~/g, '$1');
}

/**
 * Predict whether Slack's desktop/thread UI will collapse a `section` block
 * behind a "Show more" / "Show less" toggle.
 * Shared by validator.js (lint warning) and renderer.js (live preview toggle)
 * so preview and linter never drift.
 */
export function analyzeSectionCollapse(block) {
  if (!block || block.type !== 'section' || typeof block.text?.text !== 'string') {
    return { collapses: false, visibleChars: 0, estimatedLines: 0 };
  }
  if (block.expand === true) {
    return { collapses: false, visibleChars: 0, estimatedLines: 0 };
  }
  const raw = block.text.text.replace(/\r\n?/g, '\n');
  const visible = block.text.type === 'mrkdwn' ? stripMrkdwnForLength(raw) : raw;
  const trimmed = visible.trim();
  const visibleChars = trimmed.length;
  const lines = trimmed ? trimmed.split('\n') : [];
  const estimatedLines = lines.reduce((sum, ln) => sum + Math.max(1, Math.ceil(ln.length / 72)), 0);

  const collapses =
    visibleChars > SECTION_COLLAPSE_CHAR_LIMIT || estimatedLines >= SECTION_COLLAPSE_LINE_LIMIT;
  return { collapses, visibleChars, estimatedLines };
}

/**
 * Mask code fences and inline code while preserving line boundaries and
 * non-whitespace presence, so line-oriented lint rules neither drop
 * code-only list items (`- \`alpha\``) nor shift inline bullets (`\`x\` • y`)
 * to the apparent start of a line.
 */
function maskCodeForLineLint(text) {
  return text
    .replace(/```[\s\S]*?```/g, (match) =>
      match.replace(/[^\r\n]+/g, 'CODE')
    )
    .replace(/`[^`\n]+`/g, 'CODE');
}

const MAX_ITALIC_SAMPLES = 5;
export const MAX_BLOCK_NESTING_DEPTH = 16;
export const MAX_MARKDOWN_BLOCK_CHARS = 12000;
const ITALIC_NOTE_PREFIX_RE =
  /^(?:note|tip|p\.s\.|ps|disclaimer|updated|synced|last updated|generated|sent|footer|caption|source)(?=$|[\s:.,!?—–-])/i;

function normalizeSample(text) {
  const collapsed = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 60) return collapsed;
  let count = 0;
  let cutIdx = 0;
  for (const ch of collapsed) {
    count += 1;
    if (count <= 57) {
      cutIdx += ch.length;
    } else if (count > 60) {
      return `${collapsed.slice(0, cutIdx)}...`;
    }
  }
  return collapsed;
}

function recordBold(state, count = 1) {
  if (!state || count <= 0) return;
  state.formatting.bold += count;
}

function recordItalic(state, text, path, { trackForNoBoldCheck = false } = {}) {
  if (!state) return;
  state.formatting.italic += 1;
  const sample = normalizeSample(text);
  if (!sample) return;
  if (
    state.formatting.italicSamples.length < MAX_ITALIC_SAMPLES &&
    !state.formatting.italicSamples.includes(sample)
  ) {
    state.formatting.italicSamples.push(sample);
  }
  if (trackForNoBoldCheck) {
    state.nonContextItalicSpans.push({ text: sample, path });
  }
}

function formatSampleList(samples, max = 3) {
  const unique = [];
  for (const raw of samples) {
    const sample = normalizeSample(raw);
    if (!sample || unique.includes(sample)) continue;
    unique.push(sample);
    if (unique.length >= max) break;
  }
  return unique.map((s) => `"${s}"`).join(', ');
}

function isBoldShapedHeadingLine(text) {
  const trimmed = trimEdgeEmoji(text);
  if (trimmed.length < 2 || trimmed.length > 90) return false;
  if (trimmed.endsWith('.') || trimmed.endsWith('!')) return false;
  if (ITALIC_NOTE_PREFIX_RE.test(trimmed)) return false;
  return true;
}

function stripTrailingColons(str) {
  const s = String(str ?? '');
  let end = s.length;
  while (end > 0 && /\s/.test(s[end - 1])) end -= 1;
  while (end > 0 && s[end - 1] === ':') end -= 1;
  return s.slice(0, end).trim();
}

function isBoldShapedLabel(labelText) {
  const trimmed = stripTrailingColons(trimEdgeEmoji(labelText));
  if (trimmed.length < 2 || trimmed.length > 60) return false;
  if (ITALIC_NOTE_PREFIX_RE.test(trimmed)) return false;
  return true;
}

function hasMarkdownLink(text) {
  if (!text.includes('](') || !text.includes(')')) return false;
  let pos = 0;
  while (pos < text.length) {
    const sep = text.indexOf('](', pos);
    if (sep === -1) return false;

    let openBracket = -1;
    for (let j = sep - 1; j >= 0; j -= 1) {
      const ch = text[j];
      if (ch === '[') {
        openBracket = j;
        break;
      }
      if (ch === ']' || ch === '\n' || ch === '\r') {
        break;
      }
    }

    if (
      openBracket !== -1 &&
      openBracket < sep &&
      (text.startsWith('http://', sep + 2) || text.startsWith('https://', sep + 2))
    ) {
      let closeParen = sep + 2;
      while (closeParen < text.length && !/\s|\)/.test(text[closeParen])) {
        closeParen += 1;
      }
      if (closeParen > sep + 2 && text[closeParen] === ')') {
        return true;
      }
      pos = closeParen + 1;
      continue;
    }

    pos = sep + 2;
  }
  return false;
}

function recordSuspiciousEmphasis(state, path, dialect, sample) {
  if (!state || !sample) return;
  state.suspiciousItalicPaths.add(path);
  const key = `${dialect}::${path}`;
  let entry = state.suspiciousEmphases.get(key);
  if (!entry) {
    entry = { path, dialect, samples: [] };
    state.suspiciousEmphases.set(key, entry);
  }
  entry.samples.push(sample);
}

function flushPendingHeading(state) {
  if (!state || !state.pendingHeadings || state.pendingHeadings.length === 0) return;
  for (const item of state.pendingHeadings) {
    recordSuspiciousEmphasis(state, item.path, item.dialect, item.text);
  }
  state.pendingHeadings.length = 0;
}

function lintMrkdwnText(
  text,
  path,
  warnings,
  { blockType = 'section', verbatim = false, maxLintLength = 3000, trackFormatting = true, state = null } = {}
) {
  if (typeof text !== 'string') return;
  const normalized = text.replace(/\r\n?/g, '\n');

  // Unclosed code fence
  const fenceMatches = normalized.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 !== 0) {
    warnings.push({
      code: 'MRKDWN_UNCLOSED_CODE_FENCE',
      path,
      message: 'Unclosed triple-backtick code fence (```) in mrkdwn.',
      hint: 'Close every ``` block so following text does not render as raw code.'
    });
  }

  const clean = maskCodeForLineLint(normalized);
  const cleanNoUrls = maskBareUrlsForLint(normalized);

  // **bold** instead of *bold*
  if (/\*\*[^*\n]+?\*\*/.test(cleanNoUrls)) {
    warnings.push({
      code: 'MRKDWN_DOUBLE_ASTERISK',
      path,
      message: 'Found **bold** syntax inside mrkdwn; Slack renders double asterisks literally.',
      hint: 'Use single asterisks (*bold*) in mrkdwn, or switch to a "markdown" block.'
    });
  }

  // [label](https://...) instead of <https://...|label> (monotonic linear scan)
  if (hasMarkdownLink(cleanNoUrls)) {
    warnings.push({
      code: 'MRKDWN_MARKDOWN_LINK',
      path,
      message: 'Found Markdown link [label](url) inside mrkdwn; Slack does not parse it.',
      hint: 'Use Slack link syntax: <https://example.com|label>.'
    });
  }

  // ### Heading inside mrkdwn
  if (/^#{1,6}\s+\S/m.test(clean)) {
    warnings.push({
      code: 'MRKDWN_HEADING',
      path,
      message: 'Found Markdown heading (# ...) inside mrkdwn; Slack renders # literally.',
      hint: 'Use a "header" block or bold text (*Heading*) instead.'
    });
  }

  // ~~strikethrough~~ instead of ~strikethrough~
  if (/~~[^~\n]+?~~/.test(cleanNoUrls)) {
    warnings.push({
      code: 'MRKDWN_DOUBLE_TILDE',
      path,
      message: 'Found ~~strike~~ syntax inside mrkdwn; Slack uses single tildes (~strike~).',
      hint: 'Replace ~~text~~ with ~text~.'
    });
  }

  // Common HTML tags inside mrkdwn (forbid '<' inside attrs for linear scan)
  if (clean.includes('>') && /<\/?(?:b|strong|i|em|u|br|p|div|span|a|ul|ol|li|h[1-6])\b[^<>]*>/i.test(clean)) {
    warnings.push({
      code: 'MRKDWN_HTML_TAG',
      path,
      message: 'Found raw HTML tag inside mrkdwn; Slack escapes HTML and shows tags literally.',
      hint: 'Use Slack mrkdwn (*bold*, _italic_, \\n for line breaks, <url|label>).'
    });
  }

  // Markdown pipe table inside mrkdwn
  if (/^\|.+\|\s*\n\|[\s:|-]+\|/m.test(clean)) {
    warnings.push({
      code: 'MRKDWN_PIPE_TABLE',
      path,
      message: 'Found Markdown pipe table inside mrkdwn; Slack will not align it as a table.',
      hint: 'Use Slack\'s native "table" block or wrap an ASCII table in ```...```.'
    });
  }

  // Manual bullet or numbered list inside mrkdwn (Slack mrkdwn has no native hanging-indent lists)
  const lines = maskCodeForLineLint(normalized).split('\n');
  const unicodeBulletLines = lines.filter((line) =>
    /^[ \t\u00A0]*[*_~]?[•◦▪▫][ \t\u00A0]+\S/.test(line)
  );
  const asciiBulletLines = lines.filter((line) =>
    /^[ \t\u00A0]*(?:[*_~]?-[ \t\u00A0]+\S|[_~]?\*[ \t\u00A0]+\S)/.test(line)
  );
  const orderedListLines = lines.filter((line) =>
    /^[ \t\u00A0]*[*_~]?\d{1,3}[.)][ \t\u00A0]+\S/.test(line)
  );
  const totalListLines =
    unicodeBulletLines.length + asciiBulletLines.length + orderedListLines.length;
  // In context blocks, a single leading "• 5m ago" element is often an inline separator,
  // so require 2+ list lines there; elsewhere a lone Unicode bullet line already signals a fake list.
  const hasManualList =
    blockType === 'context'
      ? totalListLines >= 2
      : unicodeBulletLines.length >= 1 || totalListLines >= 2;
  if (hasManualList) {
    const hint =
      blockType === 'context'
        ? 'Move multi-line lists out of "context" into a separate "rich_text" block with "rich_text_list" (style: "bullet" or "ordered").'
        : blockType === 'section_field'
          ? 'Move multi-line lists out of "section.fields" into a separate "rich_text" block with "rich_text_list" (style: "bullet" or "ordered").'
          : 'Use a "rich_text" block with "rich_text_list" (style: "bullet" or "ordered") for native Slack lists (or a "markdown" block in messages; note: "markdown" blocks use **bold** and _italic_, not *bold*).';
    warnings.push({
      code: 'MRKDWN_MANUAL_LIST',
      path,
      message: 'Found manual bullet or numbered list inside mrkdwn; Slack mrkdwn has no native hanging-indent lists.',
      hint
    });
  }

  if (!trackFormatting) {
    return;
  }

  // Shared emphasis counts & line classification directly from core/mrkdwn.js
  const meta = renderMrkdwnWithMeta(normalized, { verbatim });
  recordBold(state, meta.bold);

  for (const span of meta.italicSpans) {
    recordItalic(state, span.text, path, {
      trackForNoBoldCheck: blockType !== 'context' && !span.inQuote && !span.inBold
    });
  }

  if (blockType !== 'context') {
    let lastContentIdx = -1;
    for (let i = meta.lines.length - 1; i >= 0; i -= 1) {
      const ln = meta.lines[i];
      if (
        ln.kind === 'body' ||
        ln.kind === 'label' ||
        (ln.kind === 'heading' && !isBoldShapedHeadingLine(ln.text))
      ) {
        lastContentIdx = i;
        break;
      }
    }
    if (lastContentIdx >= 0 && blockType === 'section') {
      flushPendingHeading(state);
    }

    const suspicious = [];
    for (let i = 0; i < meta.lines.length; i += 1) {
      const ln = meta.lines[i];
      if (ln.kind === 'label' && isBoldShapedLabel(ln.text)) {
        suspicious.push(ln.text);
      } else if (ln.kind === 'heading' && isBoldShapedHeadingLine(ln.text)) {
        if (i < lastContentIdx) {
          suspicious.push(ln.text);
        } else if (state && blockType === 'section') {
          state.pendingHeadings.push({ text: ln.text, path, dialect: 'mrkdwn' });
        }
      }
    }

    for (const sample of suspicious) {
      recordSuspiciousEmphasis(state, path, 'mrkdwn', sample);
    }
  }
}

function lintMarkdownText(text, path, warnings, { trackFormatting = true, state = null } = {}) {
  if (typeof text !== 'string' || !trackFormatting) return;
  if (text.trim().length > 0) {
    flushPendingHeading(state);
  }
  const meta = renderStandardMarkdownWithMeta(text);
  recordBold(state, meta.bold);

  for (const span of meta.italicSpans) {
    recordItalic(state, span.text, path, { trackForNoBoldCheck: false });
  }

  if (meta.singleAsteriskSpans.length > 0) {
    state?.suspiciousItalicPaths.add(path);
    const sampleText = formatSampleList(meta.singleAsteriskSpans);
    const sampleSuffix = sampleText ? ` (${sampleText})` : '';
    warnings.push({
      code: 'MARKDOWN_SINGLE_ASTERISK',
      path,
      message: `Found single-asterisk emphasis${sampleSuffix} inside a "markdown" block; Slack renders *text* as italic here, not bold.`,
      hint: 'Use **text** for bold or _text_ for italic inside "markdown" blocks (single *text* is only bold in "mrkdwn").'
    });
  }
}

function getRichTextNodeText(node) {
  if (!node || typeof node !== 'object') return '';
  switch (node.type) {
    case 'text':
      return typeof node.text === 'string' ? node.text : '';
    case 'link':
      if (typeof node.text === 'string' && node.text.length > 0) return node.text;
      return typeof node.url === 'string' ? node.url : '';
    case 'user':
      if (typeof node.user_id === 'string' && node.user_id.length > 0) return `@${node.user_id}`;
      return typeof node.user_id === 'number' && Number.isFinite(node.user_id)
        ? `@${node.user_id}`
        : '@user';
    case 'channel':
      if (typeof node.channel_id === 'string' && node.channel_id.length > 0) return `#${node.channel_id}`;
      return typeof node.channel_id === 'number' && Number.isFinite(node.channel_id)
        ? `#${node.channel_id}`
        : '#channel';
    case 'usergroup':
      if (typeof node.usergroup_id === 'string' && node.usergroup_id.length > 0) return `@${node.usergroup_id}`;
      return typeof node.usergroup_id === 'number' && Number.isFinite(node.usergroup_id)
        ? `@${node.usergroup_id}`
        : '@team';
    case 'broadcast':
      return typeof node.range === 'string' && node.range.length > 0 ? `@${node.range}` : '@here';
    case 'date': {
      if (typeof node.fallback === 'string' && node.fallback.length > 0) return node.fallback;
      if (typeof node.fallback === 'number' && Number.isFinite(node.fallback)) {
        return String(node.fallback);
      }
      if (typeof node.timestamp === 'number' || (typeof node.timestamp === 'string' && node.timestamp.trim() !== '')) {
        const ts = Number(node.timestamp);
        if (Number.isFinite(ts)) {
          return formatRichTextDate(ts);
        }
      }
      return '';
    }
    default:
      return '';
  }
}

export function getRichTextStyle(node) {
  const raw =
    node?.style && typeof node.style === 'object' && !Array.isArray(node.style) ? node.style : null;
  return {
    code: Boolean(raw && Object.hasOwn(raw, 'code') && raw.code === true),
    strike: Boolean(raw && Object.hasOwn(raw, 'strike') && raw.strike === true),
    italic: Boolean(raw && Object.hasOwn(raw, 'italic') && raw.italic === true),
    bold: Boolean(raw && Object.hasOwn(raw, 'bold') && raw.bold === true)
  };
}

const INCOMPLETE_EMOJI_CORE_RE =
  /^(?:(?:\p{Regional_Indicator}|[#*0-9]\uFE0F?|\u{1F3F4}[\u{E0020}-\u{E007E}]{0,32})[\uD800-\uDBFF]?|[\uD800-\uDBFF])$/u;
const TAG_CONT_START_RE = /^(?:[\u{E0020}-\u{E007E}]|\uDB40)/u;

function analyzeColonTail(str) {
  const trimmed = trimEdgeEmoji(str);
  if (trimmed.endsWith(':')) {
    const endsBlackFlag = str.endsWith('\u{1F3F4}');
    return { colonTail: endsBlackFlag ? ':\u{1F3F4}' : ':', endsWithColon: true };
  }
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon === -1) {
    return { colonTail: null, endsWithColon: false };
  }
  const after = trimmed.slice(lastColon + 1);
  let core = trimEdgeEmoji(after);
  if (core.length > 0) {
    const coreStart = after.length - core.length;
    if (
      coreStart >= 2 &&
      after.slice(coreStart - 2, coreStart) === '\u{1F3F4}' &&
      TAG_CONT_START_RE.test(core)
    ) {
      core = `\u{1F3F4}${core}`;
    }
    if (core.length === 1 && /[#*0-9]/.test(core) && str.endsWith(`${core}\uFE0F`)) {
      core = `${core}\uFE0F`;
    }
    if (core.length <= 67 && str.endsWith(core) && INCOMPLETE_EMOJI_CORE_RE.test(core)) {
      return { colonTail: `:${core}`, endsWithColon: false };
    }
  }
  return { colonTail: null, endsWithColon: false };
}

function splitRichTextIntoLines(elements) {
  const lines = [[]];
  for (const node of elements) {
    if (!node || typeof node !== 'object') continue;
    const style = getRichTextStyle(node);
    if (node.type === 'text' && typeof node.text === 'string') {
      const parts = node.text.split(/\r\n?|\n/);
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) lines.push([]);
        if (parts[i].length > 0) {
          lines[lines.length - 1].push({ type: 'text', text: parts[i], style });
        }
      }
    } else if (node.type === 'emoji') {
      lines[lines.length - 1].push({ type: 'emoji', text: '', style });
    } else {
      const text = getRichTextNodeText(node);
      if (text.length > 0) {
        lines[lines.length - 1].push({ type: node.type, text, style });
      }
    }
  }

  // Coalesce adjacent text segments with equivalent emphasis styles so split labels/headings are caught
  return lines.map((line) => {
    const merged = [];
    for (const seg of line) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        prev.type === 'text' &&
        seg.type === 'text' &&
        Boolean(prev.style?.bold) === Boolean(seg.style?.bold) &&
        Boolean(prev.style?.italic) === Boolean(seg.style?.italic) &&
        Boolean(prev.style?.code) === Boolean(seg.style?.code)
      ) {
        const segTrimmed = trimEdgeEmoji(seg.text);
        const prevIsPureItalicColon =
          Boolean(prev.style?.italic) &&
          !prev.style?.bold &&
          !prev.style?.code &&
          prev.endsWithColon &&
          (prev.endsWithWs || /\s/.test(seg.text[0])) &&
          segTrimmed.length > 0 &&
          !/^:+$/.test(segTrimmed);
        if (!prevIsPureItalicColon) {
          prev.chunks.push(seg.text);
          if (seg.text.includes(':')) {
            const tail = analyzeColonTail(seg.text);
            prev.colonTail = tail.colonTail;
            prev.endsWithColon = tail.endsWithColon;
          } else if (prev.colonTail !== null) {
            const tail = analyzeColonTail(prev.colonTail + seg.text);
            prev.colonTail = tail.colonTail;
            prev.endsWithColon = tail.endsWithColon;
          } else {
            prev.colonTail = null;
            prev.endsWithColon = false;
          }
          if (seg.text.length > 0) {
            prev.endsWithWs = /\s/.test(seg.text[seg.text.length - 1]);
          }
          continue;
        }
      }
      if (seg.type === 'text') {
        const tail = analyzeColonTail(seg.text);
        merged.push({
          type: seg.type,
          style: seg.style,
          chunks: [seg.text],
          colonTail: tail.colonTail,
          endsWithColon: tail.endsWithColon,
          endsWithWs: seg.text.length > 0 && /\s/.test(seg.text[seg.text.length - 1])
        });
      } else {
        merged.push({ ...seg });
      }
    }
    return merged.map((item) =>
      item.chunks ? { type: item.type, text: item.chunks.join(''), style: item.style } : item
    );
  });
}

function analyzeRichTextElements(
  elements,
  path,
  warnings,
  { state = null, isTableCell = false, trackFormatting = true } = {}
) {
  if (!Array.isArray(elements) || !trackFormatting) return;
  const lineEntries = [];

  const scanSection = (section, { inList = false, inQuote = false } = {}) => {
    const nodes = Array.isArray(section?.elements) ? section.elements : [];
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      const text = getRichTextNodeText(node);
      if (text.trim().length === 0) continue;
      const style = getRichTextStyle(node);
      if (style.bold) recordBold(state, 1);
      if (style.italic) {
        recordItalic(state, text, path, {
          trackForNoBoldCheck: !isTableCell && !inQuote && !style.bold
        });
      }
    }

    if (isTableCell || inQuote) return;

    for (const line of splitRichTextIntoLines(nodes)) {
      const nonEmoji = line.filter(
        (seg) => seg.type !== 'emoji' && trimEdgeEmoji(seg.text).length > 0
      );
      if (nonEmoji.length === 0) continue;

      if (nonEmoji.length >= 2) {
        let labelEnd = 0;
        while (
          labelEnd < nonEmoji.length &&
          Boolean(nonEmoji[labelEnd].style?.italic) &&
          !nonEmoji[labelEnd].style?.bold &&
          !nonEmoji[labelEnd].style?.code
        ) {
          labelEnd += 1;
        }
        if (labelEnd > 0) {
          const firstLabelIdx = line.indexOf(nonEmoji[0]);
          let hasText = false;
          let matchedLabel = null;
          for (let k = 1; k <= labelEnd; k += 1) {
            const seg = nonEmoji[k - 1];
            if (seg.type === 'text') hasText = true;
            const segEndsWithColon = k < nonEmoji.length && trimEdgeEmoji(seg.text).endsWith(':');
            const nextSeg = k < nonEmoji.length ? nonEmoji[k] : null;
            const nextTrimmed = nextSeg ? trimEdgeEmoji(nextSeg.text) : '';
            const nextStartsWithColon =
              k === labelEnd && nextSeg !== null && nextTrimmed.startsWith(':');
            if (!segEndsWithColon && !nextStartsWithColon) continue;
            if (hasText) {
              const lastLabelIdx = line.lastIndexOf(seg);
              const rawLabel = line
                .slice(firstLabelIdx, lastLabelIdx + 1)
                .map((item) => item.text)
                .join('')
                .replace(/\s+/g, ' ')
                .trim();
              const labelTrimmed = trimEdgeEmoji(rawLabel);
              const endsWithColon = k < nonEmoji.length && labelTrimmed.endsWith(':');
              const hasBodyAfterColon =
                endsWithColon ||
                trimEdgeEmoji(nextTrimmed.slice(1)).length > 0 ||
                k + 1 < nonEmoji.length;
              if ((endsWithColon || nextStartsWithColon) && hasBodyAfterColon) {
                const cleanLabel = stripTrailingColons(labelTrimmed);
                if (isBoldShapedLabel(cleanLabel)) {
                  matchedLabel = `${cleanLabel}:`;
                }
              }
            }
            break;
          }
          if (matchedLabel) {
            lineEntries.push({ kind: 'label', text: matchedLabel });
            continue;
          }
        }
      }

      const lastSeg = nonEmoji[nonEmoji.length - 1];
      const hasTrailingColonOnly =
        nonEmoji.length >= 2 &&
        !lastSeg.style?.italic &&
        /^:+$/.test(trimEdgeEmoji(lastSeg.text));
      const headingSegs = hasTrailingColonOnly ? nonEmoji.slice(0, -1) : nonEmoji;
      if (
        !inList &&
        headingSegs.every((seg) => Boolean(seg.style?.italic) && !seg.style?.bold && !seg.style?.code) &&
        headingSegs.some((seg) => seg.type === 'text')
      ) {
        const firstHeadingIdx = line.indexOf(headingSegs[0]);
        const lastHeadingIdx = line.lastIndexOf(headingSegs[headingSegs.length - 1]);
        const rawJoined = line
          .slice(firstHeadingIdx, lastHeadingIdx + 1)
          .map((seg) => seg.text)
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
        const joined = hasTrailingColonOnly ? `${stripTrailingColons(rawJoined)}:` : rawJoined;
        if (isBoldShapedHeadingLine(joined)) {
          lineEntries.push({ kind: 'heading', text: joined });
          continue;
        }
      }

      lineEntries.push({ kind: 'body', text: '' });
    }
  };

  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    if (el.type === 'rich_text_section') {
      scanSection(el, { inList: false, inQuote: false });
    } else if (el.type === 'rich_text_quote') {
      scanSection(el, { inList: false, inQuote: true });
      lineEntries.push({ kind: 'body', text: '' });
    } else if (el.type === 'rich_text_preformatted') {
      lineEntries.push({ kind: 'body', text: '' });
    } else if (el.type === 'rich_text_list' && Array.isArray(el.elements)) {
      for (const item of el.elements) {
        if (item?.type === 'rich_text_section') {
          scanSection(item, { inList: true, inQuote: false });
        }
      }
    }
  }

  if (isTableCell) return;

  let lastContentIdx = -1;
  for (let i = lineEntries.length - 1; i >= 0; i -= 1) {
    if (lineEntries[i].kind === 'body' || lineEntries[i].kind === 'label') {
      lastContentIdx = i;
      break;
    }
  }
  if (lastContentIdx >= 0) {
    flushPendingHeading(state);
  }

  const suspicious = [];
  for (let i = 0; i < lineEntries.length; i += 1) {
    const entry = lineEntries[i];
    if (entry.kind === 'label') {
      suspicious.push(entry.text);
    } else if (entry.kind === 'heading') {
      if (i < lastContentIdx) {
        suspicious.push(entry.text);
      } else if (state) {
        state.pendingHeadings.push({ text: entry.text, path, dialect: 'rich_text' });
      }
    }
  }

  for (const sample of suspicious) {
    recordSuspiciousEmphasis(state, path, 'rich_text', sample);
  }
}

function lintPlainText(text, path, warnings) {
  if (typeof text !== 'string') return;
  if (/<https?:\/\/[^|<>\s]+(?:\|[^<>\n]+)?>/.test(text)) {
    warnings.push({
      code: 'MRKDWN_LINK_IN_PLAIN_TEXT',
      path,
      message: 'Found Slack <url|label> link inside a plain_text field; it will render literally.',
      hint: 'Plain text fields do not render links. Remove link markup or use a mrkdwn field.'
    });
  } else if (/(^|\s)\*[^*\n]+\*(\s|$)/.test(text) || /\*\*[^*\n]+\*\*/.test(text)) {
    warnings.push({
      code: 'FORMATTING_IN_PLAIN_TEXT',
      path,
      message: 'Found *bold* markup inside a plain_text field; asterisks will render literally.',
      hint: 'Remove formatting markers in plain_text fields (headers, buttons, labels).'
    });
  }
}

export function isTopLevelMrkdwnEnabled(payload) {
  if (!payload || typeof payload !== 'object') return false;
  return payload.mrkdwn !== false && payload.parse !== 'full';
}

export function isTopLevelAutoLinkEnabled(payload) {
  if (!payload || typeof payload !== 'object') return false;
  return payload.parse !== 'none';
}

const KNOWN_SURFACES = new Set(['message', 'modal', 'home']);

export function inferSurface(payload, explicitSurface = 'auto') {
  if (explicitSurface && KNOWN_SURFACES.has(explicitSurface)) {
    return explicitSurface;
  }
  if (payload && typeof payload === 'object') {
    if (payload.type === 'modal') return 'modal';
    if (payload.type === 'home') return 'home';
  }
  return 'message';
}

function formatValueForMessage(val) {
  if (val === undefined) return 'undefined';
  if (val === null) return 'null';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'null';
  if (typeof val === 'string' || typeof val === 'boolean') {
    return String(val);
  }
  return Array.isArray(val) ? 'array' : typeof val;
}

function validateTextObject(
  obj,
  path,
  {
    requiredType,
    maxLength,
    allowEmpty = false,
    blockType = 'section',
    trackFormatting = true,
    state = null,
    errors,
    warnings
  }
) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    errors.push({
      code: 'INVALID_TEXT_OBJECT',
      path,
      message: 'Expected a text object with { "type": "plain_text" | "mrkdwn", "text": "..." }.'
    });
    return;
  }

  if (requiredType && obj.type !== requiredType) {
    errors.push({
      code: 'INVALID_TEXT_TYPE',
      path: `${path}.type`,
      message: `Expected text type "${requiredType}", got "${formatValueForMessage(obj.type)}".`,
      hint: requiredType === 'plain_text'
        ? 'Slack requires "plain_text" here (mrkdwn is rejected by the API).'
        : undefined
    });
  } else if (obj.type !== 'plain_text' && obj.type !== 'mrkdwn') {
    errors.push({
      code: 'INVALID_TEXT_TYPE',
      path: `${path}.type`,
      message: `Text object type must be "plain_text" or "mrkdwn", got "${formatValueForMessage(obj.type)}".`
    });
  }

  if (obj.type === 'mrkdwn' && obj.emoji !== undefined) {
    errors.push({
      code: 'EMOJI_ON_MRKDWN',
      path: `${path}.emoji`,
      message: 'The "emoji" property is only allowed on "plain_text" objects, not "mrkdwn".',
      hint: 'Remove "emoji" from this mrkdwn object; Slack always parses emoji shortcodes in mrkdwn.'
    });
  }

  if (obj.type === 'plain_text' && obj.verbatim !== undefined) {
    errors.push({
      code: 'VERBATIM_ON_PLAIN_TEXT',
      path: `${path}.verbatim`,
      message: 'The "verbatim" property is only allowed on "mrkdwn" objects.'
    });
  }

  if (typeof obj.text !== 'string') {
    errors.push({
      code: 'MISSING_TEXT',
      path: `${path}.text`,
      message: 'Text object requires a string "text" property.'
    });
    return;
  }

  if (!allowEmpty && obj.text.length === 0) {
    errors.push({
      code: 'EMPTY_TEXT',
      path: `${path}.text`,
      message: 'Text string cannot be empty; Slack API rejects empty text objects.',
      hint: 'Provide non-empty text or omit the optional text object.'
    });
  }

  if (maxLength && obj.text.length > maxLength) {
    errors.push({
      code: 'TEXT_TOO_LONG',
      path: `${path}.text`,
      message: `Text exceeds Slack limit of ${maxLength} characters (got ${obj.text.length}).`,
      hint: `Shorten by ${obj.text.length - maxLength} characters.`
    });
  }

  if (obj.type === 'mrkdwn') {
    lintMrkdwnText(obj.text, `${path}.text`, warnings, {
      blockType,
      verbatim: obj.verbatim === true,
      maxLintLength: maxLength || 3000,
      trackFormatting: trackFormatting && requiredType !== 'plain_text',
      state
    });
  } else if (obj.type === 'plain_text') {
    if (blockType === 'section' && trackFormatting && obj.text.trim().length > 0) {
      flushPendingHeading(state);
    }
    lintPlainText(obj.text, `${path}.text`, warnings);
  }
}

function validateRichTextStructure(elements, path, errors) {
  if (!Array.isArray(elements)) return;
  elements.forEach((el, i) => {
    if (!el || typeof el !== 'object') return;
    if (el.type === 'rich_text_list') {
      if (
        el.indent !== undefined &&
        !(typeof el.indent === 'number' && Number.isInteger(el.indent) && el.indent >= 0)
      ) {
        errors.push({
          code: 'INVALID_RICH_TEXT_LIST_INDENT',
          path: `${path}[${i}].indent`,
          message: 'rich_text_list "indent" must be a non-negative integer.'
        });
      }
      if (
        el.offset !== undefined &&
        !(typeof el.offset === 'number' && Number.isInteger(el.offset) && el.offset >= 0)
      ) {
        errors.push({
          code: 'INVALID_RICH_TEXT_LIST_OFFSET',
          path: `${path}[${i}].offset`,
          message: 'rich_text_list "offset" must be a non-negative integer.'
        });
      }
      if (Array.isArray(el.elements)) {
        el.elements.forEach((item, j) => {
          if (!item || typeof item !== 'object' || item.type !== 'rich_text_section') {
            errors.push({
              code: 'INVALID_RICH_TEXT_LIST_ITEM',
              path: `${path}[${i}].elements[${j}]`,
              message: 'rich_text_list items must be "rich_text_section" objects.'
            });
          }
        });
      }
    }
  });
}

const MULTI_SELECT_TYPES = new Set([
  'multi_static_select',
  'multi_external_select',
  'multi_users_select',
  'multi_conversations_select',
  'multi_channels_select'
]);

function textObjectsMatch(a, b) {
  if (a === undefined && b === undefined) return true;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
  return (
    a.type === b.type &&
    a.text === b.text &&
    a.emoji === b.emoji &&
    a.verbatim === b.verbatim
  );
}

function optionsMatchExactly(initOpt, definedOpt) {
  if (!initOpt || !definedOpt) return false;
  return (
    initOpt.value === definedOpt.value &&
    textObjectsMatch(initOpt.text, definedOpt.text) &&
    textObjectsMatch(initOpt.description, definedOpt.description)
  );
}

function validateInitialOptionEntry(
  initOpt,
  initPath,
  { requiredType, optionMap, errors, warnings }
) {
  if (!initOpt || typeof initOpt !== 'object' || Array.isArray(initOpt)) {
    errors.push({
      code: 'INVALID_INITIAL_OPTION',
      path: initPath,
      message: 'Initial option must be an option object matching one of the defined options.'
    });
    return null;
  }
  validateTextObject(initOpt.text, `${initPath}.text`, {
    requiredType,
    maxLength: 75,
    trackFormatting: false,
    errors,
    warnings
  });
  if (
    typeof initOpt.value !== 'string' ||
    initOpt.value.length === 0 ||
    initOpt.value.length > 150
  ) {
    errors.push({
      code: 'INVALID_OPTION_VALUE',
      path: `${initPath}.value`,
      message: 'Option "value" must be a non-empty string up to 150 characters.'
    });
    return null;
  }
  if (initOpt.description !== undefined) {
    validateTextObject(initOpt.description, `${initPath}.description`, {
      requiredType,
      maxLength: 75,
      trackFormatting: false,
      errors,
      warnings
    });
  }
  if (optionMap) {
    const matched = optionMap.get(initOpt.value);
    if (!optionsMatchExactly(initOpt, matched)) {
      errors.push({
        code: 'INVALID_INITIAL_OPTION',
        path: initPath,
        message: `Initial option value "${initOpt.value}" must exactly match one of the defined options (value, text, flags, and description).`
      });
    }
  }
  return initOpt.value;
}

const ENTITY_SINGLE_INITIAL_FIELD = {
  users_select: 'initial_user',
  conversations_select: 'initial_conversation',
  channels_select: 'initial_channel'
};
const ENTITY_MULTI_INITIAL_FIELD = {
  multi_users_select: 'initial_users',
  multi_conversations_select: 'initial_conversations',
  multi_channels_select: 'initial_channels'
};

function validateInitialOptionsArray(el, path, { requiredType, optionMap, errors, warnings }) {
  if (!Array.isArray(el.initial_options)) {
    errors.push({
      code: 'INVALID_INITIAL_OPTIONS',
      path: `${path}.initial_options`,
      message: `${el.type} "initial_options" must be an array of option objects.`
    });
    return;
  }
  const seenInitValues = new Set();
  el.initial_options.forEach((initOpt, i) => {
    const val = validateInitialOptionEntry(initOpt, `${path}.initial_options[${i}]`, {
      requiredType,
      optionMap,
      errors,
      warnings
    });
    if (val !== null) {
      if (seenInitValues.has(val)) {
        errors.push({
          code: 'DUPLICATE_OPTION_VALUE',
          path: `${path}.initial_options[${i}].value`,
          message: `Duplicate option value "${val}"; option values must be unique within ${el.type} initial_options.`
        });
      } else {
        seenInitValues.add(val);
      }
    }
  });
  if (
    MULTI_SELECT_TYPES.has(el.type) &&
    typeof el.max_selected_items === 'number' &&
    Number.isInteger(el.max_selected_items) &&
    el.max_selected_items >= 1 &&
    el.initial_options.length > el.max_selected_items
  ) {
    errors.push({
      code: 'TOO_MANY_INITIAL_OPTIONS',
      path: `${path}.initial_options`,
      message: `${el.type} specifies ${el.initial_options.length} initial_options, exceeding max_selected_items (${el.max_selected_items}).`
    });
  }
}

function validateElement(
  el,
  path,
  { allowedSet, actionIds, state = null, trackFormatting = true, errors, warnings }
) {
  if (!el || typeof el !== 'object' || Array.isArray(el)) {
    errors.push({
      code: 'INVALID_ELEMENT',
      path,
      message: 'Element must be a JSON object.'
    });
    return;
  }

  if (typeof el.type !== 'string' || !el.type) {
    errors.push({
      code: 'MISSING_ELEMENT_TYPE',
      path: `${path}.type`,
      message: 'Element is missing required "type" property.'
    });
    return;
  }

  if (allowedSet && !allowedSet.has(el.type)) {
    errors.push({
      code: 'UNSUPPORTED_ELEMENT_TYPE',
      path: `${path}.type`,
      message: `Element type "${formatValueForMessage(el.type)}" is not allowed in this slot.`
    });
  }

  if (el.action_id !== undefined) {
    if (typeof el.action_id !== 'string' || el.action_id.length === 0) {
      errors.push({
        code: 'INVALID_ACTION_ID',
        path: `${path}.action_id`,
        message: 'action_id must be a non-empty string.'
      });
    } else {
      if (el.action_id.length > 255) {
        errors.push({
          code: 'ACTION_ID_TOO_LONG',
          path: `${path}.action_id`,
          message: `action_id exceeds 255 chars (got ${el.action_id.length}).`
        });
      }
      if (actionIds.has(el.action_id)) {
        errors.push({
          code: 'DUPLICATE_ACTION_ID',
          path: `${path}.action_id`,
          message: `Duplicate action_id "${el.action_id}". Every interactive element in a payload must have a unique action_id.`
        });
      }
      actionIds.add(el.action_id);
    }
  }

  if (MULTI_SELECT_TYPES.has(el.type) && el.max_selected_items !== undefined) {
    if (
      typeof el.max_selected_items !== 'number' ||
      !Number.isInteger(el.max_selected_items) ||
      el.max_selected_items < 1
    ) {
      errors.push({
        code: 'INVALID_MAX_SELECTED_ITEMS',
        path: `${path}.max_selected_items`,
        message: `${el.type} "max_selected_items" must be an integer of at least 1 (got ${formatValueForMessage(el.max_selected_items)}).`
      });
    }
  }

  if (el.type === 'button' || el.type === 'workflow_button') {
    validateTextObject(el.text, `${path}.text`, {
      requiredType: 'plain_text',
      maxLength: 75,
      errors,
      warnings
    });
    if (el.style !== undefined && el.style !== 'primary' && el.style !== 'danger') {
      errors.push({
        code: 'INVALID_BUTTON_STYLE',
        path: `${path}.style`,
        message: `Button style must be "primary" or "danger" (or omitted for default), got "${formatValueForMessage(el.style)}".`
      });
    }
    if (el.type === 'button') {
      if (el.value !== undefined && (typeof el.value !== 'string' || el.value.length > 2000)) {
        errors.push({
          code: 'INVALID_BUTTON_VALUE',
          path: `${path}.value`,
          message: 'Button "value" must be a string up to 2000 characters.'
        });
      }
      if (el.url !== undefined && !isValidActionUrl(el.url)) {
        errors.push({
          code: 'INVALID_BUTTON_URL',
          path: `${path}.url`,
          message: 'Button "url" must be a valid http(s), mailto, or tel URL up to 3000 characters.'
        });
      }
    } else {
      if (el.action_id === undefined) {
        errors.push({
          code: 'MISSING_ACTION_ID',
          path: `${path}.action_id`,
          message: 'workflow_button requires an "action_id".'
        });
      }
      if (!el.workflow || typeof el.workflow !== 'object' || Array.isArray(el.workflow)) {
        errors.push({
          code: 'MISSING_WORKFLOW',
          path: `${path}.workflow`,
          message: 'workflow_button requires a "workflow" object.'
        });
      } else if (
        !el.workflow.trigger ||
        typeof el.workflow.trigger !== 'object' ||
        !isValidHttpUrl(el.workflow.trigger.url)
      ) {
        errors.push({
          code: 'INVALID_WORKFLOW_TRIGGER',
          path: `${path}.workflow.trigger.url`,
          message: 'workflow_button "workflow.trigger.url" must be a valid http(s) URL.'
        });
      }
    }
  } else if (el.type === 'image') {
    const hasImageUrl = typeof el.image_url === 'string' && el.image_url.length > 0;
    const hasSlackFile =
      el.slack_file && typeof el.slack_file === 'object' && !Array.isArray(el.slack_file);
    if (!hasImageUrl && !hasSlackFile) {
      errors.push({
        code: 'MISSING_IMAGE_URL',
        path,
        message: 'Image element requires "image_url" (or "slack_file").'
      });
    }
    if (typeof el.alt_text !== 'string' || el.alt_text.length === 0) {
      errors.push({
        code: 'MISSING_ALT_TEXT',
        path: `${path}.alt_text`,
        message: 'Image element requires non-empty "alt_text".'
      });
    }
  } else if (el.type === 'static_select' || el.type === 'multi_static_select') {
    const hasOptions = el.options !== undefined;
    const hasOptionGroups = el.option_groups !== undefined;
    let validOptionMap = null;
    if (!hasOptions && !hasOptionGroups) {
      errors.push({
        code: 'MISSING_SELECT_OPTIONS',
        path,
        message: `${el.type} requires an "options" or "option_groups" array.`
      });
    } else if (hasOptions && hasOptionGroups) {
      errors.push({
        code: 'CONFLICTING_SELECT_OPTIONS',
        path,
        message: `${el.type} cannot specify both "options" and "option_groups"; they are mutually exclusive.`
      });
    }
    if (hasOptions) {
      if (!Array.isArray(el.options)) {
        errors.push({
          code: 'MISSING_SELECT_OPTIONS',
          path: `${path}.options`,
          message: `${el.type} "options" must be an array.`
        });
      } else {
        if (!hasOptionGroups) validOptionMap = new Map();
        if (el.options.length > 100) {
          errors.push({
            code: 'TOO_MANY_OPTIONS',
            path: `${path}.options`,
            message: `Select menu allows at most 100 options (got ${el.options.length}).`
          });
        }
        const seenValues = new Set();
        el.options.forEach((opt, i) => {
          validateTextObject(opt?.text, `${path}.options[${i}].text`, {
            requiredType: 'plain_text',
            maxLength: 75,
            errors,
            warnings
          });
          if (opt?.description !== undefined) {
            validateTextObject(opt.description, `${path}.options[${i}].description`, {
              requiredType: 'plain_text',
              maxLength: 75,
              trackFormatting: false,
              errors,
              warnings
            });
          }
          if (typeof opt?.value !== 'string' || opt.value.length === 0 || opt.value.length > 150) {
            errors.push({
              code: 'INVALID_OPTION_VALUE',
              path: `${path}.options[${i}].value`,
              message: 'Option "value" must be a non-empty string up to 150 characters.'
            });
          } else if (seenValues.has(opt.value)) {
            errors.push({
              code: 'DUPLICATE_OPTION_VALUE',
              path: `${path}.options[${i}].value`,
              message: `Duplicate option value "${opt.value}"; option values must be unique within ${el.type}.`
            });
          } else {
            seenValues.add(opt.value);
            if (validOptionMap) validOptionMap.set(opt.value, opt);
          }
        });
      }
    }
    if (hasOptionGroups) {
      if (!Array.isArray(el.option_groups)) {
        errors.push({
          code: 'MISSING_SELECT_OPTIONS',
          path: `${path}.option_groups`,
          message: `${el.type} "option_groups" must be an array.`
        });
      } else {
        if (!hasOptions) validOptionMap = new Map();
        if (el.option_groups.length > 100) {
          errors.push({
            code: 'TOO_MANY_OPTION_GROUPS',
            path: `${path}.option_groups`,
            message: `Select menu allows at most 100 option groups (got ${el.option_groups.length}).`
          });
        }
        const seenGroupValues = new Set();
        el.option_groups.forEach((group, gIdx) => {
          validateTextObject(group?.label, `${path}.option_groups[${gIdx}].label`, {
            requiredType: 'plain_text',
            maxLength: 75,
            errors,
            warnings
          });
          if (!Array.isArray(group?.options)) {
            errors.push({
              code: 'MISSING_SELECT_OPTIONS',
              path: `${path}.option_groups[${gIdx}].options`,
              message: 'Option group requires an "options" array.'
            });
            return;
          }
          if (group.options.length > 100) {
            errors.push({
              code: 'TOO_MANY_OPTIONS',
              path: `${path}.option_groups[${gIdx}].options`,
              message: `Option group allows at most 100 options (got ${group.options.length}).`
            });
          }
          group.options.forEach((opt, i) => {
            validateTextObject(opt?.text, `${path}.option_groups[${gIdx}].options[${i}].text`, {
              requiredType: 'plain_text',
              maxLength: 75,
              errors,
              warnings
            });
            if (opt?.description !== undefined) {
              validateTextObject(
                opt.description,
                `${path}.option_groups[${gIdx}].options[${i}].description`,
                {
                  requiredType: 'plain_text',
                  maxLength: 75,
                  trackFormatting: false,
                  errors,
                  warnings
                }
              );
            }
            if (typeof opt?.value !== 'string' || opt.value.length === 0 || opt.value.length > 150) {
              errors.push({
                code: 'INVALID_OPTION_VALUE',
                path: `${path}.option_groups[${gIdx}].options[${i}].value`,
                message: 'Option "value" must be a non-empty string up to 150 characters.'
              });
            } else if (seenGroupValues.has(opt.value)) {
              errors.push({
                code: 'DUPLICATE_OPTION_VALUE',
                path: `${path}.option_groups[${gIdx}].options[${i}].value`,
                message: `Duplicate option value "${opt.value}"; option values must be unique within ${el.type}.`
              });
            } else {
              seenGroupValues.add(opt.value);
              if (validOptionMap) validOptionMap.set(opt.value, opt);
            }
          });
        });
      }
    }
    if (el.type === 'static_select' && el.initial_option !== undefined) {
      validateInitialOptionEntry(el.initial_option, `${path}.initial_option`, {
        requiredType: 'plain_text',
        optionMap: validOptionMap,
        errors,
        warnings
      });
    } else if (el.type === 'multi_static_select' && el.initial_options !== undefined) {
      validateInitialOptionsArray(el, path, {
        requiredType: 'plain_text',
        optionMap: validOptionMap,
        errors,
        warnings
      });
    }
  } else if (el.type === 'external_select' || el.type === 'multi_external_select') {
    if (el.type === 'external_select' && el.initial_option !== undefined) {
      validateInitialOptionEntry(el.initial_option, `${path}.initial_option`, {
        requiredType: 'plain_text',
        optionMap: null,
        errors,
        warnings
      });
    } else if (el.type === 'multi_external_select' && el.initial_options !== undefined) {
      validateInitialOptionsArray(el, path, {
        requiredType: 'plain_text',
        optionMap: null,
        errors,
        warnings
      });
    }
  } else if (Object.hasOwn(ENTITY_SINGLE_INITIAL_FIELD, el.type)) {
    const field = ENTITY_SINGLE_INITIAL_FIELD[el.type];
    if (el[field] !== undefined && (typeof el[field] !== 'string' || el[field].length === 0)) {
      errors.push({
        code: 'INVALID_INITIAL_OPTION',
        path: `${path}.${field}`,
        message: `${el.type} "${field}" must be a non-empty string.`
      });
    }
  } else if (Object.hasOwn(ENTITY_MULTI_INITIAL_FIELD, el.type)) {
    const field = ENTITY_MULTI_INITIAL_FIELD[el.type];
    const arr = el[field];
    if (arr !== undefined) {
      if (!Array.isArray(arr)) {
        errors.push({
          code: 'INVALID_INITIAL_OPTIONS',
          path: `${path}.${field}`,
          message: `${el.type} "${field}" must be an array of non-empty strings.`
        });
      } else {
        const seenIds = new Set();
        arr.forEach((id, i) => {
          if (typeof id !== 'string' || id.length === 0) {
            errors.push({
              code: 'INVALID_INITIAL_OPTION',
              path: `${path}.${field}[${i}]`,
              message: `${el.type} "${field}[${i}]" must be a non-empty string.`
            });
          } else if (seenIds.has(id)) {
            errors.push({
              code: 'DUPLICATE_OPTION_VALUE',
              path: `${path}.${field}[${i}]`,
              message: `Duplicate value "${id}" in ${el.type} "${field}".`
            });
          } else {
            seenIds.add(id);
          }
        });
        if (
          typeof el.max_selected_items === 'number' &&
          Number.isInteger(el.max_selected_items) &&
          el.max_selected_items >= 1 &&
          arr.length > el.max_selected_items
        ) {
          errors.push({
            code: 'TOO_MANY_INITIAL_OPTIONS',
            path: `${path}.${field}`,
            message: `${el.type} specifies ${arr.length} ${field}, exceeding max_selected_items (${el.max_selected_items}).`
          });
        }
      }
    }
  } else if (el.type === 'overflow') {
    if (!Array.isArray(el.options) || el.options.length < 2 || el.options.length > 5) {
      errors.push({
        code: 'INVALID_OVERFLOW_OPTIONS',
        path: `${path}.options`,
        message: 'Overflow menu requires between 2 and 5 options.'
      });
    }
    if (Array.isArray(el.options)) {
      const seenValues = new Set();
      el.options.forEach((opt, i) => {
        validateTextObject(opt?.text, `${path}.options[${i}].text`, {
          requiredType: 'plain_text',
          maxLength: 75,
          errors,
          warnings
        });
        if (typeof opt?.value !== 'string' || opt.value.length === 0 || opt.value.length > 150) {
          errors.push({
            code: 'INVALID_OPTION_VALUE',
            path: `${path}.options[${i}].value`,
            message: 'Option "value" must be a non-empty string up to 150 characters.'
          });
        } else if (seenValues.has(opt.value)) {
          errors.push({
            code: 'DUPLICATE_OPTION_VALUE',
            path: `${path}.options[${i}].value`,
            message: `Duplicate option value "${opt.value}"; option values must be unique within ${el.type}.`
          });
        } else {
          seenValues.add(opt.value);
        }
        if (opt?.url !== undefined && !isValidActionUrl(opt.url)) {
          errors.push({
            code: 'INVALID_OPTION_URL',
            path: `${path}.options[${i}].url`,
            message: 'Option "url" must be a valid http(s), mailto, or tel URL up to 3000 characters.'
          });
        }
      });
    }
  } else if (el.type === 'checkboxes' || el.type === 'radio_buttons') {
    const validOptionMap = Array.isArray(el.options) ? new Map() : null;
    if (!Array.isArray(el.options) || el.options.length === 0 || el.options.length > 10) {
      errors.push({
        code: 'INVALID_CHOICE_OPTIONS',
        path: `${path}.options`,
        message: `${el.type} requires between 1 and 10 options.`
      });
    }
    if (Array.isArray(el.options)) {
      const seenValues = new Set();
      el.options.forEach((opt, i) => {
        validateTextObject(opt?.text, `${path}.options[${i}].text`, {
          maxLength: 75,
          blockType: 'context',
          trackFormatting,
          state,
          errors,
          warnings
        });
        if (typeof opt?.value !== 'string' || opt.value.length === 0 || opt.value.length > 150) {
          errors.push({
            code: 'INVALID_OPTION_VALUE',
            path: `${path}.options[${i}].value`,
            message: 'Option "value" must be a non-empty string up to 150 characters.'
          });
        } else if (seenValues.has(opt.value)) {
          errors.push({
            code: 'DUPLICATE_OPTION_VALUE',
            path: `${path}.options[${i}].value`,
            message: `Duplicate option value "${opt.value}"; option values must be unique within ${el.type}.`
          });
        } else {
          seenValues.add(opt.value);
          if (validOptionMap) validOptionMap.set(opt.value, opt);
        }
        if (opt?.description !== undefined) {
          validateTextObject(opt.description, `${path}.options[${i}].description`, {
            maxLength: 75,
            blockType: 'context',
            trackFormatting,
            state,
            errors,
            warnings
          });
        }
      });
    }
    if (el.type === 'radio_buttons' && el.initial_option !== undefined) {
      validateInitialOptionEntry(el.initial_option, `${path}.initial_option`, {
        optionMap: validOptionMap,
        errors,
        warnings
      });
    } else if (el.type === 'checkboxes' && el.initial_options !== undefined) {
      validateInitialOptionsArray(el, path, {
        optionMap: validOptionMap,
        errors,
        warnings
      });
    }
  }
}

function validateBlock(
  block,
  path,
  { surface, blockIds, actionIds, state, trackFormatting = true, depth = 0, errors, warnings }
) {
  if (depth > MAX_BLOCK_NESTING_DEPTH) {
    errors.push({
      code: 'MAX_NESTING_DEPTH_EXCEEDED',
      path,
      message: `Block nesting exceeds maximum supported depth (${MAX_BLOCK_NESTING_DEPTH}).`
    });
    return;
  }

  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    errors.push({
      code: 'INVALID_BLOCK',
      path,
      message: 'Block must be a JSON object.'
    });
    return;
  }

  if (typeof block.type !== 'string' || !block.type) {
    errors.push({
      code: 'MISSING_BLOCK_TYPE',
      path: `${path}.type`,
      message: 'Block is missing required "type" property.'
    });
    return;
  }

  if (!KNOWN_BLOCK_TYPES.has(block.type)) {
    errors.push({
      code: 'UNKNOWN_BLOCK_TYPE',
      path: `${path}.type`,
      message: `Unknown block type "${formatValueForMessage(block.type)}".`
    });
    return;
  }

  if (block.block_id !== undefined) {
    if (typeof block.block_id !== 'string' || block.block_id.length === 0) {
      errors.push({
        code: 'INVALID_BLOCK_ID',
        path: `${path}.block_id`,
        message: 'block_id must be a non-empty string.'
      });
    } else {
      if (block.block_id.length > 255) {
        errors.push({
          code: 'BLOCK_ID_TOO_LONG',
          path: `${path}.block_id`,
          message: `block_id exceeds 255 chars (got ${block.block_id.length}).`
        });
      }
      if (blockIds.has(block.block_id)) {
        errors.push({
          code: 'DUPLICATE_BLOCK_ID',
          path: `${path}.block_id`,
          message: `Duplicate block_id "${block.block_id}".`
        });
      }
      blockIds.add(block.block_id);
    }
  }

  switch (block.type) {
    case 'header':
      validateTextObject(block.text, `${path}.text`, {
        requiredType: 'plain_text',
        maxLength: 150,
        errors,
        warnings
      });
      break;

    case 'section': {
      const hasText = block.text !== undefined;
      const hasFields = Array.isArray(block.fields) && block.fields.length > 0;
      if (!hasText && !hasFields) {
        errors.push({
          code: 'SECTION_MISSING_CONTENT',
          path,
          message: 'Section block requires at least "text" or non-empty "fields".'
        });
      }
      if (block.expand !== undefined && typeof block.expand !== 'boolean') {
        errors.push({
          code: 'INVALID_SECTION_EXPAND',
          path: `${path}.expand`,
          message: 'Section "expand" must be a boolean.'
        });
      }
      if (hasText) {
        validateTextObject(block.text, `${path}.text`, {
          maxLength: 3000,
          trackFormatting,
          state,
          errors,
          warnings
        });
        const collapse = analyzeSectionCollapse(block);
        if (collapse.collapses) {
          warnings.push({
            code: 'SECTION_TEXT_WILL_COLLAPSE',
            path: `${path}.text.text`,
            message: `Section text (~${collapse.visibleChars} chars, ~${collapse.estimatedLines} lines) will be collapsed by Slack behind a "Show more" / "Show less" toggle.`,
            hint: 'Use a "rich_text" or "markdown" block instead (note: "markdown" blocks use **bold** and _italic_, not *bold*), set "expand": true on the section block, or shorten/split text under ~280 chars / 4 lines.'
          });
        }
      }
      if (block.fields !== undefined) {
        if (!Array.isArray(block.fields)) {
          errors.push({
            code: 'INVALID_SECTION_FIELDS',
            path: `${path}.fields`,
            message: 'Section "fields" must be an array of text objects.'
          });
        } else {
          if (block.fields.length > 10) {
            errors.push({
              code: 'TOO_MANY_FIELDS',
              path: `${path}.fields`,
              message: `Section allows at most 10 fields (got ${block.fields.length}).`
            });
          }
          if (
            trackFormatting &&
            block.fields.some((f) => typeof f?.text === 'string' && f.text.trim().length > 0)
          ) {
            flushPendingHeading(state);
          }
          block.fields.forEach((field, i) => {
            validateTextObject(field, `${path}.fields[${i}]`, {
              maxLength: 2000,
              blockType: 'section_field',
              trackFormatting,
              state,
              errors,
              warnings
            });
            if (typeof field?.text === 'string' && field.text.length > 140) {
              warnings.push({
                code: 'SECTION_FIELD_LONG',
                path: `${path}.fields[${i}].text`,
                message: `Section field is ${field.text.length} chars; long fields wrap awkwardly in 2-column desktop layouts.`,
                hint: 'Keep fields concise or use a full-width section.text instead.'
              });
            }
          });
        }
      }
      if (block.accessory !== undefined) {
        validateElement(block.accessory, `${path}.accessory`, {
          allowedSet: KNOWN_ACCESSORY_ELEMENTS,
          actionIds,
          state,
          trackFormatting,
          errors,
          warnings
        });
      }
      break;
    }

    case 'divider':
      break;

    case 'context':
      if (!Array.isArray(block.elements) || block.elements.length === 0) {
        errors.push({
          code: 'CONTEXT_MISSING_ELEMENTS',
          path: `${path}.elements`,
          message: 'Context block requires a non-empty "elements" array.'
        });
      } else {
        if (block.elements.length > 10) {
          errors.push({
            code: 'TOO_MANY_CONTEXT_ELEMENTS',
            path: `${path}.elements`,
            message: `Context block allows at most 10 elements (got ${block.elements.length}).`
          });
        }
        block.elements.forEach((el, i) => {
          const elPath = `${path}.elements[${i}]`;
          if (el?.type === 'image') {
            validateElement(el, elPath, { actionIds, errors, warnings });
          } else if (el?.type === 'mrkdwn' || el?.type === 'plain_text') {
            validateTextObject(el, elPath, {
              maxLength: 3000,
              blockType: 'context',
              trackFormatting,
              state,
              errors,
              warnings
            });
          } else {
            errors.push({
              code: 'INVALID_CONTEXT_ELEMENT',
              path: elPath,
              message: `Context elements must be "image", "mrkdwn", or "plain_text", got "${formatValueForMessage(el?.type)}".`
            });
          }
        });
      }
      break;

    case 'actions':
      if (!Array.isArray(block.elements) || block.elements.length === 0) {
        errors.push({
          code: 'ACTIONS_MISSING_ELEMENTS',
          path: `${path}.elements`,
          message: 'Actions block requires a non-empty "elements" array.'
        });
      } else {
        if (block.elements.length > 25) {
          errors.push({
            code: 'TOO_MANY_ACTION_ELEMENTS',
            path: `${path}.elements`,
            message: `Actions block allows at most 25 elements (got ${block.elements.length}).`
          });
        }
        if (block.elements.length > 5) {
          warnings.push({
            code: 'CROWDED_ACTIONS_ROW',
            path: `${path}.elements`,
            message: `Actions block has ${block.elements.length} elements; rows with >5 controls wrap heavily on desktop and mobile.`
          });
        }
        block.elements.forEach((el, i) => {
          validateElement(el, `${path}.elements[${i}]`, {
            allowedSet: KNOWN_ACTION_ELEMENTS,
            actionIds,
            state,
            trackFormatting,
            errors,
            warnings
          });
        });
      }
      break;

    case 'image': {
      const hasImageUrl = typeof block.image_url === 'string' && block.image_url.length > 0;
      const hasSlackFile =
        block.slack_file && typeof block.slack_file === 'object' && !Array.isArray(block.slack_file);
      if (!hasImageUrl && !hasSlackFile) {
        errors.push({
          code: 'MISSING_IMAGE_URL',
          path,
          message: 'Image block requires "image_url" (or "slack_file").'
        });
      }
      if (typeof block.alt_text !== 'string' || block.alt_text.length === 0) {
        errors.push({
          code: 'MISSING_ALT_TEXT',
          path: `${path}.alt_text`,
          message: 'Image block requires non-empty "alt_text".'
        });
      } else if (block.alt_text.length > 2000) {
        errors.push({
          code: 'TEXT_TOO_LONG',
          path: `${path}.alt_text`,
          message: `alt_text exceeds 2000 chars (got ${block.alt_text.length}).`
        });
      }
      if (block.title !== undefined) {
        validateTextObject(block.title, `${path}.title`, {
          requiredType: 'plain_text',
          maxLength: 2000,
          errors,
          warnings
        });
      }
      break;
    }

    case 'input':
      state.hasInputBlock = true;
      if (surface === 'message') {
        warnings.push({
          code: 'INPUT_BLOCK_IN_MESSAGE',
          path,
          message: 'Input blocks are primarily designed for Modals and App Home; interactive behavior in messages is limited.',
          hint: 'Consider switching surface to "modal" or using an "actions" block.'
        });
      }
      validateTextObject(block.label, `${path}.label`, {
        requiredType: 'plain_text',
        maxLength: 2000,
        errors,
        warnings
      });
      if (block.hint !== undefined) {
        validateTextObject(block.hint, `${path}.hint`, {
          requiredType: 'plain_text',
          maxLength: 2000,
          errors,
          warnings
        });
      }
      if (!block.element || typeof block.element !== 'object' || Array.isArray(block.element)) {
        errors.push({
          code: 'INPUT_MISSING_ELEMENT',
          path: `${path}.element`,
          message: 'Input block requires an "element" object.'
        });
      } else {
        validateElement(block.element, `${path}.element`, {
          allowedSet: KNOWN_INPUT_ELEMENTS,
          actionIds,
          state,
          trackFormatting,
          errors,
          warnings
        });
      }
      break;

    case 'rich_text':
      if (!Array.isArray(block.elements) || block.elements.length === 0) {
        errors.push({
          code: 'RICH_TEXT_MISSING_ELEMENTS',
          path: `${path}.elements`,
          message: 'rich_text block requires a non-empty "elements" array.'
        });
      } else {
        validateRichTextStructure(block.elements, `${path}.elements`, errors);
        analyzeRichTextElements(block.elements, `${path}.elements`, warnings, {
          state,
          isTableCell: false,
          trackFormatting
        });
      }
      break;

    case 'table':
      state.tableCount += 1;
      if (state.tableCount > 1) {
        errors.push({
          code: 'MULTIPLE_TABLES',
          path,
          message: 'Slack allows at most 1 table block per message.'
        });
      }
      if (!Array.isArray(block.rows) || block.rows.length === 0) {
        errors.push({
          code: 'TABLE_MISSING_ROWS',
          path: `${path}.rows`,
          message: 'Table block requires a non-empty "rows" array.'
        });
      } else {
        if (block.rows.length > 0 && trackFormatting) {
          flushPendingHeading(state);
        }
        if (block.rows.length > 100) {
          errors.push({
            code: 'TABLE_TOO_MANY_ROWS',
            path: `${path}.rows`,
            message: `Table allows at most 100 rows (got ${block.rows.length}).`
          });
        }
        block.rows.forEach((row, rIdx) => {
          if (!Array.isArray(row)) {
            errors.push({
              code: 'TABLE_INVALID_ROW',
              path: `${path}.rows[${rIdx}]`,
              message: 'Table row must be an array of cells.'
            });
          } else {
            if (row.length > 20) {
              errors.push({
                code: 'TABLE_TOO_MANY_COLUMNS',
                path: `${path}.rows[${rIdx}]`,
                message: `Table allows at most 20 columns (got ${row.length}).`
              });
            }
            row.forEach((cell, cIdx) => {
              if (cell?.type === 'raw_text') {
                if (typeof cell.text !== 'string') {
                  errors.push({
                    code: 'TABLE_INVALID_CELL_TEXT',
                    path: `${path}.rows[${rIdx}][${cIdx}].text`,
                    message: 'Table raw_text cell requires a string "text" property.'
                  });
                } else if (/:[a-z0-9_+-]+:/i.test(cell.text)) {
                  warnings.push({
                    code: 'TABLE_RAW_TEXT_EMOJI_SHORTCODE',
                    path: `${path}.rows[${rIdx}][${cIdx}].text`,
                    message:
                      'Table raw_text cells do not parse :emoji: shortcodes; Slack renders them literally.',
                    hint: 'Use a Unicode emoji (e.g. 🟢) or a rich_text cell with { "type": "emoji", "name": "..." }.'
                  });
                }
              } else if (cell?.type === 'rich_text' && Array.isArray(cell.elements)) {
                validateRichTextStructure(cell.elements, `${path}.rows[${rIdx}][${cIdx}].elements`, errors);
                analyzeRichTextElements(cell.elements, `${path}.rows[${rIdx}][${cIdx}].elements`, warnings, {
                  state,
                  isTableCell: true,
                  trackFormatting
                });
              }
            });
          }
        });
      }
      break;

    case 'markdown':
      if (typeof block.text !== 'string' || block.text.length === 0) {
        errors.push({
          code: 'MARKDOWN_MISSING_TEXT',
          path: `${path}.text`,
          message: 'Markdown block requires a non-empty string "text" property.'
        });
      } else {
        state.markdownBlockCount += 1;
        const prevMarkdownTotal = state.markdownTotalChars;
        state.markdownTotalChars += block.text.length;
        if (
          prevMarkdownTotal <= MAX_MARKDOWN_BLOCK_CHARS &&
          state.markdownTotalChars > MAX_MARKDOWN_BLOCK_CHARS
        ) {
          state.markdownOverflowPath = `${path}.text`;
        }
        if (block.text.length > MAX_MARKDOWN_BLOCK_CHARS) {
          errors.push({
            code: 'TEXT_TOO_LONG',
            path: `${path}.text`,
            message: `Markdown block exceeds 12,000 characters (got ${block.text.length}).`
          });
        } else {
          lintMarkdownText(block.text, `${path}.text`, warnings, { trackFormatting, state });
        }
      }
      break;

    case 'context_actions':
      if (!Array.isArray(block.elements) || block.elements.length === 0) {
        errors.push({
          code: 'CONTEXT_ACTIONS_MISSING_ELEMENTS',
          path: `${path}.elements`,
          message: 'context_actions block requires a non-empty "elements" array.'
        });
      } else {
        if (block.elements.length > 5) {
          errors.push({
            code: 'TOO_MANY_CONTEXT_ACTIONS',
            path: `${path}.elements`,
            message: `context_actions allows at most 5 elements (got ${block.elements.length}).`
          });
        }
        block.elements.forEach((el, i) => {
          validateElement(el, `${path}.elements[${i}]`, {
            allowedSet: KNOWN_CONTEXT_ACTION_ELEMENTS,
            actionIds,
            errors,
            warnings
          });
        });
      }
      break;

    case 'plan':
      if (typeof block.title !== 'string' || block.title.length === 0) {
        errors.push({
          code: 'PLAN_MISSING_TITLE',
          path: `${path}.title`,
          message: 'Plan block requires a non-empty string "title".'
        });
      }
      if (block.tasks !== undefined && !Array.isArray(block.tasks)) {
        errors.push({
          code: 'PLAN_INVALID_TASKS',
          path: `${path}.tasks`,
          message: 'Plan block "tasks" must be an array of task_card blocks.'
        });
      } else if (Array.isArray(block.tasks)) {
        block.tasks.forEach((task, i) => {
          validateBlock(task, `${path}.tasks[${i}]`, {
            surface,
            blockIds,
            actionIds,
            state,
            trackFormatting,
            depth: depth + 1,
            errors,
            warnings
          });
        });
      }
      break;

    case 'task_card':
      if (typeof block.task_id !== 'string' || block.task_id.length === 0) {
        errors.push({
          code: 'TASK_CARD_MISSING_ID',
          path: `${path}.task_id`,
          message: 'task_card block requires a non-empty string "task_id".'
        });
      }
      if (typeof block.title !== 'string' || block.title.length === 0) {
        errors.push({
          code: 'TASK_CARD_MISSING_TITLE',
          path: `${path}.title`,
          message: 'task_card block requires a non-empty string "title".'
        });
      }
      if (
        block.status !== undefined &&
        !['pending', 'in_progress', 'complete', 'error'].includes(block.status)
      ) {
        errors.push({
          code: 'TASK_CARD_INVALID_STATUS',
          path: `${path}.status`,
          message: `task_card status must be pending, in_progress, complete, or error (got "${formatValueForMessage(block.status)}").`
        });
      }
      if (block.details && typeof block.details === 'object') {
        validateBlock(block.details, `${path}.details`, {
          surface,
          blockIds,
          actionIds,
          state,
          trackFormatting,
          depth: depth + 1,
          errors,
          warnings
        });
      }
      if (block.output && typeof block.output === 'object') {
        validateBlock(block.output, `${path}.output`, {
          surface,
          blockIds,
          actionIds,
          state,
          trackFormatting,
          depth: depth + 1,
          errors,
          warnings
        });
      }
      break;

    case 'alert':
    case 'card':
    case 'carousel':
    case 'container':
    case 'data_table':
    case 'auth_provider':
      if (block.title && typeof block.title === 'object') {
        validateTextObject(block.title, `${path}.title`, {
          maxLength: 2000,
          trackFormatting,
          state,
          errors,
          warnings
        });
      }
      if (Array.isArray(block.blocks)) {
        block.blocks.forEach((child, i) => {
          validateBlock(child, `${path}.blocks[${i}]`, {
            surface,
            blockIds,
            actionIds,
            state,
            trackFormatting,
            depth: depth + 1,
            errors,
            warnings
          });
        });
      } else if (Array.isArray(block.elements)) {
        block.elements.forEach((child, i) => {
          if (child && typeof child === 'object' && KNOWN_BLOCK_TYPES.has(child.type)) {
            validateBlock(child, `${path}.elements[${i}]`, {
              surface,
              blockIds,
              actionIds,
              state,
              trackFormatting,
              depth: depth + 1,
              errors,
              warnings
            });
          }
        });
      }
      break;

    case 'video':
      if (typeof block.video_url !== 'string' || block.video_url.length === 0) {
        errors.push({
          code: 'MISSING_VIDEO_URL',
          path: `${path}.video_url`,
          message: 'Video block requires "video_url".'
        });
      }
      if (typeof block.thumbnail_url !== 'string' || block.thumbnail_url.length === 0) {
        errors.push({
          code: 'MISSING_THUMBNAIL_URL',
          path: `${path}.thumbnail_url`,
          message: 'Video block requires "thumbnail_url".'
        });
      }
      if (typeof block.alt_text !== 'string' || block.alt_text.length === 0) {
        errors.push({
          code: 'MISSING_ALT_TEXT',
          path: `${path}.alt_text`,
          message: 'Video block requires non-empty "alt_text".'
        });
      }
      validateTextObject(block.title, `${path}.title`, {
        requiredType: 'plain_text',
        maxLength: 200,
        errors,
        warnings
      });
      if (block.description !== undefined) {
        validateTextObject(block.description, `${path}.description`, {
          requiredType: 'plain_text',
          maxLength: 2000,
          errors,
          warnings
        });
      }
      break;

    default:
      break;
  }
}

function canonicalizeNonFiniteNumbersInPlace(root) {
  if (!root || typeof root !== 'object') return;
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) {
        const val = cur[i];
        if (typeof val === 'number' && !Number.isFinite(val)) {
          cur[i] = null;
        } else if (val && typeof val === 'object') {
          stack.push(val);
        }
      }
    } else {
      for (const key of Object.keys(cur)) {
        const val = cur[key];
        if (typeof val === 'number' && !Number.isFinite(val)) {
          cur[key] = null;
        } else if (val && typeof val === 'object') {
          stack.push(val);
        }
      }
    }
  }
}

/**
 * Validate a Block Kit payload (JSON string or parsed object).
 * @param {string | object} input
 * @param {{ surface?: 'auto' | 'message' | 'modal' | 'home' }} [options]
 */
export function validatePayload(input, { surface: requestedSurface = 'auto' } = {}) {
  const errors = [];
  const warnings = [];

  let payload = input;
  if (typeof input === 'string') {
    try {
      payload = JSON.parse(input);
      if (/[eE][+-]?\d|\d{309}/.test(input)) {
        canonicalizeNonFiniteNumbersInPlace(payload);
      }
    } catch (err) {
      return {
        valid: false,
        surface: inferSurface(null, requestedSurface),
        payload: null,
        counts: { blocks: 0, attachments: 0, errors: 1, warnings: 0 },
        formatting: { bold: 0, italic: 0, italicSamples: [] },
        errors: [
          {
            code: 'INVALID_JSON',
            path: '$',
            message: `JSON syntax error: ${err.message}`
          }
        ],
        warnings: []
      };
    }
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      valid: false,
      surface: inferSurface(null, requestedSurface),
      payload: null,
      counts: { blocks: 0, attachments: 0, errors: 1, warnings: 0 },
      formatting: { bold: 0, italic: 0, italicSamples: [] },
      errors: [
        {
          code: 'INVALID_ROOT',
          path: '$',
          message: 'Payload must be a JSON object (e.g. { "blocks": [...] }).'
        }
      ],
      warnings: []
    };
  }

  const surface = inferSurface(payload, requestedSurface);
  const blockIds = new Set();
  const actionIds = new Set();
  const state = {
    hasInputBlock: false,
    tableCount: 0,
    markdownBlockCount: 0,
    markdownTotalChars: 0,
    markdownOverflowPath: null,
    formatting: { bold: 0, italic: 0, italicSamples: [] },
    nonContextItalicSpans: [],
    suspiciousItalicPaths: new Set(),
    suspiciousEmphases: new Map(),
    pendingHeadings: []
  };

  // Modal-specific envelope checks
  if (surface === 'modal') {
    validateTextObject(payload.title, '$.title', {
      requiredType: 'plain_text',
      maxLength: 24,
      errors,
      warnings
    });
    if (payload.close !== undefined) {
      validateTextObject(payload.close, '$.close', {
        requiredType: 'plain_text',
        maxLength: 24,
        errors,
        warnings
      });
    }
    if (payload.submit !== undefined) {
      validateTextObject(payload.submit, '$.submit', {
        requiredType: 'plain_text',
        maxLength: 24,
        errors,
        warnings
      });
    }
  }

  const blocks = Array.isArray(payload.blocks) ? payload.blocks : null;
  const attachments = Array.isArray(payload.attachments) ? payload.attachments : null;

  if (!blocks && !attachments && typeof payload.text !== 'string') {
    errors.push({
      code: 'MISSING_BLOCKS',
      path: '$.blocks',
      message: 'Payload must contain a "blocks" array (or "attachments" / "text").'
    });
  } else if (payload.blocks !== undefined && !Array.isArray(payload.blocks)) {
    errors.push({
      code: 'INVALID_BLOCKS_ARRAY',
      path: '$.blocks',
      message: '"blocks" must be an array.'
    });
  }

  let totalBlocks = 0;

  if (blocks) {
    totalBlocks += blocks.length;
    const maxBlocks = surface === 'message' ? 50 : 100;
    if (blocks.length > maxBlocks) {
      errors.push({
        code: 'MAX_BLOCKS_EXCEEDED',
        path: '$.blocks',
        message: `Slack allows at most ${maxBlocks} blocks on a ${surface} (got ${blocks.length}).`
      });
    }
    blocks.forEach((block, idx) => {
      validateBlock(block, `$.blocks[${idx}]`, {
        surface,
        blockIds,
        actionIds,
        state,
        errors,
        warnings
      });
    });
  }

  if (
    surface === 'message' &&
    isTopLevelMrkdwnEnabled(payload) &&
    (!blocks || blocks.length === 0) &&
    typeof payload.text === 'string' &&
    payload.text.length > 0
  ) {
    lintMrkdwnText(payload.text, '$.text', warnings, {
      blockType: 'section',
      verbatim: !isTopLevelAutoLinkEnabled(payload),
      maxLintLength: 0,
      trackFormatting: true,
      state
    });
  }

  if (attachments) {
    const attachmentsVisible = surface === 'message';
    attachments.forEach((att, aIdx) => {
      if (!att || typeof att !== 'object') return;
      const mrkdwnIn = new Set(Array.isArray(att.mrkdwn_in) ? att.mrkdwn_in : []);
      if (attachmentsVisible) {
        if (typeof att.pretext === 'string' && att.pretext.length > 0) {
          if (mrkdwnIn.has('pretext')) {
            lintMrkdwnText(att.pretext, `$.attachments[${aIdx}].pretext`, warnings, {
              blockType: 'section',
              maxLintLength: 0,
              trackFormatting: true,
              state
            });
          } else if (att.pretext.trim().length > 0) {
            flushPendingHeading(state);
          }
        }
        if (typeof att.title === 'string' && att.title.trim().length > 0) {
          flushPendingHeading(state);
        }
        if (typeof att.text === 'string' && att.text.length > 0) {
          if (mrkdwnIn.has('text')) {
            lintMrkdwnText(att.text, `$.attachments[${aIdx}].text`, warnings, {
              blockType: 'section',
              maxLintLength: 0,
              trackFormatting: true,
              state
            });
          } else if (att.text.trim().length > 0) {
            flushPendingHeading(state);
          }
        }
        if (Array.isArray(att.fields)) {
          if (
            att.fields.some(
              (f) =>
                (typeof f?.title === 'string' && f.title.trim().length > 0) ||
                (typeof f?.value === 'string' && f.value.trim().length > 0)
            )
          ) {
            flushPendingHeading(state);
          }
          if (mrkdwnIn.has('fields')) {
            att.fields.forEach((f, fIdx) => {
              if (typeof f?.value === 'string' && f.value.length > 0) {
                lintMrkdwnText(f.value, `$.attachments[${aIdx}].fields[${fIdx}].value`, warnings, {
                  blockType: 'section_field',
                  maxLintLength: 0,
                  trackFormatting: true,
                  state
                });
              }
            });
          }
        }
      }
      if (Array.isArray(att.blocks)) {
        totalBlocks += att.blocks.length;
        att.blocks.forEach((block, bIdx) => {
          validateBlock(block, `$.attachments[${aIdx}].blocks[${bIdx}]`, {
            surface,
            blockIds,
            actionIds,
            state,
            trackFormatting: attachmentsVisible,
            errors,
            warnings
          });
        });
      }
      if (
        attachmentsVisible &&
        mrkdwnIn.has('footer') &&
        typeof att.footer === 'string' &&
        att.footer.length > 0
      ) {
        lintMrkdwnText(att.footer, `$.attachments[${aIdx}].footer`, warnings, {
          blockType: 'context',
          maxLintLength: 0,
          trackFormatting: true,
          state
        });
      }
    });
  }

  for (const entry of state.suspiciousEmphases.values()) {
    const sampleText = formatSampleList(entry.samples);
    const sampleSuffix = sampleText ? ` (${sampleText})` : '';
    warnings.push({
      code: 'SUSPICIOUS_ITALIC_EMPHASIS',
      path: entry.path,
      message: `Found italic text in heading or label position${sampleSuffix} inside ${entry.dialect}; verify you did not mean ${entry.dialect === 'mrkdwn' ? '*bold*' : 'bold'}.`,
      hint:
        entry.dialect === 'rich_text'
          ? 'Set style: { bold: true } instead of style: { italic: true } if bold was intended.'
          : 'In Slack mrkdwn, *text* is bold and _text_ is italic. If a Markdown converter turned *bold* into _italic_, pass **bold** into that converter or send validated Block Kit blocks directly.'
    });
  }

  if (
    state.formatting.bold === 0 &&
    state.nonContextItalicSpans.length >= 3 &&
    state.suspiciousItalicPaths.size === 0
  ) {
    const sampleText = formatSampleList(state.nonContextItalicSpans.map((s) => s.text));
    const sampleSuffix = sampleText ? ` (${sampleText})` : '';
    warnings.push({
      code: 'ITALICS_WITHOUT_BOLD',
      path: state.nonContextItalicSpans[0].path,
      message: `Payload renders ${state.formatting.italic} italic span(s)${sampleSuffix} and 0 bold spans; verify bold formatting was not accidentally converted to italics.`,
      hint: 'In "mrkdwn", use *bold* (not _italic_); in "markdown" blocks, use **bold** (not *italic*); in "rich_text", use style.bold.'
    });
  }

  if (
    surface === 'modal' &&
    state.hasInputBlock &&
    (!payload.submit || typeof payload.submit !== 'object' || Array.isArray(payload.submit))
  ) {
    errors.push({
      code: 'MODAL_MISSING_SUBMIT',
      path: '$.submit',
      message: 'Modals containing "input" blocks require a "submit" plain_text button.'
    });
  }

  if (state.markdownBlockCount > 1 && state.markdownTotalChars > 12000) {
    errors.push({
      code: 'TEXT_TOO_LONG',
      path: state.markdownOverflowPath || '$.blocks',
      message: `Total markdown block text exceeds 12,000 characters across the payload (got ${state.markdownTotalChars} across ${state.markdownBlockCount} blocks).`
    });
  }

  const isChatPostMessageEnvelope =
    surface === 'message' &&
    (payload.channel !== undefined ||
      payload.thread_ts !== undefined ||
      payload.username !== undefined ||
      payload.unfurl_links !== undefined);

  if (
    isChatPostMessageEnvelope &&
    blocks &&
    blocks.length > 0 &&
    (typeof payload.text !== 'string' || payload.text.trim() === '')
  ) {
    warnings.push({
      code: 'MISSING_FALLBACK_TEXT',
      path: '$.text',
      message: 'No top-level fallback "text" field provided for notifications and screen readers.',
      hint: 'Add a short top-level "text" summary alongside "blocks" when sending via chat.postMessage.'
    });
  }

  return {
    valid: errors.length === 0,
    surface,
    payload,
    counts: {
      blocks: totalBlocks,
      attachments: attachments ? attachments.length : 0,
      errors: errors.length,
      warnings: warnings.length
    },
    formatting: state.formatting,
    errors,
    warnings
  };
}
