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
import { KNOWN_BLOCK_TYPES, validatePayload } from '../core/validator.js';

const PRESENTATION_BLOCK_TYPES = new Set([
  'text',
  'context',
  'divider',
  'buttons',
  'select',
  'table',
  'chart'
]);

const RAW_SLACK_TO_PRESENTATION_HINT = {
  header: 'Use presentation.title (string, <=150 chars) instead of a raw Slack "header" block.',
  section: 'Use { "type": "text", "text": "..." } instead of a raw Slack "section" block.',
  actions: 'Use { "type": "buttons", "buttons": [...] } or { "type": "select", "options": [...] } instead of raw Slack "actions".',
  rich_text: 'Use { "type": "text", "text": "..." } inside presentation.blocks, or send via Slack chat.postMessage for rich_text.'
};

/**
 * Validate OpenClaw's portable `MessagePresentation` targeting Slack AND compile
 * a previewable Slack Block Kit payload so mrkdwn/table linting & preview URLs apply.
 */
export function validatePresentation(presentation) {
  const errors = [];
  const warnings = [];
  const compiledBlocks = [];

  if (!presentation || typeof presentation !== 'object' || Array.isArray(presentation)) {
    return {
      valid: false,
      surface: 'message',
      payload: null,
      counts: { blocks: 0, attachments: 0, errors: 1, warnings: 0 },
      errors: [
        {
          code: 'INVALID_PRESENTATION',
          path: '$.presentation',
          message: 'presentation must be a JSON object with a "blocks" array.'
        }
      ],
      warnings: []
    };
  }

  if (presentation.title !== undefined) {
    if (typeof presentation.title !== 'string' || presentation.title.trim().length === 0) {
      errors.push({
        code: 'PRESENTATION_INVALID_TITLE',
        path: '$.presentation.title',
        message: 'presentation.title must be a non-empty string.'
      });
    } else if (presentation.title.length > 150) {
      errors.push({
        code: 'PRESENTATION_TITLE_TOO_LONG',
        path: '$.presentation.title',
        message: `presentation.title exceeds Slack header limit of 150 chars (got ${presentation.title.length}).`,
        hint: `Shorten by ${presentation.title.length - 150} chars.`
      });
    } else {
      compiledBlocks.push({
        type: 'header',
        text: { type: 'plain_text', text: presentation.title, emoji: true }
      });
    }
  }

  if (!Array.isArray(presentation.blocks) || presentation.blocks.length === 0) {
    errors.push({
      code: 'PRESENTATION_MISSING_BLOCKS',
      path: '$.presentation.blocks',
      message: 'presentation.blocks must be a non-empty array of portable blocks.'
    });
  } else {
    presentation.blocks.forEach((blk, idx) => {
      const bPath = `$.presentation.blocks[${idx}]`;
      if (!blk || typeof blk !== 'object' || Array.isArray(blk)) {
        errors.push({
          code: 'PRESENTATION_INVALID_BLOCK',
          path: bPath,
          message: 'Each presentation block must be an object.'
        });
        return;
      }

      const type = blk.type;
      if (typeof type !== 'string' || !type) {
        errors.push({
          code: 'PRESENTATION_MISSING_BLOCK_TYPE',
          path: `${bPath}.type`,
          message: 'Presentation block is missing required "type".'
        });
        return;
      }

      if (!PRESENTATION_BLOCK_TYPES.has(type)) {
        if (KNOWN_BLOCK_TYPES.has(type)) {
          errors.push({
            code: 'PRESENTATION_RAW_SLACK_BLOCK',
            path: `${bPath}.type`,
            message: `Raw Slack Block Kit block "${type}" is not valid inside OpenClaw presentation.blocks.`,
            hint:
              RAW_SLACK_TO_PRESENTATION_HINT[type] ||
              'Use OpenClaw portable types (text, context, divider, buttons, select, table, chart) in presentation.blocks.'
          });
        } else {
          errors.push({
            code: 'PRESENTATION_UNKNOWN_BLOCK',
            path: `${bPath}.type`,
            message: `Unknown presentation block type "${type}". Allowed: text, context, divider, buttons, select, table, chart.`
          });
        }
        return;
      }

      switch (type) {
        case 'text':
          if (typeof blk.text !== 'string' || blk.text.trim().length === 0) {
            errors.push({
              code: 'PRESENTATION_EMPTY_TEXT',
              path: `${bPath}.text`,
              message: 'presentation text block requires a non-empty string "text".'
            });
          } else {
            if (blk.text.length > 3000) {
              errors.push({
                code: 'PRESENTATION_TEXT_TOO_LONG',
                path: `${bPath}.text`,
                message: `presentation text block is ${blk.text.length} chars (>3000); @openclaw/slack will downgrade the entire card to plain text.`,
                hint: 'Split long text across multiple presentation text blocks (each <= 3000 chars).'
              });
            }
            compiledBlocks.push({
              type: 'section',
              text: { type: 'mrkdwn', text: blk.text }
            });
          }
          break;

        case 'context':
          if (typeof blk.text !== 'string' || blk.text.trim().length === 0) {
            errors.push({
              code: 'PRESENTATION_EMPTY_TEXT',
              path: `${bPath}.text`,
              message: 'presentation context block requires a non-empty string "text".'
            });
          } else {
            if (blk.text.length > 3000) {
              errors.push({
                code: 'PRESENTATION_TEXT_TOO_LONG',
                path: `${bPath}.text`,
                message: `presentation context block is ${blk.text.length} chars (>3000); @openclaw/slack will downgrade the entire card to plain text.`
              });
            }
            compiledBlocks.push({
              type: 'context',
              elements: [{ type: 'mrkdwn', text: blk.text }]
            });
          }
          break;

        case 'divider':
          compiledBlocks.push({ type: 'divider' });
          break;

        case 'buttons':
          if (!Array.isArray(blk.buttons) || blk.buttons.length === 0) {
            errors.push({
              code: 'PRESENTATION_EMPTY_BUTTONS',
              path: `${bPath}.buttons`,
              message: 'presentation buttons block requires a non-empty "buttons" array.'
            });
          } else {
            const elements = blk.buttons.map((btn, bIdx) => {
              const label = btn?.label ?? btn?.text ?? '';
              if (typeof label !== 'string' || label.length === 0) {
                errors.push({
                  code: 'PRESENTATION_INVALID_BUTTON',
                  path: `${bPath}.buttons[${bIdx}]`,
                  message: 'Each presentation button requires a non-empty string "label".'
                });
              } else if (label.length > 75) {
                errors.push({
                  code: 'TEXT_TOO_LONG',
                  path: `${bPath}.buttons[${bIdx}].label`,
                  message: `Button label exceeds Slack limit of 75 chars (got ${label.length}).`
                });
              }
              return {
                type: 'button',
                text: { type: 'plain_text', text: String(label || 'Button'), emoji: true },
                action_id: `pres_btn_${idx}_${bIdx}`,
                ...(btn?.style === 'primary' || btn?.style === 'danger' ? { style: btn.style } : {})
              };
            });
            compiledBlocks.push({ type: 'actions', elements });
          }
          break;

        case 'select':
          if (!Array.isArray(blk.options) || blk.options.length === 0) {
            errors.push({
              code: 'PRESENTATION_EMPTY_OPTIONS',
              path: `${bPath}.options`,
              message: 'presentation select block requires a non-empty "options" array.'
            });
          } else {
            compiledBlocks.push({
              type: 'actions',
              elements: [
                {
                  type: 'static_select',
                  action_id: `pres_sel_${idx}`,
                  placeholder: { type: 'plain_text', text: String(blk.placeholder || 'Select an item') },
                  options: blk.options.slice(0, 100).map((opt, oIdx) => ({
                    text: { type: 'plain_text', text: String(opt?.label ?? opt?.value ?? `Option ${oIdx + 1}`) },
                    value: String(opt?.value ?? `opt_${oIdx}`)
                  }))
                }
              ]
            });
          }
          break;

        case 'table':
          if (!Array.isArray(blk.headers) || blk.headers.length === 0) {
            errors.push({
              code: 'PRESENTATION_TABLE_MISSING_HEADERS',
              path: `${bPath}.headers`,
              message: 'presentation table block requires a non-empty "headers" array.'
            });
          } else if (blk.headers.length > 20) {
            errors.push({
              code: 'TABLE_TOO_MANY_COLUMNS',
              path: `${bPath}.headers`,
              message: `Slack table allows at most 20 columns (got ${blk.headers.length}).`
            });
          }
          if (!Array.isArray(blk.rows)) {
            errors.push({
              code: 'PRESENTATION_TABLE_MISSING_ROWS',
              path: `${bPath}.rows`,
              message: 'presentation table block requires a "rows" array.'
            });
          } else {
            if (blk.rows.length > 99) {
              errors.push({
                code: 'TABLE_TOO_MANY_ROWS',
                path: `${bPath}.rows`,
                message: `Slack table allows at most 100 rows including header (got ${blk.rows.length + 1}).`
              });
            }
            const expectedWidth = Array.isArray(blk.headers) ? blk.headers.length : 0;
            blk.rows.forEach((row, rIdx) => {
              if (!Array.isArray(row) || (expectedWidth > 0 && row.length !== expectedWidth)) {
                errors.push({
                  code: 'PRESENTATION_TABLE_WIDTH_MISMATCH',
                  path: `${bPath}.rows[${rIdx}]`,
                  message: `Table row ${rIdx} has ${Array.isArray(row) ? row.length : 0} cells; expected ${expectedWidth} to match headers.`
                });
              }
            });
          }
          if (Array.isArray(blk.headers) && Array.isArray(blk.rows)) {
            compiledBlocks.push({
              type: 'table',
              rows: [
                blk.headers.map((h) => ({ type: 'raw_text', text: String(h ?? '') })),
                ...blk.rows
                  .filter(Array.isArray)
                  .map((r) => r.map((c) => ({ type: 'raw_text', text: String(c ?? '') })))
              ]
            });
          }
          break;

        case 'chart':
          if (typeof blk.title !== 'string' || !blk.title.trim()) {
            errors.push({
              code: 'PRESENTATION_CHART_MISSING_TITLE',
              path: `${bPath}.title`,
              message: 'presentation chart block requires a non-empty "title".'
            });
          }
          compiledBlocks.push({
            type: 'card',
            title: String(blk.title || 'Chart')
          });
          break;

        default:
          break;
      }
    });
  }

  if (compiledBlocks.length > 50) {
    errors.push({
      code: 'PRESENTATION_TOO_MANY_BLOCKS',
      path: '$.presentation.blocks',
      message: `Compiled Slack message has ${compiledBlocks.length} blocks (>50); @openclaw/slack will downgrade to plain text.`
    });
  }

  // Run Block Kit mrkdwn/table linter on the compiled blocks to collect soft warnings
  const compiledPayload = compiledBlocks.length > 0 ? { blocks: compiledBlocks } : null;
  if (compiledPayload) {
    const bkReport = validatePayload(compiledPayload, { surface: 'message' });
    warnings.push(...bkReport.warnings);
  }

  return {
    valid: errors.length === 0,
    surface: 'message',
    payload: compiledPayload,
    counts: {
      blocks: compiledBlocks.length,
      attachments: 0,
      errors: errors.length,
      warnings: warnings.length
    },
    errors,
    warnings
  };
}

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  blockOnErrors: true,
  blockOnWarnings: false,
  blockWarningCodes: [],
  previewBaseUrl: 'https://unblocklabs-ai.github.io/slack-block-kit-builder/',
  auditLogPath: '~/.openclaw/audits/slack-blockkit-guard.jsonl'
});

