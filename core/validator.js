/**
 * Slack Block Kit structural validator + LLM/agent bug linter.
 * Produces deterministic, machine-readable diagnostics for both humans and agents.
 */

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
    .replace(/<[^|>\s]+\|([^>]+)>/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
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
  const raw = block.text.text;
  const visible = block.text.type === 'mrkdwn' ? stripMrkdwnForLength(raw) : raw;
  const trimmed = visible.trim();
  const visibleChars = trimmed.length;
  const lines = trimmed ? trimmed.split('\n') : [];
  const estimatedLines = lines.reduce((sum, ln) => sum + Math.max(1, Math.ceil(ln.length / 72)), 0);

  if (block.expand === true) {
    return { collapses: false, visibleChars, estimatedLines };
  }

  const collapses =
    visibleChars > SECTION_COLLAPSE_CHAR_LIMIT || estimatedLines >= SECTION_COLLAPSE_LINE_LIMIT;
  return { collapses, visibleChars, estimatedLines };
}

/**
 * Strip triple-backtick code fences and inline backtick spans before scanning
 * mrkdwn for accidental CommonMark patterns (so code examples don't false-positive).
 */
function stripCodeFromMrkdwn(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ');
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

function lintMrkdwnText(text, path, warnings, { blockType = 'section' } = {}) {
  if (typeof text !== 'string') return;

  // Unclosed code fence
  const fenceMatches = text.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 !== 0) {
    warnings.push({
      code: 'MRKDWN_UNCLOSED_CODE_FENCE',
      path,
      message: 'Unclosed triple-backtick code fence (```) in mrkdwn.',
      hint: 'Close every ``` block so following text does not render as raw code.'
    });
  }

  const clean = stripCodeFromMrkdwn(text);

  // **bold** instead of *bold*
  if (/\*\*[^*\n]+?\*\*/.test(clean)) {
    warnings.push({
      code: 'MRKDWN_DOUBLE_ASTERISK',
      path,
      message: 'Found **bold** syntax inside mrkdwn; Slack renders double asterisks literally.',
      hint: 'Use single asterisks (*bold*) in mrkdwn, or switch to a "markdown" block.'
    });
  }

  // [label](https://...) instead of <https://...|label>
  if (/\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/.test(clean)) {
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
  if (/~~[^~\n]+?~~/.test(clean)) {
    warnings.push({
      code: 'MRKDWN_DOUBLE_TILDE',
      path,
      message: 'Found ~~strike~~ syntax inside mrkdwn; Slack uses single tildes (~strike~).',
      hint: 'Replace ~~text~~ with ~text~.'
    });
  }

  // Common HTML tags inside mrkdwn
  if (/<\/?(?:b|strong|i|em|u|br|p|div|span|a|ul|ol|li|h[1-6])\b[^>]*>/i.test(clean)) {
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
  const lines = maskCodeForLineLint(text).split(/\r?\n/);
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
          : 'Use a "rich_text" block with "rich_text_list" (style: "bullet" or "ordered") for native Slack lists (or a "markdown" block in messages).';
    warnings.push({
      code: 'MRKDWN_MANUAL_LIST',
      path,
      message: 'Found manual bullet or numbered list inside mrkdwn; Slack mrkdwn has no native hanging-indent lists.',
      hint
    });
  }
}

function lintPlainText(text, path, warnings) {
  if (typeof text !== 'string') return;
  if (/<https?:\/\/[^>\s]+(?:\|[^>\n]+)?>/.test(text)) {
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

export function inferSurface(payload, explicitSurface = 'auto') {
  if (explicitSurface && explicitSurface !== 'auto') {
    return explicitSurface;
  }
  if (payload && typeof payload === 'object') {
    if (payload.type === 'modal') return 'modal';
    if (payload.type === 'home') return 'home';
  }
  return 'message';
}

function validateTextObject(
  obj,
  path,
  { requiredType, maxLength, allowEmpty = false, blockType = 'section', errors, warnings }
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
      message: `Expected text type "${requiredType}", got "${obj.type ?? 'undefined'}".`,
      hint: requiredType === 'plain_text'
        ? 'Slack requires "plain_text" here (mrkdwn is rejected by the API).'
        : undefined
    });
  } else if (obj.type !== 'plain_text' && obj.type !== 'mrkdwn') {
    errors.push({
      code: 'INVALID_TEXT_TYPE',
      path: `${path}.type`,
      message: `Text object type must be "plain_text" or "mrkdwn", got "${obj.type ?? 'undefined'}".`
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
    lintMrkdwnText(obj.text, `${path}.text`, warnings, { blockType });
  } else if (obj.type === 'plain_text') {
    lintPlainText(obj.text, `${path}.text`, warnings);
  }
}

function validateElement(el, path, { allowedSet, actionIds, errors, warnings }) {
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
      message: `Element type "${el.type}" is not allowed in this slot.`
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

  if (el.type === 'button') {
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
        message: `Button style must be "primary" or "danger" (or omitted for default), got "${el.style}".`
      });
    }
    if (el.value !== undefined && (typeof el.value !== 'string' || el.value.length > 2000)) {
      errors.push({
        code: 'INVALID_BUTTON_VALUE',
        path: `${path}.value`,
        message: 'Button "value" must be a string up to 2000 characters.'
      });
    }
    if (el.url !== undefined && (typeof el.url !== 'string' || el.url.length > 3000)) {
      errors.push({
        code: 'INVALID_BUTTON_URL',
        path: `${path}.url`,
        message: 'Button "url" must be a string up to 3000 characters.'
      });
    }
  } else if (el.type === 'image') {
    if (!el.image_url && !el.slack_file) {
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
    if (!Array.isArray(el.options) && !Array.isArray(el.option_groups)) {
      errors.push({
        code: 'MISSING_SELECT_OPTIONS',
        path,
        message: `${el.type} requires an "options" or "option_groups" array.`
      });
    } else if (Array.isArray(el.options)) {
      if (el.options.length > 100) {
        errors.push({
          code: 'TOO_MANY_OPTIONS',
          path: `${path}.options`,
          message: `Select menu allows at most 100 options (got ${el.options.length}).`
        });
      }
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
        }
      });
    }
  } else if (el.type === 'overflow') {
    if (!Array.isArray(el.options) || el.options.length < 2 || el.options.length > 5) {
      errors.push({
        code: 'INVALID_OVERFLOW_OPTIONS',
        path: `${path}.options`,
        message: 'Overflow menu requires between 2 and 5 options.'
      });
    }
  } else if (el.type === 'checkboxes' || el.type === 'radio_buttons') {
    if (!Array.isArray(el.options) || el.options.length === 0 || el.options.length > 10) {
      errors.push({
        code: 'INVALID_CHOICE_OPTIONS',
        path: `${path}.options`,
        message: `${el.type} requires between 1 and 10 options.`
      });
    }
  }
}

