/**
 * Slack mrkdwn parser and plain_text / markdown renderers.
 * Zero dependencies, HTML-escaped before formatting to prevent XSS.
 */
import { HTML5_NAMED_ENTITIES } from './html-entities.js';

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

function safeToString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
  if (typeof val === 'boolean') return String(val);
  return '';
}

export function escapeHtml(str) {
  return safeToString(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafeUrl(url) {
  return typeof url === 'string' && SAFE_URL_RE.test(url);
}

const MAILTO_LOCAL_RE =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const MAILTO_DOMAIN_LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function isValidEmailAddr(addr) {
  const at = addr.indexOf('@');
  if (at <= 0 || at >= addr.length - 1 || addr.indexOf('@', at + 1) !== -1) {
    return false;
  }
  const local = addr.slice(0, at);
  const domain = addr.slice(at + 1);
  if (local.length > 64 || !MAILTO_LOCAL_RE.test(local)) return false;
  if (domain.length > 253) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  if (/^\d+$/.test(labels[labels.length - 1])) return false;
  return labels.every((label) => MAILTO_DOMAIN_LABEL_RE.test(label));
}

function isValidMailtoAddressList(raw, { decode = true } = {}) {
  if (!raw) return false;
  const parts = raw.split(',');
  if (parts.length === 0) return false;
  for (let i = 0; i < parts.length; i += 1) {
    let addr = parts[i];
    if (decode) {
      try {
        addr = decodeURIComponent(addr);
      } catch {
        return false;
      }
    }
    if (!isValidEmailAddr(addr)) return false;
  }
  return true;
}

export function isValidHttpUrl(str, { maxLength = 3000 } = {}) {
  if (
    typeof str !== 'string' ||
    str.length === 0 ||
    str.length > maxLength ||
    /[\u0000-\u001f\u007f\s]/.test(str) ||
    !/^https?:\/\/[^/\\]/i.test(str)
  ) {
    return false;
  }
  try {
    const u = new URL(str);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.length > 0;
  } catch {
    return false;
  }
}

export function isValidActionUrl(str, { maxLength = 3000 } = {}) {
  if (
    typeof str !== 'string' ||
    str.length === 0 ||
    str.length > maxLength ||
    /[\u0000-\u001f\u007f\s]/.test(str)
  ) {
    return false;
  }
  try {
    const u = new URL(str);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return /^https?:\/\/[^/\\]/i.test(str) && u.hostname.length > 0;
    }
    if (u.protocol === 'mailto:') {
      if (
        str.slice(7).startsWith('//') ||
        u.hostname !== '' ||
        str.includes('#') ||
        /%(?![0-9A-Fa-f]{2})/.test(str)
      ) {
        return false;
      }
      if (u.pathname.length > 0 && !isValidMailtoAddressList(u.pathname, { decode: true })) {
        return false;
      }
      let toCount = 0;
      const qIdx = str.indexOf('?');
      if (qIdx !== -1) {
        const rawQuery = str.slice(qIdx + 1);
        if (rawQuery.length === 0) return false;
        const pairs = rawQuery.split('&');
        for (let i = 0; i < pairs.length; i += 1) {
          const pair = pairs[i];
          const eq = pair.indexOf('=');
          if (eq <= 0) return false;
          const rawKey = pair.slice(0, eq);
          const rawVal = pair.slice(eq + 1);
          let key;
          try {
            key = decodeURIComponent(rawKey);
          } catch {
            return false;
          }
          if (key.toLowerCase() === 'to') {
            toCount += 1;
            if (!isValidMailtoAddressList(rawVal, { decode: true })) return false;
          }
        }
      }
      return u.pathname.length > 0 || toCount > 0;
    }
    if (u.protocol === 'tel:') {
      if (
        str.slice(4).startsWith('//') ||
        u.hostname !== '' ||
        str.includes('?') ||
        str.includes('#')
      ) {
        return false;
      }
      const segments = u.pathname.split(';');
      const dial = segments[0];
      if (!/^\+?[0-9().-]+$/.test(dial) || !/[0-9]/.test(dial)) return false;
      for (let k = 1; k < segments.length; k += 1) {
        if (!/^[a-z0-9-]+=[a-z0-9.+_-]+$/i.test(segments[k])) return false;
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function replaceEmojiShortcodes(escapedText) {
  return escapedText.replace(/:([a-z0-9_+-]+):(?::skin-tone-[2-6]:)?/gi, (match, code) => {
    const key = code.toLowerCase();
    const emoji = Object.hasOwn(EMOJI_MAP, key) ? EMOJI_MAP[key] : null;
    if (emoji) {
      return `<span class="sk-emoji" title=":${escapeHtml(code)}:">${emoji}</span>`;
    }
    return `<span class="sk-emoji-code">${match}</span>`;
  });
}

export function renderPlainText(text, { emoji = true, autoLink = false } = {}) {
  const normalized = safeToString(text).replace(/\r\n?/g, '\n');
  if (!autoLink) {
    const escaped = escapeHtml(normalized);
    const withEmoji = emoji ? replaceEmojiShortcodes(escaped) : escaped;
    return withEmoji.replace(/\n/g, '<br>');
  }
  const urlMeta = new Map();
  let nextIdx = 0;
  const escaped = escapeSentinels(escapeHtml(normalized));
  const lines = escaped.split('\n').map((line) => {
    const withUrls = extractBareUrls(line, {
      makeToken: (baseUrl, candDelim, innerPunct = '') => {
        const idx = nextIdx;
        nextIdx += 1;
        urlMeta.set(idx, { baseUrl, candDelim, innerPunct });
        return `\uE000URL${idx}\uE001`;
      }
    });
    return emoji ? replaceEmojiShortcodes(withUrls) : withUrls;
  });
  let html = lines.join('<br>');
  html = reconcileBareUrlTails(html, urlMeta, '\uE000URL', (rawUrl) => {
    const cleanUrl = unescapeEntitiesForUrl(rawUrl);
    return `<a class="sk-link" href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanUrl)}</a>`;
  });
  return unescapeSentinels(html);
}

const URL_ENTITY_MAP = Object.freeze({
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': "'"
});

function unescapeEntitiesForUrl(str) {
  return String(str ?? '').replace(/&(?:amp|quot|#39);/g, (m) => URL_ENTITY_MAP[m]);
}

const MAX_DATE_CACHE_ENTRIES = 512;
const SLACK_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC'
});
const SLACK_DATE_CACHE = new Map();
const RICH_TEXT_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC'
});
const RICH_TEXT_DATE_CACHE = new Map();

export function formatRichTextDate(timestampSec) {
  const cached = RICH_TEXT_DATE_CACHE.get(timestampSec);
  if (cached !== undefined) return cached;
  let formatted;
  try {
    const d = new Date(timestampSec * 1000);
    formatted = Number.isNaN(d.getTime()) ? 'Invalid Date' : RICH_TEXT_DATE_FORMATTER.format(d);
  } catch {
    formatted = 'Invalid Date';
  }
  if (RICH_TEXT_DATE_CACHE.size >= MAX_DATE_CACHE_ENTRIES) {
    RICH_TEXT_DATE_CACHE.clear();
  }
  RICH_TEXT_DATE_CACHE.set(timestampSec, formatted);
  return formatted;
}

function formatSlackDateToken(timestampSec, fallback) {
  if (fallback) return escapeHtml(fallback);
  if (
    typeof timestampSec !== 'number' &&
    !(typeof timestampSec === 'string' && timestampSec.trim() !== '')
  ) {
    return '';
  }
  const ts = Number(timestampSec);
  if (!Number.isFinite(ts)) return escapeHtml(String(timestampSec));
  const cached = SLACK_DATE_CACHE.get(ts);
  if (cached !== undefined) return cached;
  let result;
  try {
    const d = new Date(ts * 1000);
    if (Number.isNaN(d.getTime())) {
      return escapeHtml(String(timestampSec));
    }
    result = escapeHtml(SLACK_DATE_FORMATTER.format(d));
  } catch {
    return escapeHtml(String(timestampSec));
  }
  if (SLACK_DATE_CACHE.size >= MAX_DATE_CACHE_ENTRIES) {
    SLACK_DATE_CACHE.clear();
  }
  SLACK_DATE_CACHE.set(ts, result);
  return result;
}

const MRKDWN_BOLD_ITALIC_STAR_RE =
  /(^|&quot;|&#39;|[\s([{"'“‘—–-])\*_(?!_)([^\s*_](?:[^*_\n]|(?<!&quot;|&#39;)(?<=[^\s([{"'“‘—–-])_(?![\s.,!?;:…)\]}"'”’—–*-]|$|&quot;|&#39;|\uE000EMOJI))*?(?<=[^\s*_]))_\*(?=$|&quot;|&#39;|\uE000EMOJI|[\s.,!?;:…)\]}"'”’—–-])/g;
const MRKDWN_BOLD_ITALIC_UNDER_RE =
  /(^|&quot;|&#39;|[\s([{"'“‘—–-])_\*(?!\*)([^\s*_](?:[^*_\n]|(?<!&quot;|&#39;)(?<=[^\s([{"'“‘—–-])_(?![\s.,!?;:…)\]}"'”’—–*-]|$|&quot;|&#39;|\uE000EMOJI))*?(?<=[^\s*_]))\*_(?=$|&quot;|&#39;|\uE000EMOJI|[\s.,!?;:…)\]}"'”’—–-])/g;
const MRKDWN_BOLD_RE =
  /(^|&quot;|&#39;|[\s([{"'“‘—–-])\*(?!\*)([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)(?=$|&quot;|&#39;|\uE000EMOJI|[\s.,!?;:…)\]}"'”’—–-])/g;
const MRKDWN_ITALIC_RE =
  /(^|&quot;|&#39;|[\s([{"'“‘—–-])_(?!_)([^\s_](?:[^_\n]|(?<!&quot;|&#39;)(?<=[^\s([{"'“‘—–-])_(?![\s.,!?;:…)\]}"'”’—–-]|$|&quot;|&#39;|\uE000EMOJI))*?(?<=[^\s_]))_(?!_)(?=$|&quot;|&#39;|\uE000EMOJI|[\s.,!?;:…)\]}"'”’—–-])/g;
const MRKDWN_STRIKE_RE =
  /(^|&quot;|&#39;|[\s([{"'“‘—–-])~(?!~)([^\s~](?:[^~\n]*?[^\s~])?)~(?!~)(?=$|&quot;|&#39;|\uE000EMOJI|[\s.,!?;:…)\]}"'”’—–-])/g;

const TRAILING_PUNCT_CHARS = new Set([
  '.', ',', '!', '?', ';', ':', '…', ')', ']', '}', '"', "'", '”', '’'
]);
const INLINE_EMOJI_SPAN_RE = /<span class="sk-emoji(?:-code)?">[\s\S]*?<\/span>|<span class="sk-emoji"[^>]*>[\s\S]*?<\/span>/g;
const EMOJI_SEQ_SRC =
  '(?:[#*0-9]\\uFE0F?\\u20E3|\\p{Regional_Indicator}{2}|\\u{1F3F4}[\\u{E0020}-\\u{E007E}]+\\u{E007F}|\\p{Extended_Pictographic}\\uFE0F?\\p{Emoji_Modifier}?\\uFE0F?(?:\\u200D(?:\\p{Extended_Pictographic}\\uFE0F?\\p{Emoji_Modifier}?\\uFE0F?|[#*0-9]\\uFE0F?\\u20E3))*|\\p{Emoji_Modifier}|[\\uFE0F\\u200D])';
const UNICODE_EMOJI_RE = new RegExp(EMOJI_SEQ_SRC, 'gu');
const STICKY_DECORATIVE_RE = new RegExp(`(?:\\s|${EMOJI_SEQ_SRC})+`, 'uy');
const EDGE_SINGLE_EMOJI_CP_RE = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]$/u;
const REGIONAL_INDICATOR_RE = /^\p{Regional_Indicator}$/u;
const MRKDWN_LIST_PREFIX_RE = /^(?:[-*•◦▪▫]|\d{1,3}[.)])\s+/;
const HTML_ENTITY_MAP = Object.freeze({
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'"
});
const UNICODE_PUNCT_RE = /[\p{P}\p{S}]/u;

function lastCodePoint(str, endIdx = str.length) {
  if (endIdx <= 0) return '';
  const lo = str.charCodeAt(endIdx - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && endIdx >= 2) {
    const hi = str.charCodeAt(endIdx - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) {
      return str.slice(endIdx - 2, endIdx);
    }
  }
  return str[endIdx - 1];
}

function firstCodePoint(str, startIdx = 0) {
  if (startIdx >= str.length) return '';
  const hi = str.charCodeAt(startIdx);
  if (hi >= 0xd800 && hi <= 0xdbff && startIdx + 1 < str.length) {
    const lo = str.charCodeAt(startIdx + 1);
    if (lo >= 0xdc00 && lo <= 0xdfff) {
      return str.slice(startIdx, startIdx + 2);
    }
  }
  return str[startIdx];
}

function charBefore(str, idx, rawPlaceholders = null) {
  if (idx <= 0) return '';
  if (str[idx - 1] === ';') {
    for (const [ent, ch] of Object.entries(HTML_ENTITY_MAP)) {
      if (idx >= ent.length && str.slice(idx - ent.length, idx) === ent) return ch;
    }
  }
  if (str[idx - 1] === '\uE001') {
    if (rawPlaceholders) {
      const start = str.lastIndexOf('\uE000', idx - 1);
      if (
        start !== -1 &&
        str.startsWith('\uE000MD', start) &&
        !str.startsWith('\uE000MDBLOCK', start)
      ) {
        const pIdx = Number(str.slice(start + 3, idx - 1));
        const raw = rawPlaceholders[pIdx];
        if (typeof raw === 'string' && raw.length > 0) return lastCodePoint(raw);
      }
    }
    return 'X';
  }
  return lastCodePoint(str, idx);
}

function charAfter(str, idx, rawPlaceholders = null) {
  if (idx >= str.length) return '';
  if (str[idx] === '&') {
    for (const [ent, ch] of Object.entries(HTML_ENTITY_MAP)) {
      if (str.startsWith(ent, idx)) return ch;
    }
  }
  if (str[idx] === '\uE000') {
    if (
      rawPlaceholders &&
      str.startsWith('\uE000MD', idx) &&
      !str.startsWith('\uE000MDBLOCK', idx)
    ) {
      const end = str.indexOf('\uE001', idx + 3);
      if (end !== -1) {
        const pIdx = Number(str.slice(idx + 3, end));
        const raw = rawPlaceholders[pIdx];
        if (typeof raw === 'string' && raw.length > 0) return firstCodePoint(raw);
      }
    }
    return 'X';
  }
  return firstCodePoint(str, idx);
}

function getDelimiterFlanking(
  str,
  start,
  end,
  rawPlaceholders = null,
  outerPrev = '',
  outerNext = ''
) {
  const prev = start === 0 ? outerPrev : charBefore(str, start, rawPlaceholders);
  const next = end === str.length ? outerNext : charAfter(str, end, rawPlaceholders);
  const prevIsSpace = prev === '' || /\s/u.test(prev);
  const nextIsSpace = next === '' || /\s/u.test(next);
  const prevIsPunct = prev !== '' && UNICODE_PUNCT_RE.test(prev);
  const nextIsPunct = next !== '' && UNICODE_PUNCT_RE.test(next);
  const leftFlanking = !nextIsSpace && (!nextIsPunct || prevIsSpace || prevIsPunct);
  const rightFlanking = !prevIsSpace && (!prevIsPunct || nextIsSpace || nextIsPunct);
  return { prev, next, prevIsPunct, nextIsPunct, leftFlanking, rightFlanking };
}

function replaceEmojiShortcodesOutsideTags(html, mdEscapeChars = null) {
  if (!html.includes(':')) return html;
  let matchedBrackets = null;
  const getMatchedBrackets = () =>
    (matchedBrackets ??= buildMatchedBracketIndices(html, { mdEscapeChars }));
  let out = '';
  let i = 0;
  while (i < html.length) {
    const ch = html[i];
    if (ch === '<') {
      const gt = html.indexOf('>', i + 1);
      if (gt !== -1) {
        out += html.slice(i, gt + 1);
        i = gt + 1;
        continue;
      }
    } else if ((ch === 'h' || ch === 'H') && startsWithHttpScheme(html, i)) {
      let prev = charBefore(html, i);
      if (mdEscapeChars && i > 0 && html[i - 1] === '\uE001') {
        const start = html.lastIndexOf('\uE000', i - 1);
        if (start !== -1 && html.startsWith('\uE000MD', start)) {
          const escChar = mdEscapeChars.get(Number(html.slice(start + 3, i - 1)));
          if (escChar !== undefined) prev = escChar;
        }
      }
      if (i === 0 || BARE_URL_BOUNDARY_RE.test(prev)) {
        const end = scanBareUrlEnd(html, i, prev, { getMatchedBrackets, mdEscapeChars });
        if (end > i) {
          out += html.slice(i, end);
          i = end;
          continue;
        }
      }
    } else if (ch === ':') {
      EMOJI_SHORTCODE_PREFIX_RE.lastIndex = i;
      const m = EMOJI_SHORTCODE_PREFIX_RE.exec(html);
      if (m) {
        out += replaceEmojiShortcodes(m[0]);
        i += m[0].length;
        continue;
      }
    }
    let next = i + 1;
    while (next < html.length) {
      const nc = html[next];
      if (nc === '<' || nc === ':' || nc === 'h' || nc === 'H') break;
      next += 1;
    }
    out += html.slice(i, next);
    i = next;
  }
  return out;
}

function trimTrailingUrlPunct(
  url,
  mdEscapeChars = null,
  { respectMarkdownEscapes = false, keepBalancedRawBrackets = false } = {}
) {
  let openParens = 0;
  let closeParens = 0;
  let openBrackets = 0;
  let closeBrackets = 0;
  let openRawBrackets = 0;
  let closeRawBrackets = 0;
  let openBraces = 0;
  let closeBraces = 0;
  for (let k = 0; k < url.length; k += 1) {
    let ch = url[k];
    let isDecoded = false;
    if (ch === '\uE000' && mdEscapeChars && url.startsWith('\uE000MD', k)) {
      const close = url.indexOf('\uE001', k + 3);
      if (close > k + 3) {
        const esc = mdEscapeChars.get(Number(url.slice(k + 3, close)));
        if (esc !== undefined) {
          ch = esc;
          isDecoded = true;
        }
        k = close;
      }
    } else if (respectMarkdownEscapes && ch === '\\') {
      const escMatch = url.slice(k, k + 7).match(MD_ESCAPE_ENTITY_RE);
      if (escMatch) {
        ch = HTML_ENTITY_MAP[escMatch[1]] ?? escMatch[1];
        isDecoded = true;
        k += escMatch[0].length - 1;
      }
    } else if (respectMarkdownEscapes && ch === '&' && url.startsWith('&amp;', k)) {
      const entMatch = url.slice(k + 5, k + 40).match(MD_INLINE_ENTITY_RE);
      if (entMatch) {
        const decoded = decodeMdEntityParts(entMatch[1], entMatch[2], entMatch[3]);
        if (decoded !== null) {
          ch = decoded;
          isDecoded = true;
          k += 5 + entMatch[0].length - 1;
        }
      }
    }
    if (ch === '(') openParens += 1;
    else if (ch === ')') closeParens += 1;
    else if (ch === '[') {
      openBrackets += 1;
      if (!isDecoded) openRawBrackets += 1;
    } else if (ch === ']') {
      closeBrackets += 1;
      if (!isDecoded) closeRawBrackets += 1;
    } else if (ch === '{') openBraces += 1;
    else if (ch === '}') closeBraces += 1;
  }
  let end = url.length;
  while (end > 0) {
    if (end >= 6 && url.slice(end - 6, end) === '&quot;') {
      end -= 6;
    } else if (end >= 5 && url.slice(end - 5, end) === '&#39;') {
      end -= 5;
    } else if (end >= 5 && url.slice(end - 5, end) === '&amp;') {
      break;
    } else if (
      end >= 4 &&
      (url.slice(end - 4, end) === '&lt;' || url.slice(end - 4, end) === '&gt;')
    ) {
      end -= 4;
    } else if (url[end - 1] === ')') {
      if (closeParens > openParens) {
        closeParens -= 1;
        end -= 1;
      } else {
        break;
      }
    } else if (url[end - 1] === ']') {
      if (closeBrackets > openBrackets && (!keepBalancedRawBrackets || closeRawBrackets > openRawBrackets)) {
        closeBrackets -= 1;
        closeRawBrackets -= 1;
        end -= 1;
      } else {
        break;
      }
    } else if (url[end - 1] === '}') {
      if (closeBraces > openBraces) {
        closeBraces -= 1;
        end -= 1;
      } else {
        break;
      }
    } else if (TRAILING_PUNCT_CHARS.has(url[end - 1])) {
      end -= 1;
    } else {
      break;
    }
  }
  return { url: url.slice(0, end), trailing: url.slice(end) };
}

/**
 * Single-pass linear scanner that extracts bare http(s) URLs into placeholders
 * while leaving any trailing [*_~] run outside the placeholder as a candidate
 * closing emphasis suffix; `reconcileBareUrlTails` later absorbs back every
 * suffix character that was not consumed by actual emphasis parsing.
 */
function escapeSentinels(str) {
  if (!/[\uE000-\uE002]/.test(str)) return str;
  return str
    .replace(/\uE002/g, '\uE0022')
    .replace(/\uE000/g, '\uE0020')
    .replace(/\uE001/g, '\uE0021');
}

function unescapeSentinels(str) {
  if (!str.includes('\uE002')) return str;
  return str.replace(/\uE002([012])/g, (_, d) =>
    d === '0' ? '\uE000' : d === '1' ? '\uE001' : '\uE002'
  );
}

function stripTrailingColons(str) {
  const s = String(str ?? '');
  let end = s.length;
  while (end > 0 && /\s/.test(s[end - 1])) end -= 1;
  while (end > 0 && s[end - 1] === ':') end -= 1;
  return s.slice(0, end).trim();
}

function startsWithHttpScheme(str, pos) {
  const ch = str[pos];
  if (ch !== 'h' && ch !== 'H') return false;
  const slice = str.slice(pos, pos + 8).toLowerCase();
  return slice.startsWith('http://') || slice.startsWith('https://');
}

const URL_WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const BARE_URL_BOUNDARY_RE = /[\s(<>\[{"'“‘—–\-*_~|/]/;

function scanBareUrlEnd(
  str,
  pos,
  prev,
  {
    stopAtUnmatchedBracket = false,
    respectMarkdownEscapes = false,
    findCodeSpanEnd = null,
    getMatchedBrackets = null,
    mdEscapeChars = null
  } = {}
) {
  let end = pos;
  let openParens = 0;
  let openBrackets = 0;
  let openRawBrackets = 0;
  let openBraces = 0;
  const authorityStart = pos + (str[pos + 4] === ':' ? 7 : 8);
  let inAuthority = true;
  const quoteToken = prev === "'" ? '&#39;' : prev === '‘' ? '’' : '';
  const closingQuoteChar = prev === "'" ? "'" : prev === '‘' ? '’' : '';
  const quoteLen = quoteToken.length;
  let lastClosingQuote = -1;
  let prevLogicalChar = '';

  const peekLogicalChar = (idx) => {
    if (idx >= str.length) return { ch: '', nextIdx: idx, isPlaceholderBoundary: false };
    const c = str[idx];
    if (c === '\uE000') {
      if (mdEscapeChars && str.startsWith('\uE000MD', idx)) {
        const close = str.indexOf('\uE001', idx + 3);
        if (close > idx + 3) {
          const esc = mdEscapeChars.get(Number(str.slice(idx + 3, close)));
          if (esc !== undefined) {
            return {
              ch: firstCodePoint(esc, 0),
              nextIdx: close + 1,
              isPlaceholderBoundary: false
            };
          }
        }
      }
      return { ch: '\uE000', nextIdx: idx + 1, isPlaceholderBoundary: true };
    }
    if (respectMarkdownEscapes && c === '\\') {
      const escMatch = str.slice(idx, idx + 7).match(MD_ESCAPE_ENTITY_RE);
      if (escMatch) {
        const lit = HTML_ENTITY_MAP[escMatch[1]] ?? escMatch[1];
        return { ch: lit, nextIdx: idx + escMatch[0].length, isPlaceholderBoundary: false };
      }
    }
    if (respectMarkdownEscapes && c === '&' && str.startsWith('&amp;', idx)) {
      const entMatch = str.slice(idx + 5, idx + 40).match(MD_INLINE_ENTITY_RE);
      if (entMatch) {
        const decoded = decodeMdEntityParts(entMatch[1], entMatch[2], entMatch[3]);
        if (decoded !== null) {
          return {
            ch: firstCodePoint(decoded, 0),
            nextIdx: idx + 5 + entMatch[0].length,
            isPlaceholderBoundary: false
          };
        }
      }
    }
    if (c === '&') {
      if (str.startsWith('&lt;', idx)) return { ch: '<', nextIdx: idx + 4, isPlaceholderBoundary: false };
      if (str.startsWith('&gt;', idx)) return { ch: '>', nextIdx: idx + 4, isPlaceholderBoundary: false };
      if (str.startsWith('&quot;', idx)) return { ch: '"', nextIdx: idx + 6, isPlaceholderBoundary: false };
      if (str.startsWith('&#39;', idx)) return { ch: "'", nextIdx: idx + 5, isPlaceholderBoundary: false };
    }
    const cp = firstCodePoint(str, idx);
    return { ch: cp, nextIdx: idx + cp.length, isPlaceholderBoundary: false };
  };

  const handleClosingQuote = (nextIdx) => {
    const isTopLevel = openParens === 0 && openBrackets === 0 && openBraces === 0;
    const nextPeek = peekLogicalChar(nextIdx);
    const nextCh = nextPeek.ch;
    const prevCh = prevTokForQuote || (end > pos ? lastCodePoint(str, end) : '');
    if (
      isTopLevel &&
      lastClosingQuote !== -1 &&
      prevCh &&
      !URL_WORD_CHAR_RE.test(prevCh) &&
      nextCh &&
      URL_WORD_CHAR_RE.test(nextCh)
    ) {
      return lastClosingQuote;
    }
    if (!nextCh || !URL_WORD_CHAR_RE.test(nextCh)) {
      const isEndOfToken =
        !nextCh ||
        nextPeek.isPlaceholderBoundary ||
        /[\s<>"\uE000\uE001]/.test(nextCh);
      const isDefiniteClose =
        isEndOfToken ||
        (isTopLevel &&
          (nextCh === ',' ||
            nextCh === ';' ||
            nextCh === '}' ||
            nextCh === '|' ||
            nextCh === '—' ||
            nextCh === '–' ||
            nextCh === '!' ||
            nextCh === '‘' ||
            nextCh === '“' ||
            nextCh === ')' ||
            nextCh === ']' ||
            (nextCh === ':' &&
              (() => {
                const afterColon = peekLogicalChar(nextPeek.nextIdx).ch;
                return (
                  afterColon === closingQuoteChar ||
                  afterColon === '‘' ||
                  afterColon === '“' ||
                  afterColon === '"'
                );
              })())));
      if (isDefiniteClose) {
        return end;
      }
      if (isTopLevel) {
        lastClosingQuote = end;
      }
    }
    return -1;
  };
  let prevTokForQuote = '';

  while (end < str.length && !/[\s<>"\uE001]/.test(str[end])) {
    const prevTok = prevLogicalChar;
    prevTokForQuote = prevTok;
    prevLogicalChar = '';
    const handleDecodedChar = (tokChar, nextEnd) => {
      if (
        /\s/.test(tokChar) ||
        tokChar === '<' ||
        tokChar === '>' ||
        tokChar === '"' ||
        (tokChar === '”' && prev === '“') ||
        (tokChar === '[' && inAuthority && end > authorityStart && prevTok !== '@')
      ) {
        return 'break';
      }
      if (tokChar === '(') {
        openParens += 1;
      } else if (tokChar === ')') {
        if (openParens > 0) {
          openParens -= 1;
        } else if (prev === '(') {
          return 'break';
        } else if (getMatchedBrackets) {
          const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
          if (openIdx !== undefined && openIdx < pos) {
            return 'break';
          }
        }
      } else if (tokChar === '[') {
        openBrackets += 1;
      } else if (tokChar === ']') {
        if (openBrackets > 0) {
          openBrackets -= 1;
        } else if (!stopAtUnmatchedBracket) {
          if (prev === '[') {
            return 'break';
          }
          if (getMatchedBrackets) {
            const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
            if (openIdx !== undefined && openIdx < pos) {
              return 'break';
            }
          }
        }
      } else if (tokChar === '{') {
        openBraces += 1;
      } else if (tokChar === '}') {
        if (openBraces > 0) {
          openBraces -= 1;
        } else if (prev === '{') {
          return 'break';
        } else if (getMatchedBrackets) {
          const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
          if (openIdx !== undefined && openIdx < pos) {
            return 'break';
          }
        }
      }
      if (quoteLen > 0) {
        if (
          openParens === 0 &&
          openBrackets === 0 &&
          openBraces === 0 &&
          lastClosingQuote !== -1 &&
          (tokChar === '‘' || tokChar === '“')
        ) {
          return { returnAt: lastClosingQuote };
        }
        if (tokChar === closingQuoteChar) {
          const closedAt = handleClosingQuote(nextEnd);
          if (closedAt !== -1) return { returnAt: closedAt };
        }
      }
      if (
        inAuthority &&
        end >= authorityStart &&
        (tokChar === '/' || tokChar === '?' || tokChar === '#')
      ) {
        inAuthority = false;
      }
      prevLogicalChar = lastCodePoint(tokChar);
      return 'continue';
    };
    const ch = str[end];
    if (ch === '\uE000') {
      if (mdEscapeChars && str.startsWith('\uE000MD', end)) {
        const close = str.indexOf('\uE001', end + 3);
        if (close > end + 3) {
          const escChar = mdEscapeChars.get(Number(str.slice(end + 3, close)));
          if (escChar !== undefined) {
            const action = handleDecodedChar(escChar, close + 1);
            if (action === 'break') break;
            if (action !== 'continue') return action.returnAt;
            end = close + 1;
            continue;
          }
        }
      }
      break;
    }
    if (inAuthority && end >= authorityStart && (ch === '/' || ch === '?' || ch === '#')) {
      inAuthority = false;
    }
    if (respectMarkdownEscapes && ch === '\\') {
      const escMatch = str.slice(end, end + 7).match(MD_ESCAPE_ENTITY_RE);
      if (escMatch) {
        const escLit = HTML_ENTITY_MAP[escMatch[1]] ?? escMatch[1];
        const nextEnd = end + escMatch[0].length;
        const action = handleDecodedChar(escLit, nextEnd);
        if (action === 'break') break;
        if (action !== 'continue') return action.returnAt;
        end = nextEnd;
        continue;
      }
    }
    if (respectMarkdownEscapes && ch === '&' && str.startsWith('&amp;', end)) {
      const entMatch = str.slice(end + 5, end + 40).match(MD_INLINE_ENTITY_RE);
      if (entMatch) {
        const decoded = decodeMdEntityParts(entMatch[1], entMatch[2], entMatch[3]);
        if (decoded !== null) {
          const nextEnd = end + 5 + entMatch[0].length;
          const action = handleDecodedChar(decoded, nextEnd);
          if (action === 'break') break;
          if (action !== 'continue') return action.returnAt;
          end = nextEnd;
          continue;
        }
      }
    }
    if (findCodeSpanEnd && ch === '`') {
      const csEnd = findCodeSpanEnd(end);
      if (csEnd !== -1) break;
      while (end < str.length && str[end] === '`') end += 1;
      prevLogicalChar = '`';
      continue;
    }
    if (
      ch === '&' &&
      (str.startsWith('&lt;', end) ||
        str.startsWith('&gt;', end) ||
        str.startsWith('&quot;', end))
    ) {
      break;
    }
    if (ch === '”') {
      if (prev === '“') break;
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (ch === '(') {
      openParens += 1;
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (ch === ')') {
      if (openParens > 0) {
        openParens -= 1;
        prevLogicalChar = ch;
        end += 1;
        continue;
      }
      if (prev === '(') {
        break;
      }
      if (getMatchedBrackets) {
        const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
        if (openIdx !== undefined && openIdx < pos) {
          break;
        }
      }
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (ch === '[') {
      if (inAuthority && end > authorityStart && prevTok !== '@') {
        break;
      }
      openBrackets += 1;
      openRawBrackets += 1;
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (ch === ']') {
      if (stopAtUnmatchedBracket) {
        if (openRawBrackets === 0) {
          break;
        }
        openRawBrackets -= 1;
        if (openBrackets > 0) openBrackets -= 1;
        prevLogicalChar = ch;
        end += 1;
        continue;
      }
      if (openBrackets > 0) {
        openBrackets -= 1;
        if (openRawBrackets > 0) openRawBrackets -= 1;
        prevLogicalChar = ch;
        end += 1;
        continue;
      }
      if (prev === '[') {
        break;
      }
      if (getMatchedBrackets) {
        const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
        if (openIdx !== undefined && openIdx < pos) {
          break;
        }
      }
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (ch === '{') {
      openBraces += 1;
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (ch === '}') {
      if (openBraces > 0) {
        openBraces -= 1;
        prevLogicalChar = ch;
        end += 1;
        continue;
      }
      if (prev === '{') {
        break;
      }
      if (getMatchedBrackets) {
        const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
        if (openIdx !== undefined && openIdx < pos) {
          break;
        }
      }
      prevLogicalChar = ch;
      end += 1;
      continue;
    }
    if (quoteLen > 0) {
      const isTopLevel = openParens === 0 && openBrackets === 0 && openBraces === 0;
      if (lastClosingQuote !== -1 && startsWithHttpScheme(str, end)) {
        const schemePrev = prevTok || charBefore(str, end);
        if (
          schemePrev === "'" ||
          schemePrev === '‘' ||
          (isTopLevel && BARE_URL_BOUNDARY_RE.test(schemePrev))
        ) {
          return lastClosingQuote;
        }
      }
      if (isTopLevel && lastClosingQuote !== -1 && (ch === '‘' || ch === '“')) {
        return lastClosingQuote;
      }
      if (str.startsWith(quoteToken, end)) {
        const closedAt = handleClosingQuote(end + quoteLen);
        if (closedAt !== -1) return closedAt;
        prevLogicalChar = closingQuoteChar;
        end += quoteLen;
        continue;
      }
    }
    prevLogicalChar = ch;
    end += 1;
  }
  return lastClosingQuote !== -1 ? lastClosingQuote : end;
}

const MRKDWN_OPEN_PREV_RE = /[\s([{"'“‘—–-]/;
const MRKDWN_ASCII_CLOSE_PUNCT_RE = /[.,!?;:-]/;
const MRKDWN_MULTI_PUNCT_RE = /[.,!?;:…—–-]/;
const EMOJI_SHORTCODE_PREFIX_RE = /:[a-z0-9_+-]+:(?::skin-tone-[2-6]:)?/iy;
const MRKDWN_EMBEDDED_URL_OPENER_RE = /[*_~([{"'“‘]/;

function isMrkdwnOpenPrev(str, idx) {
  return idx === 0 || MRKDWN_OPEN_PREV_RE.test(charBefore(str, idx));
}

function classifyMrkdwnCloseAfter(
  str,
  idx,
  { openParens = 0, openBrackets = 0, openBraces = 0 } = {}
) {
  if (idx >= str.length) return 'end';
  const ch = str[idx];
  if (/\s/.test(ch)) return 'end';
  if (ch === '—' || ch === '–' || ch === '…' || ch === '”' || ch === '’') return 'prose';
  if (ch === ')') return openParens === 0 ? 'prose' : 'ascii_punct';
  if (ch === ']') return openBrackets === 0 ? 'prose' : 'ascii_punct';
  if (ch === '}') return openBraces === 0 ? 'prose' : 'ascii_punct';
  if (ch === '&' && (str.startsWith('&quot;', idx) || str.startsWith('&#39;', idx))) return 'prose';
  if (ch === ':') {
    EMOJI_SHORTCODE_PREFIX_RE.lastIndex = idx;
    if (EMOJI_SHORTCODE_PREFIX_RE.test(str)) return 'prose';
  }
  if (MRKDWN_ASCII_CLOSE_PUNCT_RE.test(ch)) return 'ascii_punct';
  return null;
}

function createLaterCloserChecker(line) {
  const cache = new Map();
  const buildEvents = (delim) => {
    const events = [];
    let idx = 0;
    if (delim.startsWith('~') && delim.length >= 2) {
      while (idx < line.length) {
        if (line[idx] === '\uE000') {
          const end = line.indexOf('\uE001', idx);
          idx = end >= 0 ? end + 1 : line.length;
          continue;
        }
        if (line.startsWith(delim, idx)) {
          const prevCh = idx > 0 ? charBefore(line, idx) : '';
          if (
            idx > 0 &&
            !/[\s~]/.test(prevCh) &&
            Boolean(classifyMrkdwnCloseAfter(line, idx + delim.length))
          ) {
            events.push({ idx, kind: 'close' });
            idx += delim.length;
            continue;
          }
        }
        if (line[idx] === '~') {
          events.push({ idx, kind: 'break' });
        }
        idx += 1;
      }
    } else if (delim === '**' || delim === '~~') {
      const ch = delim[0];
      while (idx < line.length) {
        if (line[idx] === '\uE000') {
          const end = line.indexOf('\uE001', idx);
          idx = end >= 0 ? end + 1 : line.length;
          continue;
        }
        if (line[idx] === ch) {
          let runEnd = idx;
          while (runEnd < line.length && line[runEnd] === ch) runEnd += 1;
          const runLen = runEnd - idx;
          if (runLen === 2) {
            const prevCh = idx > 0 ? charBefore(line, idx) : '';
            const canClose = idx > 0 && !/\s/.test(prevCh);
            const canOpen = runEnd < line.length && !/\s/.test(line[runEnd]);
            if (canClose) events.push({ idx, kind: 'close' });
            else if (canOpen) events.push({ idx, kind: 'open' });
            else events.push({ idx, kind: 'break' });
          } else {
            events.push({ idx, kind: 'break' });
          }
          idx = runEnd;
          continue;
        }
        idx += 1;
      }
    } else if (delim.length === 1) {
      while (idx < line.length) {
        if (line[idx] === '\uE000') {
          const end = line.indexOf('\uE001', idx);
          idx = end >= 0 ? end + 1 : line.length;
          continue;
        }
        if (line[idx] === delim) {
          let runEnd = idx;
          while (runEnd < line.length && line[runEnd] === delim) runEnd += 1;
          const runLen = runEnd - idx;
          if (runLen >= 2) {
            events.push({ idx, kind: 'break' });
          } else {
            const prevCh = idx > 0 ? charBefore(line, idx) : '';
            const canClose =
              idx > 0 &&
              !/\s/.test(prevCh) &&
              prevCh !== delim &&
              Boolean(classifyMrkdwnCloseAfter(line, idx + 1));
            const canOpen =
              isMrkdwnOpenPrev(line, idx) &&
              idx + 1 < line.length &&
              !/\s/.test(line[idx + 1]) &&
              line[idx + 1] !== delim;
            if (canClose) {
              events.push({ idx, kind: 'close' });
            } else if (canOpen) {
              events.push({ idx, kind: 'open' });
            } else if (
              delim !== '_' ||
              isMrkdwnOpenPrev(line, idx) ||
              Boolean(classifyMrkdwnCloseAfter(line, idx + 1))
            ) {
              events.push({ idx, kind: 'break' });
            }
          }
          idx = runEnd;
          continue;
        }
        idx += 1;
      }
    } else {
      const openSeq = delim === '_*' ? '*_' : '_*';
      while (idx < line.length) {
        if (line[idx] === '\uE000') {
          const end = line.indexOf('\uE001', idx);
          idx = end >= 0 ? end + 1 : line.length;
          continue;
        }
        if (line.startsWith(delim, idx)) {
          const prevCh = idx > 0 ? charBefore(line, idx) : '';
          if (
            idx > 0 &&
            !/[\s*_]/.test(prevCh) &&
            Boolean(classifyMrkdwnCloseAfter(line, idx + 2))
          ) {
            events.push({ idx, kind: 'close' });
            idx += 2;
            continue;
          }
        }
        if (
          line.startsWith(openSeq, idx) &&
          isMrkdwnOpenPrev(line, idx) &&
          idx + 2 < line.length &&
          !/[\s*_]/.test(line[idx + 2])
        ) {
          events.push({ idx, kind: 'open' });
          idx += 2;
          continue;
        }
        if (line[idx] === '*') {
          events.push({ idx, kind: 'break' });
        } else if (line[idx] === '_') {
          if (
            (idx + 1 < line.length && line[idx + 1] === '_') ||
            isMrkdwnOpenPrev(line, idx) ||
            Boolean(classifyMrkdwnCloseAfter(line, idx + 1))
          ) {
            events.push({ idx, kind: 'break' });
          }
        }
        idx += 1;
      }
    }
    return { events, cursor: 0 };
  };
  return (end, delim) => {
    let entry = cache.get(delim);
    if (!entry) {
      entry = buildEvents(delim);
      cache.set(delim, entry);
    }
    while (entry.cursor < entry.events.length && entry.events[entry.cursor].idx < end) {
      entry.cursor += 1;
    }
    return entry.cursor < entry.events.length && entry.events[entry.cursor].kind === 'close';
  };
}

function firstIndexInRange(arr, startInclusive, endExclusive) {
  if (arr.length === 0 || startInclusive >= endExclusive) return -1;
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] < startInclusive) lo = mid + 1;
    else hi = mid;
  }
  return lo < arr.length && arr[lo] < endExclusive ? arr[lo] : -1;
}

function buildMatchedBracketIndices(
  str,
  { respectMarkdownEscapes = false, findCodeSpanEnd = null, mdEscapeChars = null } = {}
) {
  const matchedCloseOf = new Map();
  const allMatchedCloseOf = new Map();
  const matchedOpenOf = new Map();
  const smartCloseQuotes = [];
  const openBrackets = [];
  const pathStarts = [];
  const quotedSchemes = [];
  const parenStack = [];
  const bracketStack = [];
  const braceStack = [];
  let tokenBreakEpoch = 0;
  const markCrossedOnClose = (matchedEntry, otherA, otherB) => {
    const openIdx = matchedEntry.idx;
    if (otherA.length > 0 && otherA[otherA.length - 1].idx > openIdx) {
      const top = otherA[otherA.length - 1];
      if (openIdx < top.minCrossed) top.minCrossed = openIdx;
      matchedEntry.crossed = true;
    }
    if (otherB.length > 0 && otherB[otherB.length - 1].idx > openIdx) {
      const top = otherB[otherB.length - 1];
      if (openIdx < top.minCrossed) top.minCrossed = openIdx;
      matchedEntry.crossed = true;
    }
  };
  const closeEntry = (stack, closeIdx, otherA, otherB) => {
    const entry = stack.pop();
    markCrossedOnClose(entry, otherA, otherB);
    const isCrossed =
      entry.crossed || entry.minCrossed < entry.idx || entry.epoch !== tokenBreakEpoch;
    if (stack.length > 0 && entry.minCrossed < stack[stack.length - 1].minCrossed) {
      stack[stack.length - 1].minCrossed = entry.minCrossed;
    }
    matchedOpenOf.set(closeIdx, entry.idx);
    allMatchedCloseOf.set(entry.idx, closeIdx);
    if (!isCrossed) {
      matchedCloseOf.set(entry.idx, closeIdx);
    }
  };
  const handleDecodedToken = (tokChar, idx) => {
    if (/\s/.test(tokChar) || tokChar === '<' || tokChar === '>' || tokChar === '"') {
      tokenBreakEpoch += 1;
      return;
    }
    if (tokChar === '”') {
      smartCloseQuotes.push(idx);
    } else if (tokChar === '/' || tokChar === '?' || tokChar === '#') {
      pathStarts.push(idx);
    } else if (tokChar === '(') {
      parenStack.push({ idx, crossed: false, minCrossed: Infinity, epoch: tokenBreakEpoch });
    } else if (tokChar === ')' && parenStack.length > 0) {
      closeEntry(parenStack, idx, bracketStack, braceStack);
    } else if (tokChar === '[') {
      openBrackets.push(idx);
      bracketStack.push({ idx, crossed: false, minCrossed: Infinity, epoch: tokenBreakEpoch });
    } else if (tokChar === ']' && bracketStack.length > 0) {
      closeEntry(bracketStack, idx, parenStack, braceStack);
    } else if (tokChar === '{') {
      braceStack.push({ idx, crossed: false, minCrossed: Infinity, epoch: tokenBreakEpoch });
    } else if (tokChar === '}' && braceStack.length > 0) {
      closeEntry(braceStack, idx, parenStack, bracketStack);
    }
  };
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '\uE000') {
      if (mdEscapeChars && str.startsWith('\uE000MD', i)) {
        const close = str.indexOf('\uE001', i + 3);
        if (close > i + 3) {
          const escChar = mdEscapeChars.get(Number(str.slice(i + 3, close)));
          if (escChar !== undefined) {
            handleDecodedToken(escChar, i);
            i = close;
            continue;
          }
        }
      }
      tokenBreakEpoch += 1;
      const close = str.indexOf('\uE001', i);
      i = close >= 0 ? close : str.length;
      continue;
    }
    if (respectMarkdownEscapes && ch === '\\') {
      const escMatch = str.slice(i, i + 7).match(MD_ESCAPE_ENTITY_RE);
      if (escMatch) {
        const escLit = HTML_ENTITY_MAP[escMatch[1]] ?? escMatch[1];
        handleDecodedToken(escLit, i);
        i += escMatch[0].length - 1;
        continue;
      }
    }
    if (respectMarkdownEscapes && ch === '&' && str.startsWith('&amp;', i)) {
      const entMatch = str.slice(i + 5, i + 40).match(MD_INLINE_ENTITY_RE);
      if (entMatch) {
        const decoded = decodeMdEntityParts(entMatch[1], entMatch[2], entMatch[3]);
        if (decoded !== null) {
          handleDecodedToken(decoded, i);
          i += 5 + entMatch[0].length - 1;
          continue;
        }
      }
    }
    if (findCodeSpanEnd && ch === '`') {
      const csEnd = findCodeSpanEnd(i);
      if (csEnd !== -1) {
        tokenBreakEpoch += 1;
        i = csEnd - 1;
        continue;
      }
      while (i + 1 < str.length && str[i + 1] === '`') i += 1;
      continue;
    }
    if (ch === '<') {
      tokenBreakEpoch += 1;
      const gt = str.indexOf('>', i + 1);
      if (gt !== -1) {
        i = gt;
      }
      continue;
    }
    if (
      /[\s>"\uE001]/.test(ch) ||
      (ch === '&' &&
        (str.startsWith('&lt;', i) ||
          str.startsWith('&gt;', i) ||
          str.startsWith('&quot;', i)))
    ) {
      tokenBreakEpoch += 1;
      if (ch === '&') {
        i += str.startsWith('&quot;', i) ? 5 : 3;
      }
      continue;
    }
    if (ch === '”') {
      smartCloseQuotes.push(i);
    } else if (ch === '/' || ch === '?' || ch === '#') {
      pathStarts.push(i);
    } else if ((ch === 'h' || ch === 'H') && startsWithHttpScheme(str, i)) {
      const schemePrev = charBefore(str, i);
      if (schemePrev === "'" || schemePrev === '‘') {
        quotedSchemes.push(i);
      }
    }
    if (ch === '(') parenStack.push({ idx: i, crossed: false, minCrossed: Infinity, epoch: tokenBreakEpoch });
    else if (ch === ')' && parenStack.length > 0) {
      closeEntry(parenStack, i, bracketStack, braceStack);
    } else if (ch === '[') {
      openBrackets.push(i);
      bracketStack.push({ idx: i, crossed: false, minCrossed: Infinity, epoch: tokenBreakEpoch });
    } else if (ch === ']' && bracketStack.length > 0) {
      closeEntry(bracketStack, i, parenStack, braceStack);
    } else if (ch === '{') braceStack.push({ idx: i, crossed: false, minCrossed: Infinity, epoch: tokenBreakEpoch });
    else if (ch === '}' && braceStack.length > 0) {
      closeEntry(braceStack, i, parenStack, bracketStack);
    }
  }
  return {
    matchedCloseOf,
    allMatchedCloseOf,
    matchedOpenOf,
    smartCloseQuotes,
    openBrackets,
    pathStarts,
    quotedSchemes
  };
}

function findNoOuterPunctEnd(str, pos, urlEnd, getMatchedBrackets) {
  let end = urlEnd;
  while (end > pos) {
    if (end - pos >= 6 && str.slice(end - 6, end) === '&quot;') {
      end -= 6;
    } else if (end - pos >= 5 && str.slice(end - 5, end) === '&#39;') {
      end -= 5;
    } else if (end - pos >= 5 && str.slice(end - 5, end) === '&amp;') {
      break;
    } else if (
      end - pos >= 4 &&
      (str.slice(end - 4, end) === '&lt;' || str.slice(end - 4, end) === '&gt;')
    ) {
      end -= 4;
    } else {
      const ch = str[end - 1];
      if (ch === ')' || ch === ']' || ch === '}') {
        const openIdx = getMatchedBrackets().matchedOpenOf.get(end - 1);
        if (openIdx !== undefined && openIdx >= pos) {
          break;
        }
        end -= 1;
      } else if (TRAILING_PUNCT_CHARS.has(ch)) {
        end -= 1;
      } else {
        break;
      }
    }
  }
  return end;
}

function getActiveMrkdwnDelims(openerState, respectDoubleLintOpeners) {
  const activeDelims = [];
  if (respectDoubleLintOpeners) {
    if (openerState.doubleStarOpenPos !== -1) activeDelims.push('**');
    if (openerState.doubleTildeOpenPos !== -1) activeDelims.push('~~');
  }
  const starUnderBase =
    openerState.starUnderOpenPos !== -1 ? openerState.starUnderOpenPos : openerState.starOpenPos;
  const starUnderActive =
    openerState.starUnderOpenPos !== -1 ||
    (openerState.starOpenPos !== -1 &&
      openerState.underOpenPos !== -1 &&
      openerState.starOpenPos < openerState.underOpenPos);
  if (starUnderActive) {
    if (openerState.tildeOpenPos !== -1 && openerState.tildeOpenPos > starUnderBase) {
      activeDelims.push('~_*');
    }
    activeDelims.push('_*');
  }
  if (openerState.underStarOpenPos !== -1) {
    if (openerState.tildeOpenPos !== -1 && openerState.tildeOpenPos > openerState.underStarOpenPos) {
      activeDelims.push('~*_');
    }
    activeDelims.push('*_');
  }
  const starBase =
    openerState.starOpenPos !== -1 ? openerState.starOpenPos : openerState.starUnderOpenPos;
  if (starBase !== -1) {
    if (openerState.tildeOpenPos !== -1 && openerState.tildeOpenPos > starBase) {
      activeDelims.push('~*');
    }
    activeDelims.push('*');
  }
  const underBase =
    openerState.underOpenPos !== -1 ? openerState.underOpenPos : openerState.underStarOpenPos;
  if (underBase !== -1) {
    if (openerState.tildeOpenPos !== -1 && openerState.tildeOpenPos > underBase) {
      activeDelims.push('~_');
    }
    activeDelims.push('_');
  }
  if (openerState.tildeOpenPos !== -1) {
    activeDelims.push('~');
  }
  return activeDelims;
}

function matchesMrkdwnDelimAt(str, pos, idx, delim) {
  if (delim === '**' || delim === '~~') {
    return (
      idx > pos &&
      str[idx] === delim[0] &&
      str[idx + 1] === delim[0] &&
      str[idx - 1] !== delim[0] &&
      str[idx + 2] !== delim[0]
    );
  }
  if (delim.startsWith('~') && delim.length >= 2) {
    return (
      idx > pos &&
      str.startsWith(delim, idx) &&
      !/[\s~]/.test(str[idx - 1])
    );
  }
  if (delim === '_*' || delim === '*_') {
    return (
      idx > pos &&
      str.startsWith(delim, idx) &&
      !/[\s*_]/.test(str[idx - 1])
    );
  }
  return (
    idx > pos &&
    str[idx] === delim &&
    str[idx - 1] !== delim &&
    str[idx + 1] !== delim
  );
}

function scanBareUrlWithEmphasisSplit(
  str,
  pos,
  prev,
  openerState,
  hasLaterDirectCloser,
  { respectDoubleLintOpeners = false, getMatchedBrackets } = {}
) {
  const activeDelims = getActiveMrkdwnDelims(openerState, respectDoubleLintOpeners);
  if (activeDelims.length === 0) {
    return { urlEnd: scanBareUrlEnd(str, pos, prev, { getMatchedBrackets }), split: null };
  }

  const buildSplit = (splitEnd, delim) => {
    const before = str.slice(pos, splitEnd);
    const { url: baseUrl, trailing: innerPunct } = trimTrailingUrlPunct(before);
    const cleanBase = unescapeEntitiesForUrl(baseUrl);
    if (!isSafeUrl(cleanBase) || /^https?:\/\/$/i.test(cleanBase)) return null;
    return {
      baseUrl,
      innerPunct,
      candDelim: delim,
      nextPos: splitEnd + delim.length,
      matchedDelim: delim
    };
  };

  const matchesActiveAt = (idx, delim) => matchesMrkdwnDelimAt(str, pos, idx, delim);

  const isNewMrkdwnOpenerAt = (idx) => {
    const ch = str[idx];
    if (respectDoubleLintOpeners && (ch === '*' || ch === '~')) {
      if (
        str[idx + 1] === ch &&
        str[idx - 1] !== ch &&
        str[idx + 2] !== ch &&
        idx + 2 < str.length &&
        !/\s/.test(str[idx + 2])
      ) {
        return true;
      }
    }
    if (!isMrkdwnOpenPrev(str, idx)) return false;
    if ((ch === '*' && str.startsWith('*_', idx)) || (ch === '_' && str.startsWith('_*', idx))) {
      return idx + 2 < str.length && !/[\s*_]/.test(str[idx + 2]);
    }
    return idx + 1 < str.length && !/\s/.test(str[idx + 1]) && str[idx + 1] !== ch;
  };

  let end = pos;
  let openParens = 0;
  let openBrackets = 0;
  let openRawBrackets = 0;
  let openBraces = 0;
  const authorityStart = pos + (str[pos + 4] === ':' ? 7 : 8);
  let inAuthority = true;
  const quoteToken = prev === "'" ? '&#39;' : prev === '‘' ? '’' : '';
  const quoteLen = quoteToken.length;
  let lastClosingQuote = -1;
  let firstTier3 = null;
  let sawNewOpenerAfterFallback = false;

  const tryJumpMatchedContainer = (openIdx) => {
    const mb = getMatchedBrackets();
    const closeIdx = mb.matchedCloseOf.get(openIdx);
    if (closeIdx === undefined) return null;
    let breakAt = -1;
    let firstPath = -1;
    if (inAuthority) {
      firstPath = firstIndexInRange(mb.pathStarts, openIdx + 1, closeIdx);
      const authLimit = firstPath !== -1 ? firstPath : closeIdx;
      let brSearch = openIdx + 1;
      while (brSearch < authLimit) {
        const br = firstIndexInRange(mb.openBrackets, brSearch, authLimit);
        if (br === -1) break;
        if (br > authorityStart && str[br - 1] !== '@') {
          breakAt = br;
          break;
        }
        brSearch = br + 1;
      }
    }
    if (prev === '“') {
      const q = firstIndexInRange(mb.smartCloseQuotes, openIdx + 1, closeIdx);
      if (q !== -1 && (breakAt === -1 || q < breakAt)) breakAt = q;
    }
    let quoteReturnAt = -1;
    if (quoteLen > 0 && lastClosingQuote !== -1) {
      quoteReturnAt = firstIndexInRange(mb.quotedSchemes, openIdx + 1, closeIdx);
    }
    if (quoteReturnAt !== -1 && (breakAt === -1 || quoteReturnAt < breakAt)) {
      return { type: 'returnQuote' };
    }
    if (breakAt !== -1) {
      return { type: 'break', at: breakAt };
    }
    if (inAuthority && firstPath !== -1) {
      inAuthority = false;
    }
    return { type: 'jump', nextEnd: closeIdx + 1 };
  };

  while (end < str.length && !/[\s<>"\uE000\uE001]/.test(str[end])) {
    const ch = str[end];
    if (inAuthority && end >= authorityStart && (ch === '/' || ch === '?' || ch === '#')) {
      inAuthority = false;
    }
    if (
      ch === '&' &&
      (str.startsWith('&lt;', end) ||
        str.startsWith('&gt;', end) ||
        str.startsWith('&quot;', end))
    ) {
      break;
    }
    if (ch === '”') {
      if (prev === '“') break;
      end += 1;
      continue;
    }
    if (ch === '(') {
      const res = tryJumpMatchedContainer(end);
      if (res) {
        if (res.type === 'returnQuote') return { urlEnd: lastClosingQuote, split: null };
        if (res.type === 'break') {
          end = res.at;
          break;
        }
        end = res.nextEnd;
        continue;
      }
      openParens += 1;
      end += 1;
      continue;
    }
    if (ch === ')') {
      if (openParens > 0) {
        openParens -= 1;
        end += 1;
        continue;
      }
      if (prev === '(') {
        break;
      }
      const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
      if (openIdx !== undefined && openIdx < pos) {
        break;
      }
      end += 1;
      continue;
    }
    if (ch === '[') {
      if (inAuthority && end > authorityStart && str[end - 1] !== '@') {
        break;
      }
      const res = tryJumpMatchedContainer(end);
      if (res) {
        if (res.type === 'returnQuote') return { urlEnd: lastClosingQuote, split: null };
        if (res.type === 'break') {
          end = res.at;
          break;
        }
        end = res.nextEnd;
        continue;
      }
      openBrackets += 1;
      end += 1;
      continue;
    }
    if (ch === ']') {
      if (openBrackets > 0) {
        openBrackets -= 1;
        end += 1;
        continue;
      }
      if (prev === '[') {
        break;
      }
      const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
      if (openIdx !== undefined && openIdx < pos) {
        break;
      }
      end += 1;
      continue;
    }
    if (ch === '{') {
      const res = tryJumpMatchedContainer(end);
      if (res) {
        if (res.type === 'returnQuote') return { urlEnd: lastClosingQuote, split: null };
        if (res.type === 'break') {
          end = res.at;
          break;
        }
        end = res.nextEnd;
        continue;
      }
      openBraces += 1;
      end += 1;
      continue;
    }
    if (ch === '}') {
      if (openBraces > 0) {
        openBraces -= 1;
        end += 1;
        continue;
      }
      if (prev === '{') {
        break;
      }
      const openIdx = getMatchedBrackets().matchedOpenOf.get(end);
      if (openIdx !== undefined && openIdx < pos) {
        break;
      }
      end += 1;
      continue;
    }
    if (quoteLen > 0) {
      const isTopLevel = openParens === 0 && openBrackets === 0 && openBraces === 0;
      if (lastClosingQuote !== -1 && startsWithHttpScheme(str, end)) {
        const schemePrev = charBefore(str, end);
        if (
          schemePrev === "'" ||
          schemePrev === '‘' ||
          (isTopLevel && BARE_URL_BOUNDARY_RE.test(schemePrev))
        ) {
          return { urlEnd: lastClosingQuote, split: null };
        }
      }
      if (isTopLevel && lastClosingQuote !== -1 && (ch === '‘' || ch === '“')) {
        return { urlEnd: lastClosingQuote, split: null };
      }
      if (str.startsWith(quoteToken, end)) {
        const nextIdx = end + quoteLen;
        const nextCh = firstCodePoint(str, nextIdx);
        const prevCh = end > pos ? lastCodePoint(str, end) : '';
        if (
          isTopLevel &&
          lastClosingQuote !== -1 &&
          prevCh &&
          !URL_WORD_CHAR_RE.test(prevCh) &&
          nextCh &&
          URL_WORD_CHAR_RE.test(nextCh)
        ) {
          return { urlEnd: lastClosingQuote, split: null };
        }
        if (!nextCh || !URL_WORD_CHAR_RE.test(nextCh)) {
          const isEndOfToken =
            !nextCh ||
            /[\s<>"\uE000\uE001]/.test(nextCh) ||
            (nextCh === '&' &&
              (str.startsWith('&lt;', nextIdx) ||
                str.startsWith('&gt;', nextIdx) ||
                str.startsWith('&quot;', nextIdx)));
          const isDefiniteClose =
            isEndOfToken ||
            (isTopLevel &&
              (nextCh === ',' ||
                nextCh === ';' ||
                nextCh === '}' ||
                nextCh === '|' ||
                nextCh === '—' ||
                nextCh === '–' ||
                nextCh === '!' ||
                nextCh === '‘' ||
                nextCh === '“' ||
                nextCh === ')' ||
                nextCh === ']' ||
                (nextCh === ':' &&
                  (str.startsWith(quoteToken, nextIdx + 1) ||
                    str[nextIdx + 1] === '‘' ||
                    str[nextIdx + 1] === '“' ||
                    str.startsWith('&quot;', nextIdx + 1)))));
          if (isDefiniteClose) {
            return { urlEnd: end, split: null };
          }
          if (isTopLevel) {
            lastClosingQuote = end;
          }
        }
        end += quoteLen;
        continue;
      }
    }

    if (
      firstTier3 &&
      end >= firstTier3.nextPos &&
      sawNewOpenerAfterFallback &&
      startsWithHttpScheme(str, end) &&
      BARE_URL_BOUNDARY_RE.test(charBefore(str, end))
    ) {
      return { urlEnd: end, split: firstTier3 };
    }

    if (ch === '*' || ch === '_' || ch === '~') {
      if (firstTier3 && end >= firstTier3.nextPos && isNewMrkdwnOpenerAt(end)) {
        sawNewOpenerAfterFallback = true;
      }
      for (const delim of activeDelims) {
        if (!matchesActiveAt(end, delim)) continue;
        if (quoteLen > 0 && lastClosingQuote !== -1) {
          return { urlEnd: lastClosingQuote, split: null };
        }
        const afterIdx = end + delim.length;
        const cls = classifyMrkdwnCloseAfter(str, afterIdx, {
          openParens,
          openBrackets,
          openBraces
        });
        if (!cls) continue;
        let isTier2 = cls === 'prose';
        if (!isTier2 && cls === 'ascii_punct') {
          let k = afterIdx;
          let punctCount = 0;
          while (k < str.length && MRKDWN_MULTI_PUNCT_RE.test(str[k])) {
            punctCount += 1;
            k += 1;
          }
          if (punctCount > 0) {
            while (k < str.length && MRKDWN_EMBEDDED_URL_OPENER_RE.test(str[k])) {
              k += 1;
            }
            if (startsWithHttpScheme(str, k)) {
              isTier2 = true;
            }
          }
        }
        if (isTier2) {
          const split = buildSplit(end, delim);
          if (split) return { urlEnd: end, split };
        } else if (cls === 'ascii_punct' && !firstTier3) {
          const split = buildSplit(end, delim);
          if (split) firstTier3 = split;
        }
        break;
      }
    }

    end += 1;
  }

  const urlEnd = lastClosingQuote !== -1 ? lastClosingQuote : end;
  if (firstTier3) {
    const noOuterEnd = findNoOuterPunctEnd(str, pos, urlEnd, getMatchedBrackets);
    let tailIdx = noOuterEnd;
    while (
      tailIdx > pos &&
      (str[tailIdx - 1] === '*' ||
        str[tailIdx - 1] === '_' ||
        str[tailIdx - 1] === '~')
    ) {
      tailIdx -= 1;
    }
    const tailDelim = str.slice(tailIdx, noOuterEnd);
    const d = firstTier3.matchedDelim;
    const tailClosesMatched =
      tailDelim.length > 0 &&
      (tailDelim === d ||
        tailDelim.endsWith(d) ||
        (d === '_' &&
          (tailDelim.endsWith('_*') || tailDelim.endsWith('~_') || tailDelim.endsWith('~_*'))) ||
        (d === '~' &&
          (tailDelim.endsWith('~_') ||
            tailDelim.endsWith('~*') ||
            tailDelim.endsWith('~_*') ||
            tailDelim.endsWith('~*_'))));
    if (!tailClosesMatched) {
      let hasLater = false;
      if (d === '_' && openerState.starUnderOpenPos !== -1) {
        hasLater = hasLaterDirectCloser(urlEnd, '_') || hasLaterDirectCloser(urlEnd, '_*');
      } else if (d === '~') {
        hasLater = hasLaterDirectCloser(urlEnd, '~');
        if (!hasLater) {
          for (const ad of activeDelims) {
            if (ad.startsWith('~') && ad.length >= 2 && hasLaterDirectCloser(urlEnd, ad)) {
              hasLater = true;
              break;
            }
          }
        }
      } else {
        hasLater = hasLaterDirectCloser(urlEnd, d);
      }
      if (!hasLater) {
        return { urlEnd, split: firstTier3 };
      }
    }
  }

  return { urlEnd, split: null };
}

function extractBareUrls(
  line,
  {
    makeToken,
    respectEmphasisOpeners = false,
    respectDoubleLintOpeners = false
  }
) {
  if (!/https?:\/\//i.test(line)) return line;
  let out = '';
  let pos = 0;
  const openerState = respectEmphasisOpeners
    ? {
        starOpenPos: -1,
        underOpenPos: -1,
        tildeOpenPos: -1,
        starUnderOpenPos: -1,
        underStarOpenPos: -1,
        doubleStarOpenPos: -1,
        doubleTildeOpenPos: -1
      }
    : null;
  const hasLaterDirectCloser = respectEmphasisOpeners ? createLaterCloserChecker(line) : null;
  let matchedBrackets = null;
  const getMatchedBrackets = () => (matchedBrackets ??= buildMatchedBracketIndices(line));
  const applyCloseDelim = (delim) => {
    if (!openerState) return;
    if (delim.startsWith('~') && delim.length >= 2 && delim !== '~~') {
      openerState.tildeOpenPos = -1;
      applyCloseDelim(delim.slice(1));
    } else if (delim === '**') {
      openerState.doubleStarOpenPos = -1;
    } else if (delim === '~~') {
      openerState.doubleTildeOpenPos = -1;
    } else if (delim === '_*') {
      const base =
        openerState.starUnderOpenPos !== -1 ? openerState.starUnderOpenPos : openerState.starOpenPos;
      if (base !== -1) {
        if (openerState.underOpenPos > base) openerState.underOpenPos = -1;
        if (openerState.tildeOpenPos > base) openerState.tildeOpenPos = -1;
      }
      openerState.starUnderOpenPos = -1;
      openerState.starOpenPos = -1;
    } else if (delim === '*_') {
      const base =
        openerState.underStarOpenPos !== -1 ? openerState.underStarOpenPos : openerState.underOpenPos;
      if (base !== -1) {
        if (openerState.starOpenPos > base) openerState.starOpenPos = -1;
        if (openerState.tildeOpenPos > base) openerState.tildeOpenPos = -1;
      }
      openerState.underStarOpenPos = -1;
      openerState.underOpenPos = -1;
    } else if (delim === '*') {
      const base =
        openerState.starOpenPos !== -1 ? openerState.starOpenPos : openerState.starUnderOpenPos;
      if (base !== -1) {
        if (openerState.underOpenPos > base) openerState.underOpenPos = -1;
        if (openerState.tildeOpenPos > base) openerState.tildeOpenPos = -1;
      }
      openerState.starOpenPos = -1;
      openerState.starUnderOpenPos = -1;
    } else if (delim === '_') {
      const base =
        openerState.underOpenPos !== -1 ? openerState.underOpenPos : openerState.underStarOpenPos;
      if (base !== -1) {
        if (openerState.tildeOpenPos > base) openerState.tildeOpenPos = -1;
      }
      openerState.underOpenPos = -1;
      openerState.underStarOpenPos = -1;
      openerState.starUnderOpenPos = -1;
    } else if (delim === '~') {
      openerState.tildeOpenPos = -1;
    }
  };

  while (pos < line.length) {
    if (line[pos] === '\uE000') {
      const end = line.indexOf('\uE001', pos);
      const nextPos = end >= 0 ? end + 1 : line.length;
      out += line.slice(pos, nextPos);
      pos = nextPos;
      continue;
    }

    if (respectEmphasisOpeners) {
      const cur = line[pos];
      if (cur === '*' && line.startsWith('*_', pos)) {
        const prevCh = pos > 0 ? charBefore(line, pos) : '';
        if (
          openerState.underStarOpenPos !== -1 &&
          pos > 0 &&
          !/[\s*_]/.test(prevCh) &&
          Boolean(classifyMrkdwnCloseAfter(line, pos + 2))
        ) {
          applyCloseDelim('*_');
          out += '*_';
          pos += 2;
          continue;
        }
        if (
          isMrkdwnOpenPrev(line, pos) &&
          pos + 2 < line.length &&
          !/[\s*_]/.test(line[pos + 2])
        ) {
          openerState.starUnderOpenPos = pos;
          openerState.starOpenPos = pos;
          openerState.underOpenPos = pos + 1;
          openerState.underStarOpenPos = -1;
          openerState.doubleStarOpenPos = -1;
          out += '*_';
          pos += 2;
          continue;
        }
      } else if (cur === '_' && line.startsWith('_*', pos)) {
        const prevCh = pos > 0 ? charBefore(line, pos) : '';
        const starUnderActive =
          openerState.starUnderOpenPos !== -1 ||
          (openerState.starOpenPos !== -1 &&
            openerState.underOpenPos !== -1 &&
            openerState.starOpenPos < openerState.underOpenPos);
        if (
          starUnderActive &&
          pos > 0 &&
          !/[\s*_]/.test(prevCh) &&
          Boolean(classifyMrkdwnCloseAfter(line, pos + 2))
        ) {
          applyCloseDelim('_*');
          out += '_*';
          pos += 2;
          continue;
        }
        if (
          isMrkdwnOpenPrev(line, pos) &&
          pos + 2 < line.length &&
          !/[\s*_]/.test(line[pos + 2])
        ) {
          openerState.underStarOpenPos = pos;
          openerState.underOpenPos = pos;
          openerState.starUnderOpenPos = -1;
          openerState.starOpenPos = -1;
          openerState.doubleStarOpenPos = -1;
          out += '_*';
          pos += 2;
          continue;
        }
      }
      if (cur === '*' || cur === '_' || cur === '~') {
        let runEnd = pos;
        while (runEnd < line.length && line[runEnd] === cur) runEnd += 1;
        const runLen = runEnd - pos;
        if (cur === '*') {
          if (runLen === 2 && respectDoubleLintOpeners) {
            openerState.starOpenPos = -1;
            openerState.starUnderOpenPos = -1;
            openerState.underStarOpenPos = -1;
            if (openerState.doubleStarOpenPos !== -1 && pos > 0 && !/\s/.test(line[pos - 1])) {
              openerState.doubleStarOpenPos = -1;
            } else if (runEnd < line.length && !/\s/.test(line[runEnd])) {
              openerState.doubleStarOpenPos = pos;
            }
          } else if (runLen >= 2) {
            openerState.starOpenPos = -1;
            openerState.starUnderOpenPos = -1;
            openerState.underStarOpenPos = -1;
            openerState.doubleStarOpenPos = -1;
          } else {
            openerState.doubleStarOpenPos = -1;
            const prevCh = pos > 0 ? charBefore(line, pos) : '';
            const canClose =
              pos > 0 &&
              !/\s/.test(prevCh) &&
              prevCh !== '*' &&
              Boolean(classifyMrkdwnCloseAfter(line, pos + 1));
            const canOpen =
              isMrkdwnOpenPrev(line, pos) &&
              pos + 1 < line.length &&
              !/\s/.test(line[pos + 1]) &&
              line[pos + 1] !== '*';
            const hasActive =
              openerState.starOpenPos !== -1 || openerState.starUnderOpenPos !== -1;
            if (hasActive && canClose) {
              applyCloseDelim('*');
            } else if (canOpen) {
              openerState.starOpenPos = pos;
              openerState.starUnderOpenPos = -1;
              openerState.underStarOpenPos = -1;
            } else {
              openerState.starOpenPos = -1;
              openerState.starUnderOpenPos = -1;
              openerState.underStarOpenPos = -1;
            }
          }
        } else if (cur === '~') {
          if (runLen === 2 && respectDoubleLintOpeners) {
            openerState.tildeOpenPos = -1;
            if (openerState.doubleTildeOpenPos !== -1 && pos > 0 && !/\s/.test(line[pos - 1])) {
              openerState.doubleTildeOpenPos = -1;
            } else if (runEnd < line.length && !/\s/.test(line[runEnd])) {
              openerState.doubleTildeOpenPos = pos;
            }
          } else if (runLen >= 2) {
            openerState.tildeOpenPos = -1;
            openerState.doubleTildeOpenPos = -1;
          } else {
            openerState.doubleTildeOpenPos = -1;
            const prevCh = pos > 0 ? charBefore(line, pos) : '';
            const canClose =
              pos > 0 &&
              !/\s/.test(prevCh) &&
              prevCh !== '~' &&
              Boolean(classifyMrkdwnCloseAfter(line, pos + 1));
            const nestedAfterOpener =
              (openerState.starOpenPos !== -1 && pos === openerState.starOpenPos + 1) ||
              (openerState.underOpenPos !== -1 && pos === openerState.underOpenPos + 1) ||
              (openerState.starUnderOpenPos !== -1 && pos === openerState.starUnderOpenPos + 2) ||
              (openerState.underStarOpenPos !== -1 && pos === openerState.underStarOpenPos + 2);
            const canOpen =
              (isMrkdwnOpenPrev(line, pos) || nestedAfterOpener) &&
              pos + 1 < line.length &&
              !/\s/.test(line[pos + 1]) &&
              line[pos + 1] !== '~';
            const hasActive = openerState.tildeOpenPos !== -1;
            if (hasActive && canClose) {
              applyCloseDelim('~');
            } else if (canOpen) {
              openerState.tildeOpenPos = pos;
            } else {
              openerState.tildeOpenPos = -1;
            }
          }
        } else {
          if (runLen >= 2) {
            openerState.underOpenPos = -1;
            openerState.starUnderOpenPos = -1;
            openerState.underStarOpenPos = -1;
          } else {
            const prevCh = pos > 0 ? charBefore(line, pos) : '';
            const canClose =
              pos > 0 &&
              !/\s/.test(prevCh) &&
              prevCh !== '_' &&
              Boolean(classifyMrkdwnCloseAfter(line, pos + 1));
            const nestedAfterOpener =
              openerState.starOpenPos !== -1 && pos === openerState.starOpenPos + 1;
            const canOpen =
              (isMrkdwnOpenPrev(line, pos) || nestedAfterOpener) &&
              pos + 1 < line.length &&
              !/\s/.test(line[pos + 1]) &&
              line[pos + 1] !== '_';
            const hasActive =
              openerState.underOpenPos !== -1 || openerState.underStarOpenPos !== -1;
            if (hasActive && canClose) {
              applyCloseDelim('_');
            } else if (canOpen) {
              openerState.underOpenPos = pos;
              openerState.underStarOpenPos = -1;
              openerState.starUnderOpenPos = -1;
            } else if (
              isMrkdwnOpenPrev(line, pos) ||
              Boolean(classifyMrkdwnCloseAfter(line, pos + 1))
            ) {
              openerState.underOpenPos = -1;
              openerState.starUnderOpenPos = -1;
              openerState.underStarOpenPos = -1;
            }
          }
        }
        out += line.slice(pos, runEnd);
        pos = runEnd;
        continue;
      }
    }

    if (startsWithHttpScheme(line, pos)) {
      const prev = charBefore(line, pos);
      const atBoundary =
        pos === 0 || BARE_URL_BOUNDARY_RE.test(prev);
      if (atBoundary) {
        let end;
        if (respectEmphasisOpeners) {
          const scanned = scanBareUrlWithEmphasisSplit(
            line,
            pos,
            prev,
            openerState,
            hasLaterDirectCloser,
            { respectDoubleLintOpeners, getMatchedBrackets }
          );
          if (scanned.split) {
            const { split } = scanned;
            out += makeToken(split.baseUrl, split.candDelim, split.innerPunct) + split.innerPunct + split.candDelim;
            applyCloseDelim(split.matchedDelim);
            pos = split.nextPos;
            continue;
          }
          end = scanned.urlEnd;
        } else {
          end = scanBareUrlEnd(line, pos, prev, { getMatchedBrackets });
        }
        const rawUrl = line.slice(pos, end);
        const { url: noOuterPunct, trailing: punctTrailing } = trimTrailingUrlPunct(rawUrl);
        if (respectEmphasisOpeners) {
          const activeDelims = getActiveMrkdwnDelims(openerState, respectDoubleLintOpeners);
          let matchedDelim = null;
          if (activeDelims.length > 0) {
            const afterNoOuterIdx = pos + noOuterPunct.length;
            const canCloseSingle = Boolean(classifyMrkdwnCloseAfter(line, afterNoOuterIdx));
            const afterCh = line[afterNoOuterIdx];
            const canCloseDouble =
              canCloseSingle ||
              afterCh === '\uE000' ||
              afterCh === '<' ||
              (afterCh === '&' &&
                (line.startsWith('&lt;', afterNoOuterIdx) ||
                  line.startsWith('&gt;', afterNoOuterIdx)));
            for (const d of activeDelims) {
              const isDouble = d === '**' || d === '~~';
              if (!(isDouble ? canCloseDouble : canCloseSingle)) continue;
              if (
                noOuterPunct.length > d.length &&
                matchesMrkdwnDelimAt(noOuterPunct, 0, noOuterPunct.length - d.length, d)
              ) {
                matchedDelim = d;
                break;
              }
            }
          }
          if (matchedDelim) {
            const splitIdx = noOuterPunct.length - matchedDelim.length;
            const { url: baseUrl, trailing: innerPunct } = trimTrailingUrlPunct(
              noOuterPunct.slice(0, splitIdx)
            );
            const cleanBase = unescapeEntitiesForUrl(baseUrl);
            if (isSafeUrl(cleanBase) && !/^https?:\/\/$/i.test(cleanBase)) {
              applyCloseDelim(matchedDelim);
              out +=
                makeToken(baseUrl, matchedDelim, innerPunct) +
                innerPunct +
                matchedDelim +
                punctTrailing;
              pos = end;
              continue;
            }
          }
          const cleanNoOuter = unescapeEntitiesForUrl(noOuterPunct);
          if (isSafeUrl(cleanNoOuter) && !/^https?:\/\/$/i.test(cleanNoOuter)) {
            out += makeToken(noOuterPunct, '', '') + punctTrailing;
          } else {
            out += rawUrl;
          }
        } else {
          let splitIdx = noOuterPunct.length;
          while (
            splitIdx > 0 &&
            (noOuterPunct[splitIdx - 1] === '*' ||
              noOuterPunct[splitIdx - 1] === '_' ||
              noOuterPunct[splitIdx - 1] === '~')
          ) {
            splitIdx -= 1;
          }
          const beforeDelim = noOuterPunct.slice(0, splitIdx);
          const candDelim = noOuterPunct.slice(splitIdx);
          const { url: baseUrl, trailing: innerPunct } =
            candDelim.length > 0
              ? trimTrailingUrlPunct(beforeDelim)
              : { url: beforeDelim, trailing: '' };
          const cleanBase = unescapeEntitiesForUrl(baseUrl);
          if (isSafeUrl(cleanBase) && !/^https?:\/\/$/i.test(cleanBase)) {
            out += makeToken(baseUrl, candDelim, innerPunct) + innerPunct + candDelim + punctTrailing;
          } else {
            out += rawUrl;
          }
        }
        pos = end;
        continue;
      }
    }

    out += line[pos];
    pos += 1;
  }

  return out;
}

export function hasAutoLinkedBareUrl(text) {
  const normalized = safeToString(text).replace(/\r\n?/g, '\n');
  if (!/https?:\/\//i.test(normalized)) return false;
  let found = false;
  const escaped = escapeSentinels(escapeHtml(normalized));
  for (const line of escaped.split('\n')) {
    extractBareUrls(line, {
      makeToken: () => {
        found = true;
        return '';
      }
    });
    if (found) return true;
  }
  return false;
}

export function maskBareUrlsForLint(text) {
  const normalized = safeToString(text).replace(/\r\n?/g, '\n');
  if (!normalized.includes('`') && !normalized.includes('<') && !/https?:\/\//i.test(normalized)) {
    return normalized;
  }
  let work = escapeSentinels(escapeHtml(normalized));
  work = work.replace(/```[\s\S]*?```/g, (match) =>
    match.replace(/[^\r\n]+/g, '\uE000CODE\uE001')
  );
  work = work.replace(/`[^`\n]+`/g, '\uE000CODE\uE001');
  let inTripleQuote = false;
  const joined = work
    .split('\n')
    .map((line) => {
      let prefix = '';
      if (!inTripleQuote && line.startsWith('&gt;&gt;&gt;')) {
        inTripleQuote = true;
        prefix = line.startsWith('&gt;&gt;&gt; ') ? '&gt;&gt;&gt; ' : '&gt;&gt;&gt;';
      } else if (!inTripleQuote && line.startsWith('&gt;')) {
        prefix = line.startsWith('&gt; ') ? '&gt; ' : '&gt;';
      }
      let body = line.slice(prefix.length);
      if (body.includes('&lt;')) {
        body = body.replace(/&lt;((?:(?!&lt;|&gt;).)+)&gt;/g, (full, inner) =>
          renderSlackAngleTokenWithMeta(inner, []) ? '\uE000TOKEN\uE001' : full
        );
      }
      if (/https?:\/\//i.test(body)) {
        body = extractBareUrls(body, {
          respectEmphasisOpeners: true,
          respectDoubleLintOpeners: true,
          makeToken: () => 'https://url'
        });
      }
      if (body.includes('\uE000')) {
        body = body
          .replace(/\uE000CODE\uE001/g, 'CODE')
          .replace(/\uE000TOKEN\uE001/g, 'SLACK_LINK');
      }
      return prefix + body;
    })
    .join('\n');
  return unescapeSentinels(unescapeHtmlEntities(joined));
}

function buildMatchingParenMap(s) {
  const matchingParen = new Map();
  const destEndAtSpace = new Map();
  let stack = [];
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && !/\s/.test(s[i + 1])) {
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (stack.length > 0) {
        destEndAtSpace.set(stack[stack.length - 1], i);
        stack = [];
      }
      continue;
    }
    if (ch === '(') {
      stack.push(i);
    } else if (ch === ')' && stack.length > 0) {
      const openIdx = stack.pop();
      matchingParen.set(openIdx, i);
    }
  }
  return { matchingParen, destEndAtSpace };
}

const MD_ESCAPE_ENTITY_RE =
  /^\\(&amp;|&quot;|&#39;|&lt;|&gt;|[!#$%()*+,\-./:;=?@[\\\]^_`{|}~])/;
const MD_INLINE_ENTITY_RE =
  /^(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/;

function decodeMdNumericEntity(cp) {
  if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\uFFFD';
  if (cp >= 0xe000 && cp <= 0xe002) return escapeSentinels(String.fromCodePoint(cp));
  return String.fromCodePoint(cp);
}

function decodeMdEntityParts(dec, hex, named) {
  if (dec !== undefined) return decodeMdNumericEntity(Number.parseInt(dec, 10));
  if (hex !== undefined) return decodeMdNumericEntity(Number.parseInt(hex, 16));
  if (named !== undefined) return HTML5_NAMED_ENTITIES[named] ?? null;
  return null;
}

const MD_UNESCAPE_PASS_RE =
  /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])|&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g;

function unescapeMdHtmlText(str) {
  const raw = unescapeHtmlEntities(str);
  if (!raw.includes('\\') && !raw.includes('&')) return raw;
  return raw.replace(MD_UNESCAPE_PASS_RE, (match, escaped, dec, hex, named) => {
    if (escaped !== undefined) return escaped;
    return decodeMdEntityParts(dec, hex, named) ?? match;
  });
}

function hasSafeDecodedScheme(s, start, end) {
  let pos = start;
  let prefix = '';
  while (pos < end && prefix.length < 7) {
    let ch = '';
    const c = s[pos];
    if (c === '\\' && pos + 1 < end) {
      const escMatch = s.slice(pos, Math.min(end, pos + 7)).match(MD_ESCAPE_ENTITY_RE);
      if (escMatch) {
        ch = HTML_ENTITY_MAP[escMatch[1]] ?? escMatch[1];
        pos += escMatch[0].length;
      } else {
        ch = c;
        pos += 1;
      }
    } else if (c === '&') {
      if (s.startsWith('&amp;', pos) && pos + 5 <= end) {
        const entMatch = s.slice(pos + 5, Math.min(end, pos + 40)).match(MD_INLINE_ENTITY_RE);
        if (entMatch) {
          const decoded = decodeMdEntityParts(entMatch[1], entMatch[2], entMatch[3]);
          if (decoded !== null) {
            ch = decoded;
            pos += 5 + entMatch[0].length;
          } else {
            ch = '&';
            pos += 5;
          }
        } else {
          ch = '&';
          pos += 5;
        }
      } else if (s.startsWith('&lt;', pos) && pos + 4 <= end) {
        ch = '<';
        pos += 4;
      } else if (s.startsWith('&gt;', pos) && pos + 4 <= end) {
        ch = '>';
        pos += 4;
      } else if (s.startsWith('&quot;', pos) && pos + 6 <= end) {
        ch = '"';
        pos += 6;
      } else if (s.startsWith('&#39;', pos) && pos + 5 <= end) {
        ch = "'";
        pos += 5;
      } else {
        ch = c;
        pos += 1;
      }
    } else {
      ch = c;
      pos += 1;
    }
    prefix += ch.toLowerCase();
    if (
      prefix.startsWith('http:') ||
      prefix.startsWith('https:') ||
      prefix.startsWith('mailto:') ||
      prefix.startsWith('tel:')
    ) {
      return true;
    }
    if (
      !'https:'.startsWith(prefix) &&
      !'http:'.startsWith(prefix) &&
      !'mailto:'.startsWith(prefix) &&
      !'tel:'.startsWith(prefix)
    ) {
      return false;
    }
  }
  return false;
}

function buildBacktickIndex(s) {
  const byLen = new Map();
  const cursor = new Map();
  let i = 0;
  while (i < s.length) {
    if (s[i] === '\uE000') {
      const end = s.indexOf('\uE001', i);
      i = end >= 0 ? end + 1 : s.length;
      continue;
    }
    if (s[i] === '`') {
      let end = i;
      while (end < s.length && s[end] === '`') end += 1;
      const len = end - i;
      let list = byLen.get(len);
      if (!list) {
        list = [];
        byLen.set(len, list);
        cursor.set(len, 0);
      }
      list.push(i);
      i = end;
      continue;
    }
    i += 1;
  }
  return { byLen, cursor };
}

function nextBacktickRun(btIndex, tickLen, afterPos) {
  const list = btIndex.byLen.get(tickLen);
  if (!list) return -1;
  let c = btIndex.cursor.get(tickLen) ?? 0;
  while (c < list.length && list[c] < afterPos) c += 1;
  btIndex.cursor.set(tickLen, c);
  return c < list.length ? list[c] : -1;
}

/**
 * Single-pass left-to-right CommonMark inline scanner for escapes, backtick
 * code spans (via indexed run lengths), autolinks, and [label](url "title")
 * links (via an open-bracket stack) so nested link candidates never select the
 * wrong destination and speculative lookahead never poisons code span matching.
 */
const COMMONMARK_EMAIL_AUTOLINK_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function extractMarkdownInlineTokens(
  s,
  pushMd,
  renderLink,
  {
    allowLinks = true,
    onLinkPlaceholder = null,
    onEscapePlaceholder = null
  } = {}
) {
  const hasBacktick = s.includes('`');
  const hasBackslash = s.includes('\\');
  const hasLinkCandidate = allowLinks && s.includes('](') && s.includes(')');
  const hasAutolink = allowLinks && s.includes('&lt;') && s.includes('&gt;');
  const ampIdx = s.indexOf('&amp;');
  const hasEntity = ampIdx !== -1 && s.indexOf(';', ampIdx + 5) !== -1;
  if (!hasBacktick && !hasBackslash && !hasLinkCandidate && !hasAutolink && !hasEntity) return s;

  const btIndex = hasBacktick ? buildBacktickIndex(s) : null;
  const findCodeSpanEnd = btIndex
    ? (startIdx) => {
        let openEnd = startIdx;
        while (openEnd < s.length && s[openEnd] === '`') openEnd += 1;
        const list = btIndex.byLen.get(openEnd - startIdx);
        if (!list) return -1;
        const closeStart = firstIndexInRange(list, openEnd, s.length);
        return closeStart !== -1 ? closeStart + (openEnd - startIdx) : -1;
      }
    : null;
  let matchedBrackets = null;
  const getMatchedBrackets = () =>
    (matchedBrackets ??= buildMatchedBracketIndices(s, {
      respectMarkdownEscapes: true,
      findCodeSpanEnd
    }));
  const parenMaps = hasLinkCandidate ? buildMatchingParenMap(s) : null;
  const noTitleBefore = new Map();
  let noAngleDestBefore = -1;
  const openBrackets = [];
  const activeLinkOpeners = [];
  const deactivateLinkOpeners = () => {
    while (activeLinkOpeners.length > 0) {
      activeLinkOpeners.pop().active = false;
    }
  };
  const parts = [];
  let bareUrlEnd = -1;
  let lastTokenChar = '';
  let lastTokenEnd = -1;
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    if (ch === '\uE000') {
      const end = s.indexOf('\uE001', i);
      const nextIdx = end >= 0 ? end + 1 : s.length;
      parts.push(s.slice(i, nextIdx));
      i = nextIdx;
      continue;
    }
    if (ch === '\\' && i + 1 < s.length) {
      const escMatch = s.slice(i, i + 7).match(MD_ESCAPE_ENTITY_RE);
      if (escMatch) {
        const tok = escMatch[1];
        const lit = HTML_ENTITY_MAP[tok] ?? tok;
        parts.push(pushMd(tok, lit, lit));
        if (onEscapePlaceholder) onEscapePlaceholder(lit);
        lastTokenChar = lit;
        lastTokenEnd = i + escMatch[0].length;
        i += escMatch[0].length;
        continue;
      }
      parts.push(ch);
      i += 1;
      continue;
    }
    if (ch === '`') {
      let openEnd = i;
      while (openEnd < s.length && s[openEnd] === '`') openEnd += 1;
      const tickLen = openEnd - i;
      const closeStart = btIndex ? nextBacktickRun(btIndex, tickLen, openEnd) : -1;
      if (closeStart !== -1) {
        let code = s.slice(openEnd, closeStart).replace(/\n/g, ' ');
        if (
          code.length >= 2 &&
          code.startsWith(' ') &&
          code.endsWith(' ') &&
          code.trim().length > 0
        ) {
          code = code.slice(1, -1);
        }
        const html = `<code class="sk-code">${code}</code>`;
        const unescaped = unescapeHtmlEntities(code);
        const fence = '`'.repeat(tickLen);
        parts.push(pushMd(html, unescaped, `${fence}${unescaped}${fence}`));
        i = closeStart + tickLen;
        continue;
      }
      parts.push(s.slice(i, openEnd));
      i = openEnd;
      continue;
    }
    if (allowLinks && ch === '&' && s.startsWith('&lt;', i)) {
      let k = i + 4;
      while (k < s.length) {
        const ac = s[k];
        if (/\s/.test(ac) || ac === '\uE000') break;
        if (ac === '&' && (s.startsWith('&lt;', k) || s.startsWith('&gt;', k))) break;
        k += 1;
      }
      if (k > i + 4 && s.startsWith('&gt;', k)) {
        const rawAuto = s.slice(i + 4, k);
        const decodedAuto = unescapeEntitiesForUrl(rawAuto);
        let autoUrl = null;
        let autoDisplay = null;
        if (isSafeUrl(decodedAuto) && !/^https?:\/\/$/i.test(decodedAuto)) {
          autoUrl = decodedAuto;
          autoDisplay = decodedAuto.replace(/^mailto:/i, '');
        } else if (COMMONMARK_EMAIL_AUTOLINK_RE.test(decodedAuto)) {
          const atIdx = decodedAuto.indexOf('@');
          const encodedLocal = encodeURIComponent(decodedAuto.slice(0, atIdx)).replace(/%2B/g, '+');
          autoUrl = `mailto:${encodedLocal}${decodedAuto.slice(atIdx)}`;
          autoDisplay = decodedAuto;
        }
        if (autoUrl !== null) {
          const html = `<a class="sk-link" href="${escapeHtml(autoUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(autoDisplay)}</a>`;
          parts.push(pushMd(html, autoDisplay, `<${autoDisplay}>`));
          if (onLinkPlaceholder) onLinkPlaceholder(escapeHtml(autoDisplay));
          deactivateLinkOpeners();
          i = k + 4;
          continue;
        }
      }
    }
    if (hasEntity && ch === '&' && s.startsWith('&amp;', i)) {
      const entMatch = s.slice(i + 5, i + 40).match(MD_INLINE_ENTITY_RE);
      if (entMatch) {
        const decoded = decodeMdEntityParts(entMatch[1], entMatch[2], entMatch[3]);
        if (decoded !== null) {
          parts.push(pushMd(escapeHtml(decoded), decoded, '&;'));
          if (onEscapePlaceholder) onEscapePlaceholder(decoded);
          lastTokenChar = decoded;
          lastTokenEnd = i + 5 + entMatch[0].length;
          i += 5 + entMatch[0].length;
          continue;
        }
      }
    }
    if (hasLinkCandidate && i >= bareUrlEnd && startsWithHttpScheme(s, i)) {
      const prev = i === lastTokenEnd ? lastTokenChar : charBefore(s, i);
      if (i === 0 || BARE_URL_BOUNDARY_RE.test(prev)) {
        const end = scanBareUrlEnd(s, i, prev, {
          stopAtUnmatchedBracket: openBrackets.length > 0,
          respectMarkdownEscapes: true,
          findCodeSpanEnd,
          getMatchedBrackets
        });
        const { url } = trimTrailingUrlPunct(s.slice(i, end), null, {
          respectMarkdownEscapes: true,
          keepBalancedRawBrackets: openBrackets.length > 0
        });
        const cleanUrl = unescapeEntitiesForUrl(url);
        if (isSafeUrl(cleanUrl) && !/^https?:\/\/$/i.test(cleanUrl)) {
          bareUrlEnd = i + url.length;
        }
      }
    }
    if (allowLinks && ch === '!' && s[i + 1] === '[') {
      const entryBareUrlEnd = i < bareUrlEnd ? bareUrlEnd : -1;
      openBrackets.push({ partIdx: parts.length, active: true, isImage: true, bareUrlEnd: entryBareUrlEnd });
      parts.push('![');
      i += 2;
      continue;
    }
    if (allowLinks && ch === '[') {
      const entryBareUrlEnd = i < bareUrlEnd ? bareUrlEnd : -1;
      const entry = { partIdx: parts.length, active: true, isImage: false, bareUrlEnd: entryBareUrlEnd };
      openBrackets.push(entry);
      activeLinkOpeners.push(entry);
      parts.push('[');
      i += 1;
      continue;
    }
    if (allowLinks && ch === ']' && openBrackets.length > 0) {
      if (i < bareUrlEnd) {
        if (openBrackets[openBrackets.length - 1].bareUrlEnd === bareUrlEnd) {
          openBrackets.pop();
        }
        parts.push(']');
        i += 1;
        continue;
      }
      const opener = openBrackets.pop();
      if (opener.active && s[i + 1] === '(' && parenMaps) {
        const sep = i;
        let cur = sep + 2;
        while (cur < s.length && (s[cur] === ' ' || s[cur] === '\t' || s[cur] === '\n')) cur += 1;

        let urlStart = -1;
        let urlEnd = -1;
        let afterDest = -1;
        let closeParen = -1;

        if (s.startsWith('&lt;', cur)) {
          if (cur >= noAngleDestBefore) {
            let k = cur + 4;
            let stoppedAtLt = false;
            while (k < s.length) {
              const dc = s[k];
              if (dc === '\n' || dc === '\r') break;
              if (dc === '\\') {
                if (s.startsWith('&lt;', k + 1) || s.startsWith('&gt;', k + 1)) {
                  k += 5;
                  continue;
                }
                if (k + 1 < s.length && s[k + 1] !== '\n' && s[k + 1] !== '\r') {
                  k += 2;
                  continue;
                }
              }
              if (dc === '&') {
                if (s.startsWith('&lt;', k)) {
                  stoppedAtLt = true;
                  break;
                }
                if (s.startsWith('&gt;', k)) break;
              }
              k += 1;
            }
            if (s.startsWith('&gt;', k)) {
              urlStart = cur + 4;
              urlEnd = k;
              afterDest = k + 4;
            } else if (!stoppedAtLt) {
              noAngleDestBefore = k;
            }
          }
        } else if (cur < s.length && s[cur] !== ')') {
          if (cur === sep + 2) {
            if (parenMaps.matchingParen.has(sep + 1)) {
              const cp = parenMaps.matchingParen.get(sep + 1);
              if (cp > cur) {
                urlStart = cur;
                urlEnd = cp;
                closeParen = cp;
              }
            } else if (parenMaps.destEndAtSpace.has(sep + 1)) {
              afterDest = parenMaps.destEndAtSpace.get(sep + 1);
              urlStart = cur;
              urlEnd = afterDest;
            }
          } else {
            let k = cur;
            let parenDepth = 0;
            while (k < s.length && !/\s/.test(s[k])) {
              if (s[k] === '\\' && k + 1 < s.length && !/\s/.test(s[k + 1])) {
                k += 2;
                continue;
              }
              if (s[k] === '(') {
                parenDepth += 1;
              } else if (s[k] === ')') {
                if (parenDepth === 0) break;
                parenDepth -= 1;
              }
              k += 1;
            }
            if (k > cur) {
              if (s[k] === ')' && parenDepth === 0) {
                urlStart = cur;
                urlEnd = k;
                closeParen = k;
              } else if (k < s.length && /\s/.test(s[k]) && parenDepth === 0) {
                urlStart = cur;
                urlEnd = k;
                afterDest = k;
              }
            }
          }
        }
        let rawUrl = '';
        if (urlEnd > urlStart && hasSafeDecodedScheme(s, urlStart, urlEnd)) {
          rawUrl = s.slice(urlStart, urlEnd);
        } else {
          afterDest = -1;
          closeParen = -1;
        }

        let rawTitle = '';
        if (rawUrl.length > 0 && closeParen === -1 && afterDest !== -1) {
          let tPos = afterDest;
          while (tPos < s.length && (s[tPos] === ' ' || s[tPos] === '\t' || s[tPos] === '\n')) tPos += 1;
          if (s[tPos] === ')') {
            closeParen = tPos;
          } else if (tPos > afterDest) {
            let openTok = '';
            let closeTok = '';
            if (s.startsWith('&quot;', tPos)) {
              openTok = '&quot;';
              closeTok = '&quot;';
            } else if (s.startsWith('&#39;', tPos)) {
              openTok = '&#39;';
              closeTok = '&#39;';
            } else if (s[tPos] === '(') {
              openTok = '(';
              closeTok = ')';
            }
            if (openTok) {
              const skipEnd = noTitleBefore.get(closeTok) ?? -1;
              if (tPos >= skipEnd) {
                const titleStart = tPos + openTok.length;
                let t = titleStart;
                let titleEnd = -1;
                let invalidTitle = false;
                while (t < s.length) {
                  if (s[t] === '\\') {
                    if (s.startsWith('&quot;', t + 1)) {
                      t += 7;
                      continue;
                    }
                    if (s.startsWith('&#39;', t + 1)) {
                      t += 6;
                      continue;
                    }
                    if (s.startsWith('&lt;', t + 1) || s.startsWith('&gt;', t + 1)) {
                      t += 5;
                      continue;
                    }
                    if (t + 1 < s.length) {
                      t += 2;
                      continue;
                    }
                  }
                  if (openTok === '(' && s[t] === '(') {
                    invalidTitle = true;
                    break;
                  }
                  if (s.startsWith(closeTok, t)) {
                    titleEnd = t;
                    break;
                  }
                  t += 1;
                }
                if (titleEnd !== -1 && !invalidTitle) {
                  let afterTitle = titleEnd + closeTok.length;
                  while (
                    afterTitle < s.length &&
                    (s[afterTitle] === ' ' || s[afterTitle] === '\t' || s[afterTitle] === '\n')
                  ) {
                    afterTitle += 1;
                  }
                  if (s[afterTitle] === ')') {
                    rawTitle = s.slice(titleStart, titleEnd);
                    closeParen = afterTitle;
                  }
                } else if (titleEnd === -1 && !invalidTitle) {
                  noTitleBefore.set(closeTok, s.length);
                }
              }
            }
          }
        }

        if (closeParen !== -1 && rawUrl.length > 0) {
          const tokenizedLabel = parts.slice(opener.partIdx + 1).join('');
          const replacement = renderLink(tokenizedLabel, rawUrl, rawTitle, {
            isImage: opener.isImage
          });
          if (replacement !== null) {
            parts.length = opener.partIdx;
            parts.push(replacement);
            if (!opener.isImage) deactivateLinkOpeners();
            i = closeParen + 1;
            continue;
          }
        }
      }
      parts.push(']');
      i += 1;
      continue;
    }
    parts.push(ch);
    i += 1;
  }

  return parts.join('');
}

/**
 * CommonMark fenced code block opener/closer helpers and GFM table helpers.
 */
function stripIndentUpTo3Cols(line, baseCol = 0) {
  let pos = 0;
  let col = baseCol;
  while (pos < line.length) {
    const ch = line[pos];
    if (ch === ' ') {
      col += 1;
      pos += 1;
    } else if (ch === '\t') {
      col += 4 - (col % 4);
      pos += 1;
    } else {
      break;
    }
    if (col - baseCol > 3) return null;
  }
  return { rest: line.slice(pos), indentCols: col - baseCol, col };
}

function matchFenceOpen(line, baseCol = 0) {
  const info = stripIndentUpTo3Cols(line, baseCol);
  if (!info) return null;
  const rest = info.rest;
  const ch = rest[0];
  if (ch !== '`' && ch !== '~') return null;
  let len = 0;
  while (len < rest.length && rest[len] === ch) len += 1;
  if (len < 3) return null;
  if (ch === '`' && rest.indexOf('`', len) !== -1) return null;
  return { char: ch, len };
}

function isFenceClose(line, fence, baseCol = 0) {
  if (!fence) return false;
  const info = stripIndentUpTo3Cols(line, baseCol);
  if (!info) return false;
  const re =
    fence.char === '~'
      ? /^(~{3,})[ \t]*$/
      : /^(`{3,})[ \t]*$/;
  const m = info.rest.match(re);
  return Boolean(m && m[1].length >= fence.len);
}

function findBareUrlRanges(s, mdEscapeChars = null) {
  if (!/https?:\/\//i.test(s)) return [];
  const ranges = [];
  let matchedBrackets = null;
  const getMatchedBrackets = () =>
    (matchedBrackets ??= buildMatchedBracketIndices(s, { mdEscapeChars }));
  let pos = 0;

  while (pos < s.length) {
    if (s[pos] === '\uE000') {
      const end = s.indexOf('\uE001', pos);
      pos = end >= 0 ? end + 1 : s.length;
      continue;
    }
    if (startsWithHttpScheme(s, pos)) {
      let prev = charBefore(s, pos);
      if (mdEscapeChars && pos > 0 && s[pos - 1] === '\uE001') {
        const start = s.lastIndexOf('\uE000', pos - 1);
        if (start !== -1 && s.startsWith('\uE000MD', start)) {
          const escChar = mdEscapeChars.get(Number(s.slice(start + 3, pos - 1)));
          if (escChar !== undefined) prev = escChar;
        }
      }
      const atBoundary =
        pos === 0 || BARE_URL_BOUNDARY_RE.test(prev);
      if (atBoundary) {
        const end = scanBareUrlEnd(s, pos, prev, { getMatchedBrackets, mdEscapeChars });
        const rawUrl = s.slice(pos, end);
        const { url } = trimTrailingUrlPunct(rawUrl, mdEscapeChars);
        const cleanUrl = unescapeEntitiesForUrl(url);
        if (isSafeUrl(cleanUrl) && !/^https?:\/\/$/i.test(cleanUrl)) {
          ranges.push({
            start: pos,
            end: pos + url.length,
            startTokenIdx: -1,
            unlocked: false
          });
        }
        pos = end;
        continue;
      }
    }
    pos += 1;
  }

  return ranges;
}

function buildUrlContainerMatch(s, start, end, mdEscapeChars) {
  const closeOf = new Map();
  const openOf = new Map();
  const pStack = [];
  const bStack = [];
  const cStack = [];
  let k = start;
  while (k < end) {
    let ch = s[k];
    let nextK = k + 1;
    if (ch === '\uE000') {
      const close = s.indexOf('\uE001', k + 1);
      nextK = close >= 0 ? Math.min(close + 1, end) : end;
      ch = '';
      if (mdEscapeChars && close > k + 3 && s.startsWith('\uE000MD', k)) {
        const esc = mdEscapeChars.get(Number(s.slice(k + 3, close)));
        if (esc !== undefined) ch = esc;
      }
    }
    if (ch === '(') pStack.push(k);
    else if (ch === ')' && pStack.length > 0) {
      const o = pStack.pop();
      closeOf.set(o, k);
      openOf.set(k, o);
    } else if (ch === '[') bStack.push(k);
    else if (ch === ']' && bStack.length > 0) {
      const o = bStack.pop();
      closeOf.set(o, k);
      openOf.set(k, o);
    } else if (ch === '{') cStack.push(k);
    else if (ch === '}' && cStack.length > 0) {
      const o = cStack.pop();
      closeOf.set(o, k);
      openOf.set(k, o);
    }
    k = nextK;
  }
  return { closeOf, openOf };
}

function parseMarkdownTableAlignments(line) {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes('-')) return null;
  for (let k = 0; k < trimmed.length; k += 1) {
    const ch = trimmed[k];
    if (ch !== '|' && ch !== ':' && ch !== '-' && ch !== ' ' && ch !== '\t') {
      return null;
    }
  }
  const hasLeading = trimmed.startsWith('|');
  const hasTrailing = trimmed.endsWith('|');
  let inner = trimmed;
  if (hasLeading) inner = inner.slice(1);
  if (hasTrailing && inner.length > 0) inner = inner.slice(0, -1);
  const parts = inner.split('|');
  if (parts.length === 1 && !hasLeading && !hasTrailing) return null;
  const alignments = [];
  for (const part of parts) {
    const cell = part.trim();
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    alignments.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
  }
  return alignments;
}

function parseMarkdownTableSeparator(line) {
  const alignments = parseMarkdownTableAlignments(line);
  return alignments ? alignments.length : 0;
}

function measureLeadingIndentCols(ln, baseCol = 0) {
  let col = baseCol;
  for (let k = 0; k < ln.length; k += 1) {
    const ch = ln[k];
    if (ch === ' ') col += 1;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col - baseCol;
}

function dedentMarkdownByCols(ln, baseCol, minCols) {
  let col = baseCol;
  let consumed = 0;
  let k = 0;
  while (k < ln.length && consumed < minCols) {
    const ch = ln[k];
    if (ch === ' ') {
      col += 1;
      consumed += 1;
      k += 1;
    } else if (ch === '\t') {
      const tabWidth = 4 - (col % 4);
      if (consumed + tabWidth > minCols) {
        const remain = consumed + tabWidth - minCols;
        return { text: `${' '.repeat(remain)}${ln.slice(k + 1)}`, col: col + (minCols - consumed) };
      }
      col += tabWidth;
      consumed += tabWidth;
      k += 1;
    } else {
      break;
    }
  }
  return { text: ln.slice(k), col };
}

function splitMarkdownTableRow(ln) {
  const cells = [];
  let cell = '';
  let pos = 0;
  let sawLeadingPipe = false;
  let endedWithPipe = false;
  let onlySpaceSoFar = true;

  while (pos < ln.length) {
    const ch = ln[pos];
    if (ch === '\\' && pos + 1 < ln.length && ln[pos + 1] === '|') {
      cell += '|';
      onlySpaceSoFar = false;
      endedWithPipe = false;
      pos += 2;
      continue;
    }
    if (ch === '|') {
      if (onlySpaceSoFar) {
        sawLeadingPipe = true;
        onlySpaceSoFar = false;
      } else {
        cells.push(cell);
      }
      cell = '';
      endedWithPipe = true;
      pos += 1;
      continue;
    }
    if (ch !== ' ' && ch !== '\t') {
      onlySpaceSoFar = false;
      endedWithPipe = false;
    }
    cell += ch;
    pos += 1;
  }
  if (!endedWithPipe || cell.trim().length > 0) {
    cells.push(cell);
  }
  if (cells.length === 0 && sawLeadingPipe) return [''];
  return cells.map((c) => c.trim());
}

function isIndentedCodeLine(ln, baseCol = 0) {
  return ln.trim() !== '' && measureLeadingIndentCols(ln, baseCol) >= 4;
}

/**
 * Single-pass post-emphasis reconciliation: restores any trailing candidate
 * [*_~] characters right after a bare URL placeholder that were NOT consumed
 * by emphasis parsing back into the URL itself.
 */
function reconcileBareUrlTails(str, urlMeta, markerPrefix, renderFinalUrl) {
  if (urlMeta.size === 0 || !str.includes(markerPrefix)) return str;
  const prefixLen = markerPrefix.length;
  let out = '';
  let pos = 0;

  while (pos < str.length) {
    const hit = str.indexOf(markerPrefix, pos);
    if (hit === -1) {
      out += str.slice(pos);
      break;
    }
    const close = str.indexOf('\uE001', hit + prefixLen);
    if (close === -1) {
      out += str.slice(pos);
      break;
    }
    const idx = Number(str.slice(hit + prefixLen, close));
    const meta = urlMeta.get(idx);
    if (!meta) {
      out += str.slice(pos, close + 1);
      pos = close + 1;
      continue;
    }
    out += str.slice(pos, hit);
    const after = close + 1;
    const innerPunct = meta.innerPunct || '';
    if (innerPunct) {
      const punctEnd = after + innerPunct.length;
      if (str.startsWith(innerPunct, after)) {
        let k = 0;
        while (k < meta.candDelim.length && str[punctEnd + k] === meta.candDelim[k]) {
          k += 1;
        }
        if (k > 0) {
          out += renderFinalUrl(meta.baseUrl + innerPunct + meta.candDelim.slice(0, k));
          pos = punctEnd + k;
          continue;
        }
      }
      out += renderFinalUrl(meta.baseUrl);
      pos = after;
      continue;
    }
    let k = 0;
    while (k < meta.candDelim.length && str[after + k] === meta.candDelim[k]) {
      k += 1;
    }
    out += renderFinalUrl(meta.baseUrl + meta.candDelim.slice(0, k));
    pos = after + k;
  }

  return out;
}

function unescapeHtmlEntities(str) {
  return String(str ?? '').replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => HTML_ENTITY_MAP[m]);
}

function resolvePlaceholders(str, table, pattern) {
  if (!str || !str.includes('\uE000')) return str;
  const out = [];
  const stack = [{ s: str, pos: 0 }];
  const expandedIds = new Set();
  const re = new RegExp(pattern.source, 'g');
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    re.lastIndex = frame.pos;
    const m = re.exec(frame.s);
    if (!m) {
      if (frame.pos < frame.s.length) out.push(frame.s.slice(frame.pos));
      stack.pop();
      continue;
    }
    if (m.index > frame.pos) {
      out.push(frame.s.slice(frame.pos, m.index));
    }
    frame.pos = re.lastIndex;
    const id = Number(m[1]);
    if (expandedIds.has(id)) continue;
    expandedIds.add(id);
    const repl = table[id] ?? '';
    if (repl) {
      if (repl.includes('\uE000')) {
        stack.push({ s: repl, pos: 0 });
      } else {
        out.push(repl);
      }
    }
  }
  return out.join('');
}

function resolvePlainText(str, plainPlaceholders, pattern) {
  // Strip outer HTML markup and decode entities ONCE before restoring literal plain placeholders
  const stripped = unescapeHtmlEntities(String(str ?? '').replace(/<[^>]+>/g, ''));
  return resolvePlaceholders(stripped, plainPlaceholders, pattern);
}

function isWsChar(str, idx) {
  const code = str.charCodeAt(idx);
  return code === 32 || (code >= 9 && code <= 13) || (code > 127 && /\s/.test(str[idx]));
}

function sliceCodePointSafe(str, limit) {
  if (limit <= 0) return '';
  if (str.length <= limit) return str;
  let cut = limit;
  const prevCode = str.charCodeAt(cut - 1);
  if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
    cut += 1;
  }
  return str.slice(0, cut);
}

function collapseSampleChunk(str, maxLen = 128) {
  let out = '';
  let inWs = false;
  let i = 0;
  while (i < str.length && out.length < maxLen) {
    if (isWsChar(str, i)) {
      if (!inWs) {
        out += ' ';
        inWs = true;
      }
      i += 1;
      continue;
    }
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      out += str.slice(i, i + 2);
      i += 2;
    } else {
      out += str[i];
      i += 1;
    }
    inWs = false;
  }
  return out;
}

function collapseHtmlTextBounded(str, start, end, maxLen = 128) {
  let out = '';
  let inWs = false;
  let i = start;
  while (i < end && out.length < maxLen) {
    if (isWsChar(str, i)) {
      if (!inWs) {
        out += ' ';
        inWs = true;
      }
      i += 1;
      continue;
    }
    if (str[i] === '&') {
      let semi = -1;
      for (let j = i + 1; j < end && j <= i + 6; j += 1) {
        if (str[j] === ';') {
          semi = j;
          break;
        }
      }
      if (semi !== -1) {
        const decoded = HTML_ENTITY_MAP[str.slice(i, semi + 1)];
        if (decoded !== undefined) {
          out += decoded;
          inWs = false;
          i = semi + 1;
          continue;
        }
      }
    }
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      out += str.slice(i, i + 2);
      i += 2;
    } else {
      out += str[i];
      i += 1;
    }
    inWs = false;
  }
  return out;
}

function resolvePlainTextBounded(str, plainPlaceholders, _pattern, maxLen = 128) {
  const noTags = String(str ?? '').replace(/<[^>]+>/g, '');
  let out = '';
  let inWs = false;

  const pushCollapsed = (chunk) => {
    let k = 0;
    while (k < chunk.length && out.length < maxLen) {
      if (isWsChar(chunk, k)) {
        if (!inWs) {
          out += ' ';
          inWs = true;
        }
        k += 1;
        continue;
      }
      const code = chunk.charCodeAt(k);
      if (code >= 0xd800 && code <= 0xdbff && k + 1 < chunk.length) {
        out += chunk.slice(k, k + 2);
        k += 2;
      } else {
        out += chunk[k];
        k += 1;
      }
      inWs = false;
    }
  };

  const walk = (s, depth) => {
    let i = 0;
    while (i < s.length && out.length < maxLen) {
      const ch = s[i];
      if (ch === '\uE000' && depth < 6) {
        let close = -1;
        for (let j = i + 1; j < s.length && j <= i + 32; j += 1) {
          if (s[j] === '\uE001') {
            close = j;
            break;
          }
        }
        if (close !== -1) {
          const inner = s.slice(i + 1, close);
          const m = inner.match(/^(?:MD|MDBLOCK|BLOCK|INLINE|TOKEN|URL|FMT|EMOJI)(\d+)$/);
          if (m) {
            const repl = plainPlaceholders[Number(m[1])] ?? '';
            if (repl) {
              if (repl.includes('\uE000')) {
                walk(repl, depth + 1);
              } else {
                pushCollapsed(repl);
              }
            }
            i = close + 1;
            continue;
          }
        }
      }
      if (isWsChar(s, i)) {
        if (!inWs) {
          out += ' ';
          inWs = true;
        }
        i += 1;
        continue;
      }
      if (ch === '&' && depth === 0) {
        let semi = -1;
        for (let j = i + 1; j < s.length && j <= i + 6; j += 1) {
          if (s[j] === ';') {
            semi = j;
            break;
          }
        }
        if (semi !== -1) {
          const ent = s.slice(i, semi + 1);
          const decoded = HTML_ENTITY_MAP[ent];
          if (decoded !== undefined) {
            out += decoded;
            inWs = false;
            i = semi + 1;
            continue;
          }
        }
      }
      const code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        out += s.slice(i, i + 2);
        i += 2;
      } else {
        out += ch;
        i += 1;
      }
      inWs = false;
    }
  };

  walk(noTags, 0);
  return out;
}

function trimTrailingUnicodeEmojiEnd(s, end, minPos = 0) {
  while (end > minPos) {
    if (isWsChar(s, end - 1)) {
      end -= 1;
      continue;
    }
    if (s.charCodeAt(end - 1) === 0x20e3) {
      let p = end - 1;
      if (p > minPos && s.charCodeAt(p - 1) === 0xfe0f) p -= 1;
      if (p > minPos && /[#*0-9]/.test(s[p - 1])) {
        end = p - 1;
        continue;
      }
      break;
    }
    const cp = lastCodePoint(s, end);
    const cpStart = end - cp.length;
    if (cpStart < minPos) break;
    if (cp.codePointAt(0) === 0xe007f) {
      let p = cpStart;
      let tagCount = 0;
      while (p > minPos) {
        const prevCp = lastCodePoint(s, p);
        const prevStart = p - prevCp.length;
        const code = prevCp.codePointAt(0);
        if (prevStart >= minPos && code >= 0xe0020 && code <= 0xe007e) {
          p = prevStart;
          tagCount += 1;
        } else {
          break;
        }
      }
      if (tagCount > 0 && p > minPos) {
        const flagCp = lastCodePoint(s, p);
        if (p - flagCp.length >= minPos && flagCp.codePointAt(0) === 0x1f3f4) {
          end = p - flagCp.length;
          continue;
        }
      }
      break;
    }
    if (REGIONAL_INDICATOR_RE.test(cp)) {
      let runStart = cpStart;
      let runCount = 1;
      while (runStart > minPos) {
        const prevCp = lastCodePoint(s, runStart);
        const prevStart = runStart - prevCp.length;
        if (prevStart >= minPos && REGIONAL_INDICATOR_RE.test(prevCp)) {
          runStart = prevStart;
          runCount += 1;
        } else {
          break;
        }
      }
      if (runCount % 2 === 0) {
        end = runStart;
        continue;
      }
      break;
    }
    if (EDGE_SINGLE_EMOJI_CP_RE.test(cp)) {
      end = cpStart;
      continue;
    }
    break;
  }
  return end;
}

export function trimEdgeEmoji(str) {
  const s = String(str ?? '');
  STICKY_DECORATIVE_RE.lastIndex = 0;
  const start = STICKY_DECORATIVE_RE.test(s) ? STICKY_DECORATIVE_RE.lastIndex : 0;
  if (start >= s.length) return '';
  const end = trimTrailingUnicodeEmojiEnd(s, s.length, start);
  return s.slice(start, end);
}

function stripDecorativeEmoji(str) {
  return str
    .replace(INLINE_EMOJI_SPAN_RE, ' ')
    .replace(UNICODE_EMOJI_RE, ' ')
    .trim();
}

function renderSlackAngleTokenWithMeta(rawInner, rawPlaceholders) {
  const pipeIdx = rawInner.indexOf('|');
  const rawTarget = pipeIdx >= 0 ? rawInner.slice(0, pipeIdx) : rawInner;
  const rawLabel = pipeIdx >= 0 ? rawInner.slice(pipeIdx + 1) : null;
  const target = resolvePlaceholders(
    unescapeEntitiesForUrl(rawTarget),
    rawPlaceholders,
    MRKDWN_PLACEHOLDER_RE
  );
  const label =
    rawLabel !== null
      ? resolvePlaceholders(
          unescapeEntitiesForUrl(rawLabel),
          rawPlaceholders,
          MRKDWN_PLACEHOLDER_RE
        )
      : null;

  // Broadcast mentions: <!here>, <!channel>, <!everyone>
  if (target === '!here' || target === '!channel' || target === '!everyone') {
    const text = label ? label : `@${target.slice(1)}`;
    return { html: `<span class="sk-mention sk-mention-broadcast">${escapeHtml(text)}</span>`, plain: text };
  }

  // User group: <!subteam^S123|@eng>
  if (target.startsWith('!subteam^')) {
    const display = label || '@group';
    return { html: `<span class="sk-mention">${escapeHtml(display)}</span>`, plain: display };
  }

  // Date formatting: <!date^1392734382^{date_short_pretty}|fallback>
  if (target.startsWith('!date^')) {
    const parts = target.split('^');
    const ts = parts[1];
    const display = formatSlackDateToken(ts, label);
    return {
      html: `<span class="sk-date" title="Slack timestamp: ${escapeHtml(ts || '')}">${display}</span>`,
      plain: unescapeHtmlEntities(display)
    };
  }

  // User mention: <@U12345> or <@U12345|rico>
  if (/^@[UW][A-Z0-9]+$/i.test(target)) {
    const display = label ? `@${label.replace(/^@/, '')}` : target;
    return { html: `<span class="sk-mention">${escapeHtml(display)}</span>`, plain: display };
  }

  // Channel mention: <#C12345|general> or <#C12345>
  if (/^#[CG][A-Z0-9]+$/i.test(target)) {
    const display = label ? `#${label.replace(/^#/, '')}` : target;
    return { html: `<span class="sk-mention">${escapeHtml(display)}</span>`, plain: display };
  }

  // URL / mailto / tel
  if (isSafeUrl(target)) {
    const display =
      label !== null && label !== ''
        ? replaceEmojiShortcodesOutsideTags(escapeHtml(label))
        : escapeHtml(target.replace(/^mailto:/i, ''));
    const plain =
      label !== null && label !== ''
        ? unescapeHtmlEntities(display.replace(/<[^>]+>/g, ''))
        : target.replace(/^mailto:/i, '');
    return {
      html: `<a class="sk-link" href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer">${display}</a>`,
      plain
    };
  }

  return null;
}

const MRKDWN_PLACEHOLDER_RE = /\uE000(?:BLOCK|INLINE|TOKEN|URL|FMT|EMOJI)(\d+)\uE001/g;

function protectMrkdwnEmojiShortcodes(str, ctx) {
  const re = /:([a-z0-9_+-]+):(?::skin-tone-[2-6]:)?/gi;
  const firstUnderscoreIdx = str.indexOf('_');
  let out = '';
  let pos = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    const code = m[1];
    const key = code.toLowerCase();
    const isKnown = Object.hasOwn(EMOJI_MAP, key);
    const hasUnderscoreBefore = firstUnderscoreIdx !== -1 && firstUnderscoreIdx < m.index;
    const gluedToWord = m.index > 0 && !/[\s([{"'“‘—–*_~]/.test(str[m.index - 1]);
    const hasInternalDashItalic = /-_[^_]+_(?:-|$)/.test(code);
    const swallowsEdgeDelim = hasUnderscoreBefore && /^_|_$/.test(code) && !hasInternalDashItalic;
    const swallowsDashDelim =
      !isKnown && hasUnderscoreBefore && gluedToWord && /_-/.test(code) && !hasInternalDashItalic;
    if (swallowsEdgeDelim || swallowsDashDelim) {
      // Resume at the closing ':' so an adjacent valid shortcode (e.g. `_Build:prod_:rocket:`) still matches.
      re.lastIndex = m.index + code.length + 1;
      continue;
    }
    const emoji = isKnown ? EMOJI_MAP[key] : null;
    const html = emoji
      ? `<span class="sk-emoji" title=":${escapeHtml(code)}:">${emoji}</span>`
      : `<span class="sk-emoji-code">${m[0]}</span>`;
    const plain = emoji || m[0];
    const idx = ctx.placeholders.push(html) - 1;
    ctx.plainPlaceholders[idx] = plain;
    ctx.rawPlaceholders[idx] = m[0];
    out += str.slice(pos, m.index) + `\uE000EMOJI${idx}\uE001`;
    pos = re.lastIndex;
  }
  return pos === 0 ? str : out + str.slice(pos);
}

const STICKY_KNOWN_EMOJI_SPAN_RE = /<span class="sk-emoji"[^>]*>[^<]*<\/span>/y;
const STICKY_CUSTOM_EMOJI_SPAN_RE = /<span class="sk-emoji-code">[^<]*<\/span>/y;
const KNOWN_EMOJI_SPAN_FULL_RE = /^<span class="sk-emoji"[^>]*>[^<]*<\/span>$/;
const CUSTOM_EMOJI_SPAN_FULL_RE = /^<span class="sk-emoji-code">[^<]*<\/span>$/;

function resolveLabelPlainWithoutEdgeEmoji(rendered, ctx) {
  // Expand \uE000EMOJI placeholders into spans so all emoji tokens are handled uniformly
  const s = rendered.replace(/\uE000EMOJI(\d+)\uE001/g, (_, idx) => ctx.placeholders[Number(idx)] ?? '');
  // Trim mixed leading Unicode emoji and emoji spans in one monotonic O(N) pass
  let pos = 0;
  while (pos < s.length) {
    STICKY_DECORATIVE_RE.lastIndex = pos;
    if (STICKY_DECORATIVE_RE.test(s)) {
      pos = STICKY_DECORATIVE_RE.lastIndex;
      continue;
    }
    STICKY_KNOWN_EMOJI_SPAN_RE.lastIndex = pos;
    if (STICKY_KNOWN_EMOJI_SPAN_RE.test(s)) {
      pos = STICKY_KNOWN_EMOJI_SPAN_RE.lastIndex;
      continue;
    }
    STICKY_CUSTOM_EMOJI_SPAN_RE.lastIndex = pos;
    if (STICKY_CUSTOM_EMOJI_SPAN_RE.test(s)) {
      const after = STICKY_CUSTOM_EMOJI_SPAN_RE.lastIndex;
      const followedByEmojiOrBoundary =
        after === s.length ||
        /[\s:]/.test(s[after]) ||
        s.startsWith('<span class="sk-emoji', after) ||
        (() => {
          STICKY_DECORATIVE_RE.lastIndex = after;
          return STICKY_DECORATIVE_RE.test(s);
        })();
      if (followedByEmojiOrBoundary) {
        pos = after;
        continue;
      }
    }
    break;
  }
  // Trim mixed trailing Unicode emoji and emoji spans in one monotonic O(N) pass
  let end = s.length;
  while (end > pos) {
    const nextEnd = trimTrailingUnicodeEmojiEnd(s, end, pos);
    if (nextEnd < end) {
      end = nextEnd;
      continue;
    }
    if (end - pos < 7 || s.slice(end - 7, end) !== '</span>') break;
    const spanStart = s.lastIndexOf('<span ', end - 7);
    if (spanStart < pos) break;
    const span = s.slice(spanStart, end);
    if (KNOWN_EMOJI_SPAN_FULL_RE.test(span)) {
      end = spanStart;
      continue;
    }
    if (CUSTOM_EMOJI_SPAN_FULL_RE.test(span)) {
      let precededByEmojiOrBoundary =
        spanStart === pos ||
        /[\s:]/.test(s[spanStart - 1]) ||
        trimTrailingUnicodeEmojiEnd(s, spanStart, pos) < spanStart;
      if (
        !precededByEmojiOrBoundary &&
        spanStart - pos >= 7 &&
        s.slice(spanStart - 7, spanStart) === '</span>'
      ) {
        const prevSpanStart = s.lastIndexOf('<span ', spanStart - 7);
        if (prevSpanStart >= pos) {
          const prevSpan = s.slice(prevSpanStart, spanStart);
          precededByEmojiOrBoundary =
            KNOWN_EMOJI_SPAN_FULL_RE.test(prevSpan) || CUSTOM_EMOJI_SPAN_FULL_RE.test(prevSpan);
        }
      }
      if (precededByEmojiOrBoundary) {
        end = spanStart;
        continue;
      }
    }
    break;
  }
  const plain = resolvePlainText(s.slice(pos, end), ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
  return trimEdgeEmoji(plain);
}

function applyMrkdwnEmphasis(text, ctx, { inQuote = false } = {}) {
  let out = text;

  // Protect emoji shortcodes before emphasis matching so underscores inside :short_code: do not break pairing
  out = protectMrkdwnEmojiShortcodes(out, ctx);

  const pushFmt = (html, plain, kind, strippedPlain = null, spans = null) => {
    const idx = ctx.placeholders.push(html) - 1;
    ctx.plainPlaceholders[idx] = plain;
    ctx.rawPlaceholders[idx] = plain;
    ctx.fmtMeta.set(idx, { kind, plain, strippedPlain });
    if (spans && spans.length > 0) {
      ctx.fmtSpans.set(idx, spans);
    }
    return `\uE000FMT${idx}\uE001`;
  };

  const takeFmtSpansInOrder = (str) => {
    if (ctx.fmtSpans.size === 0 || !str.includes('\uE000FMT')) return [];
    const collected = [];
    for (const m of str.matchAll(/\uE000FMT(\d+)\uE001/g)) {
      const idx = Number(m[1]);
      const spans = ctx.fmtSpans.get(idx);
      if (spans) {
        ctx.fmtSpans.delete(idx);
        for (const sp of spans) collected.push(sp);
      }
    }
    return collected;
  };

  // Bold+italic: *_text_* and _*text*_
  out = out.replace(MRKDWN_BOLD_ITALIC_STAR_RE, (_, prefix, inner) => {
    const withStrike = replaceEmojiShortcodes(inner.replace(MRKDWN_STRIKE_RE, '$1<del>$2</del>'));
    const plain = resolvePlainText(withStrike, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
    ctx.bold += 1;
    ctx.italic += 1;
    const spans = [{ text: plain, inQuote, inBold: true }, ...takeFmtSpansInOrder(withStrike)];
    return `${prefix}${pushFmt(`<strong><em>${withStrike}</em></strong>`, plain, 'bold_italic', null, spans)}`;
  });
  out = out.replace(MRKDWN_BOLD_ITALIC_UNDER_RE, (_, prefix, inner) => {
    const withStrike = replaceEmojiShortcodes(inner.replace(MRKDWN_STRIKE_RE, '$1<del>$2</del>'));
    const plain = resolvePlainText(withStrike, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
    ctx.bold += 1;
    ctx.italic += 1;
    const spans = [{ text: plain, inQuote, inBold: true }, ...takeFmtSpansInOrder(withStrike)];
    return `${prefix}${pushFmt(`<strong><em>${withStrike}</em></strong>`, plain, 'bold_italic', null, spans)}`;
  });

  // Slack bold: *text* (must NOT match **text**; formats nested _italic_, ~strike~, and :emoji:)
  out = out.replace(MRKDWN_BOLD_RE, (_, prefix, inner) => {
    ctx.bold += 1;
    let nested = inner.replace(MRKDWN_ITALIC_RE, (__, subPrefix, subInner) => {
      const subWithStrike = replaceEmojiShortcodes(subInner.replace(MRKDWN_STRIKE_RE, '$1<del>$2</del>'));
      const subPlain = resolvePlainText(subWithStrike, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
      ctx.italic += 1;
      const subSpans = [{ text: subPlain, inQuote, inBold: true }, ...takeFmtSpansInOrder(subWithStrike)];
      return `${subPrefix}${pushFmt(`<em>${subWithStrike}</em>`, subPlain, 'italic', null, subSpans)}`;
    });
    nested = replaceEmojiShortcodes(nested.replace(MRKDWN_STRIKE_RE, '$1<del>$2</del>'));
    const plain = resolvePlainText(nested, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
    const nestedSpans = takeFmtSpansInOrder(nested);
    return `${prefix}${pushFmt(`<strong>${nested}</strong>`, plain, 'bold', null, nestedSpans)}`;
  });

  // Slack italic: _text_ (does NOT match snake_case_words or __double__; formats nested ~strike~ and :emoji:)
  out = out.replace(MRKDWN_ITALIC_RE, (_, prefix, inner) => {
    const withStrike = replaceEmojiShortcodes(inner.replace(MRKDWN_STRIKE_RE, '$1<del>$2</del>'));
    const plain = resolvePlainText(withStrike, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
    const strippedPlain = resolveLabelPlainWithoutEdgeEmoji(withStrike, ctx);
    ctx.italic += 1;
    const spans = [{ text: plain, inQuote, inBold: false }, ...takeFmtSpansInOrder(withStrike)];
    return `${prefix}${pushFmt(`<em>${withStrike}</em>`, plain, 'italic', strippedPlain, spans)}`;
  });

  // Slack strikethrough: ~text~ (does NOT match ~~double~~)
  out = out.replace(MRKDWN_STRIKE_RE, '$1<del>$2</del>');

  // Render any skipped shortcodes that were not consumed by emphasis delimiters
  out = replaceEmojiShortcodes(out);

  // Restore top-level emoji placeholders so classifyMrkdwnLine can strip decorative emoji
  out = out.replace(/\uE000EMOJI(\d+)\uE001/g, (_, idx) => ctx.placeholders[Number(idx)] ?? '');

  // Flush italic spans in document order
  if (ctx.fmtSpans.size > 0 && out.includes('\uE000FMT')) {
    for (const sp of takeFmtSpansInOrder(out)) {
      ctx.italicSpans.push(sp);
    }
  }

  return out;
}

function classifyMrkdwnLine(formattedLine, ctx) {
  const withoutEmoji = stripDecorativeEmoji(formattedLine);
  if (!withoutEmoji) return null;

  // Standalone heading: entire line (ignoring decorative emoji & whitespace) is a single pure-italic span
  // with an optional colon-only suffix immediately outside it (e.g. `_Status_:\nDetails follow.`)
  const soloMatch = withoutEmoji.match(/^\uE000FMT(\d+)\uE001(\s*:+\s*)?$/);
  if (soloMatch) {
    const meta = ctx.fmtMeta.get(Number(soloMatch[1]));
    if (meta && meta.kind === 'italic') {
      const labelPlain = meta.strippedPlain ?? trimEdgeEmoji(meta.plain);
      if (!labelPlain) return null;
      return {
        kind: 'heading',
        text: soloMatch[2] ? `${stripTrailingColons(labelPlain)}:` : labelPlain
      };
    }
    return { kind: 'body', text: resolvePlainText(withoutEmoji, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE) };
  }

  // Line-leading label: optional list marker + emoji + pure-italic span + ':' + non-empty body
  const afterList = stripDecorativeEmoji(withoutEmoji.replace(MRKDWN_LIST_PREFIX_RE, ''));
  const leadMatch = afterList.match(/^\uE000FMT(\d+)\uE001([\s\S]+)$/);
  if (leadMatch) {
    const meta = ctx.fmtMeta.get(Number(leadMatch[1]));
    if (meta && meta.kind === 'italic') {
      const trailingPlain = resolvePlainText(leadMatch[2], ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE);
      const italicTrimmed = meta.strippedPlain ?? trimEdgeEmoji(meta.plain);
      const trailingTrimmed = trimEdgeEmoji(trailingPlain);
      if (!italicTrimmed) return null;
      const italicEndsColon = italicTrimmed.endsWith(':');
      const trailingStartsColon = trailingTrimmed.startsWith(':');
      if (italicEndsColon && trailingTrimmed.length > 0) {
        return { kind: 'label', text: `${stripTrailingColons(italicTrimmed)}:` };
      }
      if (trailingStartsColon && trimEdgeEmoji(trailingTrimmed.slice(1)).length > 0) {
        return { kind: 'label', text: `${italicTrimmed}:` };
      }
    }
  }

  const plain = resolvePlainText(withoutEmoji, ctx.plainPlaceholders, MRKDWN_PLACEHOLDER_RE).trim();
  if (!plain) return null;
  return { kind: 'body', text: plain };
}

function formatMrkdwnLine(line, ctx, { verbatim, inQuote }) {
  let out = line;

  // Replace explicit Slack <...> tokens even when verbatim: true (verbatim only disables auto-linking bare URLs)
  out = out.replace(/&lt;((?:(?!&lt;|&gt;).)+)&gt;/g, (full, inner) => {
    const rendered = renderSlackAngleTokenWithMeta(inner, ctx.rawPlaceholders);
    if (!rendered) return full;
    const idx = ctx.placeholders.push(rendered.html) - 1;
    ctx.plainPlaceholders[idx] = rendered.plain;
    ctx.rawPlaceholders[idx] = rendered.plain;
    return `\uE000TOKEN${idx}\uE001`;
  });

  // Always tokenize bare http(s) URLs so delimiter matching stays identical under verbatim / parse: "none"
  out = extractBareUrls(out, {
    respectEmphasisOpeners: true,
    makeToken: (baseUrl, candDelim, innerPunct = '') => {
      const cleanBase = unescapeEntitiesForUrl(baseUrl);
      const idx = ctx.placeholders.push('') - 1;
      ctx.plainPlaceholders[idx] = cleanBase;
      ctx.rawPlaceholders[idx] = cleanBase;
      ctx.urlMeta.set(idx, { baseUrl, candDelim, innerPunct });
      return `\uE000URL${idx}\uE001`;
    }
  });

  const formatted = applyMrkdwnEmphasis(out, ctx, { inQuote });
  if (!inQuote) {
    const lineInfo = classifyMrkdwnLine(formatted, ctx);
    if (lineInfo) ctx.lines.push(lineInfo);
  }
  return formatted;
}

/**
 * Render Slack mrkdwn to safe HTML along with exact emphasis metadata
 * so validator counts and preview HTML never drift.
 * @param {string} input
 * @param {{ verbatim?: boolean }} [options]
 */
export function renderMrkdwnWithMeta(input, { verbatim = false } = {}) {
  if (input === null || input === undefined) {
    return { html: '', bold: 0, italic: 0, italicSpans: [], lines: [] };
  }
  let text = escapeSentinels(escapeHtml(safeToString(input).replace(/\r\n?/g, '\n')));
  const ctx = {
    placeholders: [],
    plainPlaceholders: [],
    rawPlaceholders: [],
    urlMeta: new Map(),
    fmtMeta: new Map(),
    fmtSpans: new Map(),
    bold: 0,
    italic: 0,
    italicSpans: [],
    lines: []
  };

  // 1. Extract triple-backtick code blocks first
  text = text.replace(/```(?:\n)?([\s\S]*?)```/g, (_, code) => {
    const cleaned = code.replace(/\n$/, '');
    const html = `<pre class="sk-pre"><code>${cleaned}</code></pre>`;
    const idx = ctx.placeholders.push(html) - 1;
    const unescaped = unescapeHtmlEntities(cleaned);
    ctx.plainPlaceholders[idx] = unescaped;
    ctx.rawPlaceholders[idx] = `\`\`\`${unescaped}\`\`\``;
    return `\uE000BLOCK${idx}\uE001`;
  });

  // 2. Extract inline backtick code spans
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const html = `<code class="sk-code">${code}</code>`;
    const idx = ctx.placeholders.push(html) - 1;
    const unescaped = unescapeHtmlEntities(code);
    ctx.plainPlaceholders[idx] = unescaped;
    ctx.rawPlaceholders[idx] = `\`${unescaped}\``;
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
        .map((l) => formatMrkdwnLine(l, ctx, { verbatim, inQuote: true }))
        .join('<br>');
      if (rest.some((l) => l.trim().length > 0)) {
        ctx.lines.push({ kind: 'body', text: '' });
      }
      htmlParts.push(`<blockquote class="sk-quote">${formatted}</blockquote>`);
      break;
    }

    // Single or multi-line > blockquote (Slack allows >Quoted with or without a following space)
    if (line.startsWith('&gt;') && !line.startsWith('&gt;&gt;&gt;')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].startsWith('&gt;') && !lines[i].startsWith('&gt;&gt;&gt;')) {
        quoteLines.push(lines[i].replace(/^&gt; ?/, ''));
        i += 1;
      }
      const formatted = quoteLines
        .map((l) => formatMrkdwnLine(l, ctx, { verbatim, inQuote: true }))
        .join('<br>');
      if (quoteLines.some((l) => l.trim().length > 0)) {
        ctx.lines.push({ kind: 'body', text: '' });
      }
      htmlParts.push(`<blockquote class="sk-quote">${formatted}</blockquote>`);
      continue;
    }

    // Standalone block placeholder (code block)
    if (/^\uE000BLOCK\d+\uE001$/.test(line.trim())) {
      ctx.lines.push({ kind: 'body', text: '' });
      htmlParts.push(line.trim());
      i += 1;
      continue;
    }

    htmlParts.push(formatMrkdwnLine(line, ctx, { verbatim, inQuote: false }));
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

  // Expand emphasis placeholders first so bare URL placeholders sit directly next to any unconsumed trailing [*_~]
  let html = resolvePlaceholders(result, ctx.placeholders, /\uE000FMT(\d+)\uE001/g);
  html = reconcileBareUrlTails(html, ctx.urlMeta, '\uE000URL', (rawUrl) => {
    const cleanUrl = unescapeEntitiesForUrl(rawUrl);
    if (verbatim) return escapeHtml(cleanUrl);
    return `<a class="sk-link" href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanUrl)}</a>`;
  });
  html = resolvePlaceholders(html, ctx.placeholders, MRKDWN_PLACEHOLDER_RE);

  return {
    html: unescapeSentinels(html),
    bold: ctx.bold,
    italic: ctx.italic,
    italicSpans: ctx.italicSpans.map((sp) => ({ ...sp, text: unescapeSentinels(sp.text) })),
    lines: ctx.lines.map((ln) => ({ ...ln, text: unescapeSentinels(ln.text) }))
  };
}

/**
 * Render Slack mrkdwn to safe HTML.
 * @param {string} input
 * @param {{ verbatim?: boolean }} [options]
 */
export function renderMrkdwn(input, { verbatim = false } = {}) {
  return renderMrkdwnWithMeta(input, { verbatim }).html;
}

const MD_PLACEHOLDER_RE = /\uE000(?:MDBLOCK|MD)(\d+)\uE001/g;

/**
 * Lightweight renderer for Slack's native `{ type: "markdown", text }` block,
 * returning both safe HTML and exact emphasis metadata so validator counts
 * and preview HTML never drift.
 */
export function renderStandardMarkdownWithMeta(input) {
  if (input === null || input === undefined) {
    return { html: '', bold: 0, italic: 0, italicSpans: [], singleAsteriskSpans: [] };
  }
  let text = escapeSentinels(escapeHtml(safeToString(input).replace(/\r\n?/g, '\n')));
  const placeholders = [];
  const plainPlaceholders = [];
  const rawPlaceholders = [];
  let bold = 0;
  let italic = 0;
  const italicSpans = [];
  const singleAsteriskSpans = [];
  const mdLinkSpans = new Map();
  const MAX_SYNTHESIZED_TABLE_PAD_CELLS = 8000;
  let synthesizedTablePadCells = 0;

  const makeSpanList = () => ({ head: null, tail: null });
  const appendSpanNode = (list, spanObj) => {
    const node = { span: spanObj, next: null };
    if (list.tail) {
      list.tail.next = node;
      list.tail = node;
    } else {
      list.head = node;
      list.tail = node;
    }
  };
  const emitLinkListTo = (target, list) => {
    if (!list || !list.head) return;
    if (target) {
      if (target.tail) {
        target.tail.next = list.head;
        target.tail = list.tail;
      } else {
        target.head = list.head;
        target.tail = list.tail;
      }
    } else {
      for (let cur = list.head; cur; cur = cur.next) {
        italicSpans.push({ text: cur.span.text });
        if (cur.span.isSingle) {
          singleAsteriskSpans.push(cur.span.text);
        }
      }
    }
  };

  const emitSpanTo = (target, spanObj) => {
    if (target) {
      appendSpanNode(target, spanObj);
    } else {
      italicSpans.push({ text: spanObj.text });
      if (spanObj.isSingle) {
        singleAsteriskSpans.push(spanObj.text);
      }
    }
  };

  const flushLinkSpansInOrder = (html, target) => {
    if (mdLinkSpans.size === 0 || !html.includes('\uE000MD')) return;
    for (const m of html.matchAll(/\uE000MD(\d+)\uE001/g)) {
      const idx = Number(m[1]);
      const stored = mdLinkSpans.get(idx);
      if (stored) {
        mdLinkSpans.delete(idx);
        emitLinkListTo(target, stored);
      }
    }
  };

  const pushMd = (html, plain, raw = plain, kind = 'MD') => {
    const idx = placeholders.push(html) - 1;
    plainPlaceholders[idx] = collapseSampleChunk(String(plain ?? ''), 128);
    rawPlaceholders[idx] = raw;
    return `\uE000${kind}${idx}\uE001`;
  };

  /**
   * Unified CommonMark/GFM delimiter-run parser for *, _, and ~~ using a
   * doubly-linked delimiter list + openersBottom so runtime stays O(N)
   * and strikethrough can never cross emphasis tags.
   */
  const parseMarkdownEmphasis = (
    s,
    { collectTo = null, outerPrev = '', outerNext = '' } = {}
  ) => {
    if (!s.includes('*') && !s.includes('_') && !s.includes('~~')) {
      const finalHtml = replaceEmojiShortcodesOutsideTags(s, mdEscapeChars);
      flushLinkSpansInOrder(finalHtml, collectTo);
      return finalHtml;
    }

    const urlRanges = findBareUrlRanges(s, mdEscapeChars);
    let urlIdx = 0;
    let currentUrlRange = null;
    let urlContainerMatch = null;
    let urlParenDepth = 0;
    let urlBracketDepth = 0;
    let urlBraceDepth = 0;
    const stepUrlContainer = (ch, idx) => {
      if (!urlContainerMatch) return;
      if (ch === '(' && urlContainerMatch.closeOf.has(idx)) urlParenDepth += 1;
      else if (ch === ')' && urlParenDepth > 0 && urlContainerMatch.openOf.has(idx)) urlParenDepth -= 1;
      else if (ch === '[' && urlContainerMatch.closeOf.has(idx)) urlBracketDepth += 1;
      else if (ch === ']' && urlBracketDepth > 0 && urlContainerMatch.openOf.has(idx)) urlBracketDepth -= 1;
      else if (ch === '{' && urlContainerMatch.closeOf.has(idx)) urlBraceDepth += 1;
      else if (ch === '}' && urlBraceDepth > 0 && urlContainerMatch.openOf.has(idx)) urlBraceDepth -= 1;
    };
    const tokens = [];
    let delimHead = null;
    let delimTail = null;
    let i = 0;
    while (i < s.length) {
      while (urlIdx < urlRanges.length && i >= urlRanges[urlIdx].end) {
        urlIdx += 1;
      }
      const activeUrl =
        urlIdx < urlRanges.length && i >= urlRanges[urlIdx].start && i < urlRanges[urlIdx].end
          ? urlRanges[urlIdx]
          : null;
      if (activeUrl !== currentUrlRange) {
        currentUrlRange = activeUrl;
        urlParenDepth = 0;
        urlBracketDepth = 0;
        urlBraceDepth = 0;
        urlContainerMatch = activeUrl
          ? buildUrlContainerMatch(s, activeUrl.start, activeUrl.end, mdEscapeChars)
          : null;
      }
      if (activeUrl && activeUrl.startTokenIdx === -1) {
        activeUrl.startTokenIdx = tokens.length;
      }
      if (s[i] === '\uE000') {
        const end = s.indexOf('\uE001', i);
        const nextIdx = end >= 0 ? end + 1 : s.length;
        if (activeUrl && mdEscapeChars && end > i + 3 && s.startsWith('\uE000MD', i)) {
          const esc = mdEscapeChars.get(Number(s.slice(i + 3, end)));
          if (esc !== undefined) stepUrlContainer(esc, i);
        }
        tokens.push({ type: 'text', text: s.slice(i, nextIdx) });
        i = nextIdx;
        continue;
      }
      const ch = s[i];
      if (
        activeUrl &&
        (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}')
      ) {
        stepUrlContainer(ch, i);
        tokens.push({ type: 'text', text: ch });
        i += 1;
        continue;
      }
      if (ch === '*' || ch === '_' || ch === '~') {
        let end = i;
        while (end < s.length && s[end] === ch) end += 1;
        const runLen = end - i;
        if (ch === '~' && runLen !== 2) {
          tokens.push({ type: 'text', text: s.slice(i, end) });
          i = end;
          continue;
        }
        const fl = getDelimiterFlanking(s, i, end, rawPlaceholders, outerPrev, outerNext);
        const rawCanOpen =
          ch === '*' || ch === '~'
            ? fl.leftFlanking
            : fl.leftFlanking && (!fl.rightFlanking || fl.prevIsPunct);
        const rawCanClose =
          ch === '*' || ch === '~'
            ? fl.rightFlanking
            : fl.rightFlanking && (!fl.leftFlanking || fl.nextIsPunct);
        const inBalancedUrlContainer =
          activeUrl !== null && (urlParenDepth > 0 || urlBracketDepth > 0 || urlBraceDepth > 0);
        const node = {
          type: 'delim',
          ch,
          tokenIdx: tokens.length,
          origLen: runLen,
          len: runLen,
          rawCanOpen,
          rawCanClose,
          canOpen: activeUrl ? false : rawCanOpen,
          canClose: inBalancedUrlContainer ? false : rawCanClose,
          urlRange: activeUrl,
          prevDelim: delimTail,
          nextDelim: null,
          openTags: [],
          closeTags: [],
          pairedStrongWith: -1
        };
        if (delimTail) {
          delimTail.nextDelim = node;
        } else {
          delimHead = node;
        }
        delimTail = node;
        tokens.push(node);
        i = end;
        continue;
      }
      let end = i;
      const stopAt = activeUrl
        ? activeUrl.end
        : urlIdx < urlRanges.length
          ? urlRanges[urlIdx].start
          : s.length;
      while (
        end < stopAt &&
        s[end] !== '*' &&
        s[end] !== '_' &&
        s[end] !== '~' &&
        s[end] !== '\uE000' &&
        (!activeUrl ||
          (s[end] !== '(' &&
            s[end] !== ')' &&
            s[end] !== '[' &&
            s[end] !== ']' &&
            s[end] !== '{' &&
            s[end] !== '}'))
      ) {
        end += 1;
      }
      tokens.push({ type: 'text', text: s.slice(i, end) });
      i = end;
    }

    const unlinkDelim = (node) => {
      if (node.prevDelim) {
        node.prevDelim.nextDelim = node.nextDelim;
      } else if (delimHead === node) {
        delimHead = node.nextDelim;
      }
      if (node.nextDelim) {
        node.nextDelim.prevDelim = node.prevDelim;
      } else if (delimTail === node) {
        delimTail = node.prevDelim;
      }
      node.prevDelim = null;
      node.nextDelim = null;
    };

    const openersBottom = {
      '*': [
        [-1, -1],
        [-1, -1],
        [-1, -1]
      ],
      _: [
        [-1, -1],
        [-1, -1],
        [-1, -1]
      ],
      '~': [
        [-1, -1],
        [-1, -1],
        [-1, -1]
      ]
    };

    let closer = delimHead;
    while (closer) {
      if (!closer.canClose || closer.len === 0) {
        closer = closer.nextDelim;
        continue;
      }

      const mod3 = closer.origLen % 3;
      const openFlag = closer.rawCanOpen ? 1 : 0;
      const bottom = openersBottom[closer.ch][mod3][openFlag];
      let opener = null;

      for (let cand = closer.prevDelim; cand && cand.tokenIdx > bottom; cand = cand.prevDelim) {
        if (!cand.canOpen || cand.len === 0 || cand.ch !== closer.ch) {
          continue;
        }
        // CommonMark rule of 3 applies to * and _ (not ~~)
        if (
          cand.ch !== '~' &&
          (cand.canClose || closer.rawCanOpen) &&
          (cand.origLen + closer.origLen) % 3 === 0 &&
          !(cand.origLen % 3 === 0 && closer.origLen % 3 === 0)
        ) {
          continue;
        }
        opener = cand;
        break;
      }

      if (!opener) {
        if (closer.urlRange && closer.urlRange.unlocked) {
          closer.canOpen = closer.rawCanOpen;
          closer.canClose = closer.rawCanClose;
          closer.urlRange = null;
        }
        openersBottom[closer.ch][mod3][openFlag] = closer.tokenIdx - 1;
        const nextCloser = closer.nextDelim;
        if (!closer.canOpen) {
          unlinkDelim(closer);
        }
        closer = nextCloser;
        continue;
      }

      if (
        closer.urlRange &&
        !closer.urlRange.unlocked &&
        opener.tokenIdx < closer.urlRange.startTokenIdx
      ) {
        const range = closer.urlRange;
        range.unlocked = true;
        closer.canOpen = closer.rawCanOpen;
        closer.canClose = closer.rawCanClose;
        closer.urlRange = null;
        for (let d = closer.nextDelim; d && d.urlRange === range; d = d.nextDelim) {
          d.canOpen = d.rawCanOpen;
          d.canClose = d.rawCanClose;
          d.urlRange = null;
        }
      }

      const useLen = opener.ch === '~' ? 2 : opener.len >= 2 && closer.len >= 2 ? 2 : 1;
      opener.len -= useLen;
      closer.len -= useLen;

      // Unlink all unmatched delimiters strictly between opener and closer in O(1) each
      let innerNode = opener.nextDelim;
      while (innerNode && innerNode !== closer) {
        const nextInner = innerNode.nextDelim;
        unlinkDelim(innerNode);
        innerNode = nextInner;
      }

      if (opener.ch === '~') {
        opener.openTags.push('<del>');
        closer.closeTags.push('</del>');
      } else if (useLen === 2) {
        opener.openTags.push('<strong>');
        closer.closeTags.push('</strong>');
        opener.pairedStrongWith = closer.tokenIdx;
        bold += 1;
      } else {
        const isBoldRunPair = opener.pairedStrongWith === closer.tokenIdx;
        const isSingleAsterisk = opener.ch === '*' && !isBoldRunPair;
        opener.openTags.push(isSingleAsterisk ? 'em1' : 'em0');
        closer.closeTags.push('</em>');
        italic += 1;
      }

      if (opener.len === 0) {
        unlinkDelim(opener);
      }

      if (closer.len === 0) {
        const nextCloser = closer.nextDelim;
        unlinkDelim(closer);
        closer = nextCloser;
      }
    }

    const emFlags = [];
    let out = '';
    for (const tok of tokens) {
      if (tok.type === 'text') {
        out += tok.text;
      } else {
        out += tok.closeTags.join('');
        if (tok.len > 0) out += tok.ch.repeat(tok.len);
        for (let k = tok.openTags.length - 1; k >= 0; k -= 1) {
          const tag = tok.openTags[k];
          if (tag === 'em1') {
            out += '<em>';
            emFlags.push(true);
          } else if (tag === 'em0') {
            out += '<em>';
            emFlags.push(false);
          } else {
            out += tag;
          }
        }
      }
    }
    const finalHtml = replaceEmojiShortcodesOutsideTags(out, mdEscapeChars);
    const hasLinkSpans = mdLinkSpans.size > 0 && finalHtml.includes('\uE000MD');

    if (emFlags.length === 0) {
      if (hasLinkSpans) flushLinkSpansInOrder(finalHtml, collectTo);
      return finalHtml;
    }

    const MAX_SAMPLE_CHARS = 128;
    const pieces = [];
    const orderedEvents = [];
    const emStack = [];
    let emCursor = 0;
    let pos = 0;
    let cachedNextLt = finalHtml.indexOf('<', 0);
    let cachedNextSent = hasLinkSpans ? finalHtml.indexOf('\uE000', 0) : -1;
    while (pos < finalHtml.length) {
      if (emStack.length === 0) {
        if (cachedNextLt !== -1 && cachedNextLt < pos) {
          cachedNextLt = finalHtml.indexOf('<', pos);
        }
        if (cachedNextSent !== -1 && cachedNextSent < pos) {
          cachedNextSent = finalHtml.indexOf('\uE000', pos);
        }
        if (cachedNextLt === -1 && cachedNextSent === -1) break;
        if (cachedNextLt === -1) pos = cachedNextSent;
        else if (cachedNextSent === -1) pos = cachedNextLt;
        else pos = Math.min(cachedNextLt, cachedNextSent);
      }
      const ch = finalHtml[pos];
      if (ch === '<') {
        const gt = finalHtml.indexOf('>', pos + 1);
        if (gt !== -1) {
          const tag = finalHtml.slice(pos, gt + 1);
          if (tag === '<em>') {
            const span = {
              openPieceIdx: pieces.length,
              closePieceIdx: -1,
              isSingle: Boolean(emFlags[emCursor])
            };
            emCursor += 1;
            orderedEvents.push({ kind: 'em', span });
            emStack.push(span);
          } else if (tag === '</em>') {
            const span = emStack.pop();
            if (span) span.closePieceIdx = pieces.length;
          }
          pos = gt + 1;
          continue;
        }
      }
      if (ch === '\uE000') {
        const end = finalHtml.indexOf('\uE001', pos + 1);
        const nextPos = end !== -1 ? end + 1 : finalHtml.length;
        const inner = finalHtml.slice(pos + 1, end !== -1 ? end : finalHtml.length);
        const m = inner.match(/^(?:MD|MDBLOCK)(\d+)$/);
        if (m) {
          const pIdx = Number(m[1]);
          if (emStack.length > 0) {
            const repl = plainPlaceholders[pIdx] ?? '';
            if (repl) pieces.push(repl);
          }
          if (hasLinkSpans && !inner.startsWith('MDBLOCK')) {
            const stored = mdLinkSpans.get(pIdx);
            if (stored) {
              mdLinkSpans.delete(pIdx);
              orderedEvents.push({ kind: 'link', spans: stored });
            }
          }
        }
        pos = nextPos;
        continue;
      }
      let end = pos;
      while (end < finalHtml.length && finalHtml[end] !== '<' && finalHtml[end] !== '\uE000') {
        end += 1;
      }
      if (emStack.length > 0) {
        const chunk = collapseHtmlTextBounded(finalHtml, pos, end, MAX_SAMPLE_CHARS);
        if (chunk) pieces.push(chunk);
      }
      pos = end;
    }

    const nextNonWs = new Int32Array(pieces.length);
    const skipWs = (startIdx, limitIdx) => {
      let k = startIdx;
      while (k < limitIdx) {
        const jumped = nextNonWs[k];
        if (jumped > 0) {
          k = jumped;
          continue;
        }
        if (pieces[k] !== ' ') break;
        k += 1;
      }
      const dest = Math.min(k, limitIdx);
      let p = startIdx;
      while (p < dest) {
        const nextP = nextNonWs[p] > 0 ? nextNonWs[p] : p + 1;
        if (dest > nextNonWs[p]) nextNonWs[p] = dest;
        p = nextP;
      }
      return dest;
    };

    for (const ev of orderedEvents) {
      if (ev.kind === 'link') {
        emitLinkListTo(collectTo, ev.spans);
        continue;
      }
      const span = ev.span;
      const limit = span.closePieceIdx >= 0 ? span.closePieceIdx : pieces.length;
      let buf = '';
      let k = span.openPieceIdx;
      while (k < limit && buf.length < MAX_SAMPLE_CHARS) {
        if (buf.length === 0 || buf.endsWith(' ')) {
          k = skipWs(k, limit);
          if (k >= limit) break;
        }
        let chunk = pieces[k];
        if ((buf.length === 0 || buf.endsWith(' ')) && chunk.startsWith(' ')) {
          chunk = chunk.slice(1);
        }
        if (chunk) {
          const remain = MAX_SAMPLE_CHARS - buf.length;
          buf += chunk.length <= remain ? chunk : sliceCodePointSafe(chunk, remain);
        }
        k += 1;
      }
      const sample = buf.trim();
      emitSpanTo(collectTo, { text: sample, isSingle: span.isSingle });
    }
    return finalHtml;
  };

  const formatEmphasis = (s) => parseMarkdownEmphasis(s);

  const mdLinkInnerHtml = new Map();
  const mdEscapeChars = new Map();
  const unwrapNestedLinksInPlace = (htmlStr) => {
    if (mdLinkInnerHtml.size === 0 || !htmlStr.includes('\uE000MD')) return;
    for (const m of htmlStr.matchAll(/\uE000MD(\d+)\uE001/g)) {
      const childIdx = Number(m[1]);
      const childInner = mdLinkInnerHtml.get(childIdx);
      if (childInner !== undefined) {
        placeholders[childIdx] = childInner;
        plainPlaceholders[childIdx] = '';
        rawPlaceholders[childIdx] = '';
        mdLinkInnerHtml.delete(childIdx);
      }
    }
  };

  const formatMdInline = (s, { allowLinks = true } = {}) => {
    // 0. Unified left-to-right scan for escapes, inline code spans, autolinks, ![alt](url) images, and [label](url "title") links
    let out = extractMarkdownInlineTokens(
      s,
      pushMd,
      (tokenizedLabel, rawUrl, rawTitle = '', { isImage = false } = {}) => {
        const url = unescapeMdHtmlText(rawUrl);
        if (!isSafeUrl(url)) return null;
        const labelSpans = makeSpanList();
        let formattedLabel;
        let plain;
        if (isImage && tokenizedLabel.trim() === '') {
          formattedLabel = escapeHtml(url);
          plain = url;
        } else {
          formattedLabel = parseMarkdownEmphasis(tokenizedLabel, {
            collectTo: labelSpans,
            outerPrev: '[',
            outerNext: ']'
          });
          plain = resolvePlainTextBounded(formattedLabel, plainPlaceholders, MD_PLACEHOLDER_RE, 128);
        }
        let titleAttr = '';
        if (rawTitle) {
          const resolvedTitle = unescapeMdHtmlText(rawTitle);
          titleAttr = ` title="${escapeHtml(resolvedTitle)}"`;
        }
        unwrapNestedLinksInPlace(formattedLabel);
        const innerHtml = formattedLabel.replace(/\n/g, '<br>');
        const html = `<a class="sk-link" href="${escapeHtml(url)}"${titleAttr} target="_blank" rel="noopener noreferrer">${innerHtml}</a>`;
        const token = pushMd(html, plain, isImage ? '!)' : '[)');
        mdLinkInnerHtml.set(placeholders.length - 1, innerHtml);
        if (labelSpans.head !== null) {
          mdLinkSpans.set(placeholders.length - 1, labelSpans);
        }
        return token;
      },
      {
        allowLinks,
        onLinkPlaceholder: (innerHtml) => mdLinkInnerHtml.set(placeholders.length - 1, innerHtml),
        onEscapePlaceholder: (lit) => mdEscapeChars.set(placeholders.length - 1, lit)
      }
    );

    // 1. Parse emphasis with bare URL interior delimiters masked as openers until an earlier opener closes inside the URL
    return formatEmphasis(out);
  };

  const matchHeading = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    if (!info) return null;
    const rest = info.rest;
    if (rest[0] !== '#') return null;
    let hashEnd = 0;
    while (hashEnd < rest.length && rest[hashEnd] === '#') hashEnd += 1;
    if (hashEnd < 1 || hashEnd > 6) return null;
    const hashes = rest.slice(0, hashEnd);
    if (hashEnd === rest.length) return [rest, hashes, ''];
    if (rest[hashEnd] !== ' ' && rest[hashEnd] !== '\t') return null;
    let bodyStart = hashEnd;
    while (bodyStart < rest.length && (rest[bodyStart] === ' ' || rest[bodyStart] === '\t')) {
      bodyStart += 1;
    }
    return [rest, hashes, rest.slice(bodyStart)];
  };
  const isHeadingLine = (ln, baseCol = 0) => Boolean(matchHeading(ln, baseCol));
  const setextUnderlineBodyRe = /^(=+|-+)[ \t]*$/;
  const getSetextHeadingLevel = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    if (!info) return 0;
    const m = info.rest.match(setextUnderlineBodyRe);
    if (!m) return 0;
    return m[1][0] === '=' ? 1 : 2;
  };
  const unorderedListMarkerRe = /^([-*+])(?:([ \t]+)|$)/;
  const orderedListMarkerRe = /^(\d{1,9}[.)])(?:([ \t]+)|$)/;
  const interruptListBodyRe = /^(?:[-*+]|0{0,8}1[.)])[ \t]+\S/;
  const isUnorderedListLine = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    return Boolean(info && unorderedListMarkerRe.test(info.rest));
  };
  const isOrderedListLine = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    return Boolean(info && orderedListMarkerRe.test(info.rest));
  };
  const isListLine = (ln, baseCol = 0) =>
    isUnorderedListLine(ln, baseCol) || isOrderedListLine(ln, baseCol);
  const isInterruptListLine = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    return Boolean(info && interruptListBodyRe.test(info.rest));
  };
  const isQuoteLine = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    return Boolean(info && info.rest.startsWith('&gt;'));
  };
  const advanceCols = (str, startCol = 0) => {
    let col = startCol;
    for (let k = 0; k < str.length; k += 1) {
      if (str[k] === '\t') col += 4 - (col % 4);
      else col += 1;
    }
    return col;
  };
  const stripQuotePrefix = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    if (!info || !info.rest.startsWith('&gt;')) return { text: ln, col: baseCol };
    const colAfterGt = info.col + 1;
    const rest = info.rest.slice(4);
    if (rest.startsWith(' ')) return { text: rest.slice(1), col: colAfterGt + 1 };
    if (rest.startsWith('\t')) {
      const tabWidth = 4 - (colAfterGt % 4);
      return { text: `${' '.repeat(tabWidth - 1)}${rest.slice(1)}`, col: colAfterGt + 1 };
    }
    return { text: rest, col: colAfterGt };
  };
  const isThematicBreak = (ln, baseCol = 0) => {
    const info = stripIndentUpTo3Cols(ln, baseCol);
    if (!info) return false;
    const t = info.rest.trim();
    if (t.length < 3) return false;
    const marker = t[0];
    if (marker !== '*' && marker !== '-' && marker !== '_') return false;
    let count = 0;
    for (let k = 0; k < t.length; k += 1) {
      const ch = t[k];
      if (ch === marker) count += 1;
      else if (ch !== ' ' && ch !== '\t') return false;
    }
    return count >= 3;
  };
  const getTableColCount = (arr, idx, lineCols = null, lazyLines = null) => {
    if (idx + 1 >= arr.length) return 0;
    if (lazyLines && (lazyLines[idx] || lazyLines[idx + 1])) return 0;
    const header = arr[idx];
    const headerCol = lineCols ? lineCols[idx] : 0;
    const sepCol = lineCols ? lineCols[idx + 1] : 0;
    if (
      !header.includes('|') ||
      isQuoteLine(header, headerCol) ||
      isListLine(header, headerCol) ||
      isHeadingLine(header, headerCol) ||
      isThematicBreak(header, headerCol) ||
      Boolean(matchFenceOpen(header, headerCol)) ||
      isIndentedCodeLine(header, headerCol) ||
      measureLeadingIndentCols(arr[idx + 1], sepCol) >= 4 ||
      isListLine(arr[idx + 1], sepCol)
    ) {
      return 0;
    }
    const sepCols = parseMarkdownTableSeparator(arr[idx + 1]);
    if (sepCols === 0) return 0;
    return splitMarkdownTableRow(header).length === sepCols ? sepCols : 0;
  };

  const canInterruptParagraph = (arr, idx, lineCols = null) => {
    const ln = arr[idx];
    const col = lineCols ? lineCols[idx] : 0;
    return (
      ln.trim() === '' ||
      Boolean(matchFenceOpen(ln, col)) ||
      isHeadingLine(ln, col) ||
      isThematicBreak(ln, col) ||
      isInterruptListLine(ln, col) ||
      isQuoteLine(ln, col)
    );
  };

  const linesNeedBlocks = (arr, { treatBlankAsBlock = false, lineCols = null, lazyLines = null } = {}) => {
    for (let idx = 0; idx < arr.length; idx += 1) {
      if (lazyLines && lazyLines[idx]) continue;
      const ln = arr[idx];
      const baseCol = lineCols ? lineCols[idx] : 0;
      if (
        (treatBlankAsBlock && ln.trim() === '') ||
        matchFenceOpen(ln, baseCol) ||
        isHeadingLine(ln, baseCol) ||
        isThematicBreak(ln, baseCol) ||
        isListLine(ln, baseCol) ||
        isQuoteLine(ln, baseCol) ||
        isIndentedCodeLine(ln, baseCol) ||
        getTableColCount(arr, idx, lineCols, lazyLines) > 0 ||
        (idx > 0 && !(lazyLines && lazyLines[idx]) && getSetextHeadingLevel(ln, baseCol) > 0) ||
        (idx > 0 &&
          !(lazyLines && lazyLines[idx]) &&
          !(lazyLines && lazyLines[idx - 1] && /^[ \t]/.test(arr[idx - 1])) &&
          isTableSeparatorForHeader(ln, baseCol, arr[idx - 1]))
      ) {
        return true;
      }
    }
    return false;
  };

  const parseListMarker = (ln, baseCol = 0) => {
    if (isThematicBreak(ln, baseCol)) return null;
    const info = stripIndentUpTo3Cols(ln, baseCol);
    if (!info) return null;
    const ulMatch = info.rest.match(unorderedListMarkerRe);
    const olMatch = ulMatch ? null : info.rest.match(orderedListMarkerRe);
    const m = ulMatch || olMatch;
    if (!m) return null;
    const tag = ulMatch ? 'ul' : 'ol';
    const delim = m[1].slice(-1);
    const afterMarkerCol = advanceCols(m[1], info.col);
    const ws = m[2] || '';
    const wsCols = advanceCols(ws, afterMarkerCol) - afterMarkerCol;
    const afterWs = info.rest.slice(m[0].length);
    if (afterWs.trim() === '' || wsCols >= 5) {
      const stripped = dedentMarkdownByCols(info.rest.slice(m[1].length), afterMarkerCol, 1);
      return {
        tag,
        delim,
        minIndentCols: afterMarkerCol - baseCol + 1,
        content: stripped.text,
        contentCol: stripped.col
      };
    }
    return {
      tag,
      delim,
      minIndentCols: afterMarkerCol - baseCol + wsCols,
      content: afterWs,
      contentCol: afterMarkerCol + wsCols
    };
  };

  const isTableSeparatorForHeader = (ln, col, headerLine) => {
    if (
      !headerLine ||
      !headerLine.includes('|') ||
      isListLine(ln, col) ||
      measureLeadingIndentCols(ln, col) >= 4
    ) {
      return false;
    }
    const sepCols = parseMarkdownTableSeparator(ln);
    return sepCols > 0 && splitMarkdownTableRow(headerLine).length === sepCols;
  };

  const renderTableHtml = (headerLine, rawBodyLines, tableAligns) => {
    const tableCols = tableAligns.length;
    const alignAttr = (cIdx) => (tableAligns[cIdx] ? ` style="text-align:${tableAligns[cIdx]}"` : '');
    const headerCells = splitMarkdownTableRow(headerLine);
    const headHtml = `<thead><tr>${headerCells
      .map((c, cIdx) => `<th${alignAttr(cIdx)}>${formatMdInline(c)}</th>`)
      .join('')}</tr></thead>`;
    const bodyRows = [];
    const coalescePad = rawBodyLines.length * tableCols > 4000 || tableCols > 16;
    for (const rowLine of rawBodyLines) {
      const rawCells = splitMarkdownTableRow(rowLine).slice(0, tableCols);
      const cellsHtml = rawCells
        .map((c, cIdx) => `<td${alignAttr(cIdx)}>${formatMdInline(c)}</td>`)
        .join('');
      let padHtml = '';
      let colIdx = rawCells.length;
      while (colIdx < tableCols) {
        if (synthesizedTablePadCells >= MAX_SYNTHESIZED_TABLE_PAD_CELLS) {
          let remain = tableCols - colIdx;
          const align = tableAligns[colIdx];
          let sameAlign = true;
          for (let k = colIdx + 1; k < tableCols; k += 1) {
            if (tableAligns[k] !== align) {
              sameAlign = false;
              break;
            }
          }
          const style = sameAlign && align ? ` style="text-align:${align}"` : '';
          while (remain > 0) {
            const chunk = Math.min(remain, 1000);
            padHtml += chunk === 1 ? `<td${style}></td>` : `<td colspan="${chunk}"${style}></td>`;
            remain -= chunk;
          }
          break;
        }
        const align = tableAligns[colIdx];
        let span = 1;
        if (coalescePad) {
          while (
            colIdx + span < tableCols &&
            span < 1000 &&
            tableAligns[colIdx + span] === align
          ) {
            span += 1;
          }
        }
        const style = align ? ` style="text-align:${align}"` : '';
        padHtml += span === 1 ? `<td${style}></td>` : `<td colspan="${span}"${style}></td>`;
        colIdx += span;
        synthesizedTablePadCells += 1;
      }
      bodyRows.push(`<tr>${cellsHtml}${padHtml}</tr>`);
    }
    return `<table class="sk-table">${headHtml}<tbody>${bodyRows.join('')}</tbody></table>`;
  };

  const truncateQuoteIndices = (quoteIndices, newLen) => {
    while (quoteIndices.length > 0 && quoteIndices[quoteIndices.length - 1] >= newLen) {
      quoteIndices.pop();
    }
  };

  const firstQuoteAtOrAfter = (quoteIndices, minIdx) => {
    let lo = 0;
    let hi = quoteIndices.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (quoteIndices[mid] < minIdx) lo = mid + 1;
      else hi = mid;
    }
    return lo < quoteIndices.length ? quoteIndices[lo] : -1;
  };

  const computeThematicBreakBounds = (ln) => {
    let k = ln.length - 1;
    while (k >= 0 && (ln[k] === ' ' || ln[k] === '\t')) k -= 1;
    if (k < 0) return { start: ln.length, maxStart: -1 };
    const ch = ln[k];
    if (ch !== '-' && ch !== '*' && ch !== '_') return { start: ln.length, maxStart: -1 };
    let count = 0;
    let thirdFromEnd = -1;
    while (k >= 0) {
      const c = ln[k];
      if (c === ch) {
        count += 1;
        if (count === 3) thirdFromEnd = k;
        k -= 1;
      } else if (c === ' ' || c === '\t') {
        k -= 1;
      } else {
        break;
      }
    }
    if (count < 3) return { start: ln.length, maxStart: -1 };
    return { start: k + 1, maxStart: thirdFromEnd };
  };

  const makeLineCursor = (ln, baseCol = 0) => {
    let pos = 0;
    let col = baseCol;
    let pendingSpaces = 0;
    let wsPos = -1;
    let availCols = 0;
    let thematicBounds = null;

    const ensureWs = () => {
      if (wsPos !== -1) return;
      let p = pos;
      let c = col + pendingSpaces;
      let avail = pendingSpaces;
      while (p < ln.length) {
        const ch = ln[p];
        if (ch === ' ') {
          c += 1;
          avail += 1;
          p += 1;
        } else if (ch === '\t') {
          const w = 4 - (c % 4);
          c += w;
          avail += w;
          p += 1;
        } else {
          break;
        }
      }
      wsPos = p;
      availCols = avail;
    };

    const isThematicBreakAt = (idx) => {
      if (!thematicBounds) thematicBounds = computeThematicBreakBounds(ln);
      return idx >= thematicBounds.start && idx <= thematicBounds.maxStart;
    };

    const consumeCols = (minCols) => {
      let need = minCols;
      if (pendingSpaces > 0) {
        const take = Math.min(pendingSpaces, need);
        pendingSpaces -= take;
        col += take;
        need -= take;
        if (wsPos !== -1) availCols -= take;
      }
      while (need > 0 && pos < ln.length) {
        const ch = ln[pos];
        if (ch === ' ') {
          pos += 1;
          col += 1;
          need -= 1;
          if (wsPos !== -1) availCols -= 1;
        } else if (ch === '\t') {
          const w = 4 - (col % 4);
          pos += 1;
          if (w > need) {
            col += need;
            pendingSpaces = w - need;
            if (wsPos !== -1) availCols -= need;
            need = 0;
          } else {
            col += w;
            need -= w;
            if (wsPos !== -1) availCols -= w;
          }
        } else {
          break;
        }
      }
    };

    const isBlank = () => {
      ensureWs();
      return wsPos === ln.length;
    };

    const getAvailCols = () => {
      ensureWs();
      return availCols;
    };

    const tryStripQuote = () => {
      ensureWs();
      if (availCols > 3 || !ln.startsWith('&gt;', wsPos)) return false;
      col += availCols + 1;
      pos = wsPos + 4;
      pendingSpaces = 0;
      wsPos = -1;
      if (pos < ln.length) {
        if (ln[pos] === ' ') {
          pos += 1;
          col += 1;
        } else if (ln[pos] === '\t') {
          const w = 4 - (col % 4);
          pos += 1;
          col += 1;
          pendingSpaces = w - 1;
        }
      }
      return true;
    };

    const tryStripListMarker = () => {
      ensureWs();
      if (availCols > 3 || wsPos >= ln.length || isThematicBreakAt(wsPos)) return null;
      const ch = ln[wsPos];
      let tag = null;
      let delim = '';
      let markerEnd = -1;
      if (ch === '-' || ch === '*' || ch === '+') {
        tag = 'ul';
        delim = ch;
        markerEnd = wsPos + 1;
      } else if (ch >= '0' && ch <= '9') {
        let dEnd = wsPos;
        while (dEnd < ln.length && dEnd - wsPos < 9 && ln[dEnd] >= '0' && ln[dEnd] <= '9') {
          dEnd += 1;
        }
        if (dEnd < ln.length && (ln[dEnd] === '.' || ln[dEnd] === ')')) {
          tag = 'ol';
          delim = ln[dEnd];
          markerEnd = dEnd + 1;
        }
      }
      if (!tag) return null;
      if (markerEnd < ln.length && ln[markerEnd] !== ' ' && ln[markerEnd] !== '\t') return null;

      const startCol = col;
      const afterMarkerCol = col + availCols + (markerEnd - wsPos);
      let p = markerEnd;
      let c = afterMarkerCol;
      let wsCols = 0;
      while (p < ln.length) {
        if (ln[p] === ' ') {
          c += 1;
          wsCols += 1;
          p += 1;
        } else if (ln[p] === '\t') {
          const w = 4 - (c % 4);
          c += w;
          wsCols += w;
          p += 1;
        } else {
          break;
        }
      }
      const isEmptyAfter = p === ln.length;
      const indentAfterMarker = isEmptyAfter || wsCols >= 5 ? 1 : Math.max(1, wsCols);
      const minIndentCols = afterMarkerCol - startCol + indentAfterMarker;

      pos = markerEnd;
      col = afterMarkerCol;
      pendingSpaces = 0;
      wsPos = -1;
      if (!isEmptyAfter) {
        consumeCols(indentAfterMarker);
      }
      return { tag, delim, minIndentCols };
    };

    const toRemainder = () => {
      const text = pendingSpaces > 0 ? ' '.repeat(pendingSpaces) + ln.slice(pos) : ln.slice(pos);
      return { text, col };
    };

    return {
      isBlank,
      getAvailCols,
      consumeCols,
      tryStripQuote,
      tryStripListMarker,
      toRemainder
    };
  };

  const createContainerTracker = () => {
    const stack = [];
    const quoteIndices = [];
    let leaf = null;
    let fence = null;
    let lastLine = '';

    const canInterruptInlinePara = (ln, col = 0) =>
      ln.trim() === '' ||
      Boolean(matchFenceOpen(ln, col)) ||
      isHeadingLine(ln, col) ||
      isThematicBreak(ln, col) ||
      isInterruptListLine(ln, col) ||
      isQuoteLine(ln, col);

    const feedLine = (ln, col = 0) => {
      const cur = makeLineCursor(ln, col);
      let matched = 0;

      while (matched < stack.length) {
        if (cur.isBlank()) {
          const firstQ = firstQuoteAtOrAfter(quoteIndices, matched);
          matched = firstQ >= 0 ? firstQ : stack.length;
          break;
        }
        const container = stack[matched];
        if (container.type === 'quote') {
          if (!cur.tryStripQuote()) break;
          matched += 1;
        } else if (cur.getAvailCols() >= container.minIndentCols) {
          cur.consumeCols(container.minIndentCols);
          matched += 1;
        } else {
          break;
        }
      }

      if (matched === stack.length) {
        if (leaf === 'fence') {
          const { text: rem, col: remCol } = cur.toRemainder();
          if (isFenceClose(rem, fence, remCol)) {
            leaf = null;
            fence = null;
            lastLine = '';
          }
          return;
        }
        if (cur.isBlank()) {
          leaf = null;
          fence = null;
          lastLine = '';
          return;
        }
        const { text: rem, col: remCol } = cur.toRemainder();
        if (leaf === 'table') {
          if (
            isIndentedCodeLine(rem, remCol) ||
            matchFenceOpen(rem, remCol) ||
            isHeadingLine(rem, remCol) ||
            isThematicBreak(rem, remCol) ||
            isListLine(rem, remCol) ||
            isQuoteLine(rem, remCol)
          ) {
            leaf = null;
            lastLine = '';
          } else {
            return;
          }
        } else if (leaf === 'indented_code') {
          if (isIndentedCodeLine(rem, remCol)) {
            return;
          }
          leaf = null;
          lastLine = '';
        } else if (leaf === 'paragraph') {
          if (getSetextHeadingLevel(rem, remCol) > 0) {
            leaf = null;
            lastLine = '';
            return;
          }
          if (isTableSeparatorForHeader(rem, remCol, lastLine)) {
            leaf = 'table';
            lastLine = '';
            return;
          }
          if (!canInterruptInlinePara(rem, remCol)) {
            lastLine = rem;
            return;
          }
          leaf = null;
          lastLine = '';
        }
      } else {
        const blank = cur.isBlank();
        if (!blank && leaf === 'paragraph') {
          const { text: rem, col: remCol } = cur.toRemainder();
          if (!isListLine(rem, remCol) && !canInterruptInlinePara(rem, remCol)) {
            lastLine = /^[ \t]/.test(rem) ? '' : rem;
            return;
          }
        }
        stack.length = matched;
        truncateQuoteIndices(quoteIndices, matched);
        leaf = null;
        fence = null;
        lastLine = '';
        if (blank) {
          return;
        }
      }

      while (true) {
        if (cur.tryStripQuote()) {
          quoteIndices.push(stack.length);
          stack.push({ type: 'quote' });
          if (cur.isBlank()) {
            leaf = null;
            lastLine = '';
            return;
          }
          continue;
        }
        const listInfo = cur.tryStripListMarker();
        if (listInfo) {
          stack.push({
            type: 'list',
            minIndentCols: listInfo.minIndentCols,
            tag: listInfo.tag,
            delim: listInfo.delim
          });
          if (cur.isBlank()) {
            leaf = null;
            lastLine = '';
            return;
          }
          continue;
        }
        break;
      }

      const { text: rem, col: remCol } = cur.toRemainder();
      if (isIndentedCodeLine(rem, remCol)) {
        leaf = 'indented_code';
        lastLine = '';
        return;
      }
      const openedFence = matchFenceOpen(rem, remCol);
      if (openedFence) {
        leaf = 'fence';
        fence = openedFence;
        lastLine = '';
        return;
      }
      if (isHeadingLine(rem, remCol) || isThematicBreak(rem, remCol)) {
        leaf = null;
        lastLine = '';
        return;
      }
      leaf = 'paragraph';
      lastLine = rem;
    };

    return {
      feedLine,
      feedLazyLine(ln) {
        lastLine = /^[ \t]/.test(ln) ? '' : ln;
      },
      isOpenParagraph() {
        return leaf === 'paragraph';
      }
    };
  };

  const matchTaskMarker = (paraStr) => {
    let start = 0;
    while (start < 3 && start < paraStr.length && paraStr[start] === ' ') start += 1;
    if (paraStr.length - start < 5 || paraStr[start] !== '[' || paraStr[start + 2] !== ']') {
      return null;
    }
    const mark = paraStr[start + 1];
    if (mark !== ' ' && mark !== 'x' && mark !== 'X') return null;
    let p = start + 3;
    let sawWs = false;
    while (p < paraStr.length && (paraStr[p] === ' ' || paraStr[p] === '\t')) {
      sawWs = true;
      p += 1;
    }
    if (p < paraStr.length && paraStr[p] === '\n') {
      sawWs = true;
      p += 1;
      while (p < paraStr.length && (paraStr[p] === ' ' || paraStr[p] === '\t')) {
        p += 1;
      }
    }
    if (!sawWs || p >= paraStr.length) return null;
    const rest = paraStr.slice(p);
    if (rest.trim().length === 0) return null;
    return { checked: mark !== ' ', rest };
  };

  const renderTaskCheckboxHtml = (checked) =>
    `<input type="checkbox" class="sk-task-checkbox" disabled${checked ? ' checked' : ''}> `;

  const renderMdDepthFallback = (arr, lineCols = null, lazyLines = null, taskState = null) => {
    const blocks = [];
    const stack = [];
    const quoteIndices = [];
    let leaf = null;
    let fence = null;
    let buf = [];
    let bufLazy = [];
    let tableHeader = '';
    let tableAligns = null;

    const clearActiveTaskPending = () => {
      if (stack.length === 0) {
        if (taskState) taskState.settled = true;
      } else if (stack[stack.length - 1].type === 'list') {
        stack[stack.length - 1].taskPending = false;
      }
    };

    const markActiveListNonEmpty = () => {
      if (stack.length > 0 && stack[stack.length - 1].type === 'list') {
        stack[stack.length - 1].isEmpty = false;
      }
    };

    const consumeActiveTaskPending = () => {
      if (stack.length === 0) {
        if (taskState && !taskState.settled) {
          taskState.settled = true;
          return 'top';
        }
        return null;
      }
      const top = stack[stack.length - 1];
      if (top.type === 'list' && top.taskPending) {
        top.taskPending = false;
        return 'nested';
      }
      return null;
    };

    const renderDepthParaHtml = (lines) => {
      const rawPara = lines.join('\n');
      const pendingKind = consumeActiveTaskPending();
      if (pendingKind !== null) {
        const task = matchTaskMarker(rawPara);
        if (task) {
          if (pendingKind === 'top') taskState.applied = true;
          return `<p>${renderTaskCheckboxHtml(task.checked)}${formatMdInline(task.rest).replace(/\n/g, '<br>')}</p>`;
        }
      }
      return `<p>${formatMdInline(rawPara).replace(/\n/g, '<br>')}</p>`;
    };

    const flushLeaf = () => {
      if (!leaf) return;
      if (leaf === 'fence' || leaf === 'indented_code') {
        clearActiveTaskPending();
        if (leaf === 'indented_code') {
          while (buf.length > 0 && buf[buf.length - 1] === '') buf.pop();
        }
        const html = `<pre class="sk-pre"><code>${buf.join('\n')}</code></pre>`;
        blocks.push(pushMd(html, '', '', 'MDBLOCK'));
      } else if (leaf === 'table') {
        clearActiveTaskPending();
        blocks.push(renderTableHtml(tableHeader, buf, tableAligns));
      } else if (leaf === 'paragraph' && buf.length > 0) {
        blocks.push(renderDepthParaHtml(buf));
      }
      leaf = null;
      fence = null;
      buf = [];
      bufLazy = [];
      tableHeader = '';
      tableAligns = null;
    };

    const canInterruptInlinePara = (ln, col = 0) =>
      ln.trim() === '' ||
      Boolean(matchFenceOpen(ln, col)) ||
      isHeadingLine(ln, col) ||
      isThematicBreak(ln, col) ||
      isInterruptListLine(ln, col) ||
      isQuoteLine(ln, col);

    for (let idx = 0; idx < arr.length; idx += 1) {
      const isLazyLine = Boolean(lazyLines && lazyLines[idx]);
      const cur = makeLineCursor(arr[idx], lineCols ? lineCols[idx] : 0);
      let matched = 0;

      while (matched < stack.length) {
        if (cur.isBlank()) {
          const firstQ = firstQuoteAtOrAfter(quoteIndices, matched);
          matched = firstQ >= 0 ? firstQ : stack.length;
          break;
        }
        const container = stack[matched];
        if (container.type === 'quote') {
          if (!cur.tryStripQuote()) break;
          matched += 1;
        } else if (cur.getAvailCols() >= container.minIndentCols) {
          cur.consumeCols(container.minIndentCols);
          matched += 1;
        } else {
          break;
        }
      }

      if (matched === stack.length) {
        if (leaf === 'fence') {
          const { text: rem, col: remCol } = cur.toRemainder();
          if (isFenceClose(rem, fence, remCol)) {
            flushLeaf();
          } else {
            buf.push(rem);
          }
          continue;
        }
        if (cur.isBlank()) {
          if (leaf === 'indented_code') {
            buf.push('');
          } else {
            flushLeaf();
            while (
              stack.length > 0 &&
              stack[stack.length - 1].type === 'list' &&
              stack[stack.length - 1].isEmpty
            ) {
              stack.pop();
            }
          }
          continue;
        }
        const { text: rem, col: remCol } = cur.toRemainder();
        if (leaf === 'table') {
          if (
            isIndentedCodeLine(rem, remCol) ||
            matchFenceOpen(rem, remCol) ||
            isHeadingLine(rem, remCol) ||
            isThematicBreak(rem, remCol) ||
            isListLine(rem, remCol) ||
            isQuoteLine(rem, remCol)
          ) {
            flushLeaf();
          } else {
            buf.push(rem);
            continue;
          }
        } else if (leaf === 'indented_code') {
          if (isIndentedCodeLine(rem, remCol)) {
            buf.push(dedentMarkdownByCols(rem, remCol, 4).text);
            continue;
          }
          flushLeaf();
        } else if (leaf === 'paragraph') {
          if (isLazyLine) {
            buf.push(rem);
            bufLazy.push(true);
            continue;
          }
          const level = getSetextHeadingLevel(rem, remCol);
          if (level > 0) {
            clearActiveTaskPending();
            const hLevel = Math.min(level, 4);
            blocks.push(
              `<div class="sk-md-h sk-md-h${hLevel}">${formatMdInline(buf.join('\n')).replace(/\n/g, '<br>')}</div>`
            );
            leaf = null;
            buf = [];
            bufLazy = [];
            continue;
          }
          const prevLine = buf[buf.length - 1];
          const prevWasLazy = bufLazy[bufLazy.length - 1];
          if (
            !(prevWasLazy && /^[ \t]/.test(prevLine)) &&
            isTableSeparatorForHeader(rem, remCol, prevLine)
          ) {
            tableHeader = buf.pop();
            bufLazy.pop();
            tableAligns = parseMarkdownTableAlignments(rem);
            if (buf.length > 0) {
              blocks.push(renderDepthParaHtml(buf));
            } else {
              clearActiveTaskPending();
            }
            leaf = 'table';
            buf = [];
            bufLazy = [];
            continue;
          }
          if (!canInterruptInlinePara(rem, remCol)) {
            buf.push(rem);
            bufLazy.push(false);
            continue;
          }
          flushLeaf();
        }
      } else {
        const blank = cur.isBlank();
        if (!blank && leaf === 'paragraph') {
          const { text: rem, col: remCol } = cur.toRemainder();
          if (isLazyLine || (!isListLine(rem, remCol) && !canInterruptInlinePara(rem, remCol))) {
            buf.push(rem);
            bufLazy.push(true);
            continue;
          }
        }
        flushLeaf();
        stack.length = matched;
        truncateQuoteIndices(quoteIndices, matched);
        if (blank) {
          continue;
        }
      }

      if (isLazyLine) continue;

      while (true) {
        if (cur.tryStripQuote()) {
          markActiveListNonEmpty();
          clearActiveTaskPending();
          quoteIndices.push(stack.length);
          stack.push({ type: 'quote' });
          if (cur.isBlank()) {
            break;
          }
          continue;
        }
        const listInfo = cur.tryStripListMarker();
        if (listInfo) {
          markActiveListNonEmpty();
          clearActiveTaskPending();
          stack.push({
            type: 'list',
            minIndentCols: listInfo.minIndentCols,
            tag: listInfo.tag,
            delim: listInfo.delim,
            taskPending: true,
            isEmpty: cur.isBlank()
          });
          if (cur.isBlank()) {
            break;
          }
          continue;
        }
        break;
      }

      if (cur.isBlank()) continue;
      const { text: rem, col: remCol } = cur.toRemainder();
      if (isIndentedCodeLine(rem, remCol)) {
        markActiveListNonEmpty();
        clearActiveTaskPending();
        leaf = 'indented_code';
        buf = [dedentMarkdownByCols(rem, remCol, 4).text];
        continue;
      }
      const openedFence = matchFenceOpen(rem, remCol);
      if (openedFence) {
        markActiveListNonEmpty();
        clearActiveTaskPending();
        leaf = 'fence';
        fence = openedFence;
        buf = [];
        continue;
      }
      const heading = matchHeading(rem, remCol);
      if (heading) {
        markActiveListNonEmpty();
        clearActiveTaskPending();
        const level = Math.min(heading[1].length, 4);
        blocks.push(`<div class="sk-md-h sk-md-h${level}">${formatMdInline(heading[2] || '')}</div>`);
        continue;
      }
      if (isThematicBreak(rem, remCol)) {
        markActiveListNonEmpty();
        clearActiveTaskPending();
        blocks.push('<hr class="sk-divider">');
        continue;
      }
      markActiveListNonEmpty();
      leaf = 'paragraph';
      buf = [rem];
      bufLazy = [false];
    }

    flushLeaf();
    return blocks.join('');
  };

  const renderMdBlocks = (arr, depth = 0, lineCols = null, lazyLines = null, taskState = null) => {
    const blocks = [];
    let i = 0;

    const renderParagraphBlock = (lines) => {
      const rawPara = lines.join('\n');
      if (taskState && !taskState.settled) {
        taskState.settled = true;
        const task = matchTaskMarker(rawPara);
        if (task) {
          taskState.applied = true;
          return `<p class="sk-md-p">${renderTaskCheckboxHtml(task.checked)}${formatMdInline(task.rest).replace(/\n/g, '<br>')}</p>`;
        }
      }
      return `<p class="sk-md-p">${formatMdInline(rawPara).replace(/\n/g, '<br>')}</p>`;
    };

    const renderList = (tag, matchListFn) => {
      const items = [];
      let listDelim = null;
      while (i < arr.length) {
        const firstCol = lineCols ? lineCols[i] : 0;
        if (isThematicBreak(arr[i], firstCol)) break;
        if (!matchListFn(arr[i], firstCol)) break;
        const parsed = parseListMarker(arr[i], firstCol);
        if (!parsed || parsed.tag !== tag) break;
        if (listDelim !== null && parsed.delim !== listDelim) break;
        listDelim = parsed.delim;
        const { minIndentCols, content: firstContent, contentCol: firstContentCol } = parsed;
        const itemLines = [firstContent];
        const itemCols = [firstContentCol];
        const itemLazy = [Boolean(lazyLines && lazyLines[i])];
        const tracker = createContainerTracker();
        tracker.feedLine(firstContent, firstContentCol);
        i += 1;
        while (i < arr.length) {
          const nextLn = arr[i];
          const nextCol = lineCols ? lineCols[i] : 0;
          if (lazyLines && lazyLines[i] && tracker.isOpenParagraph()) {
            itemLines.push(nextLn);
            itemCols.push(nextCol);
            itemLazy.push(true);
            tracker.feedLazyLine(nextLn);
            i += 1;
            continue;
          }
          if (nextLn.trim() === '') {
            if (itemLines.length === 1 && itemLines[0].trim() === '') break;
            let k = i;
            while (k < arr.length && arr[k].trim() === '') k += 1;
            if (
              k < arr.length &&
              measureLeadingIndentCols(arr[k], lineCols ? lineCols[k] : 0) >= minIndentCols
            ) {
              while (i < k) {
                const bCol = lineCols ? lineCols[i] : 0;
                const dedentedBlank = dedentMarkdownByCols(arr[i], bCol, minIndentCols);
                itemLines.push(dedentedBlank.text);
                itemCols.push(dedentedBlank.col);
                itemLazy.push(Boolean(lazyLines && lazyLines[i]));
                tracker.feedLine('', dedentedBlank.col);
                i += 1;
              }
              continue;
            }
            break;
          }
          if (measureLeadingIndentCols(nextLn, nextCol) >= minIndentCols) {
            const dedented = dedentMarkdownByCols(nextLn, nextCol, minIndentCols);
            itemLines.push(dedented.text);
            itemCols.push(dedented.col);
            itemLazy.push(Boolean(lazyLines && lazyLines[i]));
            tracker.feedLine(dedented.text, dedented.col);
            i += 1;
            continue;
          }
          if (
            tracker.isOpenParagraph() &&
            !isListLine(nextLn, nextCol) &&
            !canInterruptParagraph(arr, i, lineCols)
          ) {
            itemLines.push(nextLn);
            itemCols.push(nextCol);
            itemLazy.push(true);
            tracker.feedLazyLine(nextLn);
            i += 1;
            continue;
          }
          break;
        }
        if (
          depth < 8 &&
          linesNeedBlocks(itemLines, { treatBlankAsBlock: true, lineCols: itemCols, lazyLines: itemLazy })
        ) {
          const itemTaskState = { applied: false, settled: false };
          const inner = renderMdBlocks(itemLines, depth + 1, itemCols, itemLazy, itemTaskState);
          items.push(itemTaskState.applied ? `<li class="sk-task-item">${inner}</li>` : `<li>${inner}</li>`);
        } else if (depth >= 8) {
          const itemTaskState = { applied: false, settled: false };
          const inner = renderMdDepthFallback(itemLines, itemCols, itemLazy, itemTaskState);
          items.push(itemTaskState.applied ? `<li class="sk-task-item">${inner}</li>` : `<li>${inner}</li>`);
        } else {
          const rawPara = itemLines.join('\n');
          const task = matchTaskMarker(rawPara);
          if (task) {
            items.push(
              `<li class="sk-task-item">${renderTaskCheckboxHtml(task.checked)}${formatMdInline(task.rest).replace(/\n/g, '<br>')}</li>`
            );
          } else {
            items.push(`<li>${formatMdInline(rawPara).replace(/\n/g, '<br>')}</li>`);
          }
        }
      }
      return `<${tag} class="sk-list">${items.join('')}</${tag}>`;
    };

    while (i < arr.length) {
      const line = arr[i];
      const lineCol = lineCols ? lineCols[i] : 0;
      if (isIndentedCodeLine(line, lineCol)) {
        if (taskState) taskState.settled = true;
        const codeLines = [];
        while (i < arr.length) {
          const curCol = lineCols ? lineCols[i] : 0;
          if (isIndentedCodeLine(arr[i], curCol)) {
            codeLines.push(dedentMarkdownByCols(arr[i], curCol, 4).text);
            i += 1;
            continue;
          }
          if (arr[i].trim() === '') {
            let k = i;
            while (k < arr.length && arr[k].trim() === '') k += 1;
            if (k < arr.length && isIndentedCodeLine(arr[k], lineCols ? lineCols[k] : 0)) {
              while (i < k) {
                const bCol = lineCols ? lineCols[i] : 0;
                codeLines.push(dedentMarkdownByCols(arr[i], bCol, 4).text);
                i += 1;
              }
              continue;
            }
          }
          break;
        }
        const html = `<pre class="sk-pre"><code>${codeLines.join('\n')}</code></pre>`;
        blocks.push(pushMd(html, '', '', 'MDBLOCK'));
        continue;
      }
      const openFence = matchFenceOpen(line, lineCol);
      if (openFence) {
        if (taskState) taskState.settled = true;
        const codeLines = [];
        i += 1;
        while (i < arr.length) {
          if (isFenceClose(arr[i], openFence, lineCols ? lineCols[i] : 0)) {
            i += 1;
            break;
          }
          codeLines.push(arr[i]);
          i += 1;
        }
        const html = `<pre class="sk-pre"><code>${codeLines.join('\n')}</code></pre>`;
        blocks.push(pushMd(html, '', '', 'MDBLOCK'));
        continue;
      }
      const heading = matchHeading(line, lineCol);
      if (heading) {
        if (taskState) taskState.settled = true;
        const level = Math.min(heading[1].length, 4);
        blocks.push(`<div class="sk-md-h sk-md-h${level}">${formatMdInline(heading[2] || '')}</div>`);
        i += 1;
        continue;
      }
      if (isThematicBreak(line, lineCol)) {
        if (taskState) taskState.settled = true;
        blocks.push('<hr class="sk-divider">');
        i += 1;
        continue;
      }
      if (isUnorderedListLine(line, lineCol)) {
        if (taskState) taskState.settled = true;
        blocks.push(renderList('ul', isUnorderedListLine));
        continue;
      }
      if (isOrderedListLine(line, lineCol)) {
        if (taskState) taskState.settled = true;
        blocks.push(renderList('ol', isOrderedListLine));
        continue;
      }
      if (isQuoteLine(line, lineCol)) {
        if (taskState) taskState.settled = true;
        const qLines = [];
        const qCols = [];
        const qLazy = [];
        const tracker = createContainerTracker();
        while (i < arr.length) {
          const baseCol = lineCols ? lineCols[i] : 0;
          if (isQuoteLine(arr[i], baseCol)) {
            const stripped = stripQuotePrefix(arr[i], baseCol);
            qLines.push(stripped.text);
            qCols.push(stripped.col);
            qLazy.push(Boolean(lazyLines && lazyLines[i]));
            tracker.feedLine(stripped.text, stripped.col);
            i += 1;
            continue;
          }
          if (
            tracker.isOpenParagraph() &&
            !isListLine(arr[i], baseCol) &&
            !canInterruptParagraph(arr, i, lineCols)
          ) {
            qLines.push(arr[i]);
            qCols.push(baseCol);
            qLazy.push(true);
            tracker.feedLazyLine(arr[i]);
            i += 1;
            continue;
          }
          break;
        }
        if (depth < 8 && linesNeedBlocks(qLines, { treatBlankAsBlock: false, lineCols: qCols, lazyLines: qLazy })) {
          blocks.push(`<blockquote class="sk-quote">${renderMdBlocks(qLines, depth + 1, qCols, qLazy)}</blockquote>`);
        } else if (depth >= 8) {
          blocks.push(`<blockquote class="sk-quote">${renderMdDepthFallback(qLines, qCols, qLazy)}</blockquote>`);
        } else {
          const chunks = [];
          let current = [];
          for (const qLine of qLines) {
            if (qLine.trim() === '') {
              if (current.length > 0) {
                chunks.push(formatMdInline(current.join('\n')).replace(/\n/g, '<br>'));
                current = [];
              }
            } else {
              current.push(qLine);
            }
          }
          if (current.length > 0) {
            chunks.push(formatMdInline(current.join('\n')).replace(/\n/g, '<br>'));
          }
          blocks.push(`<blockquote class="sk-quote">${chunks.join('<br><br>')}</blockquote>`);
        }
        continue;
      }
      const renderTableFromHeader = (headerLine, tableAligns) => {
        const rawBodyLines = [];
        while (
          i < arr.length &&
          arr[i].trim() !== '' &&
          !isIndentedCodeLine(arr[i], lineCols ? lineCols[i] : 0) &&
          !matchFenceOpen(arr[i], lineCols ? lineCols[i] : 0) &&
          !isHeadingLine(arr[i], lineCols ? lineCols[i] : 0) &&
          !isListLine(arr[i], lineCols ? lineCols[i] : 0) &&
          !isQuoteLine(arr[i], lineCols ? lineCols[i] : 0) &&
          !isThematicBreak(arr[i], lineCols ? lineCols[i] : 0)
        ) {
          rawBodyLines.push(arr[i]);
          i += 1;
        }
        return renderTableHtml(headerLine, rawBodyLines, tableAligns);
      };
      const tableCols = getTableColCount(arr, i, lineCols, lazyLines);
      if (tableCols > 0) {
        if (taskState) taskState.settled = true;
        const tableAligns = parseMarkdownTableAlignments(arr[i + 1]);
        i += 2;
        blocks.push(renderTableFromHeader(line, tableAligns));
        continue;
      }
      if (line.trim() === '') {
        i += 1;
        continue;
      }
      const paraLines = [];
      const paraLazy = [];
      let setextLevel = 0;
      let tableHeader = null;
      let tableAlignsFromPara = null;
      while (i < arr.length) {
        if (paraLines.length > 0 && !(lazyLines && lazyLines[i])) {
          const curCol = lineCols ? lineCols[i] : 0;
          const level = getSetextHeadingLevel(arr[i], curCol);
          if (level > 0) {
            setextLevel = level;
            i += 1;
            break;
          }
          const prevLine = paraLines[paraLines.length - 1];
          const prevWasLazy = paraLazy[paraLazy.length - 1];
          if (
            !(prevWasLazy && /^[ \t]/.test(prevLine)) &&
            isTableSeparatorForHeader(arr[i], curCol, prevLine)
          ) {
            tableHeader = paraLines.pop();
            tableAlignsFromPara = parseMarkdownTableAlignments(arr[i]);
            i += 1;
            break;
          }
          if (canInterruptParagraph(arr, i, lineCols)) {
            break;
          }
        }
        paraLines.push(arr[i]);
        paraLazy.push(Boolean(lazyLines && lazyLines[i]));
        i += 1;
      }
      if (setextLevel > 0) {
        if (taskState) taskState.settled = true;
        blocks.push(
          `<div class="sk-md-h sk-md-h${setextLevel}">${formatMdInline(paraLines.join('\n')).replace(/\n/g, '<br>')}</div>`
        );
      } else if (tableHeader !== null) {
        if (paraLines.length > 0) {
          blocks.push(renderParagraphBlock(paraLines));
        } else if (taskState) {
          taskState.settled = true;
        }
        blocks.push(renderTableFromHeader(tableHeader, tableAlignsFromPara));
      } else {
        blocks.push(renderParagraphBlock(paraLines));
      }
    }

    return blocks.join('');
  };

  return {
    html: unescapeSentinels(
      resolvePlaceholders(renderMdBlocks(text.split('\n'), 0), placeholders, MD_PLACEHOLDER_RE)
    ),
    bold,
    italic,
    italicSpans: italicSpans.map((sp) => ({ ...sp, text: unescapeSentinels(sp.text) })),
    singleAsteriskSpans: singleAsteriskSpans.map(unescapeSentinels)
  };
}

/**
 * Lightweight renderer for Slack's native `{ type: "markdown", text }` block,
 * which accepts standard CommonMark-style headings, **bold**, [links](url), and lists.
 */
export function renderStandardMarkdown(input) {
  return renderStandardMarkdownWithMeta(input).html;
}
