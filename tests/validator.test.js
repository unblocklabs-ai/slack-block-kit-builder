import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePayload } from '../core/validator.js';
import { EXAMPLES } from '../core/examples.js';

test('all valid curated examples pass validation with zero errors and zero warnings', () => {
  for (const ex of EXAMPLES) {
    if (ex.id === 'broken-agent-demo') continue;
    const report = validatePayload(ex.payload);
    assert.equal(report.valid, true, `Expected ${ex.id} to be valid, got: ${JSON.stringify(report.errors)}`);
    assert.equal(report.counts.errors, 0);
    assert.equal(report.counts.warnings, 0, `Expected ${ex.id} to have zero warnings, got: ${JSON.stringify(report.warnings)}`);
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
  assert.ok(warnCodes.has('MRKDWN_MANUAL_LIST'));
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

test('validator warns on manual bulleted and numbered lists in mrkdwn without false positives', () => {
  const casesThatWarn = [
    'Highlights:\n• First item\n• Second item',
    '• Single unicode bullet item',
    '•\u00A0Bullet with non-breaking space',
    '- Alpha\n- Beta',
    '  - Indented alpha\n  - Indented beta',
    '*- Bold alpha*\n*- Bold beta*',
    '_- Italic alpha_\n_- Italic beta_',
    '~- Strike alpha~\n~- Strike beta~',
    '- `alpha`\n- `beta`',
    '- ```alpha\nmore```\n- ```beta\nmore```',
    '* One\n* Two',
    '1. First step\n2. Second step',
    '1. `alpha`\n2. `beta`',
    '1. Parent\n  - Child',
    '*1. Will it bounce back?*\nNo.\n\n*2. Will I miss a reply?*\nNo.'
  ];

  for (const text of casesThatWarn) {
    const report = validatePayload({
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }]
    });
    assert.equal(report.valid, true);
    assert.ok(
      report.warnings.some((w) => w.code === 'MRKDWN_MANUAL_LIST'),
      `Expected MRKDWN_MANUAL_LIST for: ${JSON.stringify(text)}`
    );
  }

  const casesThatDoNotWarn = [
    'Checked by *Deploy Agent* • <#C01OPS|ops-deploys> • Today',
    '`status` • healthy',
    '```ok``` • healthy',
    '```first\nlast``` • healthy',
    '```first\nlast``` - tail\n- Signature',
    'Error rate dropped -5% vs last week.',
    'Keep *bold* words clean without spaces after asterisks.',
    '- Single trailing signature line',
    '2026. Year one summary\n2027. Year two summary',
    'Example:\n```\n- item one\n- item two\n• bullet\n```'
  ];

  for (const text of casesThatDoNotWarn) {
    const report = validatePayload({
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }]
    });
    assert.equal(report.valid, true);
    assert.ok(
      !report.warnings.some((w) => w.code === 'MRKDWN_MANUAL_LIST'),
      `Did not expect MRKDWN_MANUAL_LIST for: ${JSON.stringify(text)}`
    );
  }

  // Context blocks: a single leading bullet element is a common separator, not a list
  const contextSeparator = validatePayload({
    blocks: [
      {
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: 'Synced' },
          { type: 'mrkdwn', text: '• 5m ago' }
        ]
      }
    ]
  });
  assert.equal(contextSeparator.warnings.length, 0);

  // Context blocks & section.fields with multi-line lists DO warn with tailored hints
  const contextList = validatePayload({
    blocks: [
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: '• Item A\n• Item B' }]
      }
    ]
  });
  const ctxWarn = contextList.warnings.find((w) => w.code === 'MRKDWN_MANUAL_LIST');
  assert.ok(ctxWarn);
  assert.match(ctxWarn.hint, /out of "context"/);

  const fieldList = validatePayload({
    blocks: [
      {
        type: 'section',
        fields: [{ type: 'mrkdwn', text: '- Alpha\n- Beta' }]
      }
    ]
  });
  const fieldWarn = fieldList.warnings.find((w) => w.code === 'MRKDWN_MANUAL_LIST');
  assert.ok(fieldWarn);
  assert.match(fieldWarn.hint, /out of "section\.fields"/);
});

test('validator warns when long section text will collapse behind Show more and honors expand: true', () => {
  const longText =
    "Upgraded Sakara's live Meta ad grader on Cherry from a single tabular model to a *format-routed specialist pipeline* — combining fine-tuned vision for static creatives with *real video + Whisper audio analysis* for the first time.\n" +
    '• *Outcome:* *$235 vs $308* 7d_click CPA (Top-30% vs Bot-30%, *-23.9%*), *+0.087 AUC* on the locked recent fold (*p > baseline = 95.9%*)';

  const collapsed = validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: longText } }]
  });
  assert.equal(collapsed.valid, true);
  assert.ok(
    collapsed.warnings.some((w) => w.code === 'SECTION_TEXT_WILL_COLLAPSE'),
    'Long section without expand: true should emit SECTION_TEXT_WILL_COLLAPSE'
  );

  const expanded = validatePayload({
    blocks: [{ type: 'section', expand: true, text: { type: 'mrkdwn', text: longText } }]
  });
  assert.equal(expanded.valid, true);
  assert.ok(
    !expanded.warnings.some((w) => w.code === 'SECTION_TEXT_WILL_COLLAPSE'),
    'Section with expand: true should suppress SECTION_TEXT_WILL_COLLAPSE'
  );

  const asMarkdown = validatePayload({
    blocks: [{ type: 'markdown', text: longText }]
  });
  assert.equal(asMarkdown.valid, true);
  assert.ok(!asMarkdown.warnings.some((w) => w.code === 'SECTION_TEXT_WILL_COLLAPSE'));

  const badExpand = validatePayload({
    blocks: [{ type: 'section', expand: 'yes', text: { type: 'mrkdwn', text: 'short' } }]
  });
  assert.equal(badExpand.valid, false);
  assert.ok(badExpand.errors.some((e) => e.code === 'INVALID_SECTION_EXPAND'));
});