const SLACK_TOOL_NAME_RE = /(?:^|__|[:./-])slack(?:$|[_:.-])/i;
const MESSAGE_TOOL_RE = /(?:^|__|[:./-])(?:message|send_message|edit_message)$/i;
const SLACK_TARGET_ID_RE = /^(?:channel:|user:|dm:)?[CDGU][A-Z0-9]{8,}$/i;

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
 * Determine whether a before_tool_call event targets Slack (or an OpenClaw message presentation
 * when no non-Slack channel is explicitly specified).
 */
export function isSlackToolCall(event, ctx = {}) {
  const toolName = String(event?.toolName || '').trim();
  if (!toolName) return false;

  if (SLACK_TOOL_NAME_RE.test(toolName)) {
    return true;
  }

  const params = event?.params && typeof event.params === 'object' ? event.params : {};
  if (MESSAGE_TOOL_RE.test(toolName)) {
    const paramChannel = typeof params.channel === 'string' ? params.channel.trim().toLowerCase() : '';
    const paramProvider = typeof params.provider === 'string' ? params.provider.trim().toLowerCase() : '';

    // Respect explicit non-Slack destinations (e.g. telegram, discord, whatsapp)
    if (paramChannel && paramChannel !== 'slack') return false;
    if (paramProvider && paramProvider !== 'slack') return false;
    if (paramChannel === 'slack' || paramProvider === 'slack') return true;

    const requesterChannel = String(ctx?.requester?.channel || '').toLowerCase();
    if (requesterChannel && requesterChannel !== 'slack') return false;
    if (requesterChannel === 'slack') return true;

    const ctxChannel = String(ctx?.channelId || ctx?.messageProvider || '').toLowerCase();
    if (ctxChannel === 'slack' || SLACK_TARGET_ID_RE.test(ctxChannel)) return true;

    if (typeof ctx?.sessionKey === 'string' && /(?:^|:)slack(?::|$)/i.test(ctx.sessionKey)) {
      return true;
    }

    const target = String(params.target || params.to || '');
    if (SLACK_TARGET_ID_RE.test(target)) return true;

    // Portable MessagePresentation rules (table width, raw Slack blocks in presentation, etc.)
    // apply even if channel context is omitted on the message tool.
    if (params.presentation !== undefined && params.presentation !== null) {
      return true;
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
 * Extract a Block Kit or OpenClaw MessagePresentation payload from tool params.
 * Returns null immediately for plain-text Slack messages (no blocks/attachments/view/presentation).
 */
export function extractBlockKitPayload(params) {
  if (!params || typeof params !== 'object') return null;

  const hasPresentation =
    params.presentation !== undefined && params.presentation !== null && params.presentation !== '';
  const hasBlocks = params.blocks !== undefined && params.blocks !== null && params.blocks !== '';
  const hasAttachments =
    params.attachments !== undefined && params.attachments !== null && params.attachments !== '';
  const hasView = params.view !== undefined && params.view !== null && params.view !== '';

  if (!hasPresentation && !hasBlocks && !hasAttachments && !hasView) {
    return null;
  }

  if (hasPresentation && !hasBlocks && !hasAttachments && !hasView) {
    const parsedPres = tryParseJsonValue(params.presentation, 'presentation');
    if (!parsedPres.ok) {
      return { parseError: parsedPres.error, surface: 'message', kind: 'presentation' };
    }
    return { presentation: parsedPres.value, surface: 'message', kind: 'presentation' };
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
      : extracted.kind === 'presentation'
        ? validatePresentation(extracted.presentation)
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
