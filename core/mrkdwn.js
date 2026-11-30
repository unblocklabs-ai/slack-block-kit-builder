/**
 * Slack mrkdwn parser and plain_text / markdown renderers.
 * Zero dependencies, HTML-escaped before formatting to prevent XSS.
 */

export const EMOJI_MAP = Object.freeze({
  white_check_mark: '✅',
  heavy_check_mark: '✔️',
  ballot_box_with_check: '☑️',
  x: '❌',
  warning: '⚠️',
  rotating_light: '🚨',
  no_entry: '⛔',
  no_entry_sign: '🚫',
  stop_sign: '🛑',
  red_circle: '🔴',
  large_orange_circle: '🟠',
  large_yellow_circle: '🟡',
  large_green_circle: '🟢',
  large_blue_circle: '🔵',
  large_purple_circle: '🟣',
  white_circle: '⚪',
  black_circle: '⚫',
  small_orange_diamond: '🔸',
  small_blue_diamond: '🔹',
  rocket: '🚀',
  tada: '🎉',
  sparkles: '✨',
  fire: '🔥',
  zap: '⚡',
  bulb: '💡',
  eyes: '👀',
  mag: '🔍',
  hourglass: '⌛',
  hourglass_flowing_sand: '⏳',
  stopwatch: '⏱️',
  clock1: '🕐',
  alarm_clock: '⏰',
  calendar: '📅',
  date: '📅',
  memo: '📝',
  pencil: '📝',
  pencil2: '✏️',
  clipboard: '📋',
  page_facing_up: '📄',
  bookmark_tabs: '📑',
  pushpin: '📌',
  paperclip: '📎',
  link: '🔗',
  lock: '🔒',
  unlock: '🔓',
  key: '🔑',
  shield: '🛡️',
  gear: '⚙️',
  wrench: '🔧',
  hammer_and_wrench: '🛠️',
  toolbox: '🧰',
  package: '📦',
  inbox_tray: '📥',
  outbox_tray: '📤',
  envelope: '✉️',
  email: '✉️',
  bell: '🔔',
  no_bell: '🔕',
  mega: '📣',
  loudspeaker: '📢',
  speech_balloon: '💬',
  thought_balloon: '💭',
  robot_face: '🤖',
  brain: '🧠',
  computer: '💻',
  desktop_computer: '🖥️',
  keyboard: '⌨️',
  globe_with_meridians: '🌐',
  cloud: '☁️',
  chart_with_upwards_trend: '📈',
  chart_with_downwards_trend: '📉',
  bar_chart: '📊',
  moneybag: '💰',
  dollar: '💵',
  credit_card: '💳',
  trophy: '🏆',
  medal: '🏅',
  star: '⭐',
  star2: '🌟',
  heart: '❤️',
  green_heart: '💚',
  blue_heart: '💙',
  purple_heart: '💜',
  thumbsup: '👍',
  '+1': '👍',
  thumbsdown: '👎',
  '-1': '👎',
  clap: '👏',
  raised_hands: '🙌',
  pray: '🙏',
  wave: '👋',
  ok_hand: '👌',
  point_right: '👉',
  point_left: '👈',
  point_up: '☝️',
  point_down: '👇',
  muscle: '💪',
  '100': '💯',
  smile: '😄',
  grinning: '😀',
  slightly_smiling_face: '🙂',
  thinking_face: '🤔',
  sweat_smile: '😅',
  joy: '😂',
  sunglasses: '😎',
  sob: '😭',
  scream: '😱',
  exploding_head: '🤯',
  saluting_face: '🫡',
  melting_face: '🫠',
  party_popper: '🎉',
  confetti_ball: '🎊',
  bug: '🐛',
  lady_beetle: '🐞',
  construction: '🚧',
  recycle: '♻️',
  arrows_counterclockwise: '🔄',
  repeat: '🔁',
  arrow_right: '➡️',
  arrow_left: '⬅️',
  arrow_up: '⬆️',
  arrow_down: '⬇️',
  arrow_upper_right: '↗️',
  arrow_lower_right: '↘️',
  information_source: 'ℹ️',
  question: '❓',
  exclamation: '❗',
  heavy_plus_sign: '➕',
  heavy_minus_sign: '➖',
  coffee: '☕',
  pizza: '🍕',
  ship: '🚢',
  checkered_flag: '🏁',
  triangular_flag_on_post: '🚩',
  books: '📚',
  file_folder: '📁',
  open_file_folder: '📂',
  wastebasket: '🗑️',
  label: '🏷️',
  ticket: '🎫',
  telephone_receiver: '📞',
  bust_in_silhouette: '👤',
  busts_in_silhouette: '👥',
  house: '🏠',
  office: '🏢',
  world_map: '🗺️',
  compass: '🧭',
  dart: '🎯',
  test_tube: '🧪',
  microscope: '🔬',
  telescope: '🔭',
  satellite: '📡',
  battery: '🔋',
  electric_plug: '🔌',
  floppy_disk: '💾',
  cd: '💿',
  mag_right: '🔎',
  stopwatch_icon: '⏱️'
});

