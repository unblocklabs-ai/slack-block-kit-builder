/**
 * URL hash & query parameter serialization compatible with Slack's official
 * Block Kit Builder (`https://app.slack.com/block-kit-builder/#<url-encoded-json>`),
 * plus optional gzip compression (`#gz=<base64url>`) for large payloads.
 */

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
  if (!Array.isArray(obj.blocks) && !Array.isArray(obj.attachments)) {
    return obj;
  }
  const cleaned = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!SLACK_BUILDER_DISALLOWED_MESSAGE_KEYS.has(key)) {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

export function buildOfficialSlackBuilderUrl(payloadOrString) {
  const normalized = normalizeForOfficialSlackBuilder(payloadOrString);
  return `https://app.slack.com/block-kit-builder/${encodeSlackHash(normalized)}`;
}

export function buildPreviewUrl(payload, baseUrl) {
  if (!payload || typeof payload !== 'object') return null;
  try {
    const normalized = normalizeForOfficialSlackBuilder(payload);
    const hash = encodeSlackHash(normalized);
    if (hash.length > 8000) return null;
    return `${baseUrl}?preview=1${hash}`;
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

  // Slack's builder encodes the JSON with encodeURIComponent; also tolerate raw JSON
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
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
