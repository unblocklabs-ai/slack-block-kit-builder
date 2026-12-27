/**
 * URL hash & query parameter serialization compatible with Slack's official
 * Block Kit Builder (`https://app.slack.com/block-kit-builder/#<url-encoded-json>`),
 * plus optional gzip compression (`#gz=<base64url>`) for large payloads.
 */

import { hasAutoLinkedBareUrl } from './mrkdwn.js';

export function encodeSlackHash(payloadOrString) {
  const json =
    typeof payloadOrString === 'string'
      ? payloadOrString
      : JSON.stringify(payloadOrString);
  return `#${encodeURIComponent(json)}`;
}

const SLACK_BUILDER_DISALLOWED_MESSAGE_KEYS = new Set([
  'text',
  'channel',
  'thread_ts',
  'username',
  'icon_emoji',
  'icon_url',
  'unfurl_links',
  'unfurl_media',
  'mrkdwn',
  'reply_broadcast',
  'metadata',
  'parse',
  'link_names',
  'as_user'
]);

/**
 * Normalize a payload for Slack's official Block Kit Builder web app, which
 * rejects chat.postMessage envelope properties (like top-level "text" or "channel")
 * with `invalid additional property`.
 * Returns `null` when visible top-level text cannot be represented losslessly
 * (over 3,000 characters, or plain text containing auto-linked URLs).
 */