const SAFE_URL_RE = /^(https?:|mailto:|tel:)/i;

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafeUrl(url) {
  return typeof url === 'string' && SAFE_URL_RE.test(url.trim());
}

export function replaceEmojiShortcodes(escapedText) {
  return escapedText.replace(/:([a-z0-9_+-]+):(?::skin-tone-[2-6]:)?/gi, (match, code) => {
    const emoji = EMOJI_MAP[code.toLowerCase()];
    if (emoji) {
      return `<span class="sk-emoji" title=":${escapeHtml(code)}:">${emoji}</span>`;
    }
    return `<span class="sk-emoji-code">${match}</span>`;
  });
}

export function renderPlainText(text, { emoji = true } = {}) {
  const escaped = escapeHtml(text ?? '');
  const withEmoji = emoji ? replaceEmojiShortcodes(escaped) : escaped;
  return withEmoji.replace(/\n/g, '<br>');
}

function unescapeEntitiesForUrl(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function formatSlackDateToken(timestampSec, fallback) {
  if (fallback) return escapeHtml(fallback);
  const ts = Number(timestampSec);
  if (!Number.isFinite(ts)) return escapeHtml(String(timestampSec));
  try {
    return escapeHtml(
      new Date(ts * 1000).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      })
    );
  } catch {
    return escapeHtml(String(timestampSec));
  }
}

function renderSlackAngleToken(rawInner) {
  const unescaped = unescapeEntitiesForUrl(rawInner);
  const pipeIdx = unescaped.indexOf('|');
  const target = pipeIdx >= 0 ? unescaped.slice(0, pipeIdx) : unescaped;
  const label = pipeIdx >= 0 ? unescaped.slice(pipeIdx + 1) : null;

  // Broadcast mentions: <!here>, <!channel>, <!everyone>
  if (target === '!here' || target === '!channel' || target === '!everyone') {
    const text = label ? label : `@${target.slice(1)}`;
    return `<span class="sk-mention sk-mention-broadcast">${escapeHtml(text)}</span>`;
  }

  // User group: <!subteam^S123|@eng>
  if (target.startsWith('!subteam^')) {
    const display = label || '@group';
    return `<span class="sk-mention">${escapeHtml(display)}</span>`;
  }

  // Date formatting: <!date^1392734382^{date_short_pretty}|fallback>
  if (target.startsWith('!date^')) {
    const parts = target.split('^');
    const ts = parts[1];
    const display = formatSlackDateToken(ts, label);
    return `<span class="sk-date" title="Slack timestamp: ${escapeHtml(ts || '')}">${display}</span>`;
  }

  // User mention: <@U12345> or <@U12345|rico>
  if (/^@[UW][A-Z0-9]+$/i.test(target)) {
    const display = label ? `@${label.replace(/^@/, '')}` : target;
    return `<span class="sk-mention">${escapeHtml(display)}</span>`;
  }

  // Channel mention: <#C12345|general> or <#C12345>
  if (/^#[CG][A-Z0-9]+$/i.test(target)) {
    const display = label ? `#${label.replace(/^#/, '')}` : target;
    return `<span class="sk-mention">${escapeHtml(display)}</span>`;
  }

  // URL / mailto / tel
  if (isSafeUrl(target)) {
    const display = label !== null && label !== ''
      ? replaceEmojiShortcodes(escapeHtml(label))
      : escapeHtml(target.replace(/^mailto:/i, ''));
    return `<a class="sk-link" href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer">${display}</a>`;
  }

  return `&lt;${rawInner}&gt;`;
}

