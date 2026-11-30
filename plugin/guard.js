/**
 * Core pre-send guard for Slack Block Kit tool calls in OpenClaw.
 *
 * Design principles:
 * - Zero interference on plain-text Slack replies (fast no-op if no blocks/attachments/view).
 * - Zero interference on non-Slack tools (only inspects Slack-targeted calls).
 * - Blocks hard Slack API schema errors before calling Slack, returning actionable
 *   diagnostics + a ready-to-open ?preview=1 link so the agent can self-heal in 1 turn.
 * - Privacy-safe JSONL audit telemetry (codes + counts only, never message text or secrets).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeSlackHash, normalizeForOfficialSlackBuilder } from '../core/url-state.js';
import { validatePayload } from '../core/validator.js';

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  blockOnErrors: true,
  blockOnWarnings: false,
  blockWarningCodes: [],
  previewBaseUrl: 'https://unblocklabs-ai.github.io/slack-block-kit-builder/',
  auditLogPath: '~/.openclaw/audits/slack-blockkit-guard.jsonl'
});

const SLACK_TOOL_NAME_RE = /^(?:slack|mcp__slack)(?:$|[_:.-])/i;
const MESSAGE_TOOL_NAMES = new Set(['message', 'send_message', 'edit_message']);

export function resolveConfig(raw = {}) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: cfg.enabled !== false,
    blockOnErrors: cfg.blockOnErrors !== false,
    blockOnWarnings: cfg.blockOnWarnings === true,
    blockWarningCodes: Array.isArray(cfg.blockWarningCodes)
      ? cfg.blockWarningCodes.filter((c) => typeof c === 'string' && c.length > 0)
      : [],
    previewBaseUrl:
      typeof cfg.previewBaseUrl === 'string' && cfg.previewBaseUrl.trim()
        ? cfg.previewBaseUrl.trim().replace(/\/?$/, '/')
        : DEFAULT_CONFIG.previewBaseUrl,
    auditLogPath:
      typeof cfg.auditLogPath === 'string' ? cfg.auditLogPath : DEFAULT_CONFIG.auditLogPath
  };
}

export function expandHome(filePath) {
  if (!filePath || typeof filePath !== 'string') return '';
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/')) return path.join(os.homedir(), filePath.slice(2));
  return filePath;
}

/**
 * Determine whether a before_tool_call event targets Slack.
 */
export function isSlackToolCall(event, ctx = {}) {
  const toolName = String(event?.toolName || '').trim();
  if (!toolName) return false;

  if (SLACK_TOOL_NAME_RE.test(toolName)) {
    return true;
  }

  const params = event?.params && typeof event.params === 'object' ? event.params : {};
  if (MESSAGE_TOOL_NAMES.has(toolName.toLowerCase())) {
    const paramChannel = typeof params.channel === 'string' ? params.channel.toLowerCase() : '';
    const paramProvider = typeof params.provider === 'string' ? params.provider.toLowerCase() : '';
    if (paramChannel === 'slack' || paramProvider === 'slack') {
      return true;
    }
    if (!paramChannel && !paramProvider) {
      const ctxChannel = String(ctx?.channelId || ctx?.messageProvider || '').toLowerCase();
      if (ctxChannel === 'slack') {
        return true;
      }
    }
  }

  return false;
}

function tryParseJsonValue(val, fieldName) {
  if (typeof val !== 'string') {
    return { ok: true, value: val };
  }
  const trimmed = val.trim();
  if (!trimmed) {
    return { ok: true, value: undefined };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'INVALID_JSON',
        path: `$.${fieldName}`,
        message: `Malformed JSON string in "${fieldName}": ${err.message}`,
        hint: `Pass valid JSON for "${fieldName}" (or a native array/object).`
      }
    };
  }
}

/**
 * Extract a Block Kit payload from tool params.
 * Returns null immediately for plain-text Slack messages (no blocks/attachments/view).
 */