function validateBlock(block, path, { surface, blockIds, actionIds, state, errors, warnings }) {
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
      message: `Unknown block type "${block.type}".`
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
          errors,
          warnings
        });
        const collapse = analyzeSectionCollapse(block);
        if (collapse.collapses) {
          warnings.push({
            code: 'SECTION_TEXT_WILL_COLLAPSE',
            path: `${path}.text.text`,
            message: `Section text (~${collapse.visibleChars} chars, ~${collapse.estimatedLines} lines) will be collapsed by Slack behind a "Show more" / "Show less" toggle.`,
            hint: 'Use a "rich_text" or "markdown" block instead, set "expand": true on the section block, or shorten/split text under ~280 chars / 4 lines.'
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
          block.fields.forEach((field, i) => {
            validateTextObject(field, `${path}.fields[${i}]`, {
              maxLength: 2000,
              blockType: 'section_field',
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
              errors,
              warnings
            });
          } else {
            errors.push({
              code: 'INVALID_CONTEXT_ELEMENT',
              path: elPath,
              message: `Context elements must be "image", "mrkdwn", or "plain_text", got "${el?.type ?? 'undefined'}".`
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
            errors,
            warnings
          });
        });
      }
      break;

    case 'image':
      if (!block.image_url && !block.slack_file) {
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
      if (!block.element) {
        errors.push({
          code: 'INPUT_MISSING_ELEMENT',
          path: `${path}.element`,
          message: 'Input block requires an "element" object.'
        });
      } else {
        validateElement(block.element, `${path}.element`, {
          allowedSet: KNOWN_INPUT_ELEMENTS,
          actionIds,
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
              if (
                cell?.type === 'raw_text' &&
                typeof cell.text === 'string' &&
                /:[a-z0-9_+-]+:/i.test(cell.text)
              ) {
                warnings.push({
                  code: 'TABLE_RAW_TEXT_EMOJI_SHORTCODE',
                  path: `${path}.rows[${rIdx}][${cIdx}].text`,
                  message:
                    'Table raw_text cells do not parse :emoji: shortcodes; Slack renders them literally.',
                  hint: 'Use a Unicode emoji (e.g. 🟢) or a rich_text cell with { "type": "emoji", "name": "..." }.'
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
      } else if (block.text.length > 12000) {
        errors.push({
          code: 'TEXT_TOO_LONG',
          path: `${path}.text`,
          message: `Markdown block exceeds 12,000 characters (got ${block.text.length}).`
        });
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
          message: `task_card status must be pending, in_progress, complete, or error (got "${block.status}").`
        });
      }
      break;

    case 'video':
      if (!block.video_url) {
        errors.push({
          code: 'MISSING_VIDEO_URL',
          path: `${path}.video_url`,
          message: 'Video block requires "video_url".'
        });
      }
      if (!block.thumbnail_url) {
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
      break;

    default:
      break;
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
    } catch (err) {
      return {
        valid: false,
        surface: requestedSurface === 'auto' ? 'message' : requestedSurface,
        payload: null,
        counts: { blocks: 0, attachments: 0, errors: 1, warnings: 0 },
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
      surface: requestedSurface === 'auto' ? 'message' : requestedSurface,
      payload: null,
      counts: { blocks: 0, attachments: 0, errors: 1, warnings: 0 },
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
  const state = { hasInputBlock: false, tableCount: 0 };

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

  if (attachments) {
    attachments.forEach((att, aIdx) => {
      if (att && Array.isArray(att.blocks)) {
        totalBlocks += att.blocks.length;
        att.blocks.forEach((block, bIdx) => {
          validateBlock(block, `$.attachments[${aIdx}].blocks[${bIdx}]`, {
            surface,
            blockIds,
            actionIds,
            state,
            errors,
            warnings
          });
        });
      }
    });
  }

  if (surface === 'modal' && state.hasInputBlock && !payload.submit) {
    errors.push({
      code: 'MODAL_MISSING_SUBMIT',
      path: '$.submit',
      message: 'Modals containing "input" blocks require a "submit" plain_text button.'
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
    errors,
    warnings
  };
}