function applyInlineFormatting(text, placeholders) {
  let out = text;

  // Replace Slack <...> tokens first and protect them as placeholders so underscores in URLs/labels aren't italicized.
  out = out.replace(/&lt;((?:(?!&lt;|&gt;).)+)&gt;/g, (full, inner) => {
    const rendered = renderSlackAngleToken(inner);
    if (rendered === full) return full;
    const idx = placeholders.push(rendered) - 1;
    return `\uE000TOKEN${idx}\uE001`;
  });

  // Auto-link bare http(s) URLs when verbatim is false
  out = out.replace(
    /(^|[\s(>])(https?:\/\/[^\s<>"'\uE000\uE001]+?)(?=[.,!?;:)\]]*(?:[\s<]|$))/g,
    (match, prefix, url) => {
      const cleanUrl = unescapeEntitiesForUrl(url);
      if (!isSafeUrl(cleanUrl)) return match;
      const html = `<a class="sk-link" href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanUrl)}</a>`;
      const idx = placeholders.push(html) - 1;
      return `${prefix}\uE000TOKEN${idx}\uE001`;
    }
  );

  // Slack bold: *text* (must NOT match **text**, mimicking Slack's real behavior!)
  out = out.replace(
    /(^|[\s([{"'—–-])\*(?!\*)([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)(?=$|[\s.,!?;:)\]}"'—–-])/g,
    '$1<strong>$2</strong>'
  );

  // Slack italic: _text_ (does NOT match snake_case_words or __double__)
  out = out.replace(
    /(^|[\s([{"'—–-])_(?!_)([^\s_](?:[^_\n]*?[^\s_])?)_(?!_)(?=$|[\s.,!?;:)\]}"'—–-])/g,
    '$1<em>$2</em>'
  );

  // Slack strikethrough: ~text~ (does NOT match ~~double~~)
  out = out.replace(
    /(^|[\s([{"'—–-])~(?!~)([^\s~](?:[^~\n]*?[^\s~])?)~(?!~)(?=$|[\s.,!?;:)\]}"'—–-])/g,
    '$1<del>$2</del>'
  );

  // Emoji shortcodes
  out = replaceEmojiShortcodes(out);

  return out;
}

/**
 * Render Slack mrkdwn to safe HTML.
 * @param {string} input
 * @param {{ verbatim?: boolean }} [options]
 */
export function renderMrkdwn(input, { verbatim = false } = {}) {
  if (input === null || input === undefined) return '';
  let text = escapeHtml(String(input).replace(/\r\n/g, '\n'));
  const placeholders = [];

  // 1. Extract triple-backtick code blocks first
  text = text.replace(/```(?:\n)?([\s\S]*?)```/g, (_, code) => {
    const cleaned = code.replace(/\n$/, '');
    const html = `<pre class="sk-pre"><code>${cleaned}</code></pre>`;
    const idx = placeholders.push(html) - 1;
    return `\uE000BLOCK${idx}\uE001`;
  });

  // 2. Extract inline backtick code spans
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const html = `<code class="sk-code">${code}</code>`;
    const idx = placeholders.push(html) - 1;
    return `\uE000INLINE${idx}\uE001`;
  });

  // 3. Process line-by-line for blockquotes (> and >>>)
  const lines = text.split('\n');
  const htmlParts = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // >>> quotes everything until the end
    if (line.startsWith('&gt;&gt;&gt;')) {
      const rest = [line.slice(12).replace(/^ /, ''), ...lines.slice(i + 1)];
      const formatted = rest
        .map((l) => formatLine(l, placeholders, verbatim))
        .join('<br>');
      htmlParts.push(`<blockquote class="sk-quote">${formatted}</blockquote>`);
      break;
    }

    // Single or multi-line > blockquote
    if (/^&gt;(?: |$)/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^&gt;(?: |$)/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^&gt; ?/, ''));
        i += 1;
      }
      const formatted = quoteLines
        .map((l) => formatLine(l, placeholders, verbatim))
        .join('<br>');
      htmlParts.push(`<blockquote class="sk-quote">${formatted}</blockquote>`);
      continue;
    }

    // Standalone block placeholder (code block)
    if (/^\uE000BLOCK\d+\uE001$/.test(line.trim())) {
      htmlParts.push(line.trim());
      i += 1;
      continue;
    }

    htmlParts.push(formatLine(line, placeholders, verbatim));
    i += 1;
  }

  // Join non-block lines with <br>, avoiding extra <br> around block elements
  let result = '';
  for (let idx = 0; idx < htmlParts.length; idx += 1) {
    const part = htmlParts[idx];
    const isBlock =
      part.startsWith('<blockquote') || /^\uE000BLOCK\d+\uE001$/.test(part);
    if (idx > 0) {
      const prev = htmlParts[idx - 1];
      const prevIsBlock =
        prev.startsWith('<blockquote') || /^\uE000BLOCK\d+\uE001$/.test(prev);
      if (!isBlock && !prevIsBlock) {
        result += '<br>';
      }
    }
    result += part;
  }

  // Restore placeholders (may be nested if a token sat inside a line)
  result = result.replace(/\uE000(?:BLOCK|INLINE|TOKEN)(\d+)\uE001/g, (_, idx) => {
    return placeholders[Number(idx)] ?? '';
  });

  return result;
}

function formatLine(line, placeholders, verbatim) {
  if (verbatim) {
    // Verbatim still formats *, _, ~, and emoji, but skips auto-linking & Slack link parsing
    let out = line;
    out = out.replace(
      /(^|[\s([{"'—–-])\*(?!\*)([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)(?=$|[\s.,!?;:)\]}"'—–-])/g,
      '$1<strong>$2</strong>'
    );
    out = out.replace(
      /(^|[\s([{"'—–-])_(?!_)([^\s_](?:[^_\n]*?[^\s_])?)_(?!_)(?=$|[\s.,!?;:)\]}"'—–-])/g,
      '$1<em>$2</em>'
    );
    out = out.replace(
      /(^|[\s([{"'—–-])~(?!~)([^\s~](?:[^~\n]*?[^\s~])?)~(?!~)(?=$|[\s.,!?;:)\]}"'—–-])/g,
      '$1<del>$2</del>'
    );
    return replaceEmojiShortcodes(out);
  }
  return applyInlineFormatting(line, placeholders);
}

/**
 * Lightweight renderer for Slack's native `{ type: "markdown", text }` block,
 * which accepts standard CommonMark-style headings, **bold**, [links](url), and lists.
 */
export function renderStandardMarkdown(input) {
  if (input === null || input === undefined) return '';
  let text = escapeHtml(String(input).replace(/\r\n/g, '\n'));
  const placeholders = [];

  text = text.replace(/```[a-z0-9_-]*\n?([\s\S]*?)```/gi, (_, code) => {
    const html = `<pre class="sk-pre"><code>${code.replace(/\n$/, '')}</code></pre>`;
    const idx = placeholders.push(html) - 1;
    return `\uE000MD${idx}\uE001`;
  });

  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const html = `<code class="sk-code">${code}</code>`;
    const idx = placeholders.push(html) - 1;
    return `\uE000MD${idx}\uE001`;
  });

  const formatMdInline = (s) => {
    let out = s;
    // [label](url)
    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, rawUrl) => {
      const url = unescapeEntitiesForUrl(rawUrl);
      if (!isSafeUrl(url)) return full;
      const html = `<a class="sk-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      const idx = placeholders.push(html) - 1;
      return `\uE000MD${idx}\uE001`;
    });
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    out = out.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s.,!?;:)]|$)/g, '$1<em>$2</em>');
    out = out.replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s.,!?;:)]|$)/g, '$1<em>$2</em>');
    return replaceEmojiShortcodes(out);
  };

  const lines = text.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (/^\uE000MD\d+\uE001$/.test(line.trim())) {
      blocks.push(line.trim());
      i += 1;
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      blocks.push(`<div class="sk-md-h sk-md-h${level}">${formatMdInline(heading[2])}</div>`);
      i += 1;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${formatMdInline(lines[i].replace(/^\s*[-*]\s+/, ''))}</li>`);
        i += 1;
      }
      blocks.push(`<ul class="sk-list">${items.join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${formatMdInline(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
        i += 1;
      }
      blocks.push(`<ol class="sk-list">${items.join('')}</ol>`);
      continue;
    }
    if (/^&gt;(?: |$)/.test(line)) {
      const q = [];
      while (i < lines.length && /^&gt;(?: |$)/.test(lines[i])) {
        q.push(formatMdInline(lines[i].replace(/^&gt; ?/, '')));
        i += 1;
      }
      blocks.push(`<blockquote class="sk-quote">${q.join('<br>')}</blockquote>`);
      continue;
    }
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    blocks.push(`<p class="sk-md-p">${formatMdInline(line)}</p>`);
    i += 1;
  }

  return blocks
    .join('')
    .replace(/\uE000MD(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? '');
}
