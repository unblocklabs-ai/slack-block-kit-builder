import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePayload } from '../core/validator.js';
import { EXAMPLES } from '../core/examples.js';

test('all valid curated examples pass validation with zero errors', () => {
  for (const ex of EXAMPLES) {
    if (ex.id === 'broken-agent-demo') continue;
    const report = validatePayload(ex.payload);
    assert.equal(report.valid, true, `Expected ${ex.id} to be valid, got: ${JSON.stringify(report.errors)}`);
    assert.equal(report.counts.errors, 0);
  }
});

test('broken-agent-demo catches expected schema errors and LLM mrkdwn warnings', () => {
  const demo = EXAMPLES.find((e) => e.id === 'broken-agent-demo');
  const report = validatePayload(demo.payload);
  assert.equal(report.valid, false);

  const errCodes = new Set(report.errors.map((e) => e.code));
  assert.ok(errCodes.has('INVALID_TEXT_TYPE'), 'Should reject mrkdwn in header');
  assert.ok(errCodes.has('DUPLICATE_ACTION_ID'), 'Should catch duplicate action_id');

  const warnCodes = new Set(report.warnings.map((w) => w.code));
  assert.ok(warnCodes.has('MRKDWN_DOUBLE_ASTERISK'));
  assert.ok(warnCodes.has('MRKDWN_MARKDOWN_LINK'));
  assert.ok(warnCodes.has('MRKDWN_HEADING'));
  assert.ok(warnCodes.has('MRKDWN_DOUBLE_TILDE'));
  assert.ok(warnCodes.has('MRKDWN_HTML_TAG'));
  assert.ok(!warnCodes.has('MISSING_FALLBACK_TEXT'), 'Pure blocks payload should not warn on missing fallback text');

  const envelopeReport = validatePayload({
    channel: 'C01OPS',
    blocks: [{ type: 'divider' }]
  });
  assert.ok(
    envelopeReport.warnings.some((w) => w.code === 'MISSING_FALLBACK_TEXT'),
    'chat.postMessage envelope without fallback text should warn'
  );
});

test('validator ignores markdown-like syntax inside code fences and inline code', () => {
  const report = validatePayload({
    text: 'Code example',
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: 'Use `**bold**` or:\n```\n### Heading\n[link](https://example.com)\n```'
        }
      }
    ]
  });
  assert.equal(report.valid, true);
  assert.equal(report.warnings.length, 0);
});

test('validator enforces Slack hard limits (blocks, header length, emoji on mrkdwn, modal title)', () => {
  const tooMany = Array.from({ length: 51 }, () => ({ type: 'divider' }));
  const r1 = validatePayload({ text: 'x', blocks: tooMany });
  assert.ok(r1.errors.some((e) => e.code === 'MAX_BLOCKS_EXCEEDED'));

  const r2 = validatePayload({
    text: 'x',
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: 'a'.repeat(151) } },
      { type: 'section', text: { type: 'mrkdwn', text: 'hi', emoji: true } }
    ]
  });
  assert.ok(r2.errors.some((e) => e.code === 'TEXT_TOO_LONG'));
  assert.ok(r2.errors.some((e) => e.code === 'EMOJI_ON_MRKDWN'));

  const r3 = validatePayload({
    type: 'modal',
    title: { type: 'plain_text', text: 'This modal title is way too long' },
    blocks: [
      {
        type: 'input',
        label: { type: 'plain_text', text: 'Name' },
        element: { type: 'plain_text_input', action_id: 'name_in' }
      }
    ]
  });
  assert.ok(r3.errors.some((e) => e.code === 'TEXT_TOO_LONG'));
  assert.ok(r3.errors.some((e) => e.code === 'MODAL_MISSING_SUBMIT'));
});

test('invalid JSON string returns INVALID_JSON report', () => {
  const report = validatePayload('{ bad json');
  assert.equal(report.valid, false);
  assert.equal(report.errors[0].code, 'INVALID_JSON');
});

test('validator warns on :emoji: shortcodes inside table raw_text cells', () => {
  const report = validatePayload({
    blocks: [
      {
        type: 'table',
        rows: [
          [{ type: 'raw_text', text: 'Status' }],
          [{ type: 'raw_text', text: ':large_green_circle:' }]
        ]
      }
    ]
  });
  assert.equal(report.valid, true);
  assert.ok(report.warnings.some((w) => w.code === 'TABLE_RAW_TEXT_EMOJI_SHORTCODE'));
});