export function extractBlockKitPayload(params) {
  if (!params || typeof params !== 'object') return null;

  const hasBlocks = params.blocks !== undefined && params.blocks !== null && params.blocks !== '';
  const hasAttachments =
    params.attachments !== undefined && params.attachments !== null && params.attachments !== '';
  const hasView = params.view !== undefined && params.view !== null && params.view !== '';

  if (!hasBlocks && !hasAttachments && !hasView) {
    return null;
  }

  if (hasView) {
    const parsedView = tryParseJsonValue(params.view, 'view');
    if (!parsedView.ok) {
      return { parseError: parsedView.error, surface: 'modal' };
    }
    if (parsedView.value && typeof parsedView.value === 'object') {
      return {
        payload: parsedView.value,
        surface: parsedView.value.type === 'home' ? 'home' : 'modal'
      };
    }
    return {
      parseError: {
        code: 'INVALID_VIEW',
        path: '$.view',
        message: 'Slack view payload must be a JSON object.'
      },
      surface: 'modal'
    };
  }

  const payload = {};
  if (typeof params.text === 'string' && params.text.length > 0) {
    payload.text = params.text;
  } else if (typeof params.message === 'string' && params.message.length > 0) {
    payload.text = params.message;
  } else if (typeof params.content === 'string' && params.content.length > 0) {
    payload.text = params.content;
  }

  if (hasBlocks) {
    const parsedBlocks = tryParseJsonValue(params.blocks, 'blocks');
    if (!parsedBlocks.ok) {
      return { parseError: parsedBlocks.error, surface: 'message' };
    }
    if (parsedBlocks.value !== undefined) {
      payload.blocks = parsedBlocks.value;
    }
  }

  if (hasAttachments) {
    const parsedAttachments = tryParseJsonValue(params.attachments, 'attachments');
    if (!parsedAttachments.ok) {
      return { parseError: parsedAttachments.error, surface: 'message' };
    }
    if (parsedAttachments.value !== undefined) {
      payload.attachments = parsedAttachments.value;
    }
  }

  if (payload.blocks === undefined && payload.attachments === undefined) {
    return null;
  }

  return { payload, surface: 'message' };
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

export function formatBlockReason({ errors, blockedWarnings, warnings, payload, previewBaseUrl }) {
  const lines = ['Slack Block Kit validation blocked this tool call before sending:'];

  if (errors.length > 0) {
    lines.push('', `Errors (${errors.length} — Slack API will reject):`);
    for (const err of errors.slice(0, 8)) {
      lines.push(`- [${err.code}] ${err.path}: ${err.message}${err.hint ? ` Fix: ${err.hint}` : ''}`);
    }
    if (errors.length > 8) {
      lines.push(`- ...and ${errors.length - 8} more errors.`);
    }
  }

  if (blockedWarnings.length > 0) {
    lines.push('', `Blocked lint warnings (${blockedWarnings.length}):`);
    for (const w of blockedWarnings.slice(0, 6)) {
      lines.push(`- [${w.code}] ${w.path}: ${w.message}${w.hint ? ` Fix: ${w.hint}` : ''}`);
    }
  } else if (warnings.length > 0) {
    lines.push('', `Additional mrkdwn/layout warnings (${warnings.length}):`);
    for (const w of warnings.slice(0, 4)) {
      lines.push(`- [${w.code}] ${w.path}: ${w.message}`);
    }
  }

  const previewUrl = buildPreviewUrl(payload, previewBaseUrl);
  if (previewUrl) {
    lines.push('', `Preview & debug: ${previewUrl}`);
  }
  lines.push('', 'Fix the Block Kit payload above and retry the tool call.');

  return lines.join('\n');
}

export function appendAuditRecord(auditLogPath, record) {
  const resolved = expandHome(auditLogPath);
  if (!resolved) return;
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.appendFileSync(resolved, `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Telemetry must never break tool execution
  }
}

/**
 * Create the before_tool_call handler bound to resolved plugin config and logger.
 */
export function createBlockKitGuard({ pluginConfig, logger } = {}) {
  const config = resolveConfig(pluginConfig);
  const blockWarningSet = new Set(config.blockWarningCodes);

  return function handleBeforeToolCall(event, ctx = {}) {
    if (!config.enabled) return undefined;
    if (!isSlackToolCall(event, ctx)) return undefined;

    const extracted = extractBlockKitPayload(event?.params);
    if (!extracted) {
      // Plain-text Slack reply: zero overhead, no audit spam
      return undefined;
    }

    const report = extracted.parseError
      ? {
          valid: false,
          surface: extracted.surface,
          payload: null,
          counts: { blocks: 0, attachments: 0, errors: 1, warnings: 0 },
          errors: [extracted.parseError],
          warnings: []
        }
      : validatePayload(extracted.payload, { surface: extracted.surface });

    const blockedWarnings = config.blockOnWarnings
      ? report.warnings
      : report.warnings.filter((w) => blockWarningSet.has(w.code));

    const shouldBlock =
      (config.blockOnErrors && report.errors.length > 0) || blockedWarnings.length > 0;

    const verdict = shouldBlock
      ? 'blocked'
      : report.warnings.length > 0
        ? 'warn'
        : 'pass';

    appendAuditRecord(config.auditLogPath, {
      ts: new Date().toISOString(),
      toolName: String(event?.toolName || ''),
      surface: report.surface,
      verdict,
      blocks: report.counts.blocks,
      attachments: report.counts.attachments,
      errorCodes: report.errors.map((e) => e.code),
      warningCodes: report.warnings.map((w) => w.code),
      runId: event?.runId || ctx?.runId || null,
      sessionKey: ctx?.sessionKey || null
    });

    if (shouldBlock) {
      logger?.warn?.('slack-blockkit-guard blocked invalid Slack Block Kit tool call', {
        toolName: event?.toolName,
        errors: report.errors.map((e) => e.code),
        blockedWarnings: blockedWarnings.map((w) => w.code)
      });
      return {
        block: true,
        blockReason: formatBlockReason({
          errors: report.errors,
          blockedWarnings,
          warnings: report.warnings,
          payload: report.payload,
          previewBaseUrl: config.previewBaseUrl
        })
      };
    }

    if (report.warnings.length > 0) {
      logger?.info?.('slack-blockkit-guard passed with mrkdwn/layout warnings', {
        toolName: event?.toolName,
        warnings: report.warnings.map((w) => w.code)
      });
    }

    return undefined;
  };
}