export function normalizeForOfficialSlackBuilder(payloadOrString) {
  let obj = payloadOrString;
  if (typeof payloadOrString === 'string') {
    try {
      obj = JSON.parse(payloadOrString);
    } catch {
      return payloadOrString;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return payloadOrString;
  }
  if (obj.type === 'modal' || obj.type === 'home') {
    return obj;
  }
  const hasVisibleText = typeof obj.text === 'string' && obj.text.length > 0;
  if (!Array.isArray(obj.blocks) && !Array.isArray(obj.attachments) && !hasVisibleText) {
    return obj;
  }
  const hasNonEmptyBlocks = Array.isArray(obj.blocks) && obj.blocks.length > 0;
  const synthesizeTextBlock = !hasNonEmptyBlocks && hasVisibleText;
  const cleaned = {};
  if (synthesizeTextBlock) {
    if (obj.text.length > 3000) {
      return null;
    }
    const useMrkdwn = obj.mrkdwn !== false && obj.parse !== 'full';
    const autoLink = obj.parse !== 'none';
    if (!useMrkdwn && autoLink && hasAutoLinkedBareUrl(obj.text)) {
      return null;
    }
    cleaned.blocks = [
      {
        type: 'section',
        expand: true,
        text: useMrkdwn
          ? {
              type: 'mrkdwn',
              text: obj.text,
              ...(obj.parse === 'none' ? { verbatim: true } : {})
            }
          : {
              type: 'plain_text',
              text: obj.text,
              emoji: false
            }
      }
    ];
  }
  for (const [key, value] of Object.entries(obj)) {
    if (SLACK_BUILDER_DISALLOWED_MESSAGE_KEYS.has(key)) continue;
    if (synthesizeTextBlock && key === 'blocks') continue;
    cleaned[key] = value;
  }
  return cleaned;
}

const OFFICIAL_BUILDER_UNSUPPORTED_REASON =
  "Slack's official Block Kit Builder cannot faithfully reproduce top-level text over 3,000 characters or plain text with auto-linked URLs; use Preview ↗ instead.";

export function buildOfficialSlackBuilderUrl(payloadOrString) {
  const normalized = normalizeForOfficialSlackBuilder(payloadOrString);
  if (normalized === null) return null;
  return `https://app.slack.com/block-kit-builder/${encodeSlackHash(normalized)}`;
}

export function buildShareState(payload) {
  if (!payload || typeof payload !== 'object') return null;
  try {
    const compact = JSON.stringify(payload);
    const hash = encodeSlackHash(compact);
    const officialBuilderUrl = buildOfficialSlackBuilderUrl(payload);
    return {
      compact,
      hash,
      officialBuilderUrl,
      officialBuilderDisabledReason: officialBuilderUrl ? null : OFFICIAL_BUILDER_UNSUPPORTED_REASON
    };
  } catch {
    return null;
  }
}

const PREVIEW_ENVELOPE_KEYS = new Set([
  'channel',
  'thread_ts',
  'username',
  'icon_emoji',
  'icon_url',
  'unfurl_links',
  'unfurl_media',
  'reply_broadcast',
  'metadata',
  'link_names',
  'as_user'
]);

const PREVIEW_DIAGNOSTIC_ENVELOPE_KEYS = new Set([
  'channel',
  'thread_ts',
  'username',
  'unfurl_links'
]);

const PREVIEW_FALLBACK_TEXT_KEYS = new Set(['text', 'mrkdwn', 'parse']);

function normalizeForPreview(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  if (payload.type === 'modal' || payload.type === 'home') {
    return payload;
  }
  const hasBlocks = Array.isArray(payload.blocks) && payload.blocks.length > 0;
  const hasFallbackText = typeof payload.text === 'string' && payload.text.trim() !== '';
  const preserveDiagnosticEnvelope = hasBlocks && !hasFallbackText;
  const cleaned = {};
  for (const [key, value] of Object.entries(payload)) {
    if (PREVIEW_ENVELOPE_KEYS.has(key)) {
      if (preserveDiagnosticEnvelope && PREVIEW_DIAGNOSTIC_ENVELOPE_KEYS.has(key)) {
        cleaned[key] = value;
      }
      continue;
    }
    if (hasBlocks && PREVIEW_FALLBACK_TEXT_KEYS.has(key)) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

export function buildPreviewUrl(payload, baseUrl, { surface = 'auto' } = {}) {
  if (!payload || typeof payload !== 'object') return null;
  try {
    const normalized = normalizeForPreview(payload);
    const hash = encodeSlackHash(normalized);
    if (hash.length > 8000) return null;
    const params = new URLSearchParams();
    params.set('preview', '1');
    if (['message', 'modal', 'home'].includes(surface)) {
      params.set('surface', surface);
    }
    return `${baseUrl}?${params.toString()}${hash}`;
  } catch {
    return null;
  }
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64url) {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export async function encodeCompressedHash(payloadOrString) {
  const json =
    typeof payloadOrString === 'string'
      ? payloadOrString
      : JSON.stringify(payloadOrString);
  if (typeof CompressionStream === 'undefined') {
    return encodeSlackHash(json);
  }
  const stream = new Blob([json])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return `#gz=${bytesToBase64Url(new Uint8Array(buffer))}`;
}

const STRICT_URI_COMPONENT_RE = /^(?:[A-Za-z0-9\-_.!~*'()]|%[0-9A-Fa-f]{2})+$/;

export async function decodeHash(hash) {
  if (!hash || hash === '#') return null;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;

  if (raw.startsWith('gz=')) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is not supported in this runtime.');
    }
    const bytes = base64UrlToBytes(raw.slice(3));
    const stream = new Blob([bytes])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  }

  // Unencoded fragments without "%" need no URI decoding (preserves raw JSON verbatim
  // and lets the validator report syntax/depth errors directly).
  if (!raw.includes('%')) {
    return raw;
  }

  // Slack's builder encodes JSON with encodeURIComponent (`#%7B...%7D`), which only emits
  // ECMA-262 uriUnescaped characters plus `%XX` escapes. Any fragment containing `%`
  // alongside characters that `encodeURIComponent` escapes (such as `{`, `}`, `:`, `/`,
  // `"`, `,`, or whitespace) is either direct unencoded raw JSON (containing literal `%`
  // like `50%` or `%2F`) or a partially encoded fragment whose `%` escapes are
  // ambiguous/lossy. Browser-pasted raw JSON fragments normalized by browsers to
  // `#{%22...%22}` are intentionally rejected as `INVALID_HASH` to avoid silently altering
  // percent escapes inside URLs and text; accept only verbatim valid raw JSON.
  if (!STRICT_URI_COMPONENT_RE.test(raw)) {
    try {
      JSON.parse(raw);
      return raw;
    } catch {
      throw new Error(
        'URL hash contains partially encoded or malformed raw JSON; encode the payload with encodeURIComponent (#%7B...) or #gz= compression.'
      );
    }
  }

  // Slack-compatible percent-encoded JSON (`#%7B...%7D`)
  return decodeURIComponent(raw);
}

export function parseQueryOptions(search = '') {
  const params = new URLSearchParams(search);
  const preview = params.get('preview') === '1' || params.get('preview') === 'true';
  const themeParam = params.get('theme');
  const theme = themeParam === 'dark' ? 'dark' : 'light';
  const surfaceParam = params.get('surface');
  const surface = ['auto', 'message', 'modal', 'home'].includes(surfaceParam)
    ? surfaceParam
    : 'auto';
  const widthParam = params.get('width') || 'desktop';
  const width = ['desktop', 'mobile', 'wide'].includes(widthParam)
    ? widthParam
    : /^\d{3,4}$/.test(widthParam)
      ? `${widthParam}px`
      : 'desktop';
  const bot = params.get('bot') || 'Unblock Agent';
  const issues = params.get('issues') === '1' || params.get('issues') === 'true';

  return { preview, theme, surface, width, bot, issues };
}
