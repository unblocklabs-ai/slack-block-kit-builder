import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { validatePayload } from '../core/validator.js';
import { isValidActionUrl, renderMrkdwn, renderStandardMarkdownWithMeta } from '../core/mrkdwn.js';
import { renderPayload } from '../core/renderer.js';
import {
  buildOfficialSlackBuilderUrl,
  buildPreviewUrl,
  buildShareState,
  decodeHash,
  encodeSlackHash,
  normalizeForOfficialSlackBuilder,
  parseQueryOptions
} from '../core/url-state.js';
import { EXAMPLES } from '../core/examples.js';

const CLI_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../skills/slack-block-kit/scripts/validate.mjs'
);

function countTags(html, tag) {
  return (html.match(new RegExp(`<${tag}(?:\\s|>)`, 'g')) || []).length;
}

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

test('validator flags single-asterisk emphasis in markdown blocks and reports formatting counts', () => {
  const warned = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '*What we found*\n* *Outcome:* *$235 vs $308* CPA\n- Regular bullet item\n* Star bullet item'
      }
    ]
  });
  assert.equal(warned.valid, true);
  assert.deepEqual(warned.formatting, {
    bold: 0,
    italic: 3,
    italicSamples: ['What we found', 'Outcome:', '$235 vs $308']
  });
  const singleWarn = warned.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(singleWarn, 'Expected MARKDOWN_SINGLE_ASTERISK warning');
  assert.match(singleWarn.message, /"What we found"/);
  assert.match(singleWarn.message, /"Outcome:"/);
  assert.match(singleWarn.message, /"\$235 vs \$308"/);
  assert.ok(!warned.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'));

  // Fixing single *text* to **bold** clears the warning
  const fixedBold = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '**What we found**\n* **Outcome:** **$235 vs $308** CPA'
      }
    ]
  });
  assert.equal(fixedBold.valid, true);
  assert.equal(fixedBold.warnings.length, 0);
  assert.deepEqual(fixedBold.formatting, {
    bold: 3,
    italic: 0,
    italicSamples: []
  });

  // Fixing single *text* to _italic_ clears the warning too (no ITALICS_WITHOUT_BOLD)
  const fixedItalic = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '_What we found_\n_Outcome:_ _$235 vs $308_ CPA'
      }
    ]
  });
  assert.equal(fixedItalic.valid, true);
  assert.equal(fixedItalic.warnings.length, 0);
  assert.deepEqual(fixedItalic.formatting, {
    bold: 0,
    italic: 3,
    italicSamples: ['What we found', 'Outcome:', '$235 vs $308']
  });

  // No false positives on **bold**, ***bold italic***, bullets, math, code, or URLs
  const cleanMd = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text:
          '**Bold** and __also bold__ and ***both***\n' +
          '* Bullet one\n* Bullet two\n' +
          'Compute 2 * 3 * 4 quickly.\n' +
          'Code `*not_italic*` and:\n```\n*block_code*\n```\n' +
          'See [docs](https://example.com/a_*b*_c) and https://example.com/x_*y*_z'
      }
    ]
  });
  assert.equal(cleanMd.valid, true);
  assert.equal(cleanMd.warnings.length, 0);
  assert.deepEqual(cleanMd.formatting, {
    bold: 3,
    italic: 1,
    italicSamples: ['both']
  });
  const cleanMdHtml = renderPayload(cleanMd.payload);
  assert.equal(countTags(cleanMdHtml, 'strong'), cleanMd.formatting.bold);
  assert.equal(countTags(cleanMdHtml, 'em'), cleanMd.formatting.italic);

  // Nested single *italic* inside **bold** is still flagged and matches preview HTML
  const nested = validatePayload({
    blocks: [{ type: 'markdown', text: '**hello *world* ok**' }]
  });
  assert.equal(nested.formatting.bold, 1);
  assert.equal(nested.formatting.italic, 1);
  assert.ok(nested.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const nestedHtml = renderPayload(nested.payload);
  assert.equal(countTags(nestedHtml, 'strong'), 1);
  assert.equal(countTags(nestedHtml, 'em'), 1);
});

test('validator catches bold-shaped italics in mrkdwn, text-only messages, and rich_text', () => {
  // Synthetic fixture matching 4 headings + 2 labels + 2 inline italics (8 total, 0 bold)
  const syntheticItalicBody = [
    'Team — we noticed two staging configs differed: _Alpha Digest_ and _Beta Weekly_.',
    '_What we found_',
    'The saved snapshot had the expected target routes.',
    '_What we checked next_',
    'We reviewed all five queued jobs.',
    '_Before the next run_',
    'Please hold off on cloning either template.',
    '_Could the admins help with two items today?_',
    '_Audit logs:_ Export the edit and scheduling history.',
    '_Read access:_ Enable read-only API scope.'
  ].join('\n');

  // Text-only message payload
  const textOnly = validatePayload({ text: syntheticItalicBody });
  assert.equal(textOnly.valid, true);
  assert.deepEqual(textOnly.formatting, {
    bold: 0,
    italic: 8,
    italicSamples: [
      'Alpha Digest',
      'Beta Weekly',
      'What we found',
      'What we checked next',
      'Before the next run'
    ]
  });
  const textWarn = textOnly.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(textWarn, 'Expected SUSPICIOUS_ITALIC_EMPHASIS on text-only payload');
  assert.equal(textWarn.path, '$.text');
  assert.match(textWarn.message, /"What we found"/);
  assert.ok(!textOnly.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'));

  // Same content in a section block with expand: true
  const sectionItalic = validatePayload({
    blocks: [{ type: 'section', expand: true, text: { type: 'mrkdwn', text: syntheticItalicBody } }]
  });
  assert.ok(sectionItalic.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));
  assert.equal(sectionItalic.formatting.bold, 0);
  assert.equal(sectionItalic.formatting.italic, 8);

  // Corrected bold version passes with zero warnings
  const fixedBody = [
    'Team — we noticed two staging configs differed: *Alpha Digest* and *Beta Weekly*.',
    '*What we found*',
    'The saved snapshot had the expected target routes.',
    '*What we checked next*',
    'We reviewed all five queued jobs.',
    '*Before the next run*',
    'Please hold off on cloning either template.',
    '*Could the admins help with two items today?*',
    '*Audit logs:* Export the edit and scheduling history.',
    '*Read access:* Enable read-only API scope.'
  ].join('\n');
  const sectionBold = validatePayload({
    blocks: [{ type: 'section', expand: true, text: { type: 'mrkdwn', text: fixedBody } }]
  });
  assert.equal(sectionBold.valid, true);
  assert.equal(sectionBold.warnings.length, 0);
  assert.deepEqual(sectionBold.formatting, {
    bold: 8,
    italic: 0,
    italicSamples: []
  });

  // rich_text with italic heading + italic list labels (including split italic nodes)
  const richItalic = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'What we found', style: { italic: true } },
              { type: 'text', text: '\nChecked all five queued jobs.\n' },
              { type: 'text', text: 'Before the next run', style: { italic: true } }
            ]
          },
          {
            type: 'rich_text_list',
            style: 'bullet',
            elements: [
              {
                type: 'rich_text_section',
                elements: [
                  { type: 'text', text: 'Audit ', style: { italic: true } },
                  { type: 'text', text: 'logs: ', style: { italic: true } },
                  { type: 'text', text: 'Export history.' }
                ]
              },
              {
                type: 'rich_text_section',
                elements: [
                  { type: 'text', text: 'Read access', style: { italic: true } },
                  { type: 'text', text: ': Enable read-only scope.' }
                ]
              }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(richItalic.valid, true);
  assert.equal(richItalic.formatting.bold, 0);
  assert.equal(richItalic.formatting.italic, 5);
  const rtWarn = richItalic.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(rtWarn, 'Expected SUSPICIOUS_ITALIC_EMPHASIS on rich_text');
  assert.match(rtWarn.message, /"What we found"/);
  assert.match(rtWarn.message, /"Before the next run"/);
  assert.match(rtWarn.message, /"Audit logs:"/);
  assert.ok(!richItalic.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'));

  // Zero false positives on legitimate italics, notes, P.S., trailing lone lines, quotes, and bold-italic
  const legitCases = [
    {
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text:
              'Campaign uses snake_case_var and 7d_click with _one_ emphasis.\n' +
              'See https://example.com/path_with_underscores_here for details.'
          }
        }
      ]
    },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '> _Quoted line_' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '> _one_\n> _two_\n> _three_' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '>>> intro\n_Subtitle_\nBody' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_Note: this is a caveat._' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_P.S. follow up_\nDetails below.' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_Nothing has been sent yet._' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_Thanks everyone_' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Summary here.\n_via Zapier_' } }] },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_*Heading*_\nBody line.' } }] },
    { blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text: '_Updated 5m ago_' }] }] },
    {
      blocks: [
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_quote',
              elements: [{ type: 'text', text: 'Quoted italic text', style: { italic: true } }]
            },
            {
              type: 'rich_text_list',
              style: 'bullet',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [
                    { type: 'text', text: 'Short item', style: { italic: true } },
                    { type: 'text', text: ' without a colon' }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  ];
  for (const payload of legitCases) {
    const res = validatePayload(payload);
    assert.equal(res.valid, true);
    assert.equal(
      res.warnings.length,
      0,
      `Expected zero warnings for ${JSON.stringify(payload)}, got: ${JSON.stringify(res.warnings)}`
    );
  }

  // Cross-block heading detection and emoji-decorated headings
  const crossBlock = validatePayload({
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: ':mag: _What we found_' } },
      { type: 'section', text: { type: 'mrkdwn', text: 'Details follow here.' } }
    ]
  });
  assert.ok(crossBlock.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.blocks[0].text.text'));

  const unicodeEmojiHeading = validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '🔍 _What we found_\nBody line.' } }]
  });
  assert.ok(unicodeEmojiHeading.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));

  const trailingEmojiHeading = validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_What we found_ :mag:\nBody line.' } }]
  });
  assert.ok(trailingEmojiHeading.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));

  const richEmojiHeading = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'emoji', name: 'mag' },
              { type: 'text', text: ' What we found', style: { italic: true } },
              { type: 'text', text: '\nBody line.' }
            ]
          }
        ]
      }
    ]
  });
  assert.ok(richEmojiHeading.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));
});

test('validator emits ITALICS_WITHOUT_BOLD only when 3+ non-context italics appear with 0 bold', () => {
  // Fires on 3+ inline italics with 0 bold in mrkdwn when SUSPICIOUS_ITALIC_EMPHASIS didn't fire
  const mrkdwnOnlyItalic = validatePayload({
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: 'Shipped _alpha_, _beta_, and _gamma_ today.'
        }
      }
    ]
  });
  assert.equal(mrkdwnOnlyItalic.valid, true);
  assert.equal(mrkdwnOnlyItalic.formatting.bold, 0);
  assert.equal(mrkdwnOnlyItalic.formatting.italic, 3);
  assert.ok(mrkdwnOnlyItalic.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'));
  assert.ok(!mrkdwnOnlyItalic.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));

  // Does NOT fire when bold > 0
  const withBold = validatePayload({
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: '*Release:* shipped _alpha_, _beta_, and _gamma_ today.'
        }
      }
    ]
  });
  assert.equal(withBold.warnings.length, 0);
  assert.equal(withBold.formatting.bold, 1);
  assert.equal(withBold.formatting.italic, 3);

  // Does NOT fire for context blocks alone
  const contextOnly = validatePayload({
    blocks: [
      {
        type: 'context',
        elements: [{ type: 'mrkdwn', text: '_one_ _two_ _three_' }]
      }
    ]
  });
  assert.equal(contextOnly.warnings.length, 0);
  assert.equal(contextOnly.formatting.italic, 3);

  // Does NOT fire on fallback payload.text when blocks exist
  const withBlocks = validatePayload({
    text: '_Fallback heading_\n_Label:_ _one_ _two_ _three_',
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Clean body' } }]
  });
  assert.equal(withBlocks.warnings.length, 0);
  assert.deepEqual(withBlocks.formatting, { bold: 0, italic: 0, italicSamples: [] });
});

test('validator hints mention markdown bold/italic rules and invalid inputs include formatting field', () => {
  const collapse = validatePayload({
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: 'Word '.repeat(70)
        }
      }
    ]
  });
  const collapseWarn = collapse.warnings.find((w) => w.code === 'SECTION_TEXT_WILL_COLLAPSE');
  assert.ok(collapseWarn);
  assert.match(collapseWarn.hint, /\*\*bold\*\* and _italic_, not \*bold\*/);

  const list = validatePayload({
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: '• Item 1\n• Item 2'
        }
      }
    ]
  });
  const listWarn = list.warnings.find((w) => w.code === 'MRKDWN_MANUAL_LIST');
  assert.ok(listWarn);
  assert.match(listWarn.hint, /\*\*bold\*\* and _italic_, not \*bold\*/);

  const badJson = validatePayload('{ bad');
  assert.deepEqual(badJson.formatting, { bold: 0, italic: 0, italicSamples: [] });
  const badRoot = validatePayload([1, 2, 3]);
  assert.deepEqual(badRoot.formatting, { bold: 0, italic: 0, italicSamples: [] });
});

test('validator formatting counts match renderPayload HTML across dialects, surfaces, and slots', () => {
  const parityCases = [
    // Markdown dialect
    { label: 'md __bold__', payload: { blocks: [{ type: 'markdown', text: '__bold__' }] }, expected: [1, 0], warn: false },
    { label: 'md nested', payload: { blocks: [{ type: 'markdown', text: '**hello *world* ok**' }] }, expected: [1, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md **_both_**', payload: { blocks: [{ type: 'markdown', text: '**_a_**' }] }, expected: [1, 1], warn: false },
    { label: 'md **Q3**/**Q4**', payload: { blocks: [{ type: 'markdown', text: '**Q3**/**Q4**' }] }, expected: [2, 0], warn: false },
    { label: 'md **API**s', payload: { blocks: [{ type: 'markdown', text: '**API**s' }] }, expected: [1, 0], warn: false },
    { label: 'md *API*s', payload: { blocks: [{ type: 'markdown', text: '*API*s' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md CJK bold', payload: { blocks: [{ type: 'markdown', text: '中文**强调**中文' }] }, expected: [1, 0], warn: false },
    { label: 'md CJK italic', payload: { blocks: [{ type: 'markdown', text: '中文*强调*中文' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md smart quotes', payload: { blocks: [{ type: 'markdown', text: '“**x**”' }] }, expected: [1, 0], warn: false },
    { label: 'md ellipsis', payload: { blocks: [{ type: 'markdown', text: '**Hello**…' }] }, expected: [1, 0], warn: false },
    { label: 'md wrapped url italic', payload: { blocks: [{ type: 'markdown', text: '*https://example.org*' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md sentence url italic', payload: { blocks: [{ type: 'markdown', text: '*See https://example.org*' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md wrapped url bold', payload: { blocks: [{ type: 'markdown', text: '**https://example.org**' }] }, expected: [1, 0], warn: false },
    { label: 'md wrapped url bold with path suffix', payload: { blocks: [{ type: 'markdown', text: '**https://example.org**/path' }] }, expected: [1, 0], warn: false },
    { label: 'md wrapped url italic with path suffix', payload: { blocks: [{ type: 'markdown', text: '*https://example.org*/path' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md unclosed fence to EOF', payload: { blocks: [{ type: 'markdown', text: '```\n*Warning*' }] }, expected: [0, 0], warn: false },
    { label: 'md 4-backtick fence wraps triple backticks', payload: { blocks: [{ type: 'markdown', text: '````\n```\n*Warning*\n```\n````' }] }, expected: [0, 0], warn: false },
    { label: 'md multiline code span in blockquote', payload: { blocks: [{ type: 'markdown', text: '> `one\n> *Warning*`' }] }, expected: [0, 0], warn: false },
    { label: 'md multiline code span in bullet list item', payload: { blocks: [{ type: 'markdown', text: '- `one\n  *Warning*`' }] }, expected: [0, 0], warn: false },
    { label: 'md multiline code span in ordered list item', payload: { blocks: [{ type: 'markdown', text: '1. `one\n   *Warning*`' }] }, expected: [0, 0], warn: false },
    { label: 'md link italic label', payload: { blocks: [{ type: 'markdown', text: '[*Docs*](https://example.org)' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md link bold label', payload: { blocks: [{ type: 'markdown', text: '[**Docs**](https://example.org)' }] }, expected: [1, 0], warn: false },
    { label: 'md escaped star', payload: { blocks: [{ type: 'markdown', text: '*Literal\\*' }] }, expected: [0, 0], warn: false },
    { label: 'md pipe table cell', payload: { blocks: [{ type: 'markdown', text: '|*Total*|' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md quoted heading', payload: { blocks: [{ type: 'markdown', text: '"*Heading*"' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md triple star', payload: { blocks: [{ type: 'markdown', text: '***both***' }] }, expected: [1, 1], warn: false },
    { label: 'md bold with trailing italic', payload: { blocks: [{ type: 'markdown', text: '**bold *and italic***' }] }, expected: [1, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md non-flanking a*+*b', payload: { blocks: [{ type: 'markdown', text: 'a*+*b' }] }, expected: [0, 0], warn: false },
    { label: 'md crossing strike and italic', payload: { blocks: [{ type: 'markdown', text: '~~*a~~ b*' }] }, expected: [0, 0], warn: false },
    { label: 'md bold wrapping strike', payload: { blocks: [{ type: 'markdown', text: '**~~old~~**' }] }, expected: [1, 0], warn: false },
    { label: 'md strike wrapping italic', payload: { blocks: [{ type: 'markdown', text: '~~*old*~~' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md escaped backticks around italic', payload: { blocks: [{ type: 'markdown', text: '\\`quoted *Warning*\\`' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md multiline code span hides asterisks', payload: { blocks: [{ type: 'markdown', text: '`one\n*Warning*`' }] }, expected: [0, 0], warn: false },
    { label: 'md double-backtick code span hides inner backticks', payload: { blocks: [{ type: 'markdown', text: '``use `backtick` here``' }] }, expected: [0, 0], warn: false },
    { label: 'md soft break italic', payload: { blocks: [{ type: 'markdown', text: '*Hello\nworld*' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md soft break italic around inline code', payload: { blocks: [{ type: 'markdown', text: '*Hello\n`code`\nworld*' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },
    { label: 'md url trailing underscore in italic', payload: { blocks: [{ type: 'markdown', text: '*See https://example.org/file_*' }] }, expected: [0, 1], warn: 'MARKDOWN_SINGLE_ASTERISK' },

    // mrkdwn dialect
    { label: 'mrkdwn *_both_*', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*_both_*' } }] }, expected: [1, 1], warn: false },
    { label: 'mrkdwn _*both*_', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '_*both*_' } }] }, expected: [1, 1], warn: false },
    { label: 'mrkdwn nested italic inside bold', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*bold and _italic_ here*' } }] }, expected: [1, 1], warn: false },
    { label: 'mrkdwn ~*gone*~', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '~*gone*~' } }] }, expected: [0, 0], warn: false },
    { label: 'mrkdwn wrapped url bold', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*https://example.org*' } }] }, expected: [1, 0], warn: false },
    { label: 'mrkdwn url trailing underscore in bold', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*See https://example.org/file_*' } }] }, expected: [1, 0], warn: false },
    { label: 'mrkdwn verbatim angle', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', verbatim: true, text: '<https://example.org|See _italic_ here>' } }] }, expected: [0, 0], warn: false },
    { label: 'mrkdwn verbatim skips bare auto-link', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', verbatim: true, text: 'https://example.org/file_name _ok_' } }] }, expected: [0, 1], warn: false },
    { label: 'mrkdwn comparison', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '1 < 2 _word_ 3 > 2' } }] }, expected: [0, 1], warn: false },
    { label: 'mrkdwn code sample', payload: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*`npm test`* _Ask <@U123>_' } }] }, expected: [1, 1], warn: false },

    // Surfaces & nested slots
    {
      label: 'legacy attachment on message with mrkdwn_in',
      payload: {
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Shipped _one_, _two_, _three_.' } }],
        attachments: [
          {
            mrkdwn_in: ['pretext', 'text', 'fields', 'footer'],
            pretext: '_Pretext_',
            text: '*Release*',
            fields: [{ title: 'Env', value: '_prod_' }],
            footer: '_updated_'
          }
        ]
      },
      expected: [1, 6],
      warn: 'SUSPICIOUS_ITALIC_EMPHASIS'
    },
    {
      label: 'legacy attachment without mrkdwn_in stays literal',
      payload: {
        attachments: [{ pretext: '_Pretext_', text: '_Summary_\nBody', fields: [{ title: 'Env', value: '*prod*' }], footer: '_updated_' }]
      },
      expected: [0, 0],
      warn: false
    },
    {
      label: 'legacy attachment selective mrkdwn_in',
      payload: {
        attachments: [{ mrkdwn_in: ['text'], pretext: '_Literal_', text: '*Bold*' }]
      },
      expected: [1, 0],
      warn: false
    },
    {
      label: 'message mrkdwn: false stays literal',
      payload: { mrkdwn: false, text: '_Summary_\nBody' },
      expected: [0, 0],
      warn: false
    },
    {
      label: 'message parse: full stays literal',
      payload: { parse: 'full', text: '_Status:_ Ready' },
      expected: [0, 0],
      warn: false
    },
    {
      label: 'mrkdwn pretext heading confirmed by plain attachment body',
      payload: {
        attachments: [{ mrkdwn_in: ['pretext'], pretext: '_Summary_', text: 'Details follow.' }]
      },
      expected: [0, 1],
      warn: 'SUSPICIOUS_ITALIC_EMPHASIS'
    },
    {
      label: 'hidden attachment on home surface',
      payload: {
        type: 'home',
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Shipped _one_, _two_, _three_.' } }],
        attachments: [{ blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Hidden bold*' } }] }]
      },
      expected: [0, 3],
      warn: 'ITALICS_WITHOUT_BOLD'
    },
    {
      label: 'hidden attachment on modal surface',
      payload: {
        type: 'modal',
        title: { type: 'plain_text', text: 'Title' },
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Body _alpha_, _beta_, _gamma_.' } }],
        attachments: [{ text: '*Hidden bold*' }]
      },
      expected: [0, 3],
      warn: 'ITALICS_WITHOUT_BOLD'
    },
    {
      label: 'checkboxes & radio_buttons options',
      payload: {
        blocks: [
          {
            type: 'actions',
            elements: [
              {
                type: 'checkboxes',
                action_id: 'cb1',
                options: [
                  {
                    text: { type: 'mrkdwn', text: '*Option A*' },
                    description: { type: 'plain_text', text: 'desc a' },
                    value: 'a'
                  }
                ]
              },
              {
                type: 'radio_buttons',
                action_id: 'rb1',
                options: [
                  {
                    text: { type: 'mrkdwn', text: '_Choice 1_' },
                    description: { type: 'plain_text', text: 'desc 1' },
                    value: '1'
                  }
                ]
              }
            ]
          }
        ]
      },
      expected: [1, 1],
      warn: false
    },
    {
      label: 'table rich_text cells',
      payload: {
        blocks: [
          {
            type: 'table',
            rows: [
              [
                {
                  type: 'rich_text',
                  elements: [
                    { type: 'rich_text_section', elements: [{ type: 'text', text: 'Col', style: { bold: true } }] }
                  ]
                }
              ],
              [
                {
                  type: 'rich_text',
                  elements: [
                    { type: 'rich_text_section', elements: [{ type: 'text', text: 'Note', style: { italic: true } }] }
                  ]
                }
              ]
            ]
          }
        ]
      },
      expected: [1, 1],
      warn: false
    },
    {
      label: 'task_card details & output',
      payload: {
        blocks: [
          {
            type: 'task_card',
            task_id: 't1',
            title: 'Deploy',
            details: { type: 'section', text: { type: 'mrkdwn', text: '*Step*' } },
            output: { type: 'section', text: { type: 'mrkdwn', text: '_ok_' } }
          }
        ]
      },
      expected: [1, 1],
      warn: false
    },
    {
      label: 'container nested blocks & video description',
      payload: {
        blocks: [
          {
            type: 'container',
            blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Inside*' } }]
          },
          {
            type: 'video',
            video_url: 'https://example.org/v.mp4',
            thumbnail_url: 'https://example.org/t.png',
            alt_text: 'Demo',
            title: { type: 'plain_text', text: 'Demo' },
            description: { type: 'plain_text', text: 'Summary' }
          }
        ]
      },
      expected: [1, 0],
      warn: false
    }
  ];

  for (const tc of parityCases) {
    const report = validatePayload(tc.payload);
    const html = renderPayload(tc.payload);
    const htmlBold = countTags(html, 'strong');
    const htmlItalic = countTags(html, 'em');
    const [expBold, expItalic] = tc.expected;
    assert.equal(report.formatting.bold, expBold, `${tc.label}: unexpected report bold`);
    assert.equal(report.formatting.italic, expItalic, `${tc.label}: unexpected report italic`);
    assert.equal(
      report.formatting.bold,
      htmlBold,
      `${tc.label}: bold mismatch (report=${report.formatting.bold}, html=${htmlBold})`
    );
    assert.equal(
      report.formatting.italic,
      htmlItalic,
      `${tc.label}: italic mismatch (report=${report.formatting.italic}, html=${htmlItalic})`
    );
    if (tc.warn) {
      assert.ok(
        report.warnings.some((w) => w.code === tc.warn),
        `${tc.label}: expected warning ${tc.warn}, got ${JSON.stringify(report.warnings)}`
      );
    } else {
      assert.ok(
        !report.warnings.some((w) =>
          ['MARKDOWN_SINGLE_ASTERISK', 'SUSPICIOUS_ITALIC_EMPHASIS', 'ITALICS_WITHOUT_BOLD'].includes(w.code)
        ),
        `${tc.label}: unexpected emphasis warning ${JSON.stringify(report.warnings)}`
      );
    }
  }

  // Real plain text restored into italicSamples (no CODE / TOKEN leaks; tag-shaped literal text preserved)
  const sampleCheck = validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*`npm test`* _Ask <@U123>_' } }]
  });
  assert.deepEqual(sampleCheck.formatting.italicSamples, ['Ask @U123']);

  const tagSample = validatePayload({ text: '_`<tag>`_' });
  assert.deepEqual(tagSample.formatting.italicSamples, ['<tag>']);

  const entitySample = validatePayload({ text: '_`&lt;`_' });
  assert.deepEqual(entitySample.formatting.italicSamples, ['&lt;']);

  // Literal URL, CODE, TOKEN words are NOT swallowed as placeholders
  const literalWords = validatePayload({ text: 'A _URL_ _CODE_ _TOKEN_' });
  assert.deepEqual(literalWords.formatting, {
    bold: 0,
    italic: 3,
    italicSamples: ['URL', 'CODE', 'TOKEN']
  });
  assert.ok(literalWords.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'));

  const urlLabel = validatePayload({ text: '_URL:_ https://example.org' });
  assert.ok(urlLabel.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));

  // *_title_* counts bold+italic without false ITALICS_WITHOUT_BOLD
  const boldItalicCheck = validatePayload({
    text: '*_title_* then _one_, _two_, _three_.'
  });
  assert.equal(boldItalicCheck.formatting.bold, 1);
  assert.equal(boldItalicCheck.formatting.italic, 4);
  assert.ok(!boldItalicCheck.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'));

  // Backticks in link destinations never inject <code into href
  const mdLinkBacktickHtml = renderPayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://example.org/`x`)' }]
  });
  assert.doesNotMatch(mdLinkBacktickHtml, /href="[^"]*<code/);

  const mrkdwnLinkBacktickHtml = renderPayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '<https://example.org/`x`|Docs>' } }]
  });
  assert.doesNotMatch(mrkdwnLinkBacktickHtml, /href="[^"]*<code/);

  // Emoji shortcodes render inside emphasis spans in both mrkdwn and markdown
  const mrkdwnEmojiBold = renderPayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Release :white_check_mark:*' } }]
  });
  assert.match(mrkdwnEmojiBold, /<strong>Release .*✅.*<\/strong>/);

  const mdEmojiBold = renderPayload({
    blocks: [{ type: 'markdown', text: '**Release :white_check_mark:**' }]
  });
  assert.match(mdEmojiBold, /<strong>Release .*✅.*<\/strong>/);

  // Bare URL with trailing underscore, hyphen, or list marker star keeps destination intact
  const bareUrlHtml = renderPayload({ text: 'https://example.org/file_' });
  assert.match(bareUrlHtml, /href="https:\/\/example\.org\/file_"/);
  const hyphenUrlHtml = renderPayload({ text: 'https://example.org/a-' });
  assert.match(hyphenUrlHtml, /href="https:\/\/example\.org\/a-"/);
  const listStarUrl = validatePayload({ text: '* See https://example.org/file*' });
  assert.deepEqual(listStarUrl.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.match(renderPayload({ text: '* See https://example.org/file*' }), /href="https:\/\/example\.org\/file\*"/);
  const boldUrlHtml = renderPayload({ text: '*See https://example.org/file_*' });
  assert.match(boldUrlHtml, /href="https:\/\/example\.org\/file_"/);
  assert.equal(countTags(boldUrlHtml, 'strong'), 1);

  // Enclosed _ opener inside closed *...* span must NOT strip URL's trailing _
  const enclosedOpenerPayload = { text: '*text _label* https://example.org/file_' };
  const enclosedOpenerReport = validatePayload(enclosedOpenerPayload);
  assert.deepEqual(enclosedOpenerReport.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.match(renderPayload(enclosedOpenerPayload), /href="https:\/\/example\.org\/file_"/);

  // Unmatched outer * opener cannot strip URL's trailing * across an inner *bold* span
  const unclosedOuterPayload = { text: '*unclosed *bold* then https://example.org/file*' };
  const unclosedOuterReport = validatePayload(unclosedOuterPayload);
  assert.deepEqual(unclosedOuterReport.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.match(renderPayload(unclosedOuterPayload), /href="https:\/\/example\.org\/file\*"/);

  // Well-formed HTML on crossing ~~ and *, escaped backticks, multiline/multi-backtick code spans, and paragraph soft break
  assert.match(
    renderPayload({ blocks: [{ type: 'markdown', text: '~~*a~~ b*' }] }),
    /<del>\*a<\/del> b\*/
  );
  assert.match(
    renderPayload({ blocks: [{ type: 'markdown', text: '\\`quoted *Warning*\\`' }] }),
    /`quoted <em>Warning<\/em>`/
  );
  assert.match(
    renderPayload({ blocks: [{ type: 'markdown', text: '*Hello\n`code`\nworld*' }] }),
    /<p class="sk-md-p"><em>Hello<br><code class="sk-code">code<\/code><br>world<\/em><\/p>/
  );
  const softBreakReport = validatePayload({ blocks: [{ type: 'markdown', text: '*Hello\nworld*' }] });
  assert.match(renderPayload(softBreakReport.payload), /<p class="sk-md-p"><em>Hello<br>world<\/em><\/p>/);
  assert.match(
    softBreakReport.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').message,
    /"Hello world"/
  );

  // Quoted and fenced code blocks confirm a preceding italic heading in mrkdwn
  const quoteAfterHeading = validatePayload({ text: '_Summary_\n> Details follow.' });
  assert.ok(
    quoteAfterHeading.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.text')
  );
  const fenceAfterHeading = validatePayload({ text: '_Summary_\n```\ncode\n```' });
  assert.ok(
    fenceAfterHeading.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.text')
  );

  // Consecutive cross-block italic headings are ALL retained until body content confirms them
  const consecutiveHeadings = validatePayload({
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: '_One_' } },
      { type: 'section', text: { type: 'mrkdwn', text: '_Two_' } },
      { type: 'section', text: { type: 'mrkdwn', text: 'Details' } }
    ]
  });
  assert.ok(
    consecutiveHeadings.warnings.some(
      (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.blocks[0].text.text' && /"One"/.test(w.message)
    )
  );
  assert.ok(
    consecutiveHeadings.warnings.some(
      (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.blocks[1].text.text' && /"Two"/.test(w.message)
    )
  );

  // **https://example.org**/path and other delimiter-closers with suffix paths
  assert.match(
    renderPayload({ blocks: [{ type: 'markdown', text: '**https://example.org**/path' }] }),
    /<strong>https:\/\/example\.org<\/strong>\/path/
  );
  assert.match(
    renderPayload({ blocks: [{ type: 'markdown', text: '*https://example.org*/path' }] }),
    /<em>https:\/\/example\.org<\/em>\/path/
  );
  const urlStarPath = validatePayload({
    blocks: [{ type: 'markdown', text: '*See https://example.org*/path' }]
  });
  assert.deepEqual(urlStarPath.formatting, { bold: 0, italic: 1, italicSamples: ['See https://example.org'] });
  assert.ok(urlStarPath.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const urlDoubleUnderPath = validatePayload({
    blocks: [{ type: 'markdown', text: '__https://example.org__/path' }]
  });
  assert.deepEqual(urlDoubleUnderPath.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.equal(urlDoubleUnderPath.warnings.length, 0);
  const urlUnderPath = validatePayload({
    blocks: [{ type: 'markdown', text: '_See https://example.org_/path' }]
  });
  assert.deepEqual(urlUnderPath.formatting, { bold: 0, italic: 1, italicSamples: ['See https://example.org'] });
  assert.equal(urlUnderPath.warnings.length, 0);

  // List-nested and quote-nested code fences don't leak warnings or swallow following content
  const listNestedFence = validatePayload({
    blocks: [{ type: 'markdown', text: '- ```js\n  *Warning*\n  ```\n\n**After**' }]
  });
  assert.deepEqual(listNestedFence.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.equal(listNestedFence.warnings.length, 0);
  const quoteNestedFence = validatePayload({
    blocks: [{ type: 'markdown', text: '> ```js\n> *Warning*\n> ```\n\n**After**' }]
  });
  assert.deepEqual(quoteNestedFence.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.equal(quoteNestedFence.warnings.length, 0);
  const listFenceBoundary = validatePayload({
    blocks: [{ type: 'markdown', text: '- ```\n  *code*\n\n*Outside*' }]
  });
  assert.deepEqual(listFenceBoundary.formatting, { bold: 0, italic: 1, italicSamples: ['Outside'] });
  assert.ok(listFenceBoundary.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const listFenceBoundaryHtml = renderPayload(listFenceBoundary.payload);
  assert.equal(countTags(listFenceBoundaryHtml, 'em'), 1);
  assert.equal(countTags(listFenceBoundaryHtml, 'strong'), 0);
  const listQuotedFence = validatePayload({
    blocks: [{ type: 'markdown', text: '- > ```\n  > *code*\n  > ```' }]
  });
  assert.deepEqual(listQuotedFence.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(listQuotedFence.warnings.length, 0);

  // Bare URL closers followed by word/emphasis chars, and no invented emphasis inside URLs
  const urlStarThen = validatePayload({
    blocks: [{ type: 'markdown', text: '*See https://example.org*then' }]
  });
  assert.deepEqual(urlStarThen.formatting, { bold: 0, italic: 1, italicSamples: ['See https://example.org'] });
  assert.ok(urlStarThen.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.match(renderPayload(urlStarThen.payload), /<em>See https:\/\/example\.org<\/em>then/);
  const urlAfterClosed = validatePayload({
    blocks: [{ type: 'markdown', text: '*Title* https://example.org/a**b**c' }]
  });
  assert.deepEqual(urlAfterClosed.formatting, { bold: 0, italic: 1, italicSamples: ['Title'] });
  assert.ok(urlAfterClosed.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.match(renderPayload(urlAfterClosed.payload), /<em>Title<\/em> https:\/\/example\.org\/a\*\*b\*\*c/);
  const urlThenItalic = validatePayload({
    blocks: [{ type: 'markdown', text: '*See https://example.org*_italic_' }]
  });
  assert.deepEqual(urlThenItalic.formatting, { bold: 0, italic: 2, italicSamples: ['See https://example.org', 'italic'] });

  // Markdown table cells isolate emphasis, match column widths, respect inline code pipes, and handle escaped pipes
  const tableCrossCell = validatePayload({
    blocks: [{ type: 'markdown', text: '| Start | End |\n| --- | --- |\n| *Start | End* |' }]
  });
  assert.deepEqual(tableCrossCell.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(tableCrossCell.warnings.length, 0);
  const tableTotal = validatePayload({
    blocks: [{ type: 'markdown', text: '| Col |\n| --- |\n| *Total* |' }]
  });
  assert.deepEqual(tableTotal.formatting, { bold: 0, italic: 1, italicSamples: ['Total'] });
  assert.ok(tableTotal.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const tableCodeEsc = validatePayload({
    blocks: [{ type: 'markdown', text: '| Code | Esc |\n| --- | --- |\n| `a \\| b` | x \\| *y* |' }]
  });
  assert.deepEqual(tableCodeEsc.formatting, { bold: 0, italic: 1, italicSamples: ['y'] });
  assert.ok(tableCodeEsc.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const tableUnescapedCodePipe = validatePayload({
    blocks: [{ type: 'markdown', text: '| A | B |\n| - | - |\n| `a|b` | *y* |' }]
  });
  assert.deepEqual(tableUnescapedCodePipe.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(tableUnescapedCodePipe.warnings.length, 0);
  assert.equal(countTags(renderPayload(tableUnescapedCodePipe.payload), 'em'), 0);
  const tableDoubleBackslashPipe = validatePayload({
    blocks: [{ type: 'markdown', text: '| A | B |\n| - | - |\n| `a\\\\|b` | *y* |' }]
  });
  assert.deepEqual(tableDoubleBackslashPipe.formatting, {
    bold: 0,
    italic: 1,
    italicSamples: ['y']
  });
  assert.ok(tableDoubleBackslashPipe.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const tdbHtml = renderPayload(tableDoubleBackslashPipe.payload);
  assert.match(tdbHtml, /<code class="sk-code">a\\\|b<\/code>/);
  assert.match(tdbHtml, /<em>y<\/em>/);
  const tableExtraCell = validatePayload({
    blocks: [{ type: 'markdown', text: 'A | B\n--- | ---\nplain | plain | *extra*' }]
  });
  assert.deepEqual(tableExtraCell.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(tableExtraCell.warnings.length, 0);
  const tableWidthMismatch = validatePayload({
    blocks: [{ type: 'markdown', text: 'A | B\n--- | --- | ---\n*open | close*' }]
  });
  assert.deepEqual(tableWidthMismatch.formatting, { bold: 0, italic: 1, italicSamples: ['open | close'] });
  assert.ok(tableWidthMismatch.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  // Orphan "](" and malformed destinations do not swallow a later valid Markdown link
  assert.match(
    renderPayload({ blocks: [{ type: 'markdown', text: 'literal ](prefix[Docs](https://example.org)' }] }),
    /<a class="sk-link" href="https:\/\/example\.org"/
  );
  const malformedLinkRecovery = validatePayload({
    blocks: [{ type: 'markdown', text: '[bad](oops[**Docs**](https://example.org)' }]
  });
  assert.deepEqual(malformedLinkRecovery.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.match(
    renderPayload(malformedLinkRecovery.payload),
    /<a class="sk-link" href="https:\/\/example\.org"[^>]*><strong>Docs<\/strong><\/a>/
  );

  // Collapsible section parity counts canonical expanded content once
  const collapsibleSection = {
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `*Title* ${'word '.repeat(80)} _tail_` } }]
  };
  const collapsibleReport = validatePayload(collapsibleSection);
  assert.deepEqual(collapsibleReport.formatting, { bold: 1, italic: 1, italicSamples: ['tail'] });
  const expandedOnlyHtml = renderPayload(collapsibleSection).replace(
    /<div class="sk-section-collapsed-view">[\s\S]*?<\/div>/g,
    ''
  );
  assert.equal(countTags(expandedOnlyHtml, 'strong'), 1);
  assert.equal(countTags(expandedOnlyHtml, 'em'), 1);

  // Rich-text whitespace-only styled text is not wrapped, and mention samples include @ prefix
  const rtParity = {
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: ' ', style: { bold: true } },
              { type: 'user', user_id: 'U123', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  };
  const rtParityReport = validatePayload(rtParity);
  assert.deepEqual(rtParityReport.formatting, { bold: 0, italic: 1, italicSamples: ['@U123'] });
  const rtParityHtml = renderPayload(rtParity);
  assert.equal(countTags(rtParityHtml, 'strong'), 0);
  assert.equal(countTags(rtParityHtml, 'em'), 1);
  assert.match(rtParityHtml, /<em><span class="sk-mention">@U123<\/span><\/em>/);

  // verbatim: true preserves explicit <url|label> parsing while disabling bare URL auto-linking
  const verbatimManualHtml = renderPayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', verbatim: true, text: '<https://example.org|See _italic_ here>' } }]
  });
  assert.match(verbatimManualHtml, /<a class="sk-link" href="https:\/\/example\.org"/);
  const verbatimBareHtml = renderPayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', verbatim: true, text: 'https://example.org/file_name _ok_' } }]
  });
  assert.doesNotMatch(verbatimBareHtml, /<a /);

  // Quoted code fence without space after > stays literal
  const quoteNoSpaceFence = validatePayload({
    blocks: [{ type: 'markdown', text: '- > ```js\n  >*code*\n  > ```\n  **After**' }]
  });
  assert.deepEqual(quoteNoSpaceFence.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.equal(quoteNoSpaceFence.warnings.length, 0);

  // Pipe-less GFM table body row stays inside the table and does not leak emphasis across rows
  const pipelessTableRow = validatePayload({
    blocks: [{ type: 'markdown', text: 'A | B\n--- | ---\n*open\nclose* | end' }]
  });
  assert.deepEqual(pipelessTableRow.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(pipelessTableRow.warnings.length, 0);

  // Uppercase bare URL masks interior delimiters in Markdown
  const upperUrl = validatePayload({
    blocks: [{ type: 'markdown', text: 'HTTPS://example.org/*not-italic*' }]
  });
  assert.deepEqual(upperUrl.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(upperUrl.warnings.length, 0);

  // Balanced parentheses in Markdown link destinations stay intact
  const balancedParenLink = validatePayload({
    blocks: [{ type: 'markdown', text: '[*Docs*](https://en.wikipedia.org/wiki/Foo_(bar))' }]
  });
  assert.deepEqual(balancedParenLink.formatting, { bold: 0, italic: 1, italicSamples: ['Docs'] });
  assert.ok(balancedParenLink.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const balancedParenHtml = renderPayload(balancedParenLink.payload);
  assert.match(balancedParenHtml, /href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)"/);
  assert.doesNotMatch(balancedParenHtml, /<\/a>\)/);

  // Literal sentinel characters in input never collide with internal placeholders
  const mrkdwnSentinel = validatePayload({ text: '\uE000FMT0\uE001 *ok*' });
  assert.equal(mrkdwnSentinel.formatting.bold, 1);
  const mrkdwnSentinelHtml = renderPayload(mrkdwnSentinel.payload);
  assert.equal(countTags(mrkdwnSentinelHtml, 'strong'), 1);
  assert.ok(mrkdwnSentinelHtml.includes('\uE000FMT0\uE001'));

  const mdSentinel = validatePayload({
    blocks: [{ type: 'markdown', text: '\uE000MD0\uE001 `code` **ok**' }]
  });
  assert.equal(mdSentinel.formatting.bold, 1);
  const mdSentinelHtml = renderPayload(mdSentinel.payload);
  assert.equal(countTags(mdSentinelHtml, 'code'), 1);
  assert.equal(countTags(mdSentinelHtml, 'strong'), 1);
  assert.ok(mdSentinelHtml.includes('\uE000MD0\uE001'));

  // Rich-text non-string text values match between validator and renderer without throwing
  const rtNonString = {
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 0, style: { italic: true } },
              { type: 'text', text: { toString: null }, style: { italic: true } }
            ]
          }
        ]
      }
    ]
  };
  const rtNonStringReport = validatePayload(rtNonString);
  assert.equal(rtNonStringReport.formatting.bold, 0);
  assert.equal(rtNonStringReport.formatting.italic, 0);
  let rtNonStringHtml = '';
  assert.doesNotThrow(() => {
    rtNonStringHtml = renderPayload(rtNonString);
  });
  assert.equal(countTags(rtNonStringHtml, 'em'), 0);

  // workflow_button enforces plain_text, action_id, and workflow in both validator and renderer
  const wfBtn = {
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'workflow_button', action_id: 'open', text: { type: 'mrkdwn', text: '*Open*' } }]
      }
    ]
  };
  const wfBtnReport = validatePayload(wfBtn);
  assert.equal(wfBtnReport.valid, false);
  assert.ok(wfBtnReport.errors.some((e) => e.code === 'INVALID_TEXT_TYPE'));
  assert.ok(wfBtnReport.errors.some((e) => e.code === 'MISSING_WORKFLOW'));
  assert.equal(wfBtnReport.formatting.bold, 0);
  assert.equal(countTags(renderPayload(wfBtn), 'strong'), 0);

  const wfMissing = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'workflow_button', text: { type: 'plain_text', text: 'Open' } }]
      }
    ]
  });
  assert.equal(wfMissing.valid, false);
  assert.ok(wfMissing.errors.some((e) => e.code === 'MISSING_ACTION_ID'));
  assert.ok(wfMissing.errors.some((e) => e.code === 'MISSING_WORKFLOW'));

  const wfValid = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'workflow_button',
            action_id: 'wf_open',
            text: { type: 'plain_text', text: 'Open' },
            workflow: { trigger: { url: 'https://slack.com/shortcuts/Ft01/abc' } }
          }
        ]
      }
    ]
  });
  assert.equal(wfValid.valid, true);

  // Balanced link destination containing ](https://...) stays intact; malformed outer link still recovers inner link
  const nestedUrlLink = validatePayload({
    blocks: [{ type: 'markdown', text: '[Doc](https://example.org/[*slug*](https://example.org/b))' }]
  });
  assert.deepEqual(nestedUrlLink.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(nestedUrlLink.warnings.length, 0);
  assert.match(
    renderPayload(nestedUrlLink.payload),
    /<a class="sk-link" href="https:\/\/example\.org\/\[\*slug\*\]\(https:\/\/example\.org\/b\)"/
  );
  const recoverAfterHttp = validatePayload({
    blocks: [{ type: 'markdown', text: '[bad](https://oops[**Docs**](https://example.org)' }]
  });
  assert.deepEqual(recoverAfterHttp.formatting, { bold: 1, italic: 0, italicSamples: [] });
  assert.match(
    renderPayload(recoverAfterHttp.payload),
    /<a class="sk-link" href="https:\/\/example\.org"[^>]*><strong>Docs<\/strong><\/a>/
  );

  // Tab + space after blockquote > preserves fenced code block
  const quoteTabSpaceFence = validatePayload({
    blocks: [{ type: 'markdown', text: '>\t ~~~\n>\t *literal*\n>\t ~~~' }]
  });
  assert.deepEqual(quoteTabSpaceFence.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(quoteTabSpaceFence.warnings.length, 0);

  // Non-starting ordered list marker cannot interrupt a paragraph; thematic breaks exit active lists
  const nonStartOrdered = validatePayload({
    blocks: [{ type: 'markdown', text: '*first\n2) second*' }]
  });
  assert.deepEqual(nonStartOrdered.formatting, { bold: 0, italic: 1, italicSamples: ['first 2) second'] });
  assert.ok(nonStartOrdered.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const listThenHr = validatePayload({
    blocks: [{ type: 'markdown', text: '- item\n- - -\n- tail' }]
  });
  assert.match(
    renderPayload(listThenHr.payload),
    /<ul class="sk-list"><li>item<\/li><\/ul><hr class="sk-divider"><ul class="sk-list"><li>tail<\/li><\/ul>/
  );

  // Non-string legacy attachment field values are ignored by both validator and renderer
  const nonStringAtt = {
    attachments: [{ mrkdwn_in: ['fields'], fields: [{ value: ['*Bold*'] }] }]
  };
  assert.equal(validatePayload(nonStringAtt).formatting.bold, 0);
  assert.equal(countTags(renderPayload(nonStringAtt), 'strong'), 0);

  // mrkdwn in video.description is rejected and rendered plain; checkboxes/radio_buttons allow mrkdwn descriptions
  const mrkdwnDesc = {
    blocks: [
      {
        type: 'video',
        video_url: 'https://example.org/v.mp4',
        thumbnail_url: 'https://example.org/t.png',
        alt_text: 'Demo',
        title: { type: 'plain_text', text: 'Demo' },
        description: { type: 'mrkdwn', text: '*Details*' }
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'checkboxes',
            action_id: 'cb_desc',
            options: [
              {
                text: { type: 'plain_text', text: 'Opt' },
                description: { type: 'mrkdwn', text: '*Details*' },
                value: '1'
              }
            ]
          },
          {
            type: 'radio_buttons',
            action_id: 'rb_desc',
            options: [
              {
                text: { type: 'plain_text', text: 'Opt' },
                description: { type: 'mrkdwn', text: '*Details*' },
                value: '1'
              }
            ]
          }
        ]
      }
    ]
  };
  const mrkdwnDescReport = validatePayload(mrkdwnDesc);
  assert.equal(mrkdwnDescReport.valid, false);
  assert.equal(mrkdwnDescReport.errors.filter((e) => e.code === 'INVALID_TEXT_TYPE').length, 1);
  assert.equal(mrkdwnDescReport.formatting.bold, 2);
  assert.equal(countTags(renderPayload(mrkdwnDesc), 'strong'), 2);

  // Slack's documented radio_buttons example with mrkdwn option descriptions
  const slackRadioExample = {
    type: 'modal',
    title: { type: 'plain_text', text: 'Parks offsite' },
    submit: { type: 'plain_text', text: 'Submit' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'input',
        block_id: 'session',
        label: { type: 'plain_text', text: 'Pick a session' },
        element: {
          type: 'radio_buttons',
          action_id: 'session_choice',
          options: [
            {
              text: { type: 'mrkdwn', text: '*Roadmap review*' },
              value: 'roadmap',
              description: { type: 'mrkdwn', text: 'Led by _Leslie Knope_, 10:00 AM' }
            },
            {
              text: { type: 'mrkdwn', text: '*Design critique*' },
              value: 'design',
              description: { type: 'mrkdwn', text: 'Led by _Donna Meagle_, 1:00 PM' }
            }
          ]
        }
      }
    ]
  };
  const slackRadioReport = validatePayload(slackRadioExample);
  assert.equal(slackRadioReport.valid, true);
  assert.equal(slackRadioReport.formatting.bold, 2);
  assert.equal(slackRadioReport.formatting.italic, 2);
  const slackRadioHtml = renderPayload(slackRadioExample);
  assert.match(slackRadioHtml, /<em>Leslie Knope<\/em>/);
  assert.match(slackRadioHtml, /<em>Donna Meagle<\/em>/);

  // Three italic option descriptions without bold remain contextual and do not emit ITALICS_WITHOUT_BOLD
  const contextualDescReport = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'checkboxes',
            action_id: 'cb_ctx',
            options: ['a', 'b', 'c'].map((v) => ({
              text: { type: 'plain_text', text: `Option ${v}` },
              description: { type: 'mrkdwn', text: `_Note ${v}_` },
              value: v
            }))
          }
        ]
      }
    ]
  });
  assert.equal(contextualDescReport.valid, true);
  assert.equal(contextualDescReport.formatting.italic, 3);
  assert.equal(
    contextualDescReport.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'),
    false
  );

  // Tables end at + and 1) list markers; thematic breaks split paragraphs
  for (const listMarker of ['+ *first\n  second*', '1) *first\n   second*']) {
    const tblList = validatePayload({
      blocks: [{ type: 'markdown', text: `A | B\n--- | ---\nrow\n${listMarker}` }]
    });
    assert.deepEqual(tblList.formatting, { bold: 0, italic: 1, italicSamples: ['first second'] });
    assert.ok(tblList.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  }
  const thematicBreakSplit = validatePayload({
    blocks: [{ type: 'markdown', text: '*first\n***\nsecond*' }]
  });
  assert.deepEqual(thematicBreakSplit.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(thematicBreakSplit.warnings.length, 0);
  assert.match(renderPayload(thematicBreakSplit.payload), /<hr /);

  // Tilde code fences and tabs after blockquote > stay literal
  const tildeFence = validatePayload({
    blocks: [{ type: 'markdown', text: '~~~md\n*literal*\n~~~' }]
  });
  assert.deepEqual(tildeFence.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(tildeFence.warnings.length, 0);
  const quoteTabFence = validatePayload({
    blocks: [{ type: 'markdown', text: '>\t```md\n>\t*literal*\n>\t```' }]
  });
  assert.deepEqual(quoteTabFence.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(quoteTabFence.warnings.length, 0);

  // rich_text_preformatted tolerates non-string text values without throwing
  const rtPreNonString = {
    blocks: [
      {
        type: 'rich_text',
        elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: { toString: null } }] }]
      }
    ]
  };
  assert.equal(validatePayload(rtPreNonString).valid, true);
  assert.doesNotThrow(() => renderPayload(rtPreNonString));

  // Balanced Markdown link destination containing ]( stays intact
  const nestedBracketLink = validatePayload({
    blocks: [{ type: 'markdown', text: '[Doc](https://example.org/[a](b))' }]
  });
  assert.deepEqual(nestedBracketLink.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.match(
    renderPayload(nestedBracketLink.payload),
    /<a class="sk-link" href="https:\/\/example\.org\/\[a\]\(b\)"/
  );

  // Over-limit text keeps TEXT_TOO_LONG error AND preserves formatting parity with renderPayload
  const overLimitSection = {
    blocks: [{ type: 'section', expand: true, text: { type: 'mrkdwn', text: `*Hello*${' '.repeat(3000)}` } }]
  };
  const overLimitSecReport = validatePayload(overLimitSection);
  assert.equal(overLimitSecReport.valid, false);
  assert.ok(overLimitSecReport.errors.some((e) => e.code === 'TEXT_TOO_LONG'));
  assert.equal(overLimitSecReport.formatting.bold, 1);
  assert.equal(countTags(renderPayload(overLimitSection), 'strong'), 1);

  const overLimitMd = {
    blocks: [{ type: 'markdown', text: `*Hello*${' '.repeat(12000)}` }]
  };
  const overLimitMdReport = validatePayload(overLimitMd);
  assert.equal(overLimitMdReport.valid, false);
  assert.ok(overLimitMdReport.errors.some((e) => e.code === 'TEXT_TOO_LONG'));
  assert.equal(overLimitMdReport.formatting.bold, 0);
  assert.equal(overLimitMdReport.formatting.italic, 0);
  assert.equal(
    overLimitMdReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );
  assert.equal(countTags(renderPayload(overLimitMd), 'em'), 0);

  // Nested quote tab stops preserve fenced code blocks
  const nestedQuoteTabFence = validatePayload({
    blocks: [{ type: 'markdown', text: '>>\t  ~~~\n>> *code*\n>> ~~~' }]
  });
  assert.deepEqual(nestedQuoteTabFence.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(nestedQuoteTabFence.warnings.length, 0);

  // Angle-bracket destinations and titled Markdown links stay links without false italic warnings
  const angleLink = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](<https://example.org/*slug*>)' }]
  });
  assert.deepEqual(angleLink.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(angleLink.warnings.length, 0);
  assert.match(renderPayload(angleLink.payload), /<a class="sk-link" href="https:\/\/example\.org\/\*slug\*"/);

  const doubleTitleLink = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://example.org "Read *first*")' }]
  });
  assert.deepEqual(doubleTitleLink.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(doubleTitleLink.warnings.length, 0);
  assert.match(
    renderPayload(doubleTitleLink.payload),
    /<a class="sk-link" href="https:\/\/example\.org" title="Read \*first\*"/
  );
  for (const titled of [
    "[Docs](https://example.org 'Read *first*')",
    '[Docs](https://example.org (Read *first*))'
  ]) {
    const tReport = validatePayload({ blocks: [{ type: 'markdown', text: titled }] });
    assert.deepEqual(tReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(tReport.warnings.length, 0);
  }

  // Indented ATX heading and zero-padded 01. interrupt paragraphs
  for (const interrupted of ['*first\n  # heading*', '*first\n01. second*']) {
    const intReport = validatePayload({ blocks: [{ type: 'markdown', text: interrupted }] });
    assert.deepEqual(intReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(intReport.warnings.length, 0);
  }

  // Malformed rich_text_list items are rejected and not rendered as emphasis
  const badRtList = {
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_list',
            style: 'bullet',
            elements: [
              {
                type: 'rich_text_quote',
                elements: [{ type: 'text', text: 'bad', style: { italic: true } }]
              }
            ]
          }
        ]
      }
    ]
  };
  const badRtListReport = validatePayload(badRtList);
  assert.equal(badRtListReport.valid, false);
  assert.ok(badRtListReport.errors.some((e) => e.code === 'INVALID_RICH_TEXT_LIST_ITEM'));
  assert.equal(badRtListReport.formatting.italic, 0);
  assert.equal(countTags(renderPayload(badRtList), 'em'), 0);

  // workflow_button rejects non-URL workflow.trigger.url
  const wfBadUrl = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'workflow_button',
            action_id: 'wf_bad',
            text: { type: 'plain_text', text: 'Open' },
            workflow: { trigger: { url: 'not a URL' } }
          }
        ]
      }
    ]
  });
  assert.equal(wfBadUrl.valid, false);
  assert.ok(wfBadUrl.errors.some((e) => e.code === 'INVALID_WORKFLOW_TRIGGER'));

  // Column-accurate list indentation preserves space+tab fenced code blocks
  const listSpaceTabFence = validatePayload({
    blocks: [{ type: 'markdown', text: '- one\n \t~~~\n \t*code*\n \t~~~' }]
  });
  assert.deepEqual(listSpaceTabFence.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(listSpaceTabFence.warnings.length, 0);

  // Escaped quotes inside titled Markdown links stay inside title attribute
  const escapedQuoteTitle = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://example.org "Read \\"quotes\\" *first*")' }]
  });
  assert.deepEqual(escapedQuoteTitle.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(escapedQuoteTitle.warnings.length, 0);
  assert.match(
    renderPayload(escapedQuoteTitle.payload),
    /<a class="sk-link" href="https:\/\/example\.org" title="Read &quot;quotes&quot; \*first\*"/
  );

  // Bare ATX heading marker interrupts paragraphs
  const bareHeadingSplit = validatePayload({
    blocks: [{ type: 'markdown', text: '*before\n#\nafter*' }]
  });
  assert.deepEqual(bareHeadingSplit.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(bareHeadingSplit.warnings.length, 0);

  // Over-limit choice arrays still count formatting to match renderPayload
  const overLimitChoices = {
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'checkboxes',
            action_id: 'cb_11',
            options: Array.from({ length: 11 }, (_, idx) => ({
              text: { type: 'mrkdwn', text: '*Enabled* _choice_' },
              value: `opt_${idx}`
            }))
          }
        ]
      }
    ]
  };
  const overLimitChoicesReport = validatePayload(overLimitChoices);
  assert.equal(overLimitChoicesReport.valid, false);
  assert.ok(overLimitChoicesReport.errors.some((e) => e.code === 'INVALID_CHOICE_OPTIONS'));
  assert.equal(overLimitChoicesReport.formatting.bold, 11);
  assert.equal(overLimitChoicesReport.formatting.italic, 11);
  const overLimitChoicesHtml = renderPayload(overLimitChoices);
  assert.equal(countTags(overLimitChoicesHtml, 'strong'), 11);
  assert.equal(countTags(overLimitChoicesHtml, 'em'), 11);

  // Nesting depth cutoff is shared between validator and renderer
  let nested17 = { type: 'section', text: { type: 'mrkdwn', text: '*leaf*' } };
  for (let i = 0; i < 17; i += 1) {
    nested17 = { type: 'container', blocks: [nested17] };
  }
  const nested17Report = validatePayload({ blocks: [nested17] });
  assert.equal(nested17Report.valid, false);
  assert.ok(nested17Report.errors.some((e) => e.code === 'MAX_NESTING_DEPTH_EXCEEDED'));
  assert.equal(nested17Report.formatting.bold, 0);
  assert.equal(countTags(renderPayload({ blocks: [nested17] }), 'strong'), 0);

  // Plain-text-only video.title suppresses formatting collection even when supplied as mrkdwn
  const mrkdwnVideoTitle = {
    blocks: [
      {
        type: 'video',
        video_url: 'https://example.org/v.mp4',
        thumbnail_url: 'https://example.org/t.png',
        alt_text: 'Demo',
        title: { type: 'mrkdwn', text: '*bold* _italic_' }
      }
    ]
  };
  const mrkdwnVideoTitleReport = validatePayload(mrkdwnVideoTitle);
  assert.equal(mrkdwnVideoTitleReport.valid, false);
  assert.ok(mrkdwnVideoTitleReport.errors.some((e) => e.code === 'INVALID_TEXT_TYPE'));
  assert.deepEqual(mrkdwnVideoTitleReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
  const mrkdwnVideoTitleHtml = renderPayload(mrkdwnVideoTitle);
  assert.equal(countTags(mrkdwnVideoTitleHtml, 'strong'), 0);
  assert.equal(countTags(mrkdwnVideoTitleHtml, 'em'), 0);

  // Titled links containing backticks are opaque to inline code/emphasis; code inside labels & links inside code work
  const titleBacktick = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://x "Read *first* `") `end`' }]
  });
  assert.deepEqual(titleBacktick.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(titleBacktick.warnings.length, 0);
  const titleBacktickHtml = renderPayload(titleBacktick.payload);
  assert.match(titleBacktickHtml, /<a class="sk-link" href="https:\/\/x"/);
  assert.match(titleBacktickHtml, /<code class="sk-code">end<\/code>/);

  const codeInLabel = validatePayload({
    blocks: [{ type: 'markdown', text: '[`*code*`](https://x)' }]
  });
  assert.deepEqual(codeInLabel.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(codeInLabel.warnings.length, 0);
  assert.match(renderPayload(codeInLabel.payload), /<a class="sk-link" href="https:\/\/x"[^>]*><code class="sk-code">\*code\*<\/code><\/a>/);

  const linkInCode = validatePayload({
    blocks: [{ type: 'markdown', text: '`code [not](https://x)`' }]
  });
  assert.deepEqual(linkInCode.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(linkInCode.warnings.length, 0);
  assert.match(renderPayload(linkInCode.payload), /<code class="sk-code">code \[not\]\(https:\/\/x\)<\/code>/);

  // Indented code inside a list item (5+ space marker padding) and at top level stays literal
  for (const indentedCode of ['-     *code*', '    *code*']) {
    const icReport = validatePayload({ blocks: [{ type: 'markdown', text: indentedCode }] });
    assert.deepEqual(icReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(icReport.warnings.length, 0);
    assert.match(renderPayload(icReport.payload), /<pre class="sk-pre"><code>\*code\*<\/code><\/pre>/);
  }

  // Indented code takes precedence over tables and ends table body rows
  for (const indentedTbl of ['    | *code* |\n    | --- |', '| Header |\n| --- |\n    *code*']) {
    const itReport = validatePayload({ blocks: [{ type: 'markdown', text: indentedTbl }] });
    assert.deepEqual(itReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(itReport.warnings.length, 0);
    assert.match(renderPayload(itReport.payload), /<pre class="sk-pre"><code>/);
  }

  // Escaped punctuation preserves delimiter flanking for adjacent emphasis
  const escBefore = validatePayload({ blocks: [{ type: 'markdown', text: '\\*_italic_' }] });
  assert.deepEqual(escBefore.formatting, { bold: 0, italic: 1, italicSamples: ['italic'] });
  assert.equal(escBefore.warnings.length, 0);
  assert.match(renderPayload(escBefore.payload), /\*<em>italic<\/em>/);

  const escAfter = validatePayload({ blocks: [{ type: 'markdown', text: '_italic_\\*' }] });
  assert.deepEqual(escAfter.formatting, { bold: 0, italic: 1, italicSamples: ['italic'] });
  assert.equal(escAfter.warnings.length, 0);
  assert.match(renderPayload(escAfter.payload), /<em>italic<\/em>\*/);

  // Unbalanced nested paren in link destination does not swallow emphasis in trailing text
  const unbalancedDest = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://x/a(b "*Warning*")' }]
  });
  assert.deepEqual(unbalancedDest.formatting, { bold: 0, italic: 1, italicSamples: ['Warning'] });
  assert.ok(unbalancedDest.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  // Non-string markdown.text matches between validator and renderer
  const nonStringMd = { blocks: [{ type: 'markdown', text: ['**bold** _italic_'] }] };
  const nonStringMdReport = validatePayload(nonStringMd);
  assert.equal(nonStringMdReport.valid, false);
  assert.ok(nonStringMdReport.errors.some((e) => e.code === 'MARKDOWN_MISSING_TEXT'));
  assert.deepEqual(nonStringMdReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
  const nonStringMdHtml = renderPayload(nonStringMd);
  assert.equal(countTags(nonStringMdHtml, 'strong'), 0);
  assert.equal(countTags(nonStringMdHtml, 'em'), 0);

  // Markdown autolinks keep interior asterisks literal
  const mdAutolink = validatePayload({
    blocks: [{ type: 'markdown', text: '<https://example.org/*slug*>' }]
  });
  assert.deepEqual(mdAutolink.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(mdAutolink.warnings.length, 0);
  assert.match(renderPayload(mdAutolink.payload), /<a class="sk-link" href="https:\/\/example\.org\/\*slug\*"/);

  // Multiline link titles keep interior asterisks literal
  const multilineTitle = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://x "See\n*first*")' }]
  });
  assert.deepEqual(multilineTitle.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(multilineTitle.warnings.length, 0);
  assert.match(renderPayload(multilineTitle.payload), /<a class="sk-link" href="https:\/\/x"/);

  // Adjacent link and code placeholders preserve boundary punctuation for underscore emphasis
  for (const adj of [
    '_Status_[Docs](https://x)',
    '[Docs](https://x)_Status_',
    '_Status_`code`',
    '`code`_Status_'
  ]) {
    const adjReport = validatePayload({ blocks: [{ type: 'markdown', text: adj }] });
    assert.deepEqual(adjReport.formatting, { bold: 0, italic: 1, italicSamples: ['Status'] });
    assert.equal(adjReport.warnings.length, 0);
    assert.match(renderPayload(adjReport.payload), /<em>Status<\/em>/);
  }

  // Backslash before space does not escape whitespace in unbracketed link destinations
  const escapedSpaceDest = validatePayload({
    blocks: [{ type: 'markdown', text: '[Docs](https://x/a\\ *Warning*)' }]
  });
  assert.deepEqual(escapedSpaceDest.formatting, { bold: 0, italic: 1, italicSamples: ['Warning'] });
  assert.ok(escapedSpaceDest.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  // Unknown explicit surface normalizes consistently between validator and renderer
  const unknownSurfaceReport = validatePayload({ text: '*Hello*' }, { surface: 'other' });
  assert.equal(unknownSurfaceReport.surface, 'message');
  assert.equal(unknownSurfaceReport.formatting.bold, 1);
  assert.equal(countTags(renderPayload({ text: '*Hello*' }, { surface: 'other' }), 'strong'), 1);

  // Nested brackets and multiline labels inside titled Markdown links keep title asterisks literal
  for (const complexLabel of [
    '[Deployment [notes]](https://example.org "Read *first*")',
    '[Deployment\nnotes](https://example.org "Read *first*")',
    '[Docs](https://x "Read `") [Second `a`](https://y)'
  ]) {
    const clReport = validatePayload({ blocks: [{ type: 'markdown', text: complexLabel }] });
    assert.deepEqual(clReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(clReport.warnings.length, 0);
    assert.match(renderPayload(clReport.payload), /<a class="sk-link" href="https:\/\//);
  }

  // Autolinks decode escaping in a single pass without unescaping &quot; inside query strings
  const autolinkEnt = validatePayload({
    blocks: [{ type: 'markdown', text: '<https://example.org/?q=&quot;*literal*&quot;>' }]
  });
  assert.deepEqual(autolinkEnt.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(autolinkEnt.warnings.length, 0);
  assert.match(
    renderPayload(autolinkEnt.payload),
    /href="https:\/\/example\.org\/\?q=&amp;quot;\*literal\*&amp;quot;"/
  );

  // mrkdwn italic samples omit rendered nested strikethrough tildes
  const strikeSample = validatePayload({ text: '_Use ~old~ instead_' });
  assert.deepEqual(strikeSample.formatting, {
    bold: 0,
    italic: 1,
    italicSamples: ['Use old instead']
  });

  // Speculative bracket scanning never poisons subsequent inline code spans
  const bracketTitleCode = validatePayload({
    blocks: [{ type: 'markdown', text: '[draft [Docs](https://x "Read `") `*literal*`' }]
  });
  assert.deepEqual(bracketTitleCode.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(bracketTitleCode.warnings.length, 0);
  const btcHtml = renderPayload(bracketTitleCode.payload);
  assert.match(btcHtml, /<a class="sk-link" href="https:\/\/x"/);
  assert.match(btcHtml, /<code class="sk-code">\*literal\*<\/code>/);

  // Lazy paragraph continuation keeps soft-break titled links intact in lists and quotes
  for (const lazyLink of [
    '- [Deployment\nnotes](https://example.org "Read *first*")',
    '> [Deployment\nnotes](https://example.org "Read *first*")',
    '- - [Deployment\nnotes](https://example.org "Read *first*")',
    '> - [Deployment\nnotes](https://example.org "Read *first*")',
    '> > ```\n> [Deployment\nnotes](https://example.org "Read *first*")',
    '- > ```\n  > *code*\n  [Deployment\nnotes](https://example.org "Read *first*")',
    '> - ```\n>   *code*\n> [Deployment\nnotes](https://example.org "Read *first*")'
  ]) {
    const llReport = validatePayload({ blocks: [{ type: 'markdown', text: lazyLink }] });
    assert.deepEqual(llReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(llReport.warnings.length, 0);
    assert.match(renderPayload(llReport.payload), /<a class="sk-link" href="https:\/\/example\.org"/);
  }

  // Ordered-list sibling items split on matching delimiter, while differing delimiter continues paragraph
  const sameDelimOl = validatePayload({
    blocks: [{ type: 'markdown', text: '1. *first\n2. second*' }]
  });
  assert.deepEqual(sameDelimOl.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(sameDelimOl.warnings.length, 0);
  assert.equal(countTags(renderPayload(sameDelimOl.payload), 'li'), 2);

  const diffDelimOl = validatePayload({
    blocks: [{ type: 'markdown', text: '1. *first\n2) second*' }]
  });
  assert.deepEqual(diffDelimOl.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(diffDelimOl.warnings.length, 0);
  const diffDelimHtml = renderPayload(diffDelimOl.payload);
  assert.equal(countTags(diffDelimHtml, 'ol'), 2);
  assert.equal(countTags(diffDelimHtml, 'li'), 2);

  const paraNonStartOl = validatePayload({
    blocks: [{ type: 'markdown', text: '*first\n2) second*' }]
  });
  assert.equal(paraNonStartOl.formatting.italic, 1);
  assert.ok(paraNonStartOl.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  // Bare ordered and unordered list markers split sibling items; blank line ends empty item
  for (const bareMarker of ['1. *first\n2.\n   second*', '- *first\n-\n  second*']) {
    const bmReport = validatePayload({ blocks: [{ type: 'markdown', text: bareMarker }] });
    assert.deepEqual(bmReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(bmReport.warnings.length, 0);
    assert.equal(countTags(renderPayload(bmReport.payload), 'li'), 2);
  }

  const emptyItemEndsAtBlank = validatePayload({
    blocks: [{ type: 'markdown', text: '1. *first\n2.\n\n   *outside*' }]
  });
  assert.deepEqual(emptyItemEndsAtBlank.formatting, {
    bold: 0,
    italic: 1,
    italicSamples: ['outside']
  });
  assert.equal(countTags(renderPayload(emptyItemEndsAtBlank.payload), 'li'), 2);

  // List markers take precedence over GFM table separators
  const listOverTable = validatePayload({
    blocks: [{ type: 'markdown', text: '-     | *code* |\n- | - |' }]
  });
  assert.deepEqual(listOverTable.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(listOverTable.warnings.length, 0);
  const lotHtml = renderPayload(listOverTable.payload);
  assert.equal(countTags(lotHtml, 'li'), 2);
  assert.equal(countTags(lotHtml, 'table'), 0);
  assert.match(lotHtml, /<pre class="sk-pre"><code>\| \*code\* \|<\/code><\/pre>/);

  const dashSepIsList = validatePayload({
    blocks: [{ type: 'markdown', text: 'A | B\n- | - |' }]
  });
  const dslHtml = renderPayload(dashSepIsList.payload);
  assert.equal(countTags(dslHtml, 'table'), 0);
  assert.equal(countTags(dslHtml, 'ul'), 1);

  const pipedDashIsTable = validatePayload({
    blocks: [{ type: 'markdown', text: 'A | B\n| - | - |\n1 | 2' }]
  });
  assert.equal(countTags(renderPayload(pipedDashIsTable.payload), 'table'), 1);

  // Rich-text emoji unicode sequences are HTML-escaped for validator/renderer parity
  const emojiHtmlInjection = {
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'emoji', name: 'wave', unicode: '3c-65-6d-3e-78-3c-2f-65-6d-3e' }]
          }
        ]
      }
    ]
  };
  const emojiReport = validatePayload(emojiHtmlInjection);
  assert.equal(emojiReport.valid, true);
  assert.equal(emojiReport.formatting.italic, 0);
  const emojiHtml = renderPayload(emojiHtmlInjection);
  assert.equal(countTags(emojiHtml, 'em'), 0);
  assert.match(emojiHtml, /&lt;em&gt;x&lt;\/em&gt;/);

  // Setext heading underlines split paragraphs; lazy '=' cannot form a Setext heading
  for (const setextInput of ['*a\n-\nb*', '*a\n===\nb*', '> *a\n> -\nb*']) {
    const sxReport = validatePayload({ blocks: [{ type: 'markdown', text: setextInput }] });
    assert.deepEqual(sxReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(sxReport.warnings.length, 0);
    assert.match(renderPayload(sxReport.payload), /<div class="sk-md-h sk-md-h[12]">/);
  }
  const lazySetext = validatePayload({ blocks: [{ type: 'markdown', text: '> *a\n=\nb*' }] });
  assert.equal(lazySetext.formatting.italic, 1);
  assert.ok(lazySetext.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  // Inherited lazy flag persists through nested lists inside blockquotes; bare '-' splits as a list
  for (const nestedLazy of [
    '> - *a\n  =\n> b*',
    '> - - *a\n    =\n> b*'
  ]) {
    const nlReport = validatePayload({ blocks: [{ type: 'markdown', text: nestedLazy }] });
    assert.equal(nlReport.formatting.italic, 1);
    assert.ok(nlReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
    assert.match(renderPayload(nlReport.payload), /<em>/);
  }
  const lazyBareDashList = validatePayload({
    blocks: [{ type: 'markdown', text: '> - *a\n  -\n> b*' }]
  });
  assert.deepEqual(lazyBareDashList.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(lazyBareDashList.warnings.length, 0);
  const lazyOrderedTable = validatePayload({
    blocks: [{ type: 'markdown', text: '> *a\n2. | b |\n   | - |\nc*' }]
  });
  assert.deepEqual(lazyOrderedTable.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(lazyOrderedTable.warnings.length, 0);
  const lotGfmHtml = renderPayload(lazyOrderedTable.payload);
  assert.equal(countTags(lotGfmHtml, 'table'), 1);
  assert.equal(countTags(lotGfmHtml, 'ol'), 1);
  assert.equal(countTags(lotGfmHtml, 'em'), 0);
  const sameQuoteNonStartOl = validatePayload({
    blocks: [{ type: 'markdown', text: '> *a\n> 2. b*' }]
  });
  assert.equal(sameQuoteNonStartOl.formatting.italic, 1);
  assert.ok(sameQuoteNonStartOl.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const nonLazyNestedSetext = validatePayload({
    blocks: [{ type: 'markdown', text: '> - *a\n>   -\n>   b*' }]
  });
  assert.deepEqual(nonLazyNestedSetext.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(nonLazyNestedSetext.warnings.length, 0);

  // Lazy continuation lines cannot act as GFM table separators
  for (const lazyTableSep of [
    '> - | *a |\n    | - |\n>   b*',
    '> - | *a |\n  | - |\n>   b*',
    '> | *a |\n| - |\n> b*'
  ]) {
    const ltsReport = validatePayload({ blocks: [{ type: 'markdown', text: lazyTableSep }] });
    assert.equal(ltsReport.formatting.italic, 1);
    assert.ok(ltsReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
    const ltsHtml = renderPayload(ltsReport.payload);
    assert.equal(countTags(ltsHtml, 'table'), 0);
    assert.equal(countTags(ltsHtml, 'em'), 1);
  }
  const nonLazyNestedTable = validatePayload({
    blocks: [{ type: 'markdown', text: '> - | *a |\n>   | - |\n>   b*' }]
  });
  assert.deepEqual(nonLazyNestedTable.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(nonLazyNestedTable.warnings.length, 0);
  assert.equal(countTags(renderPayload(nonLazyNestedTable.payload), 'table'), 1);

  // cmark-gfm table-header eligibility: !isLazy || !/^[ \t]/.test(line)
  for (const gfmTableInput of [
    '> *a\n| b |\n> | - |\nc*',
    '> - *a\n> | b |\n>   | - |\nc*',
    '> - *a\n| b |\n>   | - |\nc*',
    '> *a\n> | b |\n> | - |\nc*',
    '> *a\n>     | b |\n> | - |\nc*'
  ]) {
    const tblReport = validatePayload({ blocks: [{ type: 'markdown', text: gfmTableInput }] });
    assert.deepEqual(tblReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
    assert.equal(tblReport.warnings.length, 0);
    const tblHtml = renderPayload(tblReport.payload);
    assert.equal(countTags(tblHtml, 'table'), 1);
    assert.equal(countTags(tblHtml, 'em'), 0);
  }
  for (const nonTableInput of [
    '> - *a\n  | b |\n>   | - |\nc*',
    '> *a\n | b |\n> | - |\nc*',
    '> - *a\n>  | b |\n>   | - |\nc*'
  ]) {
    const ntReport = validatePayload({ blocks: [{ type: 'markdown', text: nonTableInput }] });
    assert.equal(ntReport.formatting.italic, 1);
    assert.ok(ntReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
    const ntHtml = renderPayload(ntReport.payload);
    assert.equal(countTags(ntHtml, 'table'), 0);
    assert.equal(countTags(ntHtml, 'em'), 1);
  }

  // Known emoji shortcodes expand consistently in samples (code spans stay literal)
  const emojiMdDirect = validatePayload({
    blocks: [{ type: 'markdown', text: '*Completed :white_check_mark:*' }]
  });
  assert.deepEqual(emojiMdDirect.formatting.italicSamples, ['Completed ✅']);
  const emojiMdWarn = emojiMdDirect.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(emojiMdWarn);
  assert.match(emojiMdWarn.message, /"Completed ✅"/);

  const emojiMdLink = validatePayload({
    blocks: [{ type: 'markdown', text: '*[Completed :white_check_mark:](https://example.com)*' }]
  });
  assert.deepEqual(emojiMdLink.formatting.italicSamples, ['Completed ✅']);

  const emojiMdCode = validatePayload({
    blocks: [{ type: 'markdown', text: '*`:white_check_mark:`*' }]
  });
  assert.deepEqual(emojiMdCode.formatting.italicSamples, [':white_check_mark:']);

  const emojiMrkdwn = validatePayload({ text: '_Completed :rocket:_' });
  assert.deepEqual(emojiMrkdwn.formatting.italicSamples, ['Completed 🚀']);

  // Shortcodes split across inline code or strong boundaries do not invent emoji
  for (const splitEmoji of ['*:rock`et`:*', '*:roc**ket**:*']) {
    const seReport = validatePayload({ blocks: [{ type: 'markdown', text: splitEmoji }] });
    assert.deepEqual(seReport.formatting.italicSamples, [':rocket:']);
    const seWarn = seReport.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
    assert.ok(seWarn);
    assert.match(seWarn.message, /":rocket:"/);
    assert.doesNotMatch(seWarn.message, /🚀/);
  }

  // mrkdwn nested italic and link labels expand known emoji in samples
  const mrkdwnNestedEmoji = validatePayload({
    text: '*before _Completed :rocket:_ after*'
  });
  assert.deepEqual(mrkdwnNestedEmoji.formatting.italicSamples, ['Completed 🚀']);
  const mrkdwnLinkEmoji = validatePayload({
    text: '_See <https://example.com|Completed :rocket:>_'
  });
  assert.deepEqual(mrkdwnLinkEmoji.formatting.italicSamples, ['See Completed 🚀']);
  const mrkdwnUrlLabelEmoji = validatePayload({
    text: '_See <https://example.com|https://example.org/:rocket:>_'
  });
  assert.deepEqual(mrkdwnUrlLabelEmoji.formatting.italicSamples, ['See https://example.org/:rocket:']);
  const muleHtml = renderPayload(mrkdwnUrlLabelEmoji.payload);
  assert.match(muleHtml, /https:\/\/example\.org\/:rocket:/);
  assert.doesNotMatch(muleHtml, /🚀/);

  // mrkdwn italic wrapping bold derives plain text after nested italic, strike, and emoji rendering
  const mrkdwnItalicBold = validatePayload({
    text: '_See *foo ~old~ :rocket:* now_'
  });
  assert.equal(mrkdwnItalicBold.formatting.bold, 1);
  assert.equal(mrkdwnItalicBold.formatting.italic, 1);
  assert.deepEqual(mrkdwnItalicBold.formatting.italicSamples, ['See foo old 🚀 now']);
  assert.match(
    renderPayload(mrkdwnItalicBold.payload),
    /<em>See <strong>foo <del>old<\/del> <span class="sk-emoji" title=":rocket:">🚀<\/span><\/strong> now<\/em>/
  );

  const mrkdwnItalicBoldNested = validatePayload({
    text: '_See *foo _bar ~baz~ :rocket:_ qux* now_'
  });
  assert.equal(mrkdwnItalicBoldNested.formatting.bold, 1);
  assert.equal(mrkdwnItalicBoldNested.formatting.italic, 2);
  assert.deepEqual(mrkdwnItalicBoldNested.formatting.italicSamples, [
    'See foo bar baz 🚀 qux now',
    'bar baz 🚀'
  ]);

  // Inline triple-backtick code inside mrkdwn italic keeps visible code text in samples,
  // while standalone triple-backtick blocks still confirm italic headings
  const mrkdwnInlineFence = validatePayload({
    text: '_See ```foo``` now_'
  });
  assert.equal(mrkdwnInlineFence.formatting.italic, 1);
  assert.deepEqual(mrkdwnInlineFence.formatting.italicSamples, ['See foo now']);

  const mrkdwnStandaloneFence = validatePayload({
    text: '_Summary_\n```code```'
  });
  const fenceHeadingWarn = mrkdwnStandaloneFence.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.ok(fenceHeadingWarn);
  assert.match(fenceHeadingWarn.message, /"Summary"/);

  // Markdown flanking reads full Unicode code points around supplementary emoji
  for (const literalEmojiMd of ['Take *off🚀*now', 'Take *off✅*now', 'now*🚀off*']) {
    const lemReport = validatePayload({ blocks: [{ type: 'markdown', text: literalEmojiMd }] });
    assert.equal(lemReport.formatting.italic, 0, literalEmojiMd);
    assert.equal(
      lemReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      false,
      literalEmojiMd
    );
    assert.doesNotMatch(renderPayload(lemReport.payload), /<em>/);
  }

  const emojiOpenerMd = validatePayload({
    blocks: [{ type: 'markdown', text: 'Take *🚀off* now' }]
  });
  assert.equal(emojiOpenerMd.formatting.italic, 1);
  assert.ok(emojiOpenerMd.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.match(renderPayload(emojiOpenerMd.payload), /<em>🚀off<\/em>/);

  // Underscore emoji shortcodes in mrkdwn do not break nested italics or closing boundaries
  const mrkdwnNestedUnderscoreEmoji = validatePayload({
    text: '_See *foo _bar :white_check_mark:_ qux* now_'
  });
  assert.equal(mrkdwnNestedUnderscoreEmoji.formatting.bold, 1);
  assert.equal(mrkdwnNestedUnderscoreEmoji.formatting.italic, 2);
  assert.deepEqual(mrkdwnNestedUnderscoreEmoji.formatting.italicSamples, [
    'See foo bar ✅ qux now',
    'bar ✅'
  ]);
  assert.match(
    renderPayload(mrkdwnNestedUnderscoreEmoji.payload),
    /<em>See <strong>foo <em>bar <span class="sk-emoji" title=":white_check_mark:">✅<\/span><\/em> qux<\/strong> now<\/em>/
  );

  const mrkdwnSimpleUnderscoreEmoji = validatePayload({
    text: '_Completed :white_check_mark:_'
  });
  assert.equal(mrkdwnSimpleUnderscoreEmoji.formatting.italic, 1);
  assert.deepEqual(mrkdwnSimpleUnderscoreEmoji.formatting.italicSamples, ['Completed ✅']);

  const mrkdwnTrailingEmoji = validatePayload({
    text: '_Summary_:rocket:'
  });
  assert.equal(mrkdwnTrailingEmoji.formatting.italic, 1);
  assert.deepEqual(mrkdwnTrailingEmoji.formatting.italicSamples, ['Summary']);
  assert.match(
    renderPayload(mrkdwnTrailingEmoji.payload),
    /<em>Summary<\/em><span class="sk-emoji" title=":rocket:">🚀<\/span>/
  );

  const mrkdwnLeadingEmojiHeading = validatePayload({
    text: ':white_check_mark: _Summary_\nDetails'
  });
  const leadingEmojiWarn = mrkdwnLeadingEmojiHeading.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.ok(leadingEmojiWarn);
  assert.match(leadingEmojiWarn.message, /"Summary"/);

  const mrkdwnProtoEmoji = validatePayload({
    text: '_:constructor:_'
  });
  assert.equal(mrkdwnProtoEmoji.formatting.italic, 1);
  assert.deepEqual(mrkdwnProtoEmoji.formatting.italicSamples, [':constructor:']);
  assert.match(
    renderPayload(mrkdwnProtoEmoji.payload),
    /<span class="sk-emoji-code">:constructor:<\/span>/
  );

  // Slack link labels preserve literal HTML entities inside fenced/inline code placeholders
  const mrkdwnLinkFenceEntity = validatePayload({
    text: '_See <https://example.com|```a &amp; b```>_'
  });
  assert.equal(mrkdwnLinkFenceEntity.formatting.italic, 1);
  assert.deepEqual(mrkdwnLinkFenceEntity.formatting.italicSamples, ['See ```a &amp; b```']);
  const mlfeHtml = renderPayload(mrkdwnLinkFenceEntity.payload);
  assert.match(mlfeHtml, /```a &amp;amp; b```/);
  assert.doesNotMatch(mlfeHtml, /```a &amp; b```/);

  const mrkdwnLinkInlineEntity = validatePayload({
    text: '_See <https://example.com|`a &amp; b`>_'
  });
  assert.equal(mrkdwnLinkInlineEntity.formatting.italic, 1);
  assert.deepEqual(mrkdwnLinkInlineEntity.formatting.italicSamples, ['See `a &amp; b`']);
  assert.match(renderPayload(mrkdwnLinkInlineEntity.payload), /`a &amp;amp; b`/);

  // Emoji protection must not swallow opening or closing mrkdwn italic delimiters
  const mrkdwnColonClose = validatePayload({ text: '_Build:prod_: Details' });
  assert.equal(mrkdwnColonClose.formatting.italic, 1);
  assert.deepEqual(mrkdwnColonClose.formatting.italicSamples, ['Build:prod']);
  assert.match(renderPayload(mrkdwnColonClose.payload), /<em>Build:prod<\/em>: Details/);
  const colonCloseWarn = mrkdwnColonClose.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.ok(colonCloseWarn);
  assert.match(colonCloseWarn.message, /"Build:prod:"/);

  const mrkdwnColonCloseEmoji = validatePayload({ text: '_Build:prod_:rocket:' });
  assert.equal(mrkdwnColonCloseEmoji.formatting.italic, 1);
  assert.deepEqual(mrkdwnColonCloseEmoji.formatting.italicSamples, ['Build:prod']);
  assert.match(
    renderPayload(mrkdwnColonCloseEmoji.payload),
    /<em>Build:prod<\/em><span class="sk-emoji" title=":rocket:">🚀<\/span>/
  );

  const mrkdwnColonDashClose = validatePayload({ text: '_a:b_-c:' });
  assert.equal(mrkdwnColonDashClose.formatting.italic, 1);
  assert.deepEqual(mrkdwnColonDashClose.formatting.italicSamples, ['a:b']);
  assert.match(renderPayload(mrkdwnColonDashClose.payload), /<em>a:b<\/em>-c:/);

  // Full Unicode emoji sequences (skin tones, flags, keycaps, ZWJ) strip cleanly in heading & note diagnostics
  for (const leadEmoji of ['👍', '👍🏽', '🇺🇸', '1️⃣', '🏴󠁧󠁢󠁥󠁮󠁧󠁿']) {
    const seqHeading = validatePayload({ text: `${leadEmoji} _Summary_\nDetails` });
    const seqWarn = seqHeading.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.ok(seqWarn, `expected heading warning for ${leadEmoji}`);
    assert.match(seqWarn.message, /"Summary"/);
  }

  for (const noteEmoji of ['👍', '👍🏽', '🇺🇸', '1️⃣', '🧑🏽‍🚀']) {
    const seqNote = validatePayload({ text: `_${noteEmoji} Note: Update_\nDetails` });
    assert.equal(
      seqNote.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
      false,
      `expected note exemption for ${noteEmoji}`
    );
  }

  const rtSkinToneNote = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: '👍🏽 Note: Update', style: { italic: true } }]
          },
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: 'Details' }]
          }
        ]
      }
    ]
  });
  assert.equal(
    rtSkinToneNote.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const rtSkinToneHeading = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: '👍🏽 ' },
              { type: 'text', text: 'Summary', style: { italic: true } }
            ]
          },
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: 'Details' }]
          }
        ]
      }
    ]
  });
  const rtSkinWarn = rtSkinToneHeading.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.ok(rtSkinWarn);
  assert.match(rtSkinWarn.message, /"Summary"/);

  const skinStressStart = performance.now();
  validatePayload({ text: '_a' + '👍🏽'.repeat(8000) + 'b_' });
  assert.ok(performance.now() - skinStressStart < 100, 'skin-tone emoji trimming stayed linear');

  // Wide sparse Markdown tables collapse trailing empty cells instead of expanding cols * rows
  const wideSparseMd = `${'a|'.repeat(799)}a\n${'-|'.repeat(799)}-\n${'x\n'.repeat(800)}`;
  const wideStart = performance.now();
  const wideReport = validatePayload({ blocks: [{ type: 'markdown', text: wideSparseMd }] });
  const wideHtml = renderPayload(wideReport.payload);
  assert.ok(performance.now() - wideStart < 150, 'wide sparse markdown table stayed bounded');
  assert.ok(wideHtml.length < 120_000, `expected bounded HTML, got ${wideHtml.length}`);
  assert.match(wideHtml, /<td colspan="799"><\/td>/);
  assert.equal(wideReport.formatting.bold, 0);
  assert.equal(wideReport.formatting.italic, 0);

  // Standalone custom emoji shortcodes containing -_ / _- stay shortcodes
  const customDashEmoji = validatePayload({ text: ':build-_status_-end:' });
  assert.equal(customDashEmoji.formatting.italic, 0);
  const customDashHtml = renderPayload(customDashEmoji.payload);
  assert.match(customDashHtml, /<span class="sk-emoji-code">:build-_status_-end:<\/span>/);
  assert.doesNotMatch(customDashHtml, /<em>/);

  const threeCustomDash = validatePayload({ text: ':build-_status_-end: :a-_b_-c: :x-_y_-z:' });
  assert.equal(threeCustomDash.formatting.italic, 0);
  assert.equal(
    threeCustomDash.warnings.some((w) => w.code === 'ITALICS_WITHOUT_BOLD'),
    false
  );

  const afterItalicCustomDash = validatePayload({ text: 'foo _bar_ :build-_status_-end:' });
  assert.equal(afterItalicCustomDash.formatting.italic, 1);
  assert.deepEqual(afterItalicCustomDash.formatting.italicSamples, ['bar']);

  const wrappedCustomDash = validatePayload({ text: '_:build-_status_-end:_' });
  assert.equal(wrappedCustomDash.formatting.italic, 1);
  assert.deepEqual(wrappedCustomDash.formatting.italicSamples, [':build-_status_-end:']);

  // Decorative emoji at label colon boundaries still trigger SUSPICIOUS_ITALIC_EMPHASIS
  for (const labelText of ['_Status: 👍🏽_ Details', '_Status: :rocket:_ Details']) {
    const labelReport = validatePayload({ text: labelText });
    assert.equal(labelReport.formatting.italic, 1, labelText);
    const labelWarn = labelReport.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.ok(labelWarn, `expected label warning for ${labelText}`);
    assert.match(labelWarn.message, /"Status:"/);
  }

  for (const rtElements of [
    [
      { type: 'text', text: 'Status: 👍🏽', style: { italic: true } },
      { type: 'text', text: ' Details' }
    ],
    [
      { type: 'text', text: 'Status', style: { italic: true } },
      { type: 'text', text: ' 👍🏽: Details' }
    ]
  ]) {
    const rtLabelReport = validatePayload({
      blocks: [
        {
          type: 'rich_text',
          elements: [{ type: 'rich_text_section', elements: rtElements }]
        }
      ]
    });
    const rtLabelWarn = rtLabelReport.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.ok(rtLabelWarn, `expected rich_text label warning for ${JSON.stringify(rtElements)}`);
    assert.match(rtLabelWarn.message, /"Status:"/);
  }

  // Earlier underscores do not disable later custom emoji shortcodes
  const trailingBuildEmoji = validatePayload({ text: '_Status_ :build-_: details' });
  assert.equal(trailingBuildEmoji.formatting.italic, 1);
  assert.deepEqual(trailingBuildEmoji.formatting.italicSamples, ['Status']);
  assert.match(
    renderPayload(trailingBuildEmoji.payload),
    /<em>Status<\/em> <span class="sk-emoji-code">:build-_:<\/span> details/
  );
  assert.equal(
    trailingBuildEmoji.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const runnerDeployEmoji = validatePayload({ text: 'Use _test_ runner:deploy_ready_-alpha:' });
  assert.equal(runnerDeployEmoji.formatting.italic, 1);
  assert.deepEqual(runnerDeployEmoji.formatting.italicSamples, ['test']);
  assert.match(
    renderPayload(runnerDeployEmoji.payload),
    /Use <em>test<\/em> runner<span class="sk-emoji-code">:deploy_ready_-alpha:<\/span>/
  );

  const dashInternalEmoji = validatePayload({ text: 'Use _test_ :foo-_bar_:' });
  assert.equal(dashInternalEmoji.formatting.italic, 1);
  assert.deepEqual(dashInternalEmoji.formatting.italicSamples, ['test']);
  const dieHtml = renderPayload(dashInternalEmoji.payload);
  assert.match(dieHtml, /<span class="sk-emoji-code">:foo-_bar_:<\/span>/);
  assert.equal((dieHtml.match(/<em>/g) || []).length, 1);

  // Custom emoji closing colons are not mistaken for italic label punctuation
  const customEmojiNoColon = validatePayload({ text: '_Status :deploy-ready:_ Details' });
  assert.equal(customEmojiNoColon.formatting.italic, 1);
  assert.deepEqual(customEmojiNoColon.formatting.italicSamples, ['Status :deploy-ready:']);
  assert.equal(
    customEmojiNoColon.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const customEmojiRealColon = validatePayload({ text: '_Status: :deploy-ready:_ Details' });
  assert.equal(customEmojiRealColon.formatting.italic, 1);
  const cercWarn = customEmojiRealColon.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(cercWarn);
  assert.match(cercWarn.message, /"Status:"/);
  assert.doesNotMatch(cercWarn.message, /deploy-ready/);

  const buildProdColonLabel = validatePayload({ text: '_Build:prod:_ Details' });
  const bpclWarn = buildProdColonLabel.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(bpclWarn);
  assert.match(bpclWarn.message, /"Build:prod:"/);

  const customEmojiNote = validatePayload({ text: '_:deploy-ready: Note: Update_\nDetails' });
  assert.equal(
    customEmojiNote.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const emojiSpanStressStart = performance.now();
  validatePayload({ text: '_a ' + ':x: '.repeat(4000) + 'b_' });
  assert.ok(performance.now() - emojiSpanStressStart < 100, 'edge emoji span trimming stayed linear');

  // Sparse Markdown table padding chunks colspan at HTML's 1,000 limit
  const over1kTableMd = `${'a|'.repeat(1100)}a\n${'-|'.repeat(1100)}-\nx`;
  const over1kHtml = renderPayload(
    validatePayload({ blocks: [{ type: 'markdown', text: over1kTableMd }] }).payload
  );
  assert.match(over1kHtml, /<tr><td>x<\/td><td colspan="1000"><\/td><td colspan="100"><\/td><\/tr>/);
  for (const m of over1kHtml.matchAll(/colspan="(\d+)"/g)) {
    assert.ok(Number(m[1]) <= 1000, `colspan exceeded HTML limit: ${m[1]}`);
  }

  // Mixed Unicode and custom emoji at label/note edges are trimmed together without changing italicSamples
  const mixedEmojiNoColon = validatePayload({ text: '_Status 🚀 :deploy-ready: 🚀_ Details' });
  assert.equal(mixedEmojiNoColon.formatting.italic, 1);
  assert.deepEqual(mixedEmojiNoColon.formatting.italicSamples, ['Status 🚀 :deploy-ready: 🚀']);
  assert.equal(
    mixedEmojiNoColon.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const mixedEmojiRealColon = validatePayload({ text: '_Status: 🚀 :deploy-ready: 🚀_ Details' });
  assert.equal(mixedEmojiRealColon.formatting.italic, 1);
  const mercWarn = mixedEmojiRealColon.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(mercWarn);
  assert.match(mercWarn.message, /"Status:"/);
  assert.doesNotMatch(mercWarn.message, /deploy-ready/);

  for (const mixedNote of [
    '_🚀 :deploy-ready: Note:_ Details',
    '_🚀 :deploy-ready: Note: Update_\nDetails'
  ]) {
    const mixedNoteReport = validatePayload({ text: mixedNote });
    assert.equal(
      mixedNoteReport.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
      false,
      mixedNote
    );
  }

  const buildProdUnicodeEmoji = validatePayload({ text: '_Build:prod: 🚀_ Details' });
  const bpueWarn = buildProdUnicodeEmoji.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(bpueWarn);
  assert.match(bpueWarn.message, /"Build:prod:"/);

  // Top-level parse controls URL autolinking separately from mrkdwn emphasis
  const parseNoneReport = validatePayload({
    parse: 'none',
    text: 'https://example.com/(*bold*) and *ok*'
  });
  const defaultParseReport = validatePayload({
    text: 'https://example.com/(*bold*) and *ok*'
  });
  assert.equal(parseNoneReport.formatting.bold, 1);
  assert.equal(parseNoneReport.formatting.bold, defaultParseReport.formatting.bold);
  assert.equal(parseNoneReport.formatting.italic, 0);
  const parseNoneHtml = renderPayload(parseNoneReport.payload);
  assert.match(parseNoneHtml, /https:\/\/example\.com\/\(\*bold\*\) and <strong>ok<\/strong>/);
  assert.doesNotMatch(parseNoneHtml, /<a /);

  const parseFullReport = validatePayload({
    parse: 'full',
    text: '_Status:_ See https://example.com'
  });
  assert.equal(parseFullReport.formatting.bold, 0);
  assert.equal(parseFullReport.formatting.italic, 0);
  assert.equal(
    parseFullReport.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );
  const parseFullHtml = renderPayload(parseFullReport.payload);
  assert.doesNotMatch(parseFullHtml, /<em>/);
  assert.match(parseFullHtml, /<a class="sk-link" href="https:\/\/example\.com"/);

  const mrkdwnFalseParseNone = validatePayload({
    mrkdwn: false,
    parse: 'none',
    text: '_Status:_ See https://example.com'
  });
  assert.equal(mrkdwnFalseParseNone.formatting.bold, 0);
  assert.equal(mrkdwnFalseParseNone.formatting.italic, 0);
  const mfpnHtml = renderPayload(mrkdwnFalseParseNone.payload);
  assert.doesNotMatch(mfpnHtml, /<em>/);
  assert.doesNotMatch(mfpnHtml, /<a /);

  // Oversized sparse Markdown tables cap total synthesized padding cells
  const hugeSparseMd = `${'a|'.repeat(2999)}a\n${'-|'.repeat(2999)}-\n${'x\n'.repeat(3000)}`;
  const hugeStart = performance.now();
  const hugeReport = validatePayload({ blocks: [{ type: 'markdown', text: hugeSparseMd }] });
  const hugeHtml = renderPayload(hugeReport.payload);
  assert.ok(performance.now() - hugeStart < 200, 'oversized sparse table stayed bounded');
  assert.ok(hugeHtml.length < 600_000, `expected bounded HTML, got ${hugeHtml.length}`);
  for (const m of hugeHtml.matchAll(/colspan="(\d+)"/g)) {
    assert.ok(Number(m[1]) <= 1000, `colspan exceeded HTML limit: ${m[1]}`);
  }

  // Top-level text renders and lints before attachments when blocks is empty
  const textWithAttachments = {
    text: '*Outage resolved*',
    attachments: [{ text: 'Details follow.' }]
  };
  const twaReport = validatePayload(textWithAttachments);
  assert.equal(twaReport.formatting.bold, 1);
  assert.equal(twaReport.formatting.italic, 0);
  const twaHtml = renderPayload(textWithAttachments);
  const twaBoldPos = twaHtml.indexOf('<strong>Outage resolved</strong>');
  const twaDetailsPos = twaHtml.indexOf('Details follow.');
  assert.ok(twaBoldPos >= 0 && twaDetailsPos > twaBoldPos);

  const italicTextWithAttachments = validatePayload({
    text: '_Outage resolved_',
    attachments: [{ text: 'Details follow.' }]
  });
  assert.equal(italicTextWithAttachments.formatting.italic, 1);
  const itwaWarn = italicTextWithAttachments.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.text'
  );
  assert.ok(itwaWarn);
  assert.match(itwaWarn.message, /"Outage resolved"/);

  // parse: "none" keeps intraword underscores in URLs from breaking italic matching
  const parseNoneUrlUnderscore = validatePayload({
    parse: 'none',
    text: '_Read https://example.com/docs_with_underscores_\nDetails follow.'
  });
  assert.equal(parseNoneUrlUnderscore.formatting.italic, 1);
  assert.deepEqual(parseNoneUrlUnderscore.formatting.italicSamples, [
    'Read https://example.com/docs_with_underscores'
  ]);
  assert.ok(parseNoneUrlUnderscore.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));
  const pnuuHtml = renderPayload(parseNoneUrlUnderscore.payload);
  assert.match(pnuuHtml, /<em>Read https:\/\/example\.com\/docs_with_underscores<\/em>/);
  assert.doesNotMatch(pnuuHtml, /<a /);

  const plainSnakeItalic = validatePayload({
    text: '_Read docs_with_underscores_\nDetails follow.'
  });
  assert.equal(plainSnakeItalic.formatting.italic, 1);
  assert.ok(plainSnakeItalic.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));

  const intrawordStressStart = performance.now();
  validatePayload({ parse: 'none', text: '_a' + '_b'.repeat(4000) });
  validatePayload({ parse: 'none', text: '_a-_b'.repeat(2000) });
  assert.ok(performance.now() - intrawordStressStart < 100, 'intraword underscore regex stayed linear');

  // parse: "full" autolinking preserves balanced trailing parentheses in URLs
  const wikiUrl = 'https://en.wikipedia.org/wiki/Category_(mathematics)';
  const parseFullBalanced = renderPayload({ parse: 'full', text: wikiUrl });
  assert.match(
    parseFullBalanced,
    /href="https:\/\/en\.wikipedia\.org\/wiki\/Category_\(mathematics\)"[^>]*>https:\/\/en\.wikipedia\.org\/wiki\/Category_\(mathematics\)<\/a>/
  );
  const parseFullWrapped = renderPayload({ parse: 'full', text: `(See ${wikiUrl})` });
  assert.match(
    parseFullWrapped,
    /href="https:\/\/en\.wikipedia\.org\/wiki\/Category_\(mathematics\)"[^>]*>https:\/\/en\.wikipedia\.org\/wiki\/Category_\(mathematics\)<\/a>\)/
  );

  // parse: "none" preserves URL tokenization so underscores inside URLs do not close italics or bold-italics early
  const parseNoneUrlDash = validatePayload({
    parse: 'none',
    text: '_Read https://example.com/docs_-v2_\nDetails follow.'
  });
  assert.equal(parseNoneUrlDash.formatting.italic, 1);
  assert.deepEqual(parseNoneUrlDash.formatting.italicSamples, [
    'Read https://example.com/docs_-v2'
  ]);
  assert.ok(parseNoneUrlDash.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'));
  const pnudHtml = renderPayload(parseNoneUrlDash.payload);
  assert.match(pnudHtml, /<em>Read https:\/\/example\.com\/docs_-v2<\/em>/);
  assert.doesNotMatch(pnudHtml, /<a /);

  const parseNoneBoldItalicUrl = validatePayload({
    parse: 'none',
    text: '*_Read https://example.com/docs_-v2_*'
  });
  assert.equal(parseNoneBoldItalicUrl.formatting.bold, 1);
  assert.equal(parseNoneBoldItalicUrl.formatting.italic, 1);
  assert.deepEqual(parseNoneBoldItalicUrl.formatting.italicSamples, [
    'Read https://example.com/docs_-v2'
  ]);
  const pnbiuHtml = renderPayload(parseNoneBoldItalicUrl.payload);
  assert.match(pnbiuHtml, /<strong><em>Read https:\/\/example\.com\/docs_-v2<\/em><\/strong>/);
  assert.doesNotMatch(pnbiuHtml, /<a /);

  // Unmatched trailing ')' inside bold/italic stays outside the autolinked anchor
  const boldParenUrl = validatePayload({ text: '*(https://example.org/page)*' });
  assert.equal(boldParenUrl.formatting.bold, 1);
  assert.match(
    renderPayload(boldParenUrl.payload),
    /<strong>\(<a class="sk-link" href="https:\/\/example\.org\/page"[^>]*>https:\/\/example\.org\/page<\/a>\)<\/strong>/
  );

  const boldBalancedParenUrl = validatePayload({ text: `*(${wikiUrl})*` });
  assert.match(
    renderPayload(boldBalancedParenUrl.payload),
    /href="https:\/\/en\.wikipedia\.org\/wiki\/Category_\(mathematics\)"[^>]*>https:\/\/en\.wikipedia\.org\/wiki\/Category_\(mathematics\)<\/a>\)<\/strong>/
  );

  // Non-heading italic body lines confirm preceding italic headings in mrkdwn and attachments
  const italicBodyAfterHeading = validatePayload({ text: '_Summary_\n_Details follow._' });
  const ibahWarn = italicBodyAfterHeading.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.ok(ibahWarn);
  assert.match(ibahWarn.message, /"Summary"/);

  const attItalicBodyAfterHeading = validatePayload({
    text: '_Summary_',
    attachments: [{ mrkdwn_in: ['text'], text: '_Details follow._' }]
  });
  const aibahWarn = attItalicBodyAfterHeading.warnings.find(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.text'
  );
  assert.ok(aibahWarn);
  assert.match(aibahWarn.message, /"Summary"/);

  const twoHeadingsNoBody = validatePayload({ text: '_One_\n_Two_' });
  assert.equal(
    twoHeadingsNoBody.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  // Colon-only suffix outside italic span preserves heading candidates in mrkdwn and rich_text
  const colonOutsideHeading = validatePayload({ text: '_Status_:\nDetails follow.' });
  assert.equal(colonOutsideHeading.formatting.italic, 1);
  const cohWarn = colonOutsideHeading.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(cohWarn);
  assert.match(cohWarn.message, /"Status:"/);

  const noteColonOutside = validatePayload({ text: '_Note_:\nDetails follow.' });
  assert.equal(
    noteColonOutside.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const loneColonOutside = validatePayload({ text: '_Status_:' });
  assert.equal(
    loneColonOutside.warnings.some((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'),
    false
  );

  const rtColonOutside = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Status', style: { italic: true } },
              { type: 'text', text: ':' }
            ]
          },
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: 'Details follow.' }]
          }
        ]
      }
    ]
  });
  const rtcoWarn = rtColonOutside.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(rtcoWarn);
  assert.match(rtcoWarn.message, /"Status:"/);

  // Deeply nested Markdown blockquotes/lists preserve fenced code past depth >= 8
  const q9 = '> '.repeat(9);
  const deepQuoteFence = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: `${q9}\`\`\`\`\n${q9}*not emphasis*\n${q9}\`\`\`\`\``
      }
    ]
  });
  assert.equal(deepQuoteFence.formatting.italic, 0);
  assert.equal(
    deepQuoteFence.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
    false
  );
  const dqfHtml = renderPayload(deepQuoteFence.payload);
  assert.match(dqfHtml, /<pre class="sk-pre"><code>\*not emphasis\*<\/code><\/pre>/);
  assert.doesNotMatch(dqfHtml, /<em>/);

  const q20 = '> '.repeat(20);
  const deepQuoteFenceThenItalic = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: `${q20}\`\`\`\`\n${q20}*not emphasis*\n${q20}\`\`\`\`\`\n${q20}*real italic*`
      }
    ]
  });
  assert.equal(deepQuoteFenceThenItalic.formatting.italic, 1);
  assert.deepEqual(deepQuoteFenceThenItalic.formatting.italicSamples, ['real italic']);
  const dqftiWarn = deepQuoteFenceThenItalic.warnings.find(
    (w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'
  );
  assert.ok(dqftiWarn);
  assert.match(dqftiWarn.message, /"real italic"/);

  const deepListLines = [];
  for (let d = 0; d < 12; d += 1) deepListLines.push(`${'  '.repeat(d)}- item`);
  const fenceIndent = '  '.repeat(12);
  deepListLines.push(`${fenceIndent}\`\`\`\``);
  deepListLines.push(`${fenceIndent}*not emphasis*`);
  deepListLines.push(`${fenceIndent}\`\`\`\`\``);
  const deepListFence = validatePayload({
    blocks: [{ type: 'markdown', text: deepListLines.join('\n') }]
  });
  assert.equal(deepListFence.formatting.italic, 0);
  assert.equal(
    deepListFence.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
    false
  );
  assert.match(
    renderPayload(deepListFence.payload),
    /<pre class="sk-pre"><code>\*not emphasis\*<\/code><\/pre>/
  );

  const deepStressStart = performance.now();
  validatePayload({ blocks: [{ type: 'markdown', text: `${'> '.repeat(500)}*hi*` }] });
  validatePayload({ blocks: [{ type: 'markdown', text: `${'- '.repeat(500)}a\n${'\n'.repeat(500)}` }] });
  assert.ok(performance.now() - deepStressStart < 100, 'deep nesting fallback stayed linear');

  // Deeply nested indented list continuations stay fast (no O(depth^2) rescanning)
  const deepContDepth = 100;
  const deepContLines = [`${'- '.repeat(deepContDepth)}\`\`\`\``];
  for (let r = 0; r < 50; r += 1) {
    deepContLines.push(`${'  '.repeat(deepContDepth)}*not emphasis*`);
  }
  deepContLines.push(`${'  '.repeat(deepContDepth)}\`\`\`\`\``);
  const deepContStart = performance.now();
  const deepContReport = validatePayload({
    blocks: [{ type: 'markdown', text: deepContLines.join('\n') }]
  });
  const deepContHtml = renderPayload(deepContReport.payload);
  assert.ok(performance.now() - deepContStart < 100, 'deep indented list continuations stayed linear');
  assert.equal(deepContReport.formatting.italic, 0);
  assert.equal(
    deepContReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
    false
  );
  assert.match(deepContHtml, /<pre class="sk-pre"><code>/);
  assert.doesNotMatch(deepContHtml, /<em>/);

  // Lazy continuations at depth 9+ stay literal instead of becoming tables or Setext headings
  const q8Table = validatePayload({
    blocks: [{ type: 'markdown', text: `${'> '.repeat(8)}A | B\n--- | ---\none | two | *three*` }]
  });
  const q9Table = validatePayload({
    blocks: [{ type: 'markdown', text: `${'> '.repeat(9)}A | B\n--- | ---\none | two | *three*` }]
  });
  assert.deepEqual(q9Table.formatting, q8Table.formatting);
  assert.equal(q9Table.formatting.italic, 1);
  assert.deepEqual(q9Table.formatting.italicSamples, ['three']);
  assert.ok(q9Table.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const q9TableHtml = renderPayload(q9Table.payload);
  assert.match(q9TableHtml, /<em>three<\/em>/);
  assert.doesNotMatch(q9TableHtml, /<table/);

  const q9Setext = validatePayload({
    blocks: [{ type: 'markdown', text: `${'> '.repeat(9)}*a\n===\nb*` }]
  });
  assert.equal(q9Setext.formatting.italic, 1);
  assert.ok(q9Setext.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  const q9SetextHtml = renderPayload(q9Setext.payload);
  assert.match(q9SetextHtml, /<em>a<br>===<br>b<\/em>/);
  assert.doesNotMatch(q9SetextHtml, /sk-md-h/);

  // Tab-indented fences and nested blocks inside quotes honor physical tab stops
  for (const tabFence of [
    '> \t```js\n> *literal*\n> ```',
    '> ```js\n> *literal*\n> \t```',
    '> \t> ```js\n> \t> *literal*\n> \t> ```'
  ]) {
    const tfReport = validatePayload({ blocks: [{ type: 'markdown', text: tabFence }] });
    assert.equal(tfReport.formatting.italic, 0, tabFence);
    assert.equal(
      tfReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      false,
      tabFence
    );
    const tfHtml = renderPayload(tfReport.payload);
    assert.match(tfHtml, /<pre class="sk-pre"><code>\*literal\*<\/code><\/pre>/, tabFence);
    assert.doesNotMatch(tfHtml, /<em>/, tabFence);
  }

  const tabIndentedCodeNotFence = validatePayload({
    blocks: [{ type: 'markdown', text: '> \t  ```js\n> *literal*\n> ```' }]
  });
  assert.equal(tabIndentedCodeNotFence.formatting.italic, 1);
  assert.ok(tabIndentedCodeNotFence.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  // Non-coercible object-valued types return structured errors and CLI exit 2 without throwing
  const badOptionTypeJson = JSON.stringify({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'checkboxes',
            action_id: 'cb_bad_type',
            options: [{ text: { type: { toString: null }, text: 'Choice' }, value: 'c1' }]
          }
        ]
      }
    ]
  });
  const badOptPayload = JSON.parse(badOptionTypeJson);
  const badOptReport = validatePayload(badOptPayload);
  assert.equal(badOptReport.valid, false);
  assert.ok(badOptReport.errors.some((e) => e.code === 'INVALID_TEXT_TYPE'));
  assert.doesNotThrow(() => renderPayload(badOptPayload));

  let cliExit = 0;
  let cliStdout = '';
  try {
    cliStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: badOptionTypeJson,
      encoding: 'utf8'
    });
  } catch (err) {
    cliExit = err.status;
    cliStdout = err.stdout;
  }
  assert.equal(cliExit, 2);
  const cliBadOptReport = JSON.parse(cliStdout);
  assert.equal(cliBadOptReport.valid, false);
  assert.ok(cliBadOptReport.errors.some((e) => e.code === 'INVALID_TEXT_TYPE'));

  const badBtnAndCard = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: 'btn_bad_style',
            text: { type: 'plain_text', text: 'Go' },
            style: { toString: null }
          }
        ]
      },
      {
        type: 'task_card',
        title: 'Task',
        status: { toString: null }
      }
    ]
  });
  assert.equal(badBtnAndCard.valid, false);
  assert.ok(badBtnAndCard.errors.some((e) => e.code === 'INVALID_BUTTON_STYLE'));
  assert.ok(badBtnAndCard.errors.some((e) => e.code === 'TASK_CARD_INVALID_STATUS'));
  assert.doesNotThrow(() => renderPayload(badBtnAndCard.payload));

  const protoCardHtml = renderPayload({
    blocks: [{ type: 'task_card', title: 'Task', status: 'constructor' }]
  });
  assert.match(protoCardHtml, /<span class="sk-task-icon" aria-hidden="true">○<\/span>/);

  // rich_text_list indent/offset and table raw_text.text reject non-coercible objects and render safely
  const badListIndentJson = JSON.stringify({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_list',
            style: 'ordered',
            indent: { toString: null },
            offset: { toString: null },
            elements: [
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'Item' }] }
            ]
          }
        ]
      }
    ]
  });
  const badListIndentPayload = JSON.parse(badListIndentJson);
  const badListIndentReport = validatePayload(badListIndentPayload);
  assert.equal(badListIndentReport.valid, false);
  assert.ok(badListIndentReport.errors.some((e) => e.code === 'INVALID_RICH_TEXT_LIST_INDENT'));
  assert.ok(badListIndentReport.errors.some((e) => e.code === 'INVALID_RICH_TEXT_LIST_OFFSET'));
  assert.doesNotThrow(() => renderPayload(badListIndentPayload));

  let listCliExit = 0;
  let listCliStdout = '';
  try {
    listCliStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: badListIndentJson,
      encoding: 'utf8'
    });
  } catch (err) {
    listCliExit = err.status;
    listCliStdout = err.stdout;
  }
  assert.equal(listCliExit, 2);
  assert.ok(JSON.parse(listCliStdout).errors.some((e) => e.code === 'INVALID_RICH_TEXT_LIST_INDENT'));

  const badTableCellJson = JSON.stringify({
    blocks: [
      {
        type: 'table',
        rows: [[{ type: 'raw_text', text: { toString: null } }]]
      }
    ]
  });
  const badTableCellPayload = JSON.parse(badTableCellJson);
  const badTableCellReport = validatePayload(badTableCellPayload);
  assert.equal(badTableCellReport.valid, false);
  assert.ok(badTableCellReport.errors.some((e) => e.code === 'TABLE_INVALID_CELL_TEXT'));
  assert.doesNotThrow(() => renderPayload(badTableCellPayload));

  let tableCliExit = 0;
  let tableCliStdout = '';
  try {
    tableCliStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: badTableCellJson,
      encoding: 'utf8'
    });
  } catch (err) {
    tableCliExit = err.status;
    tableCliStdout = err.stdout;
  }
  assert.equal(tableCliExit, 2);
  assert.ok(JSON.parse(tableCliStdout).errors.some((e) => e.code === 'TABLE_INVALID_CELL_TEXT'));

  assert.doesNotThrow(() =>
    renderPayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            { type: 'datetimepicker', action_id: 'dt_bad', initial_date_time: { toString: null } }
          ]
        }
      ],
      attachments: [{ color: { toString: null }, text: 'hi' }]
    })
  );

  const badContextTypeJson = JSON.stringify({
    blocks: [{ type: 'context', elements: [{ type: { toString: null } }] }]
  });
  const badContextTypePayload = JSON.parse(badContextTypeJson);
  const badContextTypeReport = validatePayload(badContextTypePayload);
  assert.equal(badContextTypeReport.valid, false);
  assert.ok(badContextTypeReport.errors.some((e) => e.code === 'INVALID_CONTEXT_ELEMENT'));
  assert.doesNotThrow(() => renderPayload(badContextTypePayload));

  let contextCliExit = 0;
  let contextCliStdout = '';
  try {
    contextCliStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: badContextTypeJson,
      encoding: 'utf8'
    });
  } catch (err) {
    contextCliExit = err.status;
    contextCliStdout = err.stdout;
  }
  assert.equal(contextCliExit, 2);
  const cliBadContextReport = JSON.parse(contextCliStdout);
  assert.equal(cliBadContextReport.valid, false);
  assert.ok(cliBadContextReport.errors.some((e) => e.code === 'INVALID_CONTEXT_ELEMENT'));

  const nonArrayElementsPayload = {
    blocks: [
      { type: 'context', elements: {} },
      { type: 'actions', elements: {} }
    ]
  };
  const nonArrayElementsReport = validatePayload(nonArrayElementsPayload);
  assert.equal(nonArrayElementsReport.valid, false);
  assert.ok(nonArrayElementsReport.errors.some((e) => e.code === 'CONTEXT_MISSING_ELEMENTS'));
  assert.ok(nonArrayElementsReport.errors.some((e) => e.code === 'ACTIONS_MISSING_ELEMENTS'));
  assert.doesNotThrow(() => renderPayload(nonArrayElementsPayload));

  const protoEmojiHtml = renderPayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'emoji', name: 'toString' },
              { type: 'emoji', name: 'constructor' }
            ]
          }
        ]
      }
    ]
  });
  assert.ok(protoEmojiHtml.includes('<span class="sk-emoji-code">:tostring:</span>'));
  assert.ok(protoEmojiHtml.includes('<span class="sk-emoji-code">:constructor:</span>'));
  assert.ok(!protoEmojiHtml.includes('function'));

  // Rich-text non-object style (e.g. string "normal" or array) ignores inherited methods in both validator and renderer
  const badStylePayload = {
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Plain', style: 'normal' },
              { type: 'text', text: 'Arr', style: [] }
            ]
          }
        ]
      }
    ]
  };
  const badStyleReport = validatePayload(badStylePayload);
  assert.equal(badStyleReport.valid, true);
  assert.equal(badStyleReport.formatting.bold, 0);
  assert.equal(badStyleReport.formatting.italic, 0);
  const badStyleHtml = renderPayload(badStylePayload);
  assert.equal(countTags(badStyleHtml, 'strong'), 0);
  assert.equal(countTags(badStyleHtml, 'em'), 0);
  assert.equal(countTags(badStyleHtml, 'del'), 0);
  assert.equal(countTags(badStyleHtml, 'code'), 0);

  // Deep 10,000-level raw JSON returns MAX_NESTING_DEPTH_EXCEEDED and does not crash share-state serialization or CLI
  const deepJson = '{"blocks":' + '[{"type":"container","blocks":'.repeat(10000) + '[]' + '}]'.repeat(10000) + '}';
  const deepReport = validatePayload(deepJson);
  assert.equal(deepReport.valid, false);
  assert.ok(deepReport.errors.some((e) => e.code === 'MAX_NESTING_DEPTH_EXCEEDED'));
  assert.equal(buildShareState(deepReport.payload), null);
  assert.equal(buildPreviewUrl(deepReport.payload, 'https://example.com/'), null);
  assert.doesNotThrow(() => renderPayload(deepReport.payload));
  const okShare = buildShareState({ blocks: [{ type: 'divider' }] });
  assert.ok(okShare && typeof okShare.compact === 'string' && okShare.hash.startsWith('#') && okShare.officialBuilderUrl.startsWith('https://'));

  let deepCliExit = 0;
  let deepCliStdout = '';
  try {
    deepCliStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: deepJson,
      encoding: 'utf8'
    });
  } catch (err) {
    deepCliExit = err.status;
    deepCliStdout = err.stdout;
  }
  assert.equal(deepCliExit, 2);
  assert.ok(JSON.parse(deepCliStdout).errors.some((e) => e.code === 'MAX_NESTING_DEPTH_EXCEEDED'));

  // Cumulative 12,000-character limit across markdown blocks
  const twoOverMdPayload = {
    blocks: [
      { type: 'markdown', text: `*first*${' '.repeat(6993)}` },
      { type: 'markdown', text: ' '.repeat(7000) }
    ]
  };
  const twoOverMdReport = validatePayload(twoOverMdPayload);
  assert.equal(twoOverMdReport.valid, false);
  assert.ok(
    twoOverMdReport.errors.some((e) => e.code === 'TEXT_TOO_LONG' && e.path === '$.blocks[1].text')
  );
  assert.equal(twoOverMdReport.formatting.italic, 1);
  assert.equal(twoOverMdReport.formatting.italic, countTags(renderPayload(twoOverMdPayload), 'em'));

  let twoOverMdCliExit = 0;
  let twoOverMdCliStdout = '';
  try {
    twoOverMdCliStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: JSON.stringify(twoOverMdPayload),
      encoding: 'utf8'
    });
  } catch (err) {
    twoOverMdCliExit = err.status;
    twoOverMdCliStdout = err.stdout;
  }
  assert.equal(twoOverMdCliExit, 2);
  assert.ok(JSON.parse(twoOverMdCliStdout).errors.some((e) => e.code === 'TEXT_TOO_LONG'));

  const exactMdReport = validatePayload({
    blocks: [
      { type: 'markdown', text: 'a'.repeat(6000) },
      { type: 'markdown', text: 'b'.repeat(6000) }
    ]
  });
  assert.equal(exactMdReport.valid, true);

  const attOverMdReport = validatePayload({
    blocks: [{ type: 'markdown', text: 'a'.repeat(6000) }],
    attachments: [{ blocks: [{ type: 'markdown', text: 'b'.repeat(6001) }] }]
  });
  assert.equal(attOverMdReport.valid, false);
  assert.ok(
    attOverMdReport.errors.some(
      (e) => e.code === 'TEXT_TOO_LONG' && e.path === '$.attachments[0].blocks[0].text'
    )
  );

  const singleOverMdReport = validatePayload({
    blocks: [{ type: 'markdown', text: 'a'.repeat(12001) }]
  });
  assert.equal(singleOverMdReport.valid, false);
  assert.equal(singleOverMdReport.errors.filter((e) => e.code === 'TEXT_TOO_LONG').length, 1);

  // Slack no-space >Quoted blockquote form
  for (const quotePayload of [
    { text: '>Quoted _one_ _two_ _three_' },
    { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '>Quoted _one_ _two_ _three_' } }] }
  ]) {
    const qReport = validatePayload(quotePayload);
    assert.equal(qReport.valid, true);
    assert.equal(qReport.formatting.italic, 3);
    assert.equal(qReport.formatting.bold, 0);
    assert.equal(qReport.warnings.filter((w) => w.code === 'ITALICS_WITHOUT_BOLD').length, 0);
    assert.equal(qReport.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length, 0);
    assert.ok(
      renderPayload(quotePayload).includes(
        '<blockquote class="sk-quote">Quoted <em>one</em> <em>two</em> <em>three</em></blockquote>'
      )
    );
  }
  const qHeadingReport = validatePayload({ text: '>_Summary_\nDetails follow.' });
  assert.equal(qHeadingReport.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length, 0);
  const qThenMultiHtml = renderPayload({ text: '>line 1\n>>>line 2\nline 3' });
  assert.equal(countTags(qThenMultiHtml, 'blockquote'), 2);
  assert.ok(qThenMultiHtml.includes('<blockquote class="sk-quote">line 1</blockquote>'));
  assert.ok(qThenMultiHtml.includes('<blockquote class="sk-quote">line 2<br>line 3</blockquote>'));

  // URL emoji-skip regexes stop at inline placeholders/boundaries in both HTML and samples
  const urlCodeSpaceEmoji = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.com` `:rocket:*' }]
  });
  assert.deepEqual(urlCodeSpaceEmoji.formatting.italicSamples, ['https://example.com 🚀']);
  const ucseWarn = urlCodeSpaceEmoji.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(ucseWarn);
  assert.match(ucseWarn.message, /"https:\/\/example\.com 🚀"/);
  assert.match(renderPayload(urlCodeSpaceEmoji.payload), /<em>[\s\S]*🚀[\s\S]*<\/em>/);

  const urlCodeCharEmoji = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.com`a`:rocket:*' }]
  });
  assert.deepEqual(urlCodeCharEmoji.formatting.italicSamples, ['https://example.coma🚀']);
  assert.match(renderPayload(urlCodeCharEmoji.payload), /<em>[\s\S]*🚀[\s\S]*<\/em>/);

  const urlPlainShortcode = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.com/:rocket:*' }]
  });
  assert.deepEqual(urlPlainShortcode.formatting.italicSamples, ['https://example.com/:rocket:']);
  assert.doesNotMatch(renderPayload(urlPlainShortcode.payload), /🚀/);

  // Samples derived from final emoji-expanded HTML match unified bare-URL boundaries
  const urlEscParenEmoji = validatePayload({
    blocks: [{ type: 'markdown', text: String.raw`*https://example.com\(:rocket:*` }]
  });
  assert.deepEqual(urlEscParenEmoji.formatting.italicSamples, ['https://example.com(:rocket:']);
  const uepeWarn = urlEscParenEmoji.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(uepeWarn);
  assert.match(uepeWarn.message, /"https:\/\/example\.com\(:rocket:"/);
  assert.doesNotMatch(renderPayload(urlEscParenEmoji.payload), /🚀/);

  const urlAngleShortcode = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.com<:rocket:>*' }]
  });
  assert.deepEqual(urlAngleShortcode.formatting.italicSamples, ['https://example.com<🚀>']);
  const uasWarn = urlAngleShortcode.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(uasWarn);
  assert.match(uasWarn.message, /"https:\/\/example\.com<🚀>"/);
  assert.match(renderPayload(urlAngleShortcode.payload), /<em>[\s\S]*🚀[\s\S]*<\/em>/);

  const longEmojiSample = validatePayload({
    blocks: [{ type: 'markdown', text: `*${':white_check_mark: '.repeat(7)}All done*` }]
  });
  assert.deepEqual(longEmojiSample.formatting.italicSamples, ['✅ ✅ ✅ ✅ ✅ ✅ ✅ All done']);
  const lesWarn = longEmojiSample.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(lesWarn);
  assert.match(lesWarn.message, /"✅ ✅ ✅ ✅ ✅ ✅ ✅ All done"/);

  // Leading-whitespace bounded sampling preserves visible text; empty samples omit '()'
  for (const wsSample of [
    `*\`${' '.repeat(270)}Title\`*`,
    `*\` \`${' '.repeat(270)}Title*`
  ]) {
    const wsReport = validatePayload({ blocks: [{ type: 'markdown', text: wsSample }] });
    assert.deepEqual(wsReport.formatting, { bold: 0, italic: 1, italicSamples: ['Title'] });
    const wsWarn = wsReport.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
    assert.ok(wsWarn);
    assert.match(wsWarn.message, /"Title"/);
  }
  for (const [linkWsSample, expectedBold] of [
    [`*[${' '.repeat(130)}\`Visible\`](https://example.com)*`, 0],
    [`*[${' '.repeat(130)}**Visible**](https://example.com)*`, 1],
    [`*[${'` ` '.repeat(20)}Visible](https://example.com)*`, 0],
    [`*${'` ` '.repeat(20)}Visible*`, 0],
    [`*${'` ` '.repeat(129)}Visible*`, 0],
    [`*${'**` `** '.repeat(200)}Visible*`, 200]
  ]) {
    const lwsReport = validatePayload({ blocks: [{ type: 'markdown', text: linkWsSample }] });
    assert.deepEqual(lwsReport.formatting, {
      bold: expectedBold,
      italic: 1,
      italicSamples: ['Visible']
    });
    const lwsWarn = lwsReport.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
    assert.ok(lwsWarn);
    assert.match(lwsWarn.message, /"Visible"/);
  }
  const blankSample = validatePayload({ blocks: [{ type: 'markdown', text: '*` `*' }] });
  assert.deepEqual(blankSample.formatting, { bold: 0, italic: 1, italicSamples: [] });
  const blankWarn = blankSample.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(blankWarn);
  assert.doesNotMatch(blankWarn.message, /\(\)/);

  // Sample truncation preserves Unicode code-point boundaries (no unpaired surrogate)
  const emojiTrunc = validatePayload({
    blocks: [{ type: 'markdown', text: `*${'a'.repeat(56)}🙂${'b'.repeat(10)}*` }]
  });
  assert.equal(emojiTrunc.formatting.italicSamples[0], `${'a'.repeat(56)}🙂...`);
  assert.equal(emojiTrunc.formatting.italicSamples[0].isWellFormed(), true);

  // Nested link candidate keeps inner link and leaves outer wrapper literal
  const nestedLinkCandidate = validatePayload({
    blocks: [{ type: 'markdown', text: '[outer [Docs](https://x "Read *first*")](https://y)' }]
  });
  assert.deepEqual(nestedLinkCandidate.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(nestedLinkCandidate.warnings.length, 0);
  const nlcHtml = renderPayload(nestedLinkCandidate.payload);
  assert.match(nlcHtml, /<a class="sk-link" href="https:\/\/x"/);
  assert.doesNotMatch(nlcHtml, /href="https:\/\/y"/);

  // Multiple suspicious headings in one field aggregate into a single warning
  const dedupedHeadings = validatePayload({
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: '_First_\nDetails\n_Second_' } },
      { type: 'section', text: { type: 'mrkdwn', text: 'More details' } }
    ]
  });
  const section0Warns = dedupedHeadings.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.blocks[0].text.text'
  );
  assert.equal(section0Warns.length, 1);
  assert.match(section0Warns[0].message, /"First"/);
  assert.match(section0Warns[0].message, /"Second"/);

  // **bold *and italic*** flags "and italic" specifically
  const boldTrailingItalic = validatePayload({
    blocks: [{ type: 'markdown', text: '**bold *and italic***' }]
  });
  const btiWarn = boldTrailingItalic.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(btiWarn);
  assert.match(btiWarn.message, /"and italic"/);
  assert.match(renderPayload(boldTrailingItalic.payload), /<strong>bold <em>and italic<\/em><\/strong>/);

  // Long valid text-only payload.text still counts emphasis (no silent 12k cutoff)
  const longTextOnly = { text: `*Title* ${'x'.repeat(12000)}` };
  const longReport = validatePayload(longTextOnly);
  assert.equal(longReport.valid, true);
  assert.equal(longReport.formatting.bold, 1);
  assert.equal(countTags(renderPayload(longTextOnly), 'strong'), 1);

  // plain_text section and section.fields confirm a pending italic heading
  const pendingResolvedByPlain = validatePayload({
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: '_Summary_' } },
      { type: 'section', text: { type: 'plain_text', text: 'Details follow.' } }
    ]
  });
  assert.ok(
    pendingResolvedByPlain.warnings.some(
      (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.blocks[0].text.text'
    )
  );

  const pendingResolvedByFields = validatePayload({
    blocks: [
      {
        type: 'section',
        text: { type: 'mrkdwn', text: '_Summary_' },
        fields: [{ type: 'plain_text', text: 'Status: green' }]
      }
    ]
  });
  assert.ok(
    pendingResolvedByFields.warnings.some(
      (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS' && w.path === '$.blocks[0].text.text'
    )
  );
});

test('validator handles malformed rich_text nodes, styled dates, unbounded input, nesting depth, and CLI output', () => {
  const malformed = {
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'user', user_id: 123 },
              { type: 'link', url: 42, text: { bad: true } },
              { type: 'date', timestamp: 1700000000, style: { italic: true } },
              { type: 'date', fallback: 999, style: { bold: true } },
              { type: 'date', timestamp: { valueOf: null, toString: null }, style: { italic: true } },
              { type: 'broadcast', range: {} }
            ]
          }
        ]
      },
      {
        type: 'table',
        rows: [
          [
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_section',
                  elements: [{ type: 'user', user_id: 456, style: { italic: true } }]
                }
              ]
            }
          ]
        ]
      }
    ]
  };
  const report = validatePayload(malformed);
  assert.equal(report.valid, true);
  assert.equal(report.formatting.italic, 2);
  assert.equal(report.formatting.bold, 1);
  // Renderer must also tolerate { valueOf: null, toString: null } without throwing
  assert.doesNotThrow(() => renderPayload(malformed));

  // CLI emits valid JSON (never crashes on malformed user_id or null-coercing timestamp)
  const cliOut = execFileSync(process.execPath, [CLI_PATH], {
    input: JSON.stringify(malformed),
    encoding: 'utf8'
  });
  const parsedCli = JSON.parse(cliOut);
  assert.equal(parsedCli.valid, true);
  assert.equal(parsedCli.formatting.italic, 2);
  assert.equal(parsedCli.formatting.bold, 1);

  // Linear runtime guard on unmatched '[', '<', '[a](https://x/', '<div ', trailing URL dots, URL star peeling, interior emoji heading, inactive md delimiters (<12k), 16k rich_text lines, and repeated '* item URL*'
  const t0 = performance.now();
  validatePayload({ blocks: [{ type: 'markdown', text: '['.repeat(12000) }] });
  validatePayload({ blocks: [{ type: 'markdown', text: '[a](https://x/'.repeat(700) }] });
  validatePayload({ blocks: [{ type: 'markdown', text: '[a](oops'.repeat(1400) + ')' }] });
  validatePayload({ blocks: [{ type: 'markdown', text: '[a](https://x/' + '[b](c)'.repeat(1800) }] });
  validatePayload({ blocks: [{ type: 'markdown', text: '[a](<https://x/'.repeat(600) + '>' }] });
  validatePayload({ blocks: [{ type: 'markdown', text: '<https://x/'.repeat(600) + '>' }] });
  renderStandardMarkdownWithMeta('*'.repeat(20000) + 'text' + '*'.repeat(20000));
  renderStandardMarkdownWithMeta(
    `[label ${Array.from({ length: 120 }, (_, idx) => '`'.repeat(idx + 1)).join(' ')} ${'x'.repeat(14400)}](https://example.org)`
  );
  renderStandardMarkdownWithMeta('['.repeat(4000) + '[x](https://x)'.repeat(4000));
  renderStandardMarkdownWithMeta(
    `A | B\n--- | ---\n${Array.from({ length: 120 }, (_, idx) => '`'.repeat(idx + 1)).join(' ')} ${'x'.repeat(14400)} | b`
  );
  renderStandardMarkdownWithMeta('*'.repeat(4000) + 'x'.repeat(4000) + '* a'.repeat(4000));
  renderStandardMarkdownWithMeta(
    '*'.repeat(4000) + '`' + 'x'.repeat(4000) + '`' + '* a'.repeat(4000)
  );
  renderStandardMarkdownWithMeta(
    '*'.repeat(4000) + '`' + ' '.repeat(4000) + 'Title`' + '* a'.repeat(4000)
  );
  renderStandardMarkdownWithMeta(
    '*'.repeat(4000) + '[' + ' '.repeat(4000) + '`Visible`](https://example.com)' + '* a'.repeat(4000)
  );
  renderStandardMarkdownWithMeta(
    '*'.repeat(4000) + '[' + '` ` '.repeat(4000) + 'Visible](https://example.com)' + '* a'.repeat(4000)
  );
  renderStandardMarkdownWithMeta(
    '*'.repeat(4000) + '` ` '.repeat(4000) + 'Visible' + '* a'.repeat(4000)
  );
  validatePayload({ blocks: [{ type: 'markdown', text: '[a](https://x/ "'.repeat(600) + ')' }] });
  renderStandardMarkdownWithMeta('[D](https://x "title") '.repeat(8000));
  renderStandardMarkdownWithMeta('[D](https://x "title")\n'.repeat(8000));
  validatePayload({ blocks: [{ type: 'markdown', text: `A | B\n${' '.repeat(11000)}x` }] });
  validatePayload({ text: '<'.repeat(12000) });
  validatePayload({ text: '[a](https://x/'.repeat(8000) });
  validatePayload({ text: '[a](https://x/'.repeat(8000) + ')' });
  validatePayload({ text: '[a](oops'.repeat(8000) + ')' });
  validatePayload({ text: '<div '.repeat(8000) });
  validatePayload({ text: '<div '.repeat(8000) + '>' });
  validatePayload({ text: '* item https://example.org/file* '.repeat(4000) });
  validatePayload({ text: 'https://example.org/' + '.'.repeat(16000) + 'x' });
  validatePayload({ text: '*a '.repeat(4000) + 'https://example.org/' + '*'.repeat(4000) });
  validatePayload({ text: '_a' + '✨'.repeat(8000) + 'b_' });
  validatePayload({ text: `_Summary${':'.repeat(32000)}x:_ ready` });
  validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: `Summary${':'.repeat(32000)}x:`, style: { italic: true } },
              { type: 'text', text: ' ready' }
            ]
          }
        ]
      }
    ]
  });
  const mdDelimReport = validatePayload({
    blocks: [{ type: 'markdown', text: '*a '.repeat(2500) + 'end' + '*'.repeat(2500) }]
  });
  assert.equal(mdDelimReport.valid, true);
  assert.equal(mdDelimReport.formatting.italic, 2500);
  validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'text', text: 'Title\n'.repeat(16000), style: { italic: true } }]
          }
        ]
      }
    ]
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 1500, `Expected linear scan under 1500ms, took ${elapsedMs.toFixed(1)}ms`);

  // Deeply nested containers return structured error instead of throwing RangeError
  let deep = { type: 'section', text: { type: 'mrkdwn', text: 'leaf' } };
  for (let i = 0; i < 5000; i += 1) {
    deep = { type: 'container', blocks: [deep] };
  }
  const deepReport = validatePayload({ blocks: [deep] });
  assert.equal(deepReport.valid, false);
  assert.ok(deepReport.errors.some((e) => e.code === 'MAX_NESTING_DEPTH_EXCEEDED'));
  assert.doesNotThrow(() => renderPayload({ blocks: [deep] }));
});

test('CLI previewUrl round-trips surface, top-level text, and formatting counts accurately', async () => {
  const cases = [
    {
      label: 'top-level text with attachments',
      payload: { text: '*Release* _today_', attachments: [{ text: 'Details' }] },
      args: [],
      expectedSurface: 'message',
      expectedFormatting: { bold: 1, italic: 1, italicSamples: ['today'] }
    },
    {
      label: 'top-level text with empty blocks and mrkdwn disabled',
      payload: { text: '*Release* _today_', blocks: [], mrkdwn: false },
      args: [],
      expectedSurface: 'message',
      expectedFormatting: { bold: 0, italic: 0, italicSamples: [] }
    },
    {
      label: 'attachments excluded on explicit --surface=home',
      payload: { attachments: [{ text: '_Only italic_', mrkdwn_in: ['text'] }] },
      args: ['--surface=home'],
      expectedSurface: 'home',
      expectedFormatting: { bold: 0, italic: 0, italicSamples: [] }
    },
    {
      label: 'blocks message strips envelope channel and fallback text',
      payload: {
        channel: 'C123',
        text: 'Fallback',
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*Live*' } }]
      },
      args: [],
      expectedSurface: 'message',
      expectedFormatting: { bold: 1, italic: 0, italicSamples: [] },
      expectStrippedKeys: ['channel', 'text']
    }
  ];

  for (const tc of cases) {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...tc.args], {
      input: JSON.stringify(tc.payload),
      encoding: 'utf8'
    });
    const cliReport = JSON.parse(stdout);
    assert.equal(cliReport.surface, tc.expectedSurface, tc.label);
    assert.deepEqual(cliReport.formatting, tc.expectedFormatting, tc.label);
    assert.ok(cliReport.previewUrl, `${tc.label}: expected previewUrl`);

    const url = new URL(cliReport.previewUrl);
    const opts = parseQueryOptions(url.search);
    const decoded = await decodeHash(url.hash);
    if (tc.expectStrippedKeys) {
      const parsedPreview = JSON.parse(decoded);
      for (const k of tc.expectStrippedKeys) {
        assert.equal(Object.hasOwn(parsedPreview, k), false, `${tc.label}: expected ${k} stripped`);
      }
    }
    const previewReport = validatePayload(decoded, { surface: opts.surface });
    assert.equal(previewReport.surface, cliReport.surface, `${tc.label}: surface mismatch`);
    assert.deepEqual(previewReport.formatting, cliReport.formatting, `${tc.label}: formatting mismatch`);
  }

  // Official Slack Builder URL preserves visible top-level text as a section block when blocks is missing/empty
  const builderAtt = { text: '*Release* _today_', attachments: [{ text: 'Details' }] };
  const builderAttUrl = new URL(buildOfficialSlackBuilderUrl(builderAtt));
  const builderAttDecoded = await decodeHash(builderAttUrl.hash);
  const builderAttParsed = JSON.parse(builderAttDecoded);
  assert.equal(Object.hasOwn(builderAttParsed, 'text'), false);
  assert.equal(builderAttParsed.blocks?.[0]?.type, 'section');
  assert.equal(builderAttParsed.blocks?.[0]?.text?.type, 'mrkdwn');
  assert.equal(builderAttParsed.blocks?.[0]?.text?.text, '*Release* _today_');
  assert.deepEqual(builderAttParsed.attachments, [{ text: 'Details' }]);
  const builderAttReport = validatePayload(builderAttDecoded);
  assert.equal(builderAttReport.valid, true);
  assert.deepEqual(builderAttReport.formatting, {
    bold: 1,
    italic: 1,
    italicSamples: ['today']
  });

  const builderPlainAtt = {
    text: '*Release* _today_',
    mrkdwn: false,
    attachments: [{ text: 'Details' }]
  };
  const builderPlainDecoded = await decodeHash(new URL(buildOfficialSlackBuilderUrl(builderPlainAtt)).hash);
  const builderPlainParsed = JSON.parse(builderPlainDecoded);
  assert.equal(builderPlainParsed.blocks?.[0]?.text?.type, 'plain_text');
  assert.equal(builderPlainParsed.blocks?.[0]?.text?.emoji, false);
  assert.deepEqual(validatePayload(builderPlainDecoded).formatting, {
    bold: 0,
    italic: 0,
    italicSamples: []
  });

  const builderEmptyBlocks = { text: '*Release* _today_', blocks: [] };
  const builderEmptyDecoded = await decodeHash(
    new URL(buildOfficialSlackBuilderUrl(builderEmptyBlocks)).hash
  );
  const builderEmptyParsed = JSON.parse(builderEmptyDecoded);
  assert.equal(builderEmptyParsed.blocks?.[0]?.type, 'section');
  const builderEmptyReport = validatePayload(builderEmptyDecoded);
  assert.equal(builderEmptyReport.valid, true);
  assert.equal(builderEmptyReport.formatting.bold, 1);
  assert.equal(builderEmptyReport.formatting.italic, 1);

  // Over-3,000-char top-level text cannot be losslessly converted into Slack section blocks without risking emphasis/code splits
  for (const unrepresentable of [
    { text: `*Status* ${'x'.repeat(2992)}`, attachments: [] },
    { text: `${'x'.repeat(2988)} *Deploy at 5pm UTC*` },
    { text: `\`\`\`\n${'x'.repeat(2995)}\n*inside code*\n\`\`\`` },
    { text: 'https://ex.co/a', parse: 'full' },
    { text: 'https://ex.co/a', mrkdwn: false }
  ]) {
    assert.equal(buildOfficialSlackBuilderUrl(unrepresentable), null);
    const share = buildShareState(unrepresentable);
    assert.ok(share && share.hash.startsWith('#'));
    assert.equal(share.officialBuilderUrl, null);
    assert.ok(share.officialBuilderDisabledReason && share.officialBuilderDisabledReason.includes('Preview'));
  }

  // Plain top-level text WITHOUT auto-linked URLs still converts losslessly
  const plainNoUrl = { text: 'https://ex.co/a', mrkdwn: false, parse: 'none' };
  const plainNoUrlDecoded = await decodeHash(new URL(buildOfficialSlackBuilderUrl(plainNoUrl)).hash);
  const plainNoUrlParsed = JSON.parse(plainNoUrlDecoded);
  assert.equal(plainNoUrlParsed.blocks?.[0]?.text?.type, 'plain_text');
  assert.equal(plainNoUrlParsed.blocks?.[0]?.text?.emoji, false);
  assert.equal(plainNoUrlParsed.blocks?.[0]?.text?.text, 'https://ex.co/a');

  // Mid-word URL under parse: "full" does not auto-link, so Official Builder stays enabled
  const midWordUrl = { text: 'prefixhttps://ex.co/a', parse: 'full' };
  assert.doesNotMatch(renderPayload(midWordUrl), /<a /);
  const midWordBuilderUrl = buildOfficialSlackBuilderUrl(midWordUrl);
  assert.ok(midWordBuilderUrl);
  const midWordParsed = JSON.parse(await decodeHash(new URL(midWordBuilderUrl).hash));
  assert.equal(midWordParsed.blocks?.[0]?.type, 'section');
  assert.equal(midWordParsed.blocks?.[0]?.expand, true);
  assert.equal(midWordParsed.blocks?.[0]?.text?.type, 'plain_text');
  assert.equal(midWordParsed.blocks?.[0]?.text?.emoji, false);

  // Synthesized section sets expand: true so >280-char messages stay visible without Show more
  const longVisible = { text: `${'x'.repeat(281)} *Important*` };
  assert.doesNotMatch(renderPayload(longVisible), /sk-show-more-btn/);
  const longVisibleDecoded = await decodeHash(new URL(buildOfficialSlackBuilderUrl(longVisible)).hash);
  const longVisibleParsed = JSON.parse(longVisibleDecoded);
  assert.equal(longVisibleParsed.blocks?.[0]?.expand, true);
  const longVisibleReport = validatePayload(longVisibleDecoded);
  assert.equal(longVisibleReport.valid, true);
  assert.equal(longVisibleReport.formatting.bold, 1);
  assert.equal(
    longVisibleReport.warnings.filter((w) => w.code === 'SECTION_TEXT_WILL_COLLAPSE').length,
    0
  );
  assert.doesNotMatch(renderPayload(longVisibleReport.payload), /sk-show-more-btn/);

  // 1M-char top-level text normalization returns null in O(1)
  const tNorm = performance.now();
  assert.equal(normalizeForOfficialSlackBuilder({ text: 'x'.repeat(1_000_000) }), null);
  assert.ok(performance.now() - tNorm < 20);

  const textOnlyEnv = { channel: 'C123', text: '*Status*' };
  const textOnlyDecoded = await decodeHash(new URL(buildOfficialSlackBuilderUrl(textOnlyEnv)).hash);
  const textOnlyParsed = JSON.parse(textOnlyDecoded);
  assert.equal(Object.hasOwn(textOnlyParsed, 'channel'), false);
  assert.equal(Object.hasOwn(textOnlyParsed, 'text'), false);
  assert.equal(textOnlyParsed.blocks?.[0]?.type, 'section');
  assert.equal(textOnlyParsed.blocks?.[0]?.text?.text, '*Status*');
  const textOnlyReport = validatePayload(textOnlyDecoded);
  assert.equal(textOnlyReport.valid, true);
  assert.equal(textOnlyReport.formatting.bold, 1);
});

test('app.js clears and disables action links on unserializable deep JSON and invalid JSON', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const appUrl = new URL('../app.js', import.meta.url).href;
  const urlStateUrl = new URL('../core/url-state.js', import.meta.url).href;
  const harness = `
    import assert from 'node:assert/strict';
    import { encodeCompressedHash } from ${JSON.stringify(urlStateUrl)};

    function makeEl(tag = 'div', id = '') {
      const listeners = new Map();
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        href: '',
        dataset: {},
        style: { setProperty() {} },
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          toggle(c, force) {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c);
            else classes.delete(c);
            return next;
          }
        },
        appendChild() {},
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        setAttribute(k, v) {
          const s = String(v);
          attrs.set(k, s);
          if (k === 'href') this.href = s;
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          attrs.delete(k);
          if (k === 'href') this.href = '';
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { height: 230 }; },
        clientHeight: 600,
        scrollTop: 0
      };
    }

    const byId = new Map();
    const getEl = (id, tag = 'div') => {
      if (!byId.has(id)) byId.set(id, makeEl(tag, id));
      return byId.get(id);
    };
    const editor = getEl('json-editor', 'textarea');
    const previewRoot = getEl('slack-preview-root');
    const btnPreview = getEl('btn-preview-link', 'a');
    const btnSlack = getEl('btn-open-slack', 'a');
    const docEl = makeEl('html');

    const darkBtn = makeEl('button');
    darkBtn.dataset.themeBtn = 'dark';
    globalThis.document = {
      documentElement: docEl,
      body: makeEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('section'),
      querySelectorAll: (sel) => (sel === '[data-theme-btn]' ? [darkBtn] : []),
      createElement: (tag) => makeEl(tag)
    };
    const winListeners = new Map();
    const replaceStateCalls = [];
    globalThis.window = {
      location: { pathname: '/', search: '', hash: '', origin: 'https://example.com' },
      history: {
        replaceState(_s, _t, url) {
          replaceStateCalls.push(url);
          const hashIdx = typeof url === 'string' ? url.indexOf('#') : -1;
          if (hashIdx >= 0) {
            globalThis.window.location.hash = url.slice(hashIdx);
          }
        }
      },
      localStorage: { getItem() { return null; }, setItem() {} },
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      }
    };

    await import(${JSON.stringify(appUrl)});
    await new Promise((r) => setTimeout(r, 0));

    // A: valid payload populates both action links
    editor.value = '{"text":"*Release A*"}';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(docEl.dataset.valid, 'true');
    assert.equal(docEl.dataset.boldCount, '1');
    assert.ok(btnPreview.href.includes('Release%20A'));
    assert.ok(btnSlack.href.includes('Release%20A'));
    assert.equal(btnPreview.getAttribute('aria-disabled'), null);
    assert.equal(btnSlack.getAttribute('aria-disabled'), null);

    // B: 10,000-level deep JSON blocks preview and clears/disables both links
    editor.value = '{"blocks":' + '[{"type":"container","blocks":'.repeat(10000) + '[]' + '}]'.repeat(10000) + '}';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(docEl.dataset.valid, 'false');
    assert.ok(previewRoot.innerHTML.includes('data-preview-blocked="true"'));
    assert.ok(previewRoot.innerHTML.includes('MAX_NESTING_DEPTH_EXCEEDED'));
    assert.equal(btnPreview.href, '');
    assert.equal(btnPreview.getAttribute('href'), null);
    assert.equal(btnPreview.getAttribute('aria-disabled'), 'true');
    assert.equal(btnSlack.href, '');
    assert.equal(btnSlack.getAttribute('href'), null);
    assert.equal(btnSlack.getAttribute('aria-disabled'), 'true');

    // C: invalid JSON keeps both links cleared/disabled
    editor.value = '{';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(btnPreview.getAttribute('aria-disabled'), 'true');
    assert.equal(btnSlack.getAttribute('aria-disabled'), 'true');

    // D: recovering with a new valid payload restores both links to Release B
    editor.value = '{"text":"*Release B*"}';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(docEl.dataset.valid, 'true');
    assert.ok(btnPreview.href.includes('Release%20B'));
    assert.ok(btnSlack.href.includes('Release%20B'));
    assert.ok(!btnPreview.href.includes('Release%20A'));
    assert.ok(!btnSlack.href.includes('Release%20A'));
    assert.equal(btnPreview.getAttribute('aria-disabled'), null);
    assert.equal(btnSlack.getAttribute('aria-disabled'), null);

    // E: pending debounced URL sync for Release A must not overwrite Release B after hashchange
    replaceStateCalls.length = 0;
    editor.value = '{"text":"*Release A*"}';
    editor.dispatchEvent({ type: 'input' });
    window.location.hash = '#' + encodeURIComponent('{"text":"*Release B*"}');
    for (const fn of winListeners.get('hashchange') || []) fn({});
    await new Promise((r) => setTimeout(r, 240));
    assert.ok(editor.value.includes('Release B'));
    assert.ok(btnPreview.href.includes('Release%20B'));
    assert.ok(btnSlack.href.includes('Release%20B'));
    assert.ok(!btnPreview.href.includes('Release%20A'));
    assert.ok(!btnSlack.href.includes('Release%20A'));
    assert.ok(replaceStateCalls.every((url) => !url.includes('Release%20A')));

    // F: toolbar toggle (theme) within debounce window preserves pending URL sync for Release B
    window.location.hash = '#' + encodeURIComponent('{"text":"*Release A*"}');
    for (const fn of winListeners.get('hashchange') || []) fn({});
    await new Promise((r) => setTimeout(r, 20));
    replaceStateCalls.length = 0;
    editor.value = '{"text":"*Release B*"}';
    editor.dispatchEvent({ type: 'input' });
    darkBtn.dispatchEvent({ type: 'click' });
    await new Promise((r) => setTimeout(r, 240));
    assert.ok(
      replaceStateCalls.some((url) => url.includes('Release%20B')),
      'Expected address bar sync to preserve Release B after theme toggle'
    );
    assert.ok(btnPreview.href.includes('theme=dark'));
    assert.ok(btnPreview.href.includes('Release%20B'));

    // G: stale async #gz= decode cannot overwrite newer navigation hash
    const gzReleaseC = await encodeCompressedHash('{"text":"*Release C*"}');
    window.location.hash = gzReleaseC;
    for (const fn of winListeners.get('hashchange') || []) fn({});
    window.location.hash = '#' + encodeURIComponent('{"text":"*Release B*"}');
    for (const fn of winListeners.get('hashchange') || []) fn({});
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(editor.value.includes('Release B'));
    assert.ok(!editor.value.includes('Release C'));
    assert.ok(btnPreview.href.includes('Release%20B'));
    assert.ok(btnSlack.href.includes('Release%20B'));
    assert.ok(!btnPreview.href.includes('Release%20C'));
    assert.ok(!btnSlack.href.includes('Release%20C'));

    // H: navigating to an empty hash within debounce window cancels pending URL sync
    replaceStateCalls.length = 0;
    editor.value = '{"text":"*Release A*"}';
    editor.dispatchEvent({ type: 'input' });
    window.location.hash = '';
    for (const fn of winListeners.get('hashchange') || []) fn({});
    await new Promise((r) => setTimeout(r, 240));
    assert.equal(replaceStateCalls.length, 0);

    // I: timer running after location.hash changes (before hashchange arrives) must not overwrite newer hash
    replaceStateCalls.length = 0;
    editor.value = '{"text":"*Release A*"}';
    editor.dispatchEvent({ type: 'input' });
    window.location.hash = '#' + encodeURIComponent('{"text":"*Release B*"}');
    await new Promise((r) => setTimeout(r, 240));
    assert.equal(replaceStateCalls.length, 0);
    assert.ok(window.location.hash.includes('Release%20B'));
    for (const fn of winListeners.get('hashchange') || []) fn({});
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(editor.value.includes('Release B'));
    assert.ok(!editor.value.includes('Release A'));
    assert.ok(btnPreview.href.includes('Release%20B'));
    assert.ok(btnSlack.href.includes('Release%20B'));

    // J: unrepresentable top-level text disables only Open in Slack with reachable explanation while keeping Preview enabled
    const toast = getEl('toast');
    editor.value = '{"text":"https://ex.co/a","parse":"full"}';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(btnPreview.getAttribute('aria-disabled'), null);
    assert.ok(btnPreview.href.includes('ex.co'));
    assert.equal(btnSlack.href, '');
    assert.equal(btnSlack.getAttribute('href'), null);
    assert.equal(btnSlack.getAttribute('aria-disabled'), 'true');
    assert.equal(btnSlack.getAttribute('tabindex'), '0');
    assert.ok(btnSlack.getAttribute('title')?.includes('Preview'));
    let clickPrevented = false;
    btnSlack.dispatchEvent({ type: 'click', preventDefault() { clickPrevented = true; } });
    assert.equal(clickPrevented, true);
    assert.equal(toast.hidden, false);
    assert.ok(toast.textContent.includes('Preview'));
    toast.hidden = true;
    let keyPrevented = false;
    btnSlack.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() { keyPrevented = true; } });
    assert.equal(keyPrevented, true);
    assert.equal(toast.hidden, false);
    assert.ok(toast.textContent.includes('Preview'));

    editor.value = '{"text":"*Release B*"}';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(btnSlack.getAttribute('aria-disabled'), null);
    assert.equal(btnSlack.getAttribute('tabindex'), null);
    assert.ok(btnSlack.href.includes('Release%20B'));
    assert.ok(!btnSlack.getAttribute('title')?.includes('exact payload'));
    assert.ok(btnSlack.getAttribute('title')?.includes('normalized'));
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', harness], {
    cwd: repoRoot,
    encoding: 'utf8'
  });

  // Separate startup race: clearing an initial #gz= hash before decode settles still initializes fallback UI
  const startupHarness = `
    import assert from 'node:assert/strict';
    import { encodeCompressedHash } from ${JSON.stringify(urlStateUrl)};

    function makeEl(tag = 'div', id = '') {
      const listeners = new Map();
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        href: '',
        dataset: {},
        style: { setProperty() {} },
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          toggle(c, force) {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c);
            else classes.delete(c);
            return next;
          }
        },
        appendChild() {},
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        setAttribute(k, v) {
          const s = String(v);
          attrs.set(k, s);
          if (k === 'href') this.href = s;
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          attrs.delete(k);
          if (k === 'href') this.href = '';
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { height: 230 }; },
        clientHeight: 600,
        scrollTop: 0
      };
    }

    const byId = new Map();
    const getEl = (id, tag = 'div') => {
      if (!byId.has(id)) byId.set(id, makeEl(tag, id));
      return byId.get(id);
    };
    const editor = getEl('json-editor', 'textarea');
    const docEl = makeEl('html');
    const darkBtn = makeEl('button');
    darkBtn.dataset.themeBtn = 'dark';
    const replaceStateCalls = [];
    const gzReleaseC = await encodeCompressedHash('{"text":"*Release C*"}');

    globalThis.document = {
      documentElement: docEl,
      body: makeEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('section'),
      querySelectorAll: (sel) => (sel === '[data-theme-btn]' ? [darkBtn] : []),
      createElement: (tag) => makeEl(tag)
    };
    globalThis.window = {
      location: { pathname: '/', search: '', hash: gzReleaseC, origin: 'https://example.com' },
      history: {
        replaceState(_s, _t, url) {
          replaceStateCalls.push(url);
          const hashIdx = typeof url === 'string' ? url.indexOf('#') : -1;
          if (hashIdx >= 0) {
            globalThis.window.location.hash = url.slice(hashIdx);
          }
        }
      },
      localStorage: { getItem() { return null; }, setItem() {} },
      addEventListener(type, fn) {
        if (type === 'hashchange') {
          queueMicrotask(() => {
            darkBtn.dispatchEvent({ type: 'click' });
            globalThis.window.location.hash = '';
            fn({});
          });
        }
      }
    };

    await import(${JSON.stringify(appUrl)});
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(docEl.dataset.valid, 'true');
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__?.valid, true);
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__?.theme, 'dark');
    assert.ok(editor.value.trim().length > 0);
    assert.ok(!editor.value.includes('Release C'));
    assert.equal(replaceStateCalls.length, 0);
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', startupHarness], {
    cwd: repoRoot,
    encoding: 'utf8'
  });

  // Reverse ordering: clear hash while #gz= is decoding, let decode finish BEFORE delivering hashchange
  const reverseStartupHarness = `
    import assert from 'node:assert/strict';
    import { encodeCompressedHash } from ${JSON.stringify(urlStateUrl)};

    function makeEl(tag = 'div', id = '') {
      const listeners = new Map();
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        href: '',
        dataset: {},
        style: { setProperty() {} },
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          toggle(c, force) {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c);
            else classes.delete(c);
            return next;
          }
        },
        appendChild() {},
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        setAttribute(k, v) {
          const s = String(v);
          attrs.set(k, s);
          if (k === 'href') this.href = s;
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          attrs.delete(k);
          if (k === 'href') this.href = '';
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { height: 230 }; },
        clientHeight: 600,
        scrollTop: 0
      };
    }

    const byId = new Map();
    const getEl = (id, tag = 'div') => {
      if (!byId.has(id)) byId.set(id, makeEl(tag, id));
      return byId.get(id);
    };
    const editor = getEl('json-editor', 'textarea');
    const docEl = makeEl('html');
    const replaceStateCalls = [];
    const gzReleaseC = await encodeCompressedHash('{"text":"*Release C*"}');
    let hashchangeFn = null;

    globalThis.document = {
      documentElement: docEl,
      body: makeEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('section'),
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag)
    };
    globalThis.window = {
      location: { pathname: '/', search: '', hash: gzReleaseC, origin: 'https://example.com' },
      history: {
        replaceState(_s, _t, url) {
          replaceStateCalls.push(url);
          const hashIdx = typeof url === 'string' ? url.indexOf('#') : -1;
          if (hashIdx >= 0) {
            globalThis.window.location.hash = url.slice(hashIdx);
          }
        }
      },
      localStorage: { getItem() { return null; }, setItem() {} },
      addEventListener(type, fn) {
        if (type === 'hashchange') {
          hashchangeFn = fn;
          queueMicrotask(() => {
            globalThis.window.location.hash = '';
          });
        }
      }
    };

    await import(${JSON.stringify(appUrl)});
    await new Promise((r) => setTimeout(r, 80));
    if (hashchangeFn) hashchangeFn({});
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(docEl.dataset.valid, 'true');
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__?.valid, true);
    assert.ok(editor.value.trim().length > 0);
    assert.ok(!editor.value.includes('Release C'));
    assert.equal(replaceStateCalls.length, 0);
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', reverseStartupHarness], {
    cwd: repoRoot,
    encoding: 'utf8'
  });

  // Valid gzip fragment decoding to empty string publishes INVALID_JSON and sets data-ready="true"
  const emptyGzStartupHarness = `
    import assert from 'node:assert/strict';

    function makeEl(tag = 'div', id = '') {
      const listeners = new Map();
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        href: '',
        dataset: {},
        style: { setProperty() {} },
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          toggle(c, force) {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c);
            else classes.delete(c);
            return next;
          }
        },
        appendChild() {},
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        setAttribute(k, v) {
          const s = String(v);
          attrs.set(k, s);
          if (k === 'href') this.href = s;
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          attrs.delete(k);
          if (k === 'href') this.href = '';
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { height: 230 }; },
        clientHeight: 600,
        scrollTop: 0
      };
    }

    const byId = new Map();
    const getEl = (id, tag = 'div') => {
      if (!byId.has(id)) byId.set(id, makeEl(tag, id));
      return byId.get(id);
    };
    const previewRoot = getEl('slack-preview-root');
    const docEl = makeEl('html');

    globalThis.document = {
      documentElement: docEl,
      body: makeEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('section'),
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag)
    };
    globalThis.window = {
      location: {
        pathname: '/',
        search: '?preview=1',
        hash: '#gz=H4sIAAAAAAAAAwMAAAAAAAAAAAA',
        origin: 'https://example.com'
      },
      history: { replaceState() {} },
      localStorage: { getItem() { return null; }, setItem() {} },
      addEventListener() {}
    };

    await import(${JSON.stringify(appUrl)});
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(docEl.dataset.valid, 'false');
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__?.valid, false);
    assert.equal(
      globalThis.window.__BLOCKKIT_REPORT__?.errors?.some((e) => e.code === 'INVALID_JSON'),
      true
    );
    assert.ok(previewRoot.innerHTML.includes('data-preview-blocked="true"'));
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', emptyGzStartupHarness], {
    cwd: repoRoot,
    encoding: 'utf8'
  });

  // Deeply nested gzipped payload does not quadratically expand in preview mode, editor mode, or Format click
  const runDeepGzHarness = (search) => `
    import assert from 'node:assert/strict';
    import { encodeCompressedHash } from './core/url-state.js';
    const deepCompact = '{"text":"hi","metadata":' + '['.repeat(4000) + '0' + ']'.repeat(4000) + '}';
    const gzHash = await encodeCompressedHash(deepCompact);

    function makeEl(tag = 'div', id = '') {
      const attrs = new Map();
      const listeners = new Map();
      return {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        href: '',
        hidden: false,
        dataset: {},
        style: { setProperty() {} },
        appendChild() {},
        classList: {
          toggle() {},
          add() {},
          remove() {},
          contains() { return false; }
        },
        setAttribute(k, v) {
          const s = String(v);
          attrs.set(k, s);
          if (k === 'href') this.href = s;
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k) {
          attrs.delete(k);
          if (k === 'href') this.href = '';
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { height: 230 }; },
        clientHeight: 600,
        scrollTop: 0
      };
    }

    const byId = new Map();
    const getEl = (id, tag = 'div') => {
      if (!byId.has(id)) byId.set(id, makeEl(tag, id));
      return byId.get(id);
    };
    const editor = getEl('json-editor', 'textarea');
    const btnFormat = getEl('btn-format', 'button');
    const docEl = makeEl('html');

    globalThis.document = {
      documentElement: docEl,
      body: makeEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('section'),
      querySelectorAll: () => [],
      createElement: (tag) => makeEl(tag)
    };
    globalThis.window = {
      location: {
        pathname: '/',
        search: ${JSON.stringify(search)},
        hash: gzHash,
        origin: 'https://example.com'
      },
      history: { replaceState() {} },
      localStorage: { getItem() { return null; }, setItem() {} },
      addEventListener() {}
    };

    const t0 = performance.now();
    await import(${JSON.stringify(appUrl)});
    await new Promise((r) => setTimeout(r, 80));
    const elapsedMs = performance.now() - t0;
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(editor.value.length, deepCompact.length);
    assert.ok(elapsedMs < 500, 'Expected fast deep gz load, took ' + elapsedMs.toFixed(1) + 'ms');

    btnFormat.dispatchEvent({ type: 'click' });
    assert.equal(editor.value.length, deepCompact.length);
  `;
  for (const search of ['?preview=1', '']) {
    execFileSync(process.execPath, ['--input-type=module', '-e', runDeepGzHarness(search)], {
      cwd: repoRoot,
      encoding: 'utf8'
    });
  }
});

test('italic sampling preserves document order and formats repeated/distinct date tokens fast', async () => {
  // Markdown: outer italic before 5 italic link labels must keep "Overview" as sample 0
  const mdOrder = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '*Overview* [*Alpha*](https://example.org/a) [*Beta*](https://example.org/b) [*Gamma*](https://example.org/c) [*Delta*](https://example.org/d) [*Epsilon*](https://example.org/e)'
      }
    ]
  });
  assert.equal(mdOrder.formatting.italic, 6);
  assert.equal(mdOrder.formatting.italicSamples.length, 5);
  assert.equal(mdOrder.formatting.italicSamples[0], 'Overview');
  const mdOrderWarn = mdOrder.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(mdOrderWarn && mdOrderWarn.message.includes('"Overview"'));

  // Markdown: nested link inside outer italic keeps outer sample first
  const mdNested = validatePayload({
    blocks: [{ type: 'markdown', text: '*Outer [*Inner*](https://example.org/i) tail*' }]
  });
  assert.equal(mdNested.formatting.italic, 2);
  assert.deepEqual(mdNested.formatting.italicSamples, ['Outer Inner tail', 'Inner']);

  // Markdown: link-only italics still emit samples in order
  const mdLinksOnly = validatePayload({
    blocks: [{ type: 'markdown', text: '[*Alpha*](https://example.org/a) [*Beta*](https://example.org/b)' }]
  });
  assert.equal(mdLinksOnly.formatting.italic, 2);
  assert.deepEqual(mdLinksOnly.formatting.italicSamples, ['Alpha', 'Beta']);

  // mrkdwn: outer italic before 5 *_both_* spans keeps "Overview" as sample 0
  const mrkdwnOrder = validatePayload({
    text: '_Overview_ *_Alpha_* *_Beta_* *_Gamma_* *_Delta_* *_Epsilon_*'
  });
  assert.equal(mrkdwnOrder.formatting.italic, 6);
  assert.equal(mrkdwnOrder.formatting.italicSamples.length, 5);
  assert.equal(mrkdwnOrder.formatting.italicSamples[0], 'Overview');

  // Cached/reused Intl.DateTimeFormat keeps repeated and distinct <!date^...> payloads fast
  const repeatedDates = { text: '<!date^1700000000^{date_short}> '.repeat(1250) };
  const distinctDates = {
    text: Array.from({ length: 1250 }, (_, i) => `<!date^${1700000000 + i * 60}^{date_short}>`).join(' ')
  };
  const t0 = performance.now();
  const repReport = validatePayload(repeatedDates);
  assert.equal(repReport.valid, true);
  assert.ok(renderPayload(repeatedDates).includes('2023'));
  const distReport = validatePayload(distinctDates);
  assert.equal(distReport.valid, true);
  assert.ok(renderPayload(distinctDates).includes('2023'));
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 100, `Expected date validation+render under 100ms, took ${elapsedMs.toFixed(1)}ms`);

  // Out-of-range timestamps sharing the same finite float preserve each token's raw text inside the span body
  const oorHtml = renderPayload({ text: '<!date^1e100^{date}> <!date^10e99^{date}>' });
  assert.match(oorHtml, /<span class="sk-date"[^>]*>1e100<\/span>/);
  assert.match(oorHtml, /<span class="sk-date"[^>]*>10e99<\/span>/);

  // Bare CR (\r) line endings normalize identically to LF in both markdown and mrkdwn
  const crMd = validatePayload({
    blocks: [{ type: 'markdown', text: '~~~\r*code*\r~~~\r*live*' }]
  });
  assert.equal(crMd.formatting.italic, 1);
  assert.deepEqual(crMd.formatting.italicSamples, ['live']);
  const crMdWarn = crMd.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(crMdWarn && crMdWarn.message.includes('"live"') && !crMdWarn.message.includes('"code"'));
  const crMdHtml = renderPayload(crMd.payload);
  assert.ok(crMdHtml.includes('<pre class="sk-pre"><code>*code*</code></pre>'));
  assert.ok(crMdHtml.includes('<em>live</em>'));

  const crMrkdwn = validatePayload({ text: '_Summary_\rDetails follow.' });
  const crMrkdwnWarn = crMrkdwn.warnings.find((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
  assert.ok(crMrkdwnWarn && crMrkdwnWarn.message.includes('"Summary"'));
  assert.ok(renderPayload(crMrkdwn.payload).includes('<br>'));

  const crCollapse = validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '*One*\rTwo\rThree\rFour\rFive' } }]
  });
  assert.ok(crCollapse.warnings.some((w) => w.code === 'SECTION_TEXT_WILL_COLLAPSE'));
  assert.ok(renderPayload(crCollapse.payload).includes('sk-show-more-btn'));

  const crPipeTable = validatePayload({ text: '| a |\r|---|\r| b |' });
  assert.ok(crPipeTable.warnings.some((w) => w.code === 'MRKDWN_PIPE_TABLE'));

  // Bare URLs ending in & or &~ preserve intact destinations and visible italicSamples
  const ampUrlReport = validatePayload({ text: '_https://ex.co/?x=1&_' });
  assert.equal(ampUrlReport.formatting.italic, 1);
  assert.deepEqual(ampUrlReport.formatting.italicSamples, ['https://ex.co/?x=1&']);
  const ampUrlHtml = renderPayload(ampUrlReport.payload);
  assert.ok(ampUrlHtml.includes('href="https://ex.co/?x=1&amp;"'));
  assert.ok(ampUrlHtml.includes('>https://ex.co/?x=1&amp;</a>'));

  const ampTildeReport = validatePayload({ text: '_https://ex.co/?x=1&~ now_' });
  assert.equal(ampTildeReport.formatting.italic, 1);
  assert.deepEqual(ampTildeReport.formatting.italicSamples, ['https://ex.co/?x=1&~ now']);
  const ampTildeHtml = renderPayload(ampTildeReport.payload);
  assert.ok(ampTildeHtml.includes('href="https://ex.co/?x=1&amp;~"'));
  assert.ok(ampTildeHtml.includes('>https://ex.co/?x=1&amp;~</a> now</em>'));

  const ampSemiHtml = renderPayload({ text: 'See https://ex.co/?x=1&; done' });
  assert.ok(ampSemiHtml.includes('href="https://ex.co/?x=1&amp;"'));
  assert.ok(ampSemiHtml.includes('</a>; done'));

  // Bare URLs followed by escaped angle brackets stop before < / > across href, preview text, and samples
  const gtUrlReport = validatePayload({ text: '_https://ex.co/a>_' });
  assert.equal(gtUrlReport.formatting.italic, 1);
  assert.deepEqual(gtUrlReport.formatting.italicSamples, ['https://ex.co/a>']);
  const gtUrlHtml = renderPayload(gtUrlReport.payload);
  assert.ok(gtUrlHtml.includes('href="https://ex.co/a"'));
  assert.ok(gtUrlHtml.includes('>https://ex.co/a</a>&gt;</em>'));

  const gtParseNoneReport = validatePayload({ text: '_https://ex.co/a>_', parse: 'none' });
  assert.equal(gtParseNoneReport.formatting.italic, 1);
  assert.deepEqual(gtParseNoneReport.formatting.italicSamples, ['https://ex.co/a>']);
  const gtParseNoneHtml = renderPayload(gtParseNoneReport.payload);
  assert.ok(gtParseNoneHtml.includes('<em>https://ex.co/a&gt;</em>'));
  assert.ok(!gtParseNoneHtml.includes('<a '));
  assert.ok(!gtParseNoneHtml.includes('&amp;gt;'));

  const ampGtReport = validatePayload({ text: '_https://ex.co/?x=1&>_' });
  assert.deepEqual(ampGtReport.formatting.italicSamples, ['https://ex.co/?x=1&>']);
  const ampGtHtml = renderPayload(ampGtReport.payload);
  assert.ok(ampGtHtml.includes('href="https://ex.co/?x=1&amp;"'));
  assert.ok(ampGtHtml.includes('</a>&gt;</em>'));

  // Markdown findBareUrlRanges stops before escaped angle brackets so following emphasis still parses
  const mdGtEm = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://ex.co/a>*Status*' }]
  });
  assert.equal(mdGtEm.formatting.italic, 1);
  assert.deepEqual(mdGtEm.formatting.italicSamples, ['Status']);
  assert.ok(mdGtEm.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(renderPayload(mdGtEm.payload).includes('https://ex.co/a&gt;<em>Status</em>'));

  const mdGtUnderscoreUrl = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://ex.co/a_b_c>*Status*' }]
  });
  assert.equal(mdGtUnderscoreUrl.formatting.italic, 1);
  assert.deepEqual(mdGtUnderscoreUrl.formatting.italicSamples, ['Status']);
  assert.ok(renderPayload(mdGtUnderscoreUrl.payload).includes('https://ex.co/a_b_c&gt;<em>Status</em>'));

  // Markdown findBareUrlRanges also stops before escaped quotes so following bold/italic still parses
  for (const quote of ['"', "'"]) {
    const boldAfterQuote = validatePayload({
      blocks: [{ type: 'markdown', text: `${quote}https://ex.co/a${quote}**Status**` }]
    });
    assert.equal(boldAfterQuote.formatting.bold, 1, quote);
    assert.equal(boldAfterQuote.formatting.italic, 0, quote);
    assert.ok(renderPayload(boldAfterQuote.payload).includes('<strong>Status</strong>'), quote);

    const italicAfterQuote = validatePayload({
      blocks: [{ type: 'markdown', text: `${quote}https://ex.co/a${quote}*Status*` }]
    });
    assert.equal(italicAfterQuote.formatting.bold, 0, quote);
    assert.equal(italicAfterQuote.formatting.italic, 1, quote);
    assert.deepEqual(italicAfterQuote.formatting.italicSamples, ['Status']);
    assert.ok(italicAfterQuote.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'), quote);
    assert.ok(renderPayload(italicAfterQuote.payload).includes('<em>Status</em>'), quote);
  }

  // In-URL apostrophe is preserved while smart closing quotes terminate bare URLs in both dialects
  const apostropheUrlHtml = renderPayload({ text: "https://example.com/O'Reilly" });
  assert.ok(apostropheUrlHtml.includes('href="https://example.com/O&#39;Reilly"'));
  assert.ok(apostropheUrlHtml.includes('>https://example.com/O&#39;Reilly</a>'));

  const smartQuoteMrkdwn = validatePayload({ text: '“https://ex.co/a”*Status*' });
  const smartQuoteMrkdwnHtml = renderPayload(smartQuoteMrkdwn.payload);
  assert.equal(smartQuoteMrkdwn.formatting.bold, 0);
  assert.equal(countTags(smartQuoteMrkdwnHtml, 'strong'), 0);
  assert.ok(smartQuoteMrkdwnHtml.includes('href="https://ex.co/a"'));
  assert.ok(smartQuoteMrkdwnHtml.includes('>https://ex.co/a</a>”*Status*'));

  for (const [openQ, closeQ] of [['“', '”'], ['‘', '’']]) {
    const smartQuoteMd = validatePayload({
      blocks: [{ type: 'markdown', text: `${openQ}https://ex.co/a${closeQ}*Status*` }]
    });
    assert.equal(smartQuoteMd.formatting.italic, 1, openQ);
    assert.deepEqual(smartQuoteMd.formatting.italicSamples, ['Status']);
    assert.ok(smartQuoteMd.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'), openQ);
    assert.ok(renderPayload(smartQuoteMd.payload).includes('<em>Status</em>'), openQ);
  }

  // Rejected delimiter inside a bare URL must not poison openersBottom for a later closer
  const urlDelimCache = validatePayload({
    blocks: [{ type: 'markdown', text: '**alpha https://example.com/a*b omega*' }]
  });
  assert.equal(urlDelimCache.formatting.bold, 0);
  assert.equal(urlDelimCache.formatting.italic, 1);
  assert.deepEqual(urlDelimCache.formatting.italicSamples, ['alpha https://example.com/a*b omega']);
  assert.ok(urlDelimCache.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(
    renderPayload(urlDelimCache.payload).includes('*<em>alpha https://example.com/a*b omega</em>')
  );

  // Parenthesized/bracketed URLs stop at unmatched ) or ] while preserving balanced parens
  for (const wrapped of ['(https://ex.co/a)*Status*', '[https://ex.co/a]*Status*']) {
    const wrappedMd = validatePayload({ blocks: [{ type: 'markdown', text: wrapped }] });
    assert.equal(wrappedMd.formatting.italic, 1, wrapped);
    assert.deepEqual(wrappedMd.formatting.italicSamples, ['Status']);
    assert.ok(wrappedMd.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'), wrapped);
    assert.ok(renderPayload(wrappedMd.payload).includes('<em>Status</em>'), wrapped);
  }
  const balancedMd = validatePayload({
    blocks: [{ type: 'markdown', text: '(https://en.wikipedia.org/wiki/Category_(mathematics))*Status*' }]
  });
  assert.equal(balancedMd.formatting.italic, 1);
  assert.deepEqual(balancedMd.formatting.italicSamples, ['Status']);
  assert.ok(
    renderPayload(balancedMd.payload).includes(
      '(https://en.wikipedia.org/wiki/Category_(mathematics))<em>Status</em>'
    )
  );

  for (const [text, closeCh] of [
    ['(https://ex.co/a)*Status*', ')'],
    ['[https://ex.co/a]*Status*', ']']
  ]) {
    const wrappedMrkdwnHtml = renderPayload({ text });
    assert.ok(wrappedMrkdwnHtml.includes('href="https://ex.co/a"'), text);
    assert.ok(wrappedMrkdwnHtml.includes(`>https://ex.co/a</a>${closeCh}*Status*`), text);
  }
  const balancedMrkdwnHtml = renderPayload({
    text: '(https://en.wikipedia.org/wiki/Category_(mathematics))*Status*'
  });
  assert.ok(
    balancedMrkdwnHtml.includes('href="https://en.wikipedia.org/wiki/Category_(mathematics)"')
  );
  assert.ok(
    balancedMrkdwnHtml.includes('>https://en.wikipedia.org/wiki/Category_(mathematics)</a>)*Status*')
  );

  // In-path ASCII and curly apostrophes stay intact inside quoted and unquoted bare URLs
  const curlyApostropheMrkdwn = renderPayload({ text: 'https://ex.co/O’Reilly' });
  assert.ok(curlyApostropheMrkdwn.includes('href="https://ex.co/O’Reilly"'));
  const quotedApostropheMrkdwn = renderPayload({ text: "'https://ex.co/O'Reilly'" });
  assert.ok(quotedApostropheMrkdwn.includes('&#39;<a class="sk-link" href="https://ex.co/O&#39;Reilly"'));
  assert.ok(quotedApostropheMrkdwn.includes('>https://ex.co/O&#39;Reilly</a>&#39;'));

  const curlyApostropheMd = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://ex.co/O’Reilly*Draft*' }]
  });
  assert.equal(curlyApostropheMd.formatting.italic, 0);
  assert.equal(curlyApostropheMd.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length, 0);
  assert.doesNotMatch(renderPayload(curlyApostropheMd.payload), /<em>/);

  for (const quotedPath of ["‘https://ex.co/O’Reilly’*Status*", "'https://ex.co/O'Reilly'*Status*"]) {
    const qpReport = validatePayload({ blocks: [{ type: 'markdown', text: quotedPath }] });
    assert.equal(qpReport.formatting.italic, 1, quotedPath);
    assert.deepEqual(qpReport.formatting.italicSamples, ['Status']);
    assert.ok(qpReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'), quotedPath);
    assert.ok(renderPayload(qpReport.payload).includes('<em>Status</em>'), quotedPath);
  }

  // Unwrapped mid-URL ), ], and curly apostrophe before % stay intact without false italics
  for (const unwrapped of [
    'https://ex.co/a)b*Draft*',
    'https://ex.co/a]b*Draft*',
    'https://ex.co/search?q=James’%20book*Draft*'
  ]) {
    const mrkdwnReport = validatePayload({ text: unwrapped });
    assert.equal(mrkdwnReport.formatting.bold, 0, unwrapped);
    assert.ok(renderPayload(mrkdwnReport.payload).includes(`href="${unwrapped}"`), unwrapped);

    const mdReport = validatePayload({ blocks: [{ type: 'markdown', text: unwrapped }] });
    assert.equal(mdReport.formatting.italic, 0, unwrapped);
    assert.equal(mdReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length, 0, unwrapped);
    assert.doesNotMatch(renderPayload(mdReport.payload), /<em>/, unwrapped);
  }

  const quotedPctMd = validatePayload({
    blocks: [{ type: 'markdown', text: '‘https://ex.co/search?q=James’%20book’*Status*' }]
  });
  assert.equal(quotedPctMd.formatting.italic, 1);
  assert.deepEqual(quotedPctMd.formatting.italicSamples, ['Status']);
  assert.ok(quotedPctMd.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(renderPayload(quotedPctMd.payload).includes('<em>Status</em>'));

  // Unwrapped smart double quote inside a bare URL stays intact in both dialects
  const unwrappedSmartDouble = 'https://ex.co/a”b*Draft*';
  const usdMrkdwn = validatePayload({ text: unwrappedSmartDouble });
  assert.equal(usdMrkdwn.formatting.bold, 0);
  assert.ok(renderPayload(usdMrkdwn.payload).includes(`href="${unwrappedSmartDouble}"`));
  const usdMd = validatePayload({ blocks: [{ type: 'markdown', text: unwrappedSmartDouble }] });
  assert.equal(usdMd.formatting.italic, 0);
  assert.equal(usdMd.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length, 0);
  assert.doesNotMatch(renderPayload(usdMd.payload), /<em>/);

  // Bare IPv6 URLs preserve closing ] inside href across mrkdwn and plain-text autolink
  for (const ipv6Payload of [
    { text: 'https://[2001:db8::1]' },
    { text: 'https://[2001:db8::1]', mrkdwn: false }
  ]) {
    const ipv6Html = renderPayload(ipv6Payload);
    assert.ok(ipv6Html.includes('href="https://[2001:db8::1]"'));
    assert.ok(ipv6Html.includes('>https://[2001:db8::1]</a>'));
  }
  const wrappedIpv6Html = renderPayload({ text: '[https://[2001:db8::1]]' });
  assert.ok(wrappedIpv6Html.includes('[<a class="sk-link" href="https://[2001:db8::1]"'));
  assert.ok(wrappedIpv6Html.includes('>https://[2001:db8::1]</a>]'));

  // Quoted URLs with internal apostrophe before hyphen stay intact
  const quotedCurlyHyphen = renderPayload({ text: '‘https://ex.co/?q=O’-Reilly’' });
  assert.ok(quotedCurlyHyphen.includes('href="https://ex.co/?q=O’-Reilly"'));
  const quotedAsciiHyphen = renderPayload({ text: "'https://ex.co/?q=O'-Reilly'" });
  assert.ok(quotedAsciiHyphen.includes('href="https://ex.co/?q=O&#39;-Reilly"'));

  // Double stars/tildes inside or at the end of bare URLs do not trigger mrkdwn lint warnings
  const urlDoubleStar = validatePayload({ text: 'https://ex.co/build**Draft**' });
  assert.equal(urlDoubleStar.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK').length, 0);
  const urlTrailingDoubleStar = validatePayload({
    text: 'Compare https://ex.co/a/** and https://ex.co/b/**'
  });
  assert.equal(
    urlTrailingDoubleStar.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK').length,
    0
  );
  const urlTrailingDoubleStarHtml = renderPayload(urlTrailingDoubleStar.payload);
  assert.ok(urlTrailingDoubleStarHtml.includes('href="https://ex.co/a/**"'));
  assert.ok(urlTrailingDoubleStarHtml.includes('href="https://ex.co/b/**"'));

  const urlDoubleTilde = validatePayload({ text: 'https://ex.co/build~~old~~' });
  assert.equal(urlDoubleTilde.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_TILDE').length, 0);
  const urlTrailingDoubleTilde = validatePayload({
    text: 'Compare https://ex.co/a/~~ and https://ex.co/b/~~'
  });
  assert.equal(
    urlTrailingDoubleTilde.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_TILDE').length,
    0
  );
  const urlTrailingDoubleTildeHtml = renderPayload(urlTrailingDoubleTilde.payload);
  assert.ok(urlTrailingDoubleTildeHtml.includes('href="https://ex.co/a/~~"'));
  assert.ok(urlTrailingDoubleTildeHtml.includes('href="https://ex.co/b/~~"'));

  assert.ok(
    validatePayload({ text: '**https://ex.co/build**' }).warnings.some(
      (w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'
    )
  );
  assert.ok(
    validatePayload({ text: '~~https://ex.co/old~~' }).warnings.some(
      (w) => w.code === 'MRKDWN_DOUBLE_TILDE'
    )
  );

  // Markdown-link syntax inside a bare URL query string does not warn; standalone still warns
  const mdLinkInUrl = validatePayload({
    text: 'https://ex.co/?return=[Docs](https://docs.example)'
  });
  assert.equal(mdLinkInUrl.warnings.filter((w) => w.code === 'MRKDWN_MARKDOWN_LINK').length, 0);
  assert.ok(
    renderPayload(mdLinkInUrl.payload).includes(
      'href="https://ex.co/?return=[Docs](https://docs.example)"'
    )
  );
  assert.ok(
    validatePayload({ text: '[Docs](https://ex.co)' }).warnings.some(
      (w) => w.code === 'MRKDWN_MARKDOWN_LINK'
    )
  );

  // Quoted URLs with ?query or #fragment after an internal apostrophe stay intact in both link modes
  for (const mrkdwn of [true, false]) {
    const qHtml = renderPayload({ text: "'https://ex.co/James'?view=full'", mrkdwn });
    assert.ok(qHtml.includes('href="https://ex.co/James&#39;?view=full"'));
    const fHtml = renderPayload({ text: '‘https://ex.co/James’#profile’', mrkdwn });
    assert.ok(fHtml.includes('href="https://ex.co/James’#profile"'));
  }
  const qNegHtml = renderPayload({ text: "Did you read 'https://ex.co/James'?" });
  assert.ok(qNegHtml.includes('href="https://ex.co/James"'));
  assert.ok(qNegHtml.includes('>https://ex.co/James</a>&#39;?'));

  // Unclosed Slack angle links remain linear time (no quadratic backtracking) across text and section blocks
  const tAngle = performance.now();
  validatePayload({ text: '<https://x'.repeat(8000) });
  validatePayload({ text: '<https://x|lbl'.repeat(8000) });
  validatePayload({
    blocks: [{ type: 'section', expand: true, text: { type: 'mrkdwn', text: '<https://x|lbl'.repeat(8000) } }]
  });
  validatePayload({
    blocks: [{ type: 'section', expand: false, text: { type: 'mrkdwn', text: '<https://x|lbl'.repeat(8000) } }]
  });
  validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '<https://x'.repeat(8000) } }]
  });
  const angleElapsedMs = performance.now() - tAngle;
  assert.ok(
    angleElapsedMs < 750,
    `Expected unclosed angle-link scan under 750ms, took ${angleElapsedMs.toFixed(1)}ms`
  );

  // Literal ** / ~~ operators followed by space before a URL ending in ** / ~~ do not trigger false warnings
  const opStar = validatePayload({ text: 'Use ** as an operator; see https://ex.co/files/**' });
  assert.equal(opStar.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK').length, 0);
  assert.ok(renderPayload(opStar.payload).includes('href="https://ex.co/files/**"'));
  const opTilde = validatePayload({ text: 'Use ~~ as an operator; see https://ex.co/files/~~' });
  assert.equal(opTilde.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_TILDE').length, 0);
  assert.ok(renderPayload(opTilde.payload).includes('href="https://ex.co/files/~~"'));

  // Explicit Slack link with Markdown-link syntax inside its literal label does not warn
  const slackLinkLabel = validatePayload({
    text: '<https://ex.co|[Docs](https://docs.example)>'
  });
  assert.equal(slackLinkLabel.warnings.filter((w) => w.code === 'MRKDWN_MARKDOWN_LINK').length, 0);
  const slackLinkLabelHtml = renderPayload(slackLinkLabel.payload);
  assert.ok(slackLinkLabelHtml.includes('href="https://ex.co"'));
  assert.ok(slackLinkLabelHtml.includes('>[Docs](https://docs.example)</a>'));

  // Adjacent explicit Slack link and Markdown link still warns, and bolded Slack link still warns
  const adjacentSlackMd = validatePayload({
    text: '<https://ex.co|Docs>[Other](https://other.example)'
  });
  assert.equal(adjacentSlackMd.warnings.filter((w) => w.code === 'MRKDWN_MARKDOWN_LINK').length, 1);
  const boldSlackLink = validatePayload({
    text: '**<https://ex.co|Docs>**'
  });
  assert.equal(boldSlackLink.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK').length, 1);

  // Plain-text checkbox choice unclosed angle-link scan stays linear
  const tPlain = performance.now();
  for (const repeated of ['<https://x|lbl'.repeat(8000), '<https://x'.repeat(8000)]) {
    const plainReport = validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'checkboxes',
              action_id: 'cb',
              options: [
                {
                  text: { type: 'plain_text', text: repeated },
                  value: 'v1'
                }
              ]
            }
          ]
        }
      ]
    });
    assert.ok(plainReport.errors.some((e) => e.code === 'TEXT_TOO_LONG'));
    assert.equal(
      plainReport.warnings.filter((w) => w.code === 'MRKDWN_LINK_IN_PLAIN_TEXT').length,
      0
    );
  }
  const plainElapsedMs = performance.now() - tPlain;
  assert.ok(
    plainElapsedMs < 250,
    `Expected plain-text unclosed angle-link scan under 250ms, took ${plainElapsedMs.toFixed(1)}ms`
  );
  const plainRealLink = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'checkboxes',
            action_id: 'cb',
            options: [
              {
                text: { type: 'plain_text', text: 'See <https://ex.co|Docs>' },
                value: 'v1'
              }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(
    plainRealLink.warnings.filter((w) => w.code === 'MRKDWN_LINK_IN_PLAIN_TEXT').length,
    1
  );

  // Quoted URLs keep punctuation-prefixed suffixes after internal apostrophes without losing closing quotes
  for (const mrkdwn of [true, false]) {
    const underHtml = renderPayload({ text: "'https://ex.co/o'_connor'", mrkdwn });
    assert.ok(underHtml.includes('href="https://ex.co/o&#39;_connor"'));
    const hashDotHtml = renderPayload({ text: '‘https://ex.co/path’#.section’', mrkdwn });
    assert.ok(hashDotHtml.includes('href="https://ex.co/path’#.section"'));

    // Adjacent quoted URLs emit two distinct anchors (ASCII & curly, comma & slash)
    const adjAsciiHtml = renderPayload({
      text: "'https://one.example','https://two.example'",
      mrkdwn
    });
    assert.ok(adjAsciiHtml.includes('href="https://one.example"'));
    assert.ok(adjAsciiHtml.includes('href="https://two.example"'));
    assert.ok(!adjAsciiHtml.includes('href="https://one.example&#39;,&#39;https://two.example"'));

    const adjCurlyHtml = renderPayload({
      text: '‘https://one.example’,‘https://two.example’',
      mrkdwn
    });
    assert.ok(adjCurlyHtml.includes('href="https://one.example"'));
    assert.ok(adjCurlyHtml.includes('href="https://two.example"'));
    assert.ok(!adjCurlyHtml.includes('href="https://one.example’,‘https://two.example"'));

    const adjSlashHtml = renderPayload({
      text: "'https://one.example'/'https://two.example'",
      mrkdwn
    });
    assert.ok(adjSlashHtml.includes('href="https://one.example"'));
    assert.ok(adjSlashHtml.includes('href="https://two.example"'));

    // Single quoted URL with redirect query or balanced parenthesized apostrophe stays one anchor
    const redirectHtml = renderPayload({
      text: "'https://ex.co/?next=https://two.example'",
      mrkdwn
    });
    assert.ok(redirectHtml.includes('href="https://ex.co/?next=https://two.example"'));

    const parenQuoteHtml = renderPayload({
      text: "'https://ex.co/(a')'",
      mrkdwn
    });
    assert.ok(parenQuoteHtml.includes('href="https://ex.co/(a&#39;)"'));

    // Quoted URLs keep nested commas/semicolons inside balanced (), [], and {}
    const nestedParenComma = renderPayload({
      text: "'https://example.com/f('a',b)'",
      mrkdwn
    });
    assert.ok(nestedParenComma.includes('href="https://example.com/f(&#39;a&#39;,b)"'));

    const nestedParenSemi = renderPayload({
      text: "'https://example.com/f('a';b)'",
      mrkdwn
    });
    assert.ok(nestedParenSemi.includes('href="https://example.com/f(&#39;a&#39;;b)"'));

    const nestedParenBoth = renderPayload({
      text: "'https://example.com/f('a','b')'",
      mrkdwn
    });
    assert.ok(nestedParenBoth.includes('href="https://example.com/f(&#39;a&#39;,&#39;b&#39;)"'));

    const nestedBracket = renderPayload({
      text: "'https://example.com/f['a','b']'",
      mrkdwn
    });
    assert.ok(nestedBracket.includes('href="https://example.com/f[&#39;a&#39;,&#39;b&#39;]"'));

    const nestedBrace = renderPayload({
      text: "'https://example.com/f{'a',b}'",
      mrkdwn
    });
    assert.ok(nestedBrace.includes('href="https://example.com/f{&#39;a&#39;,b}"'));

    const nestedCurly = renderPayload({
      text: '‘https://example.com/f(‘a’,b)’',
      mrkdwn
    });
    assert.ok(nestedCurly.includes('href="https://example.com/f(‘a’,b)"'));

    const nestedThenNext = renderPayload({
      text: "'https://example.com/f('a','b')','https://two.example'",
      mrkdwn
    });
    assert.ok(nestedThenNext.includes('href="https://example.com/f(&#39;a&#39;,&#39;b&#39;)"'));
    assert.ok(nestedThenNext.includes('href="https://two.example"'));
  }
  const nestedMdAscii = validatePayload({
    blocks: [{ type: 'markdown', text: "'https://example.com/f('a',*draft*)'" }]
  });
  assert.equal(nestedMdAscii.formatting.italic, 0);
  assert.equal(nestedMdAscii.formatting.bold, 0);
  assert.equal(
    nestedMdAscii.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );
  const nestedMdCurly = validatePayload({
    blocks: [{ type: 'markdown', text: '‘https://example.com/f(‘a’,*draft*)’' }]
  });
  assert.equal(nestedMdCurly.formatting.italic, 0);
  assert.equal(nestedMdCurly.formatting.bold, 0);
  assert.equal(
    nestedMdCurly.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );
  const nestedMdOutside = validatePayload({
    blocks: [{ type: 'markdown', text: "'https://example.com/f('a',b)',*draft*" }]
  });
  assert.equal(nestedMdOutside.formatting.italic, 1);
  assert.ok(renderPayload(nestedMdOutside.payload).includes('<em>draft</em>'));
  assert.equal(
    nestedMdOutside.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );

  // Rich-text and Slack <!date^...> italic samples and HTML match across TZ=UTC and TZ=America/Los_Angeles
  const tzOutputs = ['UTC', 'America/Los_Angeles'].map((tz) => {
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import { validatePayload } from './core/validator.js';
          import { renderPayload } from './core/renderer.js';
          const rt = validatePayload({
            blocks: [
              {
                type: 'rich_text',
                elements: [
                  {
                    type: 'rich_text_section',
                    elements: [{ type: 'date', timestamp: 1704067200, style: { italic: true } }]
                  }
                ]
              }
            ]
          });
          const md = validatePayload({ text: '_<!date^1704067200^{date}|>_' });
          console.log(JSON.stringify({
            rtSamples: rt.formatting.italicSamples,
            rtHtml: renderPayload(rt.payload),
            mdSamples: md.formatting.italicSamples,
            mdHtml: renderPayload(md.payload)
          }));
        `
      ],
      {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
        env: { ...process.env, TZ: tz },
        encoding: 'utf8'
      }
    );
    return JSON.parse(out);
  });
  assert.deepEqual(tzOutputs[0].rtSamples, ['1/1/2024']);
  assert.deepEqual(tzOutputs[1].rtSamples, ['1/1/2024']);
  assert.equal(tzOutputs[0].rtHtml, tzOutputs[1].rtHtml);
  assert.deepEqual(tzOutputs[0].mdSamples, ['Jan 1, 2024, 12:00 AM']);
  assert.deepEqual(tzOutputs[1].mdSamples, ['Jan 1, 2024, 12:00 AM']);
  assert.equal(tzOutputs[0].mdHtml, tzOutputs[1].mdHtml);
  const adjMdReport = validatePayload({
    blocks: [{ type: 'markdown', text: "'https://one.example','*Draft*'" }]
  });
  const adjMdHtml = renderPayload(adjMdReport.payload);
  assert.ok(adjMdHtml.includes('&#39;https://one.example&#39;,&#39;<em>Draft</em>&#39;'));
  assert.equal(adjMdReport.formatting.italic, 1);
  assert.equal(
    adjMdReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );
  const tAdj = performance.now();
  renderPayload({ text: "'https://one.example','https://two.example'".repeat(2000) });
  const adjElapsedMs = performance.now() - tAdj;
  assert.ok(
    adjElapsedMs < 250,
    `Expected adjacent quoted URL scan under 250ms, took ${adjElapsedMs.toFixed(1)}ms`
  );
  const negQuoteItalic = validatePayload({ text: "'https://ex.co/a'_Status_" });
  assert.equal(negQuoteItalic.formatting.italic, 1);
  assert.ok(renderPayload(negQuoteItalic.payload).includes('href="https://ex.co/a"'));
  assert.ok(renderPayload(negQuoteItalic.payload).includes('<em>Status</em>'));

  const negQuoteContraction = validatePayload({ text: "'https://ex.co/a'_it's_" });
  assert.equal(negQuoteContraction.formatting.italic, 1);
  assert.ok(renderPayload(negQuoteContraction.payload).includes('href="https://ex.co/a"'));
  assert.ok(renderPayload(negQuoteContraction.payload).includes('<em>it&#39;s</em>'));

  // Nested balanced delimiters combined with a redirect URL stay one anchor and avoid false warnings
  for (const mrkdwn of [true, false]) {
    const nestedRedirAscii = renderPayload({
      text: "'https://example.com/f('a',b)?next=https://other.test/*draft*'",
      mrkdwn
    });
    assert.ok(
      nestedRedirAscii.includes(
        'href="https://example.com/f(&#39;a&#39;,b)?next=https://other.test/*draft*"'
      )
    );

    const nestedRedirCurly = renderPayload({
      text: '‘https://example.com/f(‘a’,b)?next=https://other.test/*draft*’',
      mrkdwn
    });
    assert.ok(
      nestedRedirCurly.includes(
        'href="https://example.com/f(‘a’,b)?next=https://other.test/*draft*"'
      )
    );

    const nestedArgUrl = renderPayload({
      text: "'https://example.com/f('a',https://other.test)'",
      mrkdwn
    });
    assert.ok(
      nestedArgUrl.includes('href="https://example.com/f(&#39;a&#39;,https://other.test)"')
    );
  }
  for (const mdText of [
    "'https://example.com/f('a',b)?next=https://other.test/*draft*'",
    '‘https://example.com/f(‘a’,b)?next=https://other.test/*draft*’'
  ]) {
    const r = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    assert.equal(r.formatting.italic, 0);
    assert.equal(r.formatting.bold, 0);
    assert.equal(r.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length, 0);
  }
  const tUnclosedParen = performance.now();
  renderPayload({ text: "'https://a/a'_('https://b/b',".repeat(2000) });
  const unclosedParenMs = performance.now() - tUnclosedParen;
  assert.ok(
    unclosedParenMs < 250,
    `Expected unclosed-paren quoted URL scan under 250ms, took ${unclosedParenMs.toFixed(1)}ms`
  );

  // Rich-text heading reconstruction preserves plain-text whitespace between italic nodes
  const rtNoteSplit = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Note', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'for later', style: { italic: true } },
              { type: 'text', text: '\nDetails below.' }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(rtNoteSplit.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length, 0);

  const rtHeadingSplit = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Key', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'takeaways', style: { italic: true } },
              { type: 'text', text: '\nDetails below.' }
            ]
          }
        ]
      }
    ]
  });
  const rtHeadingWarnings = rtHeadingSplit.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtHeadingWarnings.length, 1);
  assert.ok(rtHeadingWarnings[0].message.includes('Key takeaways'));
  assert.ok(!rtHeadingWarnings[0].message.includes('Keytakeaways'));

  // Markdown fence and heading scanners stay linear on U+2028/U+2029 line separators
  const tMdSep = performance.now();
  for (const sep of ['\u2028', '\u2029']) {
    const fenceReport = validatePayload({
      blocks: [{ type: 'markdown', text: '~'.repeat(11998) + sep + 'x' }]
    });
    assert.ok(renderPayload(fenceReport.payload).includes('<pre class="sk-pre">'));
    const headingReport = validatePayload({
      blocks: [{ type: 'markdown', text: '#' + ' '.repeat(11997) + sep + 'x' }]
    });
    assert.ok(renderPayload(headingReport.payload).includes('<div class="sk-md-h sk-md-h1">'));
  }
  const mdSepMs = performance.now() - tMdSep;
  assert.ok(mdSepMs < 100, `Expected linear U+2028/U+2029 fence/heading scan under 100ms, took ${mdSepMs.toFixed(1)}ms`);

  // Quoted URL with path apostrophe + parenthesized/top-level redirect URL stays one anchor
  for (const mrkdwn of [true, false]) {
    const parenRedir = renderPayload({
      text: "'https://example.com/name'(?next=https://other.test/*draft*)'",
      mrkdwn
    });
    assert.ok(
      parenRedir.includes(
        'href="https://example.com/name&#39;(?next=https://other.test/*draft*)"'
      )
    );
    const parenDirect = renderPayload({
      text: "'https://example.com/name'(https://other.test/*draft*)'",
      mrkdwn
    });
    assert.ok(
      parenDirect.includes(
        'href="https://example.com/name&#39;(https://other.test/*draft*)"'
      )
    );
    const queryRedir = renderPayload({
      text: "'https://example.com/name'?next=https://other.test/*draft*'",
      mrkdwn
    });
    assert.ok(
      queryRedir.includes(
        'href="https://example.com/name&#39;?next=https://other.test/*draft*"'
      )
    );
    const twoParen = renderPayload({
      text: "'https://one.example'('https://two.example')",
      mrkdwn
    });
    assert.ok(twoParen.includes('href="https://one.example"'));
    assert.ok(twoParen.includes('href="https://two.example"'));
    const twoUnder = renderPayload({
      text: "'https://one.example'_https://two.example",
      mrkdwn
    });
    assert.ok(twoUnder.includes('href="https://one.example"'));
    assert.ok(twoUnder.includes('href="https://two.example"'));
  }
  const parenRedirMd = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: "'https://example.com/name'(?next=https://other.test/*draft*)'"
      }
    ]
  });
  assert.equal(parenRedirMd.formatting.italic, 0);
  assert.equal(parenRedirMd.formatting.bold, 0);
  assert.equal(parenRedirMd.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length, 0);

  // Split leading italic rich_text labels preserve internal plain-text whitespace
  const rtLabelSplit = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Build', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' Ready' }
            ]
          }
        ]
      }
    ]
  });
  const rtLabelWarnings = rtLabelSplit.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtLabelWarnings.length, 1);
  assert.ok(rtLabelWarnings[0].message.includes('Build Status:'));

  const rtLabelColonOutside = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Build', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'Status', style: { italic: true } },
              { type: 'text', text: ': Ready' }
            ]
          }
        ]
      }
    ]
  });
  const rtLabelOutsideWarnings = rtLabelColonOutside.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtLabelOutsideWarnings.length, 1);
  assert.ok(rtLabelOutsideWarnings[0].message.includes('Build Status:'));

  const rtLabelNoteExempt = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Note', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'here:', style: { italic: true } },
              { type: 'text', text: ' Details' }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(
    rtLabelNoteExempt.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
    0
  );

  // Markdown bare URLs protect embedded [label](url) syntax without breaking real links
  for (const mdText of [
    'https://example.com/?q=[*draft*](https://other.test)',
    'https://example.com?q=[*draft*](https://other.test)',
    'https://[2001:db8::1]/path?q=[*draft*](https://other.test)',
    "'https://example.com/?q=[*draft*](https://other.test)'",
    '[draft https://example.com/?q=[*draft*](https://other.test)'
  ]) {
    const r = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    const html = renderPayload(r.payload);
    assert.equal(r.formatting.italic, 0);
    assert.equal(r.formatting.bold, 0);
    assert.equal(r.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length, 0);
    assert.ok(!html.includes('href="https://other.test"'));
    assert.ok(!html.includes('<em>draft</em>'));
  }
  const urlInLinkLabelHtml = renderPayload({
    blocks: [{ type: 'markdown', text: '[See https://example.com](https://other.test)' }]
  });
  assert.ok(urlInLinkLabelHtml.includes('href="https://other.test"'));
  assert.ok(urlInLinkLabelHtml.includes('>See https://example.com</a>'));

  const nestedBracketUrlInLabelHtml = renderPayload({
    blocks: [{ type: 'markdown', text: '[See https://example.com/?q=[foo]](https://other.test)' }]
  });
  assert.ok(nestedBracketUrlInLabelHtml.includes('href="https://other.test"'));
  assert.ok(nestedBracketUrlInLabelHtml.includes('>See https://example.com/?q=[foo]</a>'));

  const linkThenUrlEmbed = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '[Docs](https://example.com) and https://example.com/?q=[*draft*](https://other.test)'
      }
    ]
  });
  const linkThenUrlEmbedHtml = renderPayload(linkThenUrlEmbed.payload);
  assert.equal(linkThenUrlEmbed.formatting.italic, 0);
  assert.ok(linkThenUrlEmbedHtml.includes('href="https://example.com"'));
  assert.ok(!linkThenUrlEmbedHtml.includes('href="https://other.test"'));

  // Rich-text label followed by a separately italicized body segment still warns (and preserves Note exemption)
  const rtLabelItalicBody = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'ready', style: { italic: true } },
              { type: 'text', text: ' today' }
            ]
          }
        ]
      }
    ]
  });
  const rtLabelItalicBodyWarnings = rtLabelItalicBody.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtLabelItalicBodyWarnings.length, 1);
  assert.ok(rtLabelItalicBodyWarnings[0].message.includes('Status:'));

  const rtSplitLabelItalicBody = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Build', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'ready', style: { italic: true } },
              { type: 'text', text: ' today' }
            ]
          }
        ]
      }
    ]
  });
  const rtSplitLabelItalicBodyWarnings = rtSplitLabelItalicBody.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtSplitLabelItalicBodyWarnings.length, 1);
  assert.ok(rtSplitLabelItalicBodyWarnings[0].message.includes('Build Status:'));

  const rtNoteItalicBody = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Note:', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'ready', style: { italic: true } },
              { type: 'text', text: ' today' }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(
    rtNoteItalicBody.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
    0
  );

  // Repeated quoted authority-terminated URLs stay linear in mrkdwn and markdown
  const tQuotedAuth = performance.now();
  const quotedAuthSeq = "'https://x[".repeat(2000);
  validatePayload({ text: quotedAuthSeq });
  validatePayload({ blocks: [{ type: 'markdown', text: `${quotedAuthSeq} [ok](https://x)` }] });
  validatePayload({ text: "'https://x'[".repeat(2000) });
  const quotedAuthMs = performance.now() - tQuotedAuth;
  assert.ok(
    quotedAuthMs < 250,
    `Expected linear quoted authority-terminated URL scan under 250ms, took ${quotedAuthMs.toFixed(1)}ms`
  );

  // Rich-text labels warn even when the rest of the line is italic too (preserving Note: exemption and sole-label case)
  const rtAllItalicLabel = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'ready', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  });
  const rtAllItalicLabelWarnings = rtAllItalicLabel.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtAllItalicLabelWarnings.length, 1);
  assert.ok(rtAllItalicLabelWarnings[0].message.includes('Status:'));

  const rtAllItalicSplitLabel = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Build', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'ready', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  });
  const rtAllItalicSplitWarnings = rtAllItalicSplitLabel.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtAllItalicSplitWarnings.length, 1);
  assert.ok(rtAllItalicSplitWarnings[0].message.includes('Build Status:'));

  for (const suffix of [[], [{ type: 'text', text: '\nDetails below.' }]]) {
    const rtAllItalicNote = validatePayload({
      blocks: [
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: [
                { type: 'text', text: 'Note:', style: { italic: true } },
                { type: 'text', text: ' ' },
                { type: 'text', text: 'ready', style: { italic: true } },
                ...suffix
              ]
            }
          ]
        }
      ]
    });
    assert.equal(
      rtAllItalicNote.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
      0
    );
  }

  const rtSoleLabelNoBody = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Build', style: { italic: true } },
              { type: 'text', text: ' ' },
              { type: 'text', text: 'Status:', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(
    rtSoleLabelNoBody.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
    0
  );

  // Adjacent italic rich_text nodes preserve colon-terminated label boundaries
  const rtAdjBodyWs = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' ready', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(rtAdjBodyWs.formatting.italic, 2);
  const rtAdjBodyWsWarnings = rtAdjBodyWs.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtAdjBodyWsWarnings.length, 1);
  assert.ok(rtAdjBodyWsWarnings[0].message.includes('Status:'));

  const rtAdjLabelWs = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Status: ', style: { italic: true } },
              { type: 'text', text: 'ready', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  });
  const rtAdjLabelWsWarnings = rtAdjLabelWs.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtAdjLabelWsWarnings.length, 1);
  assert.ok(rtAdjLabelWsWarnings[0].message.includes('Status:'));

  const rtAdjSplitLabel = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Build ', style: { italic: true } },
              { type: 'text', text: 'Status:', style: { italic: true } },
              { type: 'text', text: ' ready', style: { italic: true } }
            ]
          }
        ]
      }
    ]
  });
  const rtAdjSplitWarnings = rtAdjSplitLabel.warnings.filter(
    (w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS'
  );
  assert.equal(rtAdjSplitWarnings.length, 1);
  assert.ok(rtAdjSplitWarnings[0].message.includes('Build Status:'));

  for (const elements of [
    [
      { type: 'text', text: 'Note:', style: { italic: true } },
      { type: 'text', text: ' ready', style: { italic: true } }
    ],
    [
      { type: 'text', text: '10:', style: { italic: true } },
      { type: 'text', text: '30 AM', style: { italic: true } }
    ]
  ]) {
    const r = validatePayload({
      blocks: [
        {
          type: 'rich_text',
          elements: [{ type: 'rich_text_section', elements }]
        }
      ]
    });
    assert.equal(r.warnings.filter((w) => w.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length, 0);
  }

  // Markdown multi-star runs exempt emphasis paired from runs that already produced bold
  const fiveStarReport = validatePayload({
    blocks: [{ type: 'markdown', text: '*****Title*****' }]
  });
  assert.ok(
    renderPayload(fiveStarReport.payload).includes('<em><strong><strong>Title</strong></strong></em>')
  );
  assert.equal(fiveStarReport.formatting.bold, 2);
  assert.equal(fiveStarReport.formatting.italic, 1);
  assert.equal(
    fiveStarReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );

  const mixedStarReport = validatePayload({
    blocks: [{ type: 'markdown', text: '***bold** and italic*' }]
  });
  assert.equal(mixedStarReport.formatting.bold, 1);
  assert.equal(mixedStarReport.formatting.italic, 1);
  assert.equal(
    mixedStarReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );

  // Linear rich-text segment coalescing across 64,000 adjacent italic text nodes
  const tRtMerge = performance.now();
  const rtMergeReport = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: Array.from({ length: 64000 }, () => ({
              type: 'text',
              text: 'x ',
              style: { italic: true }
            }))
          }
        ]
      }
    ]
  });
  const rtMergeMs = performance.now() - tRtMerge;
  assert.equal(rtMergeReport.formatting.italic, 64000);
  assert.ok(rtMergeMs < 400, `Expected linear rich-text coalescing under 400ms, took ${rtMergeMs.toFixed(1)}ms`);

  // CLI drains large piped JSON stdout cleanly before exiting
  const largeCliPayload = {
    blocks: Array.from({ length: 50 }, () => ({
      type: 'section',
      fields: Array.from({ length: 10 }, () => ({
        type: 'mrkdwn',
        text: '_Status:_ ready'
      }))
    }))
  };
  const largeCliOut = execFileSync(process.execPath, [CLI_PATH], {
    input: JSON.stringify(largeCliPayload),
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024
  });
  const largeCliParsed = JSON.parse(largeCliOut);
  assert.equal(largeCliParsed.valid, true);
  assert.equal(largeCliParsed.warnings.length, 500);

  // CLI previewUrl preserves diagnostic envelope keys when fallback text is missing
  const missingFallbackInput = {
    channel: 'C1',
    blocks: [{ type: 'markdown', text: '**Done**' }]
  };
  const missingFallbackCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], {
      input: JSON.stringify(missingFallbackInput),
      encoding: 'utf8'
    })
  );
  assert.ok(missingFallbackCli.warnings.some((w) => w.code === 'MISSING_FALLBACK_TEXT'));
  assert.ok(missingFallbackCli.previewUrl);
  const previewUrlObj = new URL(missingFallbackCli.previewUrl);
  const previewDecoded = await decodeHash(previewUrlObj.hash);
  const previewRevalidated = validatePayload(previewDecoded, {
    surface: previewUrlObj.searchParams.get('surface') || 'auto'
  });
  assert.deepEqual(
    previewRevalidated.warnings.map((w) => w.code),
    missingFallbackCli.warnings.map((w) => w.code)
  );
  assert.deepEqual(previewRevalidated.formatting, missingFallbackCli.formatting);

  // Split Unicode emoji sequences across adjacent rich-text italic nodes preserve colon label boundaries
  for (const texts of [
    ['Status: 🇺', '🇸 ', 'ready'],
    ['Status: 1', '\uFE0F\u20E3 ', 'ready'],
    ['Status: 👍', '🏽 ', 'ready']
  ]) {
    const r = validatePayload({
      blocks: [
        { type: 'markdown', text: '**Build**' },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: texts.map((text) => ({ type: 'text', text, style: { italic: true } }))
            }
          ]
        }
      ]
    });
    const w = r.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.equal(w.length, 1, `Expected warning for split emoji ${JSON.stringify(texts)}`);
    assert.ok(w[0].message.includes('Status:'));
  }
  for (const texts of [
    ['Note: 🇺', '🇸 ', 'ready'],
    ['Status: ', '🇺', '🇸']
  ]) {
    const r = validatePayload({
      blocks: [
        { type: 'markdown', text: '**Build**' },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: texts.map((text) => ({ type: 'text', text, style: { italic: true } }))
            }
          ]
        }
      ]
    });
    assert.equal(
      r.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
      0
    );
  }
  const tSplitRi = performance.now();
  validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'Status:', style: { italic: true } },
              ...Array.from({ length: 64000 }, () => ({
                type: 'text',
                text: '🇺',
                style: { italic: true }
              }))
            ]
          }
        ]
      }
    ]
  });
  const splitRiMs = performance.now() - tSplitRi;
  assert.ok(splitRiMs < 400, `Expected linear split-emoji scan under 400ms, took ${splitRiMs.toFixed(1)}ms`);

  // Non-boolean style and verbatim flags (e.g. 1e400 -> Infinity) match between CLI, renderer, and previewUrl
  const infStyleRaw =
    '{"blocks":[{"type":"rich_text","elements":[{"type":"rich_text_section","elements":[{"type":"text","text":"Status","style":{"italic":1e400}}]}]}]}';
  const infStyleCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], { input: infStyleRaw, encoding: 'utf8' })
  );
  assert.equal(infStyleCli.valid, true);
  assert.deepEqual(infStyleCli.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.ok(!renderPayload(JSON.parse(infStyleRaw)).includes('<em>'));
  const infStylePreviewUrl = new URL(infStyleCli.previewUrl);
  const infStylePreview = validatePayload(await decodeHash(infStylePreviewUrl.hash));
  assert.equal(infStylePreview.valid, infStyleCli.valid);
  assert.deepEqual(infStylePreview.formatting, infStyleCli.formatting);

  const infVerbatimRaw =
    '{"blocks":[{"type":"section","text":{"type":"mrkdwn","text":"https://ex.co/a","verbatim":1e400}}]}';
  const infVerbatimCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], { input: infVerbatimRaw, encoding: 'utf8' })
  );
  assert.equal(infVerbatimCli.valid, true);
  assert.ok(renderPayload(JSON.parse(infVerbatimRaw)).includes('href="https://ex.co/a"'));
  const infVerbatimPreviewUrl = new URL(infVerbatimCli.previewUrl);
  const infVerbatimDecoded = await decodeHash(infVerbatimPreviewUrl.hash);
  assert.ok(renderPayload(JSON.parse(infVerbatimDecoded)).includes('href="https://ex.co/a"'));

  // Surrogate-split flags and tag sequences across adjacent rich-text italic nodes preserve label boundaries
  for (const texts of [
    ['Status: \uD83C', '\uDDFA', '\uD83C', '\uDDF8 ', 'ready'],
    ['Status: \uD83C', '\uDDFA', '\uD83C', '\uDDF8', ' ready'],
    ['Status: \u{1F3F4}', '\uDB40', '\uDC67', '\uDB40', '\uDC7F ', 'ready']
  ]) {
    const r = validatePayload({
      blocks: [
        { type: 'markdown', text: '**Build**' },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: texts.map((text) => ({ type: 'text', text, style: { italic: true } }))
            }
          ]
        }
      ]
    });
    const w = r.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.equal(w.length, 1, `Expected warning for surrogate-split emoji ${JSON.stringify(texts)}`);
    assert.ok(w[0].message.includes('Status:'));
  }
  const rtSurrogateNote = validatePayload({
    blocks: [
      { type: 'markdown', text: '**Build**' },
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: ['Note: \uD83C', '\uDDFA', '\uD83C', '\uDDF8 ', 'ready'].map((text) => ({
              type: 'text',
              text,
              style: { italic: true }
            }))
          }
        ]
      }
    ]
  });
  assert.equal(
    rtSurrogateNote.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
    0
  );

  // Non-finite date.fallback and numeric mention IDs (1e400) match across CLI, renderer, and previewUrl
  const infFallbackRaw =
    '{"blocks":[{"type":"rich_text","elements":[{"type":"rich_text_section","elements":[{"type":"date","fallback":1e400,"style":{"italic":true}}]}]}]}';
  const infFallbackCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], { input: infFallbackRaw, encoding: 'utf8' })
  );
  assert.equal(infFallbackCli.valid, true);
  assert.deepEqual(infFallbackCli.formatting, { bold: 0, italic: 0, italicSamples: [] });
  const infFallbackHtml = renderPayload(JSON.parse(infFallbackRaw));
  assert.ok(!infFallbackHtml.includes('<em>'));
  assert.ok(!infFallbackHtml.includes('Infinity'));
  const infFallbackPreview = validatePayload(
    await decodeHash(new URL(infFallbackCli.previewUrl).hash)
  );
  assert.equal(infFallbackPreview.valid, infFallbackCli.valid);
  assert.deepEqual(infFallbackPreview.formatting, infFallbackCli.formatting);

  const infUserRaw =
    '{"blocks":[{"type":"rich_text","elements":[{"type":"rich_text_section","elements":[{"type":"user","user_id":1e400,"style":{"italic":true}}]}]}]}';
  const infUserCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], { input: infUserRaw, encoding: 'utf8' })
  );
  assert.equal(infUserCli.valid, true);
  assert.deepEqual(infUserCli.formatting, { bold: 0, italic: 1, italicSamples: ['@user'] });
  const infUserHtml = renderPayload(JSON.parse(infUserRaw));
  assert.ok(infUserHtml.includes('@user'));
  assert.ok(!infUserHtml.includes('@Infinity'));
  const infUserPreview = validatePayload(await decodeHash(new URL(infUserCli.previewUrl).hash));
  assert.equal(infUserPreview.valid, infUserCli.valid);
  assert.deepEqual(infUserPreview.formatting, infUserCli.formatting);

  const finiteZeroDate = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [{ type: 'date', fallback: 0, style: { italic: true } }]
          }
        ]
      }
    ]
  });
  assert.deepEqual(finiteZeroDate.formatting, { bold: 0, italic: 1, italicSamples: ['0'] });
  assert.ok(renderPayload(finiteZeroDate.payload).includes('<span class="sk-date">0</span>'));

  // Split keycap emoji with trailing VS16 preserves colon-terminated label boundaries
  for (const texts of [
    ['Status: 1\uFE0F', '\u20E3 ', 'ready'],
    ['Status: 1', '\uFE0F', '\u20E3 ', 'ready'],
    ['Status: #\uFE0F', '\u20E3 ', 'ready']
  ]) {
    const r = validatePayload({
      blocks: [
        { type: 'markdown', text: '**Build**' },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: texts.map((text) => ({ type: 'text', text, style: { italic: true } }))
            }
          ]
        }
      ]
    });
    const w = r.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.equal(w.length, 1, `Expected warning for split keycap ${JSON.stringify(texts)}`);
    assert.ok(w[0].message.includes('Status:'));
  }
  const splitKeycapWithSpace = validatePayload({
    blocks: [
      { type: 'markdown', text: '**Build**' },
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: ['Status: 1\uFE0F ', '\u20E3 ', 'ready'].map((text) => ({
              type: 'text',
              text,
              style: { italic: true }
            }))
          }
        ]
      }
    ]
  });
  assert.equal(
    splitKeycapWithSpace.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
    0
  );

  // Non-finite overflow option value matches between direct renderer and previewUrl (while preserving 0)
  const infOverflowRaw =
    '{"blocks":[{"type":"actions","elements":[{"type":"overflow","options":[{"value":1e400},{"value":"ok"}]}]}]}';
  let infOverflowCli = null;
  let infOverflowExit = 0;
  try {
    execFileSync(process.execPath, [CLI_PATH], { input: infOverflowRaw, encoding: 'utf8' });
  } catch (err) {
    infOverflowExit = err.status;
    infOverflowCli = JSON.parse(err.stdout);
  }
  assert.equal(infOverflowExit, 2);
  assert.equal(infOverflowCli.valid, false);
  assert.ok(infOverflowCli.errors.some((e) => e.code === 'INVALID_TEXT_OBJECT'));
  assert.ok(infOverflowCli.errors.some((e) => e.code === 'INVALID_OPTION_VALUE'));
  const infOverflowDirectHtml = renderPayload(JSON.parse(infOverflowRaw));
  const infOverflowPreviewHtml = renderPayload(
    JSON.parse(await decodeHash(new URL(infOverflowCli.previewUrl).hash))
  );
  assert.equal(infOverflowDirectHtml, infOverflowPreviewHtml);
  assert.ok(!infOverflowDirectHtml.includes('Infinity'));

  const zeroOverflowHtml = renderPayload({
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'overflow', options: [{ value: 0 }, { value: 'ok' }] }]
      }
    ]
  });
  assert.ok(zeroOverflowHtml.includes('data-action-value="0"'));
  assert.ok(zeroOverflowHtml.includes('>0</button>'));

  // Split and unsplit flag after black flag 🏴 preserve colon-terminated label warnings
  for (const texts of [
    ['Status: 🏴🇺🇸 ', 'ready'],
    ['Status: 🏴🇺', '🇸 ', 'ready'],
    ['Status: 🏴\uD83C', '\uDDFA', '\uD83C', '\uDDF8 ', 'ready'],
    ['Status: 🏴', '🇺', '🇸 ', 'ready']
  ]) {
    const r = validatePayload({
      blocks: [
        { type: 'markdown', text: '**Build**' },
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: texts.map((text) => ({ type: 'text', text, style: { italic: true } }))
            }
          ]
        }
      ]
    });
    const w = r.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.equal(w.length, 1, `Expected warning for black-flag+flag ${JSON.stringify(texts)}`);
    assert.ok(w[0].message.includes('Status:'));
  }

  // Non-finite multiline, initial_option, is_decimal_allowed, and optional match across CLI and previewUrl
  const infMultilineRaw =
    '{"blocks":[{"type":"input","label":{"type":"plain_text","text":"Notes"},"element":{"type":"plain_text_input","action_id":"notes","multiline":1e400}}]}';
  const infMultilineCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], { input: infMultilineRaw, encoding: 'utf8' })
  );
  assert.equal(infMultilineCli.valid, true);
  const infMultilineDirect = renderPayload(JSON.parse(infMultilineRaw));
  const infMultilinePreview = renderPayload(
    JSON.parse(await decodeHash(new URL(infMultilineCli.previewUrl).hash))
  );
  assert.equal(infMultilineDirect, infMultilinePreview);
  assert.ok(infMultilineDirect.includes('<input type="text"'));
  assert.ok(!infMultilineDirect.includes('<textarea'));
  assert.ok(
    renderPayload({
      blocks: [
        {
          type: 'input',
          label: { type: 'plain_text', text: 'Notes' },
          element: { type: 'plain_text_input', action_id: 'notes', multiline: true }
        }
      ]
    }).includes('<textarea')
  );

  const infInitialOptRaw =
    '{"blocks":[{"type":"actions","elements":[{"type":"static_select","action_id":"pick","initial_option":1e400,"options":[{"text":{"type":"plain_text","text":"A"},"value":"a"}]}]}]}';
  let infInitialOptExit = 0;
  let infInitialOptCli = null;
  try {
    execFileSync(process.execPath, [CLI_PATH], { input: infInitialOptRaw, encoding: 'utf8' });
  } catch (err) {
    infInitialOptExit = err.status;
    infInitialOptCli = JSON.parse(err.stdout);
  }
  assert.equal(infInitialOptExit, 2);
  assert.equal(infInitialOptCli.valid, false);
  assert.ok(infInitialOptCli.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));
  const infInitialOptDirect = renderPayload(JSON.parse(infInitialOptRaw));
  const infInitialOptPreview = renderPayload(
    JSON.parse(await decodeHash(new URL(infInitialOptCli.previewUrl).hash))
  );
  assert.equal(infInitialOptDirect, infInitialOptPreview);
  assert.ok(infInitialOptDirect.includes('<option value="" disabled selected>'));

  const infInputPropsRaw =
    '{"blocks":[{"type":"input","optional":1e400,"label":{"type":"plain_text","text":"Amount"},"element":{"type":"number_input","action_id":"amt","is_decimal_allowed":1e400}}]}';
  const infInputPropsCli = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH], { input: infInputPropsRaw, encoding: 'utf8' })
  );
  const infInputPropsDirect = renderPayload(JSON.parse(infInputPropsRaw));
  const infInputPropsPreview = renderPayload(
    JSON.parse(await decodeHash(new URL(infInputPropsCli.previewUrl).hash))
  );
  assert.equal(infInputPropsDirect, infInputPropsPreview);
  assert.ok(!infInputPropsDirect.includes('(optional)'));
  assert.ok(infInputPropsDirect.includes('step="1"'));

  // Non-finite image_url / video_url / thumbnail_url fail consistently across CLI, previewUrl, and direct objects
  const infImageRaw = '{"blocks":[{"type":"image","image_url":1e400,"alt_text":"A"}]}';
  let infImageExit = 0;
  let infImageStdout = '';
  try {
    infImageStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: infImageRaw,
      encoding: 'utf8'
    });
  } catch (err) {
    infImageExit = err.status;
    infImageStdout = err.stdout;
  }
  assert.equal(infImageExit, 2);
  const infImageCli = JSON.parse(infImageStdout);
  assert.equal(infImageCli.valid, false);
  assert.ok(infImageCli.errors.some((e) => e.code === 'MISSING_IMAGE_URL'));
  const infImagePreview = validatePayload(await decodeHash(new URL(infImageCli.previewUrl).hash));
  assert.equal(infImagePreview.valid, false);
  assert.ok(infImagePreview.errors.some((e) => e.code === 'MISSING_IMAGE_URL'));

  const infImageDirect = validatePayload({
    blocks: [{ type: 'image', image_url: Infinity, alt_text: 'A' }]
  });
  assert.equal(infImageDirect.valid, false);
  assert.ok(infImageDirect.errors.some((e) => e.code === 'MISSING_IMAGE_URL'));

  const infVideoDirect = validatePayload({
    blocks: [
      {
        type: 'video',
        video_url: Infinity,
        thumbnail_url: Infinity,
        title: { type: 'plain_text', text: 'V' },
        alt_text: 'A'
      }
    ]
  });
  assert.ok(infVideoDirect.errors.some((e) => e.code === 'MISSING_VIDEO_URL'));
  assert.ok(infVideoDirect.errors.some((e) => e.code === 'MISSING_THUMBNAIL_URL'));

  // Split second/third adjacent flags preserve colon label warnings (and avoid ITALICS_WITHOUT_BOLD fallback)
  for (const texts of [
    ['Status: 🇺🇸🇵🇹 ', 'ready'],
    ['Status: 🇺🇸🇵', '🇹 ', 'ready'],
    ['Status: 🇺🇸🇵\uD83C', '\uDDF9 ', 'ready'],
    ['Status: 🇺🇸🇫🇷🇵', '🇹 ', 'ready']
  ]) {
    const r = validatePayload({
      blocks: [
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: texts.map((text) => ({ type: 'text', text, style: { italic: true } }))
            }
          ]
        }
      ]
    });
    const w = r.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS');
    assert.equal(w.length, 1, `Expected warning for adjacent flags ${JSON.stringify(texts)}`);
    assert.ok(w[0].message.includes('Status:'));
    assert.equal(
      r.warnings.filter((item) => item.code === 'ITALICS_WITHOUT_BOLD').length,
      0
    );
  }
  const rtAdjFlagNote = validatePayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: ['Note: 🇺🇸🇵', '🇹 ', 'ready'].map((text) => ({
              type: 'text',
              text,
              style: { italic: true }
            }))
          }
        ]
      }
    ]
  });
  assert.equal(
    rtAdjFlagNote.warnings.filter((item) => item.code === 'SUSPICIOUS_ITALIC_EMPHASIS').length,
    0
  );

  // Diagnostic message parity for non-finite button.style across raw JSON, parsed object, CLI, and previewUrl
  const infBtnStyleRaw =
    '{"blocks":[{"type":"actions","elements":[{"type":"button","action_id":"go","text":{"type":"plain_text","text":"Go"},"style":1e400}]}]}';
  const infBtnFromRaw = validatePayload(infBtnStyleRaw);
  const infBtnFromObj = validatePayload(JSON.parse(infBtnStyleRaw));
  let infBtnExit = 0;
  let infBtnStdout = '';
  try {
    infBtnStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: infBtnStyleRaw,
      encoding: 'utf8'
    });
  } catch (err) {
    infBtnExit = err.status;
    infBtnStdout = err.stdout;
  }
  assert.equal(infBtnExit, 2);
  const infBtnCli = JSON.parse(infBtnStdout);
  const infBtnPreview = validatePayload(await decodeHash(new URL(infBtnCli.previewUrl).hash));
  for (const r of [infBtnFromRaw, infBtnFromObj, infBtnCli, infBtnPreview]) {
    const err = r.errors.find((e) => e.code === 'INVALID_BUTTON_STYLE');
    assert.ok(err, 'Expected INVALID_BUTTON_STYLE error');
    assert.ok(err.message.includes('"null"'), `Expected "null" in message: ${err.message}`);
    assert.ok(!err.message.includes('Infinity'), `Unexpected "Infinity" in message: ${err.message}`);
  }
  assert.equal(infBtnFromRaw.errors[0].message, infBtnFromObj.errors[0].message);
  assert.equal(infBtnCli.errors[0].message, infBtnPreview.errors[0].message);

  // static_select option_groups validation and renderer parity (malformed label [1e400] and valid group)
  const badOptGroupRaw =
    '{"blocks":[{"type":"actions","elements":[{"type":"static_select","action_id":"sg","option_groups":[{"label":{"type":"plain_text","text":[1e400]},"options":[{"text":{"type":"plain_text","text":"One"},"value":"1"}]}]}]}]}';
  const badOptGroupFromRaw = validatePayload(badOptGroupRaw);
  const badOptGroupFromObj = validatePayload(JSON.parse(badOptGroupRaw));
  for (const r of [badOptGroupFromRaw, badOptGroupFromObj]) {
    assert.equal(r.valid, false);
    assert.ok(
      r.errors.some(
        (e) =>
          e.code === 'MISSING_TEXT' &&
          e.path === '$.blocks[0].elements[0].option_groups[0].label.text'
      )
    );
  }
  let badOptGroupStdout = '';
  try {
    badOptGroupStdout = execFileSync(process.execPath, [CLI_PATH], {
      input: badOptGroupRaw,
      encoding: 'utf8'
    });
  } catch (err) {
    assert.equal(err.status, 2);
    badOptGroupStdout = err.stdout;
  }
  const badOptGroupCli = JSON.parse(badOptGroupStdout);
  const badOptGroupDirectHtml = renderPayload(JSON.parse(badOptGroupRaw));
  const badOptGroupPreviewHtml = renderPayload(
    JSON.parse(await decodeHash(new URL(badOptGroupCli.previewUrl).hash))
  );
  assert.equal(badOptGroupDirectHtml, badOptGroupPreviewHtml);
  assert.ok(badOptGroupDirectHtml.includes('<optgroup label="">'));
  assert.ok(!badOptGroupDirectHtml.includes('Infinity'));

  const validOptGroup = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'static_select',
            action_id: 'sg_ok',
            option_groups: [
              {
                label: { type: 'plain_text', text: 'Group A' },
                options: [{ text: { type: 'plain_text', text: 'One' }, value: '1' }]
              }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(validOptGroup.valid, true);
  assert.equal(validOptGroup.errors.length, 0);
  assert.ok(renderPayload(validOptGroup.payload).includes('<optgroup label="Group A">'));

  // static_select rejects mutually exclusive options + option_groups
  for (const badGroups of [
    [null],
    [
      {
        label: { type: 'plain_text', text: 'Group A' },
        options: [{ text: { type: 'plain_text', text: 'Two' }, value: '2' }]
      }
    ]
  ]) {
    const conflictPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'static_select',
              action_id: 'sg_conflict',
              options: [{ text: { type: 'plain_text', text: 'One' }, value: '1' }],
              option_groups: badGroups
            }
          ]
        }
      ]
    };
    const conflictReport = validatePayload(conflictPayload);
    assert.equal(conflictReport.valid, false);
    assert.ok(conflictReport.errors.some((e) => e.code === 'CONFLICTING_SELECT_OPTIONS'));
    let conflictExit = 0;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(conflictPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      conflictExit = err.status;
    }
    assert.equal(conflictExit, 2);
  }

  // Slack-documented Markdown backslash punctuation escapes are stripped in HTML, samples, and warnings
  const escPanel = validatePayload({
    blocks: [{ type: 'markdown', text: '*Open \\{panel\\}*' }]
  });
  assert.ok(renderPayload(escPanel.payload).includes('<em>Open {panel}</em>'));
  assert.equal(escPanel.formatting.italic, 1);
  assert.deepEqual(escPanel.formatting.italicSamples, ['Open {panel}']);
  const escPanelWarn = escPanel.warnings.find((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK');
  assert.ok(escPanelWarn && escPanelWarn.message.includes('"Open {panel}"'));

  const escAll = validatePayload({
    blocks: [{ type: 'markdown', text: '*Alert\\! \\#1 \\+ 2 \\- 3\\.0 \\& more*' }]
  });
  assert.ok(renderPayload(escAll.payload).includes('<em>Alert! #1 + 2 - 3.0 &amp; more</em>'));
  assert.deepEqual(escAll.formatting.italicSamples, ['Alert! #1 + 2 - 3.0 & more']);

  // Explicit null on static_select options / option_groups fails validation in both directions
  for (const { el, nullPath } of [
    {
      el: {
        type: 'static_select',
        action_id: 'sg_null_groups',
        options: [{ text: { type: 'plain_text', text: 'One' }, value: '1' }],
        option_groups: null
      },
      nullPath: '$.blocks[0].elements[0].option_groups'
    },
    {
      el: {
        type: 'static_select',
        action_id: 'sg_null_options',
        options: null,
        option_groups: [
          {
            label: { type: 'plain_text', text: 'Group A' },
            options: [{ text: { type: 'plain_text', text: 'One' }, value: '1' }]
          }
        ]
      },
      nullPath: '$.blocks[0].elements[0].options'
    }
  ]) {
    const nullPayload = { blocks: [{ type: 'actions', elements: [el] }] };
    const nullReport = validatePayload(nullPayload);
    assert.equal(nullReport.valid, false);
    assert.ok(nullReport.errors.some((e) => e.code === 'CONFLICTING_SELECT_OPTIONS'));
    assert.ok(
      nullReport.errors.some((e) => e.code === 'MISSING_SELECT_OPTIONS' && e.path === nullPath)
    );
    let nullExit = 0;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(nullPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      nullExit = err.status;
    }
    assert.equal(nullExit, 2);
  }

  // Markdown link labels preserve [ / ] bracket boundary flanking (CommonMark rule-of-3)
  const linkRuleOf3Open = validatePayload({
    blocks: [{ type: 'markdown', text: '[*!Go**](https://example.com)' }]
  });
  assert.ok(renderPayload(linkRuleOf3Open.payload).includes('>*!Go**</a>'));
  assert.deepEqual(linkRuleOf3Open.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(
    linkRuleOf3Open.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );

  const linkRuleOf3Close = validatePayload({
    blocks: [{ type: 'markdown', text: '[**Go!*](https://example.com)' }]
  });
  assert.ok(renderPayload(linkRuleOf3Close.payload).includes('>**Go!*</a>'));
  assert.deepEqual(linkRuleOf3Close.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(
    linkRuleOf3Close.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );

  const linkItalicBang = validatePayload({
    blocks: [{ type: 'markdown', text: '[*!Go*](https://example.com)' }]
  });
  assert.ok(renderPayload(linkItalicBang.payload).includes('<em>!Go</em>'));
  assert.equal(linkItalicBang.formatting.italic, 1);
  assert.equal(
    linkItalicBang.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );

  // Markdown sample-order scan stays linear when many italic spans precede a distant italic link
  const t1 = performance.now();
  const distantLinkMeta = renderStandardMarkdownWithMeta(
    '*x* '.repeat(32000) + '[*y*](https://e.co)'
  );
  const distantElapsedMs = performance.now() - t1;
  assert.equal(distantLinkMeta.italic, 32001);
  assert.equal(distantLinkMeta.italicSpans[0].text, 'x');
  assert.ok(
    distantElapsedMs < 500,
    `Expected linear distant-link scan under 500ms, took ${distantElapsedMs.toFixed(1)}ms`
  );

  // Required text and value on checkboxes, radio_buttons, and overflow options
  for (const elType of ['checkboxes', 'radio_buttons']) {
    const missingBothPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: elType,
              action_id: `${elType}_missing_both`,
              options: [{ description: { type: 'mrkdwn', text: '*Details*' } }]
            }
          ]
        }
      ]
    };
    const missingBothReport = validatePayload(missingBothPayload);
    assert.equal(missingBothReport.valid, false);
    assert.ok(
      missingBothReport.errors.some(
        (e) =>
          e.code === 'INVALID_TEXT_OBJECT' &&
          e.path === '$.blocks[0].elements[0].options[0].text'
      )
    );
    assert.ok(
      missingBothReport.errors.some(
        (e) =>
          e.code === 'INVALID_OPTION_VALUE' && e.path === '$.blocks[0].elements[0].options[0].value'
      )
    );
    assert.equal(missingBothReport.formatting.bold, 1);
    assert.equal(countTags(renderPayload(missingBothPayload), 'strong'), 1);

    let exitCode = 0;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(missingBothPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      exitCode = err.status;
    }
    assert.equal(exitCode, 2);

    for (const badOpt of [
      { text: { type: 'plain_text', text: 'Ok' } },
      { text: { type: 'plain_text', text: 'Ok' }, value: '' },
      { text: { type: 'plain_text', text: 'Ok' }, value: 'v'.repeat(151) }
    ]) {
      const badValReport = validatePayload({
        blocks: [
          {
            type: 'actions',
            elements: [{ type: elType, action_id: `${elType}_bad_val`, options: [badOpt] }]
          }
        ]
      });
      assert.equal(badValReport.valid, false);
      assert.ok(
        badValReport.errors.some(
          (e) =>
            e.code === 'INVALID_OPTION_VALUE' &&
            e.path === '$.blocks[0].elements[0].options[0].value'
        )
      );
    }
  }

  const badOverflowPayload = {
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'overflow',
            action_id: 'ov_bad',
            options: [
              { url: 123 },
              { text: { type: 'plain_text', text: 'Ok' }, value: 'ok', url: 'https://e.co/' + 'a'.repeat(3000) }
            ]
          }
        ]
      }
    ]
  };
  let badOverflowExit = 0;
  let badOverflowReport = null;
  try {
    execFileSync(process.execPath, [CLI_PATH], {
      input: JSON.stringify(badOverflowPayload),
      encoding: 'utf8'
    });
  } catch (err) {
    badOverflowExit = err.status;
    badOverflowReport = JSON.parse(err.stdout);
  }
  assert.equal(badOverflowExit, 2);
  assert.equal(badOverflowReport.valid, false);
  assert.ok(badOverflowReport.errors.some((e) => e.code === 'INVALID_TEXT_OBJECT'));
  assert.ok(badOverflowReport.errors.some((e) => e.code === 'INVALID_OPTION_VALUE'));
  assert.equal(badOverflowReport.errors.filter((e) => e.code === 'INVALID_OPTION_URL').length, 2);

  // Markdown images render as hyperlink text without stray "!"
  const mdImgReport = validatePayload({
    blocks: [{ type: 'markdown', text: '![Logo](https://example.com/logo.png)' }]
  });
  const mdImgHtml = renderPayload(mdImgReport.payload);
  assert.ok(
    mdImgHtml.includes(
      '<a class="sk-link" href="https://example.com/logo.png" target="_blank" rel="noopener noreferrer">Logo</a>'
    )
  );
  assert.ok(!mdImgHtml.includes('!<a'));
  assert.deepEqual(mdImgReport.formatting, { bold: 0, italic: 0, italicSamples: [] });

  const mdImgItalicReport = validatePayload({
    blocks: [{ type: 'markdown', text: '![*Logo*](https://example.com/logo.png)' }]
  });
  const mdImgItalicHtml = renderPayload(mdImgItalicReport.payload);
  assert.ok(mdImgItalicHtml.includes('><em>Logo</em></a>'));
  assert.ok(!mdImgItalicHtml.includes('!<a'));
  assert.deepEqual(mdImgItalicReport.formatting, { bold: 0, italic: 1, italicSamples: ['Logo'] });
  assert.equal(
    mdImgItalicReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );

  const mdImgEmptyAltHtml = renderPayload({
    blocks: [{ type: 'markdown', text: '![](https://example.com/logo.png)' }]
  });
  assert.ok(
    mdImgEmptyAltHtml.includes(
      '<a class="sk-link" href="https://example.com/logo.png" target="_blank" rel="noopener noreferrer">https://example.com/logo.png</a>'
    )
  );
  assert.ok(!mdImgEmptyAltHtml.includes('!<a'));

  const mdImgEscapedHtml = renderPayload({
    blocks: [{ type: 'markdown', text: '\\![Logo](https://example.com/logo.png)' }]
  });
  assert.ok(mdImgEscapedHtml.includes('!<a class="sk-link" href="https://example.com/logo.png"'));

  const mdImgLinkedReport = validatePayload({
    blocks: [
      { type: 'markdown', text: '[![*Logo*](https://img.example.com/logo.png)](https://example.com)' }
    ]
  });
  const mdImgLinkedHtml = renderPayload(mdImgLinkedReport.payload);
  assert.ok(
    mdImgLinkedHtml.includes(
      '<a class="sk-link" href="https://example.com" target="_blank" rel="noopener noreferrer"><em>Logo</em></a>'
    )
  );
  assert.equal(countTags(mdImgLinkedHtml, 'a'), 1);
  assert.ok(!mdImgLinkedHtml.includes('!<a'));
  assert.deepEqual(mdImgLinkedReport.formatting, { bold: 0, italic: 1, italicSamples: ['Logo'] });
  assert.equal(
    mdImgLinkedReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );

  const tImgPerf = performance.now();
  renderStandardMarkdownWithMeta('!['.repeat(4000) + '[a](https://x)'.repeat(4000));
  const imgPerfMs = performance.now() - tImgPerf;
  assert.ok(imgPerfMs < 250, `Expected linear image-opener scan under 250ms, took ${imgPerfMs.toFixed(1)}ms`);

  // Markdown task lists render checked/unchecked items without literal [x] / [ ]
  const mdTaskReport = validatePayload({
    blocks: [{ type: 'markdown', text: '- [x] **Ship**\n- [ ] *Draft*\n- [X] Done' }]
  });
  const mdTaskHtml = renderPayload(mdTaskReport.payload);
  assert.equal((mdTaskHtml.match(/class="sk-task-item"/g) || []).length, 3);
  assert.equal((mdTaskHtml.match(/class="sk-task-checkbox" disabled checked>/g) || []).length, 2);
  assert.equal((mdTaskHtml.match(/class="sk-task-checkbox" disabled>/g) || []).length, 1);
  assert.ok(!/\[[ xX]\]/.test(mdTaskHtml));
  assert.deepEqual(mdTaskReport.formatting, { bold: 1, italic: 1, italicSamples: ['Draft'] });
  assert.equal(
    mdTaskReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    1
  );

  const mdNestedTaskReport = validatePayload({
    blocks: [{ type: 'markdown', text: '- [x] **Ship**\n  - [ ] *Verify*' }]
  });
  const mdNestedTaskHtml = renderPayload(mdNestedTaskReport.payload);
  assert.equal((mdNestedTaskHtml.match(/class="sk-task-item"/g) || []).length, 2);
  assert.equal(
    (mdNestedTaskHtml.match(/class="sk-task-checkbox" disabled checked>/g) || []).length,
    1
  );
  assert.equal((mdNestedTaskHtml.match(/class="sk-task-checkbox" disabled>/g) || []).length, 1);
  assert.deepEqual(mdNestedTaskReport.formatting, {
    bold: 1,
    italic: 1,
    italicSamples: ['Verify']
  });

  // Non-task list cases stay literal or preserve their block semantics
  const mdEscTaskReport = validatePayload({
    blocks: [{ type: 'markdown', text: '- \\[x] **Literal**' }]
  });
  const mdEscTaskHtml = renderPayload(mdEscTaskReport.payload);
  assert.ok(!mdEscTaskHtml.includes('sk-task-checkbox'));
  assert.ok(mdEscTaskHtml.includes('[x]'));
  assert.equal(mdEscTaskReport.formatting.bold, 1);

  const mdTaskHeadingTextReport = validatePayload({
    blocks: [{ type: 'markdown', text: '- [x] # *NotHeading*' }]
  });
  const mdTaskHeadingTextHtml = renderPayload(mdTaskHeadingTextReport.payload);
  assert.ok(mdTaskHeadingTextHtml.includes('sk-task-checkbox'));
  assert.ok(!mdTaskHeadingTextHtml.includes('sk-md-h1'));
  assert.ok(mdTaskHeadingTextHtml.includes('# <em>NotHeading</em>'));
  assert.equal(mdTaskHeadingTextReport.formatting.italic, 1);

  const mdTaskSetextReport = validatePayload({
    blocks: [{ type: 'markdown', text: '- [x] *Heading*\n  ===' }]
  });
  const mdTaskSetextHtml = renderPayload(mdTaskSetextReport.payload);
  assert.ok(!mdTaskSetextHtml.includes('sk-task-checkbox'));
  assert.ok(mdTaskSetextHtml.includes('[x]'));
  assert.equal(mdTaskSetextReport.formatting.italic, 1);

  const mdTaskCodeReport = validatePayload({
    blocks: [{ type: 'markdown', text: '-     [x] *Code*' }]
  });
  const mdTaskCodeHtml = renderPayload(mdTaskCodeReport.payload);
  assert.ok(!mdTaskCodeHtml.includes('sk-task-checkbox'));
  assert.equal(mdTaskCodeReport.formatting.italic, 0);
  assert.equal(
    mdTaskCodeReport.warnings.filter((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK').length,
    0
  );

  const mdTaskLinkHtml = renderPayload({
    blocks: [{ type: 'markdown', text: '- [x](https://example.com)' }]
  });
  assert.ok(!mdTaskLinkHtml.includes('sk-task-checkbox'));
  assert.ok(mdTaskLinkHtml.includes('href="https://example.com"'));

  // Deeply nested Markdown images stay linear in time and memory without sentinels
  const deepImgCount = 16000;
  const deepImgText = '![a'.repeat(deepImgCount) + 'z' + '](https://e.co)'.repeat(deepImgCount);
  const tDeepImg = performance.now();
  const deepImgMeta = renderStandardMarkdownWithMeta(deepImgText);
  const deepImgMs = performance.now() - tDeepImg;
  assert.equal(countTags(deepImgMeta.html, 'a'), 1);
  assert.ok(deepImgMeta.html.includes(`>${'a'.repeat(deepImgCount)}z</a>`));
  assert.ok(!deepImgMeta.html.includes('\uE000'));
  assert.equal(deepImgMeta.bold, 0);
  assert.equal(deepImgMeta.italic, 0);
  assert.ok(
    deepImgMs < 500,
    `Expected linear deeply nested image parse under 500ms, took ${deepImgMs.toFixed(1)}ms`
  );

  // Depth fallback scopes pending task state to each list container
  const q9 = '> '.repeat(9);
  for (const [mdText, expectTask, expectSub] of [
    [`${q9}-\n${q9}[x] Outside the list`, false, '[x] Outside the list'],
    [`-\n[x] Outside the list`, false, '[x] Outside the list'],
    [`${q9}-\n${q9}  \n${q9}  [x] After blank`, false, '[x] After blank'],
    [`${q9}-\n${q9}  [x] **Inside empty-first-line**`, true, '<strong>Inside empty-first-line</strong>'],
    [`${q9}- [x] **Deep task**`, true, '<strong>Deep task</strong>'],
    [`${q9}- -\n${q9}  [x] After nested empty`, false, '[x] After nested empty']
  ]) {
    const r = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    const h = renderPayload(r.payload);
    assert.equal(h.includes('sk-task-checkbox'), expectTask, `task mismatch for ${JSON.stringify(mdText)}`);
    assert.ok(h.includes(expectSub), `expected ${expectSub} in ${h}`);
    assert.equal(r.formatting.bold, expectTask ? 1 : 0);
  }

  // Overflow and button URLs reject malformed schemes and accept valid http(s)/mailto/tel
  for (const badUrl of ['not-a-url', 'javascript:alert(1)', 'https://', '']) {
    const badOvUrlPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'overflow',
              action_id: 'ov_bad_url',
              options: [
                { text: { type: 'plain_text', text: 'A' }, value: 'a', url: badUrl },
                { text: { type: 'plain_text', text: 'B' }, value: 'b' }
              ]
            }
          ]
        }
      ]
    };
    let exitCode = 0;
    let parsed = null;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(badOvUrlPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      exitCode = err.status;
      parsed = JSON.parse(err.stdout);
    }
    assert.equal(exitCode, 2, `expected exit 2 for overflow url=${JSON.stringify(badUrl)}`);
    assert.equal(parsed.valid, false);
    assert.ok(parsed.errors.some((e) => e.code === 'INVALID_OPTION_URL'));
  }

  const goodOvUrlPayload = {
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'overflow',
            action_id: 'ov_good_url',
            options: [
              { text: { type: 'plain_text', text: 'Docs' }, value: 'docs', url: 'https://example.com' },
              { text: { type: 'plain_text', text: 'Mail' }, value: 'mail', url: 'mailto:ops@example.com' }
            ]
          }
        ]
      }
    ]
  };
  const goodOvReport = validatePayload(goodOvUrlPayload);
  assert.equal(goodOvReport.valid, true);
  assert.equal((renderPayload(goodOvUrlPayload).match(/<a class="sk-overflow-item"/g) || []).length, 2);

  let badBtnExit = 0;
  let badBtnParsed = null;
  try {
    execFileSync(process.execPath, [CLI_PATH], {
      input: JSON.stringify({
        blocks: [
          {
            type: 'actions',
            elements: [
              {
                type: 'button',
                action_id: 'btn_bad_url',
                text: { type: 'plain_text', text: 'Open' },
                url: 'not-a-url'
              }
            ]
          }
        ]
      }),
      encoding: 'utf8'
    });
  } catch (err) {
    badBtnExit = err.status;
    badBtnParsed = JSON.parse(err.stdout);
  }
  assert.equal(badBtnExit, 2);
  assert.equal(badBtnParsed.valid, false);
  assert.ok(badBtnParsed.errors.some((e) => e.code === 'INVALID_BUTTON_URL'));

  // Duplicate option values are rejected across all option-bearing elements
  for (const elType of ['checkboxes', 'radio_buttons', 'overflow', 'static_select', 'multi_static_select']) {
    const dupPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: elType,
              action_id: `dup_${elType}`,
              options: [
                { text: { type: 'plain_text', text: 'One' }, value: 'same' },
                { text: { type: 'plain_text', text: 'Two' }, value: 'same' }
              ]
            }
          ]
        }
      ]
    };
    let dupExit = 0;
    let dupParsed = null;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(dupPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      dupExit = err.status;
      dupParsed = JSON.parse(err.stdout);
    }
    assert.equal(dupExit, 2, `expected exit 2 for duplicate option values in ${elType}`);
    assert.equal(dupParsed.valid, false);
    assert.ok(
      dupParsed.errors.some(
        (e) =>
          e.code === 'DUPLICATE_OPTION_VALUE' &&
          e.path === '$.blocks[0].elements[0].options[1].value'
      ),
      `missing DUPLICATE_OPTION_VALUE for ${elType}`
    );
  }

  const dupGroupReport = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'static_select',
            action_id: 'dup_groups',
            option_groups: [
              {
                label: { type: 'plain_text', text: 'G1' },
                options: [{ text: { type: 'plain_text', text: 'A' }, value: 'dup' }]
              },
              {
                label: { type: 'plain_text', text: 'G2' },
                options: [{ text: { type: 'plain_text', text: 'B' }, value: 'dup' }]
              }
            ]
          }
        ]
      }
    ]
  });
  assert.equal(dupGroupReport.valid, false);
  assert.ok(
    dupGroupReport.errors.some(
      (e) =>
        e.code === 'DUPLICATE_OPTION_VALUE' &&
        e.path === '$.blocks[0].elements[0].option_groups[1].options[0].value'
    )
  );

  // Nested Markdown images with emphasis stay linear in time and preserve exact counts and order
  const deepEmImgCount = 16000;
  const deepEmImgText = '![*x* '.repeat(deepEmImgCount) + 'leaf' + '](https://e.co)'.repeat(deepEmImgCount);
  const tDeepEmImg = performance.now();
  const deepEmImgMeta = renderStandardMarkdownWithMeta(deepEmImgText);
  const deepEmImgMs = performance.now() - tDeepEmImg;
  assert.equal(deepEmImgMeta.bold, 0);
  assert.equal(deepEmImgMeta.italic, deepEmImgCount);
  assert.equal(deepEmImgMeta.italicSpans[0].text, 'x');
  assert.ok(deepEmImgMeta.singleAsteriskSpans.length > 0);
  assert.equal(countTags(deepEmImgMeta.html, 'a'), 1);
  assert.equal(countTags(deepEmImgMeta.html, 'em'), deepEmImgCount);
  assert.ok(
    deepEmImgMs < 800,
    `Expected linear nested-image emphasis parse under 800ms, took ${deepEmImgMs.toFixed(1)}ms`
  );

  const nestedOrderReport = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '![*first* ![*second*](https://e.co/2) *third*](https://e.co/1)'
      }
    ]
  });
  assert.deepEqual(nestedOrderReport.formatting.italicSamples, ['first', 'second', 'third']);

  // Strict action URL validation and renderer parity across button, overflow, and workflow_button
  for (const badUrl of [
    'https://exa\nmple.com',
    'https://exa\tmple.com',
    'tel:banana',
    'tel:',
    'mailto:',
    'mailto:banana',
    'mailto:?to=banana',
    'https://'
  ]) {
    const badBtnPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: 'btn_strict_bad',
              text: { type: 'plain_text', text: 'Go' },
              url: badUrl
            }
          ]
        }
      ]
    };
    let btnExit = 0;
    let btnParsed = null;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(badBtnPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      btnExit = err.status;
      btnParsed = JSON.parse(err.stdout);
    }
    assert.equal(btnExit, 2, `expected exit 2 for button url=${JSON.stringify(badUrl)}`);
    assert.ok(btnParsed.errors.some((e) => e.code === 'INVALID_BUTTON_URL'));
    const badBtnHtml = renderPayload(badBtnPayload);
    assert.ok(badBtnHtml.includes('<button'), `expected <button for rejected url=${JSON.stringify(badUrl)}`);
    assert.ok(!badBtnHtml.includes('<a class="sk-btn"'), `unexpected <a> for rejected url=${JSON.stringify(badUrl)}`);

    const badOvPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'overflow',
              action_id: 'ov_strict_bad',
              options: [
                { text: { type: 'plain_text', text: 'One' }, value: '1', url: badUrl },
                { text: { type: 'plain_text', text: 'Two' }, value: '2' }
              ]
            }
          ]
        }
      ]
    };
    let ovExit = 0;
    let ovParsed = null;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(badOvPayload),
        encoding: 'utf8'
      });
    } catch (err) {
      ovExit = err.status;
      ovParsed = JSON.parse(err.stdout);
    }
    assert.equal(ovExit, 2, `expected exit 2 for overflow url=${JSON.stringify(badUrl)}`);
    assert.ok(ovParsed.errors.some((e) => e.code === 'INVALID_OPTION_URL'));
    const badOvHtml = renderPayload(badOvPayload);
    assert.ok(!badOvHtml.includes('<a class="sk-overflow-item"'), `unexpected <a> for rejected overflow url=${JSON.stringify(badUrl)}`);
  }

  const wfBadCtrlReport = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'workflow_button',
            action_id: 'wf_ctrl',
            text: { type: 'plain_text', text: 'Run' },
            workflow: { trigger: { url: 'https://exa\nmple.com' } }
          }
        ]
      }
    ]
  });
  assert.equal(wfBadCtrlReport.valid, false);
  assert.ok(wfBadCtrlReport.errors.some((e) => e.code === 'INVALID_WORKFLOW_TRIGGER'));

  for (const goodUrl of [
    'mailto:?to=ops@example.com',
    'mailto:?TO=ops@example.com&subject=Alert',
    'tel:+1-555-123-4567',
    'tel:555-1234;ext=42',
    'https://example.com'
  ]) {
    const goodBtnPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: 'btn_strict_good',
              text: { type: 'plain_text', text: 'Go' },
              url: goodUrl
            }
          ]
        }
      ]
    };
    const goodBtnReport = validatePayload(goodBtnPayload);
    assert.equal(goodBtnReport.valid, true, `expected valid button url=${goodUrl}`);
    const goodBtnHtml = renderPayload(goodBtnPayload);
    assert.ok(goodBtnHtml.includes('<a class="sk-btn" href="'), `expected <a> for button url=${goodUrl}`);

    const goodOvPayload = {
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'overflow',
              action_id: 'ov_strict_good',
              options: [
                { text: { type: 'plain_text', text: 'One' }, value: '1', url: goodUrl },
                { text: { type: 'plain_text', text: 'Two' }, value: '2' }
              ]
            }
          ]
        }
      ]
    };
    const goodOvReport = validatePayload(goodOvPayload);
    assert.equal(goodOvReport.valid, true, `expected valid overflow url=${goodUrl}`);
    const goodOvHtml = renderPayload(goodOvPayload);
    assert.ok(goodOvHtml.includes('<a class="sk-overflow-item" href="'), `expected <a> for overflow url=${goodUrl}`);
  }

  // Multi-select preview honors initial_options and single-select honors initial_option
  const optA = { text: { type: 'plain_text', text: 'A' }, value: 'a' };
  const optB = { text: { type: 'plain_text', text: 'B' }, value: 'b' };
  const optC = { text: { type: 'plain_text', text: 'C' }, value: 'c' };
  const multiSelPayload = {
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_static_select',
            action_id: 'ms_init',
            placeholder: { type: 'plain_text', text: 'Pick items' },
            options: [optA, optB, optC],
            initial_options: [optB]
          }
        ]
      }
    ]
  };
  assert.equal(validatePayload(multiSelPayload).valid, true);
  const multiSelHtml = renderPayload(multiSelPayload);
  assert.ok(multiSelHtml.includes('<option value="b" selected>B</option>'));
  assert.ok(!multiSelHtml.includes('<option value="" disabled selected>'));

  const multiGroupHtml = renderPayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_static_select',
            action_id: 'ms_grp',
            placeholder: { type: 'plain_text', text: 'Pick items' },
            option_groups: [
              { label: { type: 'plain_text', text: 'G1' }, options: [optA, optB] },
              { label: { type: 'plain_text', text: 'G2' }, options: [optC] }
            ],
            initial_options: [optB, optC]
          }
        ]
      }
    ]
  });
  assert.ok(multiGroupHtml.includes('<option value="b" selected>B</option>'));
  assert.ok(multiGroupHtml.includes('<option value="c" selected>C</option>'));
  assert.ok(!multiGroupHtml.includes('<option value="" disabled selected>'));

  for (const initOpts of [undefined, []]) {
    const emptyMultiHtml = renderPayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'multi_static_select',
              action_id: 'ms_empty',
              placeholder: { type: 'plain_text', text: 'Pick items' },
              options: [optA, optB],
              ...(initOpts !== undefined ? { initial_options: initOpts } : {})
            }
          ]
        }
      ]
    });
    assert.ok(emptyMultiHtml.includes('<option value="" disabled selected>Pick items</option>'));
  }

  const singleSelHtml = renderPayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'static_select',
            action_id: 'ss_init',
            placeholder: { type: 'plain_text', text: 'Pick one' },
            options: [optA, optB],
            initial_option: optB
          }
        ]
      }
    ]
  });
  assert.ok(singleSelHtml.includes('<option value="b" selected>B</option>'));
  assert.ok(!singleSelHtml.includes('<option value="" disabled selected>'));

  // Multi-select uses <select multiple> so browsers retain all selected initial_options
  const getSelectedSelectValues = (html) => {
    const selMatch = html.match(/<select\b([^>]*)>([\s\S]*?)<\/select>/);
    assert.ok(selMatch, `expected <select> in ${html}`);
    const isMultiple = /\bmultiple\b/.test(selMatch[1]);
    const selected = [];
    for (const m of selMatch[2].matchAll(/<option\b([^>]*?)>/g)) {
      if (/\bselected\b/.test(m[1])) {
        const vm = m[1].match(/\bvalue="([^"]*)"/);
        selected.push(vm ? vm[1] : '');
      }
    }
    return {
      isMultiple,
      values: isMultiple ? selected : selected.slice(-1)
    };
  };

  assert.deepEqual(getSelectedSelectValues(singleSelHtml), { isMultiple: false, values: ['b'] });
  assert.deepEqual(
    getSelectedSelectValues(
      renderPayload({
        blocks: [
          {
            type: 'actions',
            elements: [
              {
                type: 'multi_static_select',
                action_id: 'ms_flat_2',
                options: [optA, optB, optC],
                initial_options: [optA, optB]
              }
            ]
          }
        ]
      })
    ),
    { isMultiple: true, values: ['a', 'b'] }
  );
  assert.deepEqual(
    getSelectedSelectValues(
      renderPayload({
        blocks: [
          {
            type: 'actions',
            elements: [
              {
                type: 'multi_static_select',
                action_id: 'ms_grp_2',
                option_groups: [
                  { label: { type: 'plain_text', text: 'G1' }, options: [optA, optB] },
                  { label: { type: 'plain_text', text: 'G2' }, options: [optC] }
                ],
                initial_options: [optA, optC]
              }
            ]
          }
        ]
      })
    ),
    { isMultiple: true, values: ['a', 'c'] }
  );
  assert.deepEqual(
    getSelectedSelectValues(
      renderPayload({
        blocks: [
          {
            type: 'actions',
            elements: [
              {
                type: 'multi_external_select',
                action_id: 'ms_ext_2',
                initial_options: [optA, optB]
              }
            ]
          }
        ]
      })
    ),
    { isMultiple: true, values: ['a', 'b'] }
  );

  // mailto: single-decode and strict domain validation on button and overflow
  for (const goodMail of ['mailto:?to=ops%25alerts@example.com', 'mailto:ops%25alerts@example.com']) {
    for (const kind of ['button', 'overflow']) {
      const payload = {
        blocks: [
          {
            type: 'actions',
            elements: [
              kind === 'button'
                ? { type: 'button', action_id: 'm_ok', text: { type: 'plain_text', text: 'Mail' }, url: goodMail }
                : {
                    type: 'overflow',
                    action_id: 'm_ov_ok',
                    options: [
                      { text: { type: 'plain_text', text: 'Mail' }, value: '1', url: goodMail },
                      { text: { type: 'plain_text', text: 'Two' }, value: '2' }
                    ]
                  }
            ]
          }
        ]
      };
      const out = execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(payload),
        encoding: 'utf8'
      });
      assert.equal(JSON.parse(out).valid, true, `expected valid for ${kind} ${goodMail}`);
      assert.ok(renderPayload(payload).includes('<a class="sk-'));
    }
  }

  for (const badMail of [
    'mailto:ops@exa/mple.com',
    'mailto:?to=ops@exa/mple.com',
    'mailto:ops@localhost',
    'mailto:ops@example..com',
    'mailto:.ops@example.com',
    'mailto:ops%ZZ@example.com',
    'mailto:?to=ops%ZZ@example.com'
  ]) {
    for (const kind of ['button', 'overflow']) {
      const payload = {
        blocks: [
          {
            type: 'actions',
            elements: [
              kind === 'button'
                ? { type: 'button', action_id: 'm_bad', text: { type: 'plain_text', text: 'Mail' }, url: badMail }
                : {
                    type: 'overflow',
                    action_id: 'm_ov_bad',
                    options: [
                      { text: { type: 'plain_text', text: 'Mail' }, value: '1', url: badMail },
                      { text: { type: 'plain_text', text: 'Two' }, value: '2' }
                    ]
                  }
            ]
          }
        ]
      };
      let code = 0;
      let parsed = null;
      try {
        execFileSync(process.execPath, [CLI_PATH], {
          input: JSON.stringify(payload),
          encoding: 'utf8'
        });
      } catch (err) {
        code = err.status;
        parsed = JSON.parse(err.stdout);
      }
      assert.equal(code, 2, `expected exit 2 for ${kind} ${badMail}`);
      assert.equal(parsed.valid, false);
      const html = renderPayload(payload);
      assert.ok(html.includes('<button'), `expected <button for ${kind} ${badMail}`);
      assert.ok(!html.includes('<a class="sk-'), `unexpected <a> for ${kind} ${badMail}`);
    }
  }

  // initial_option / initial_options validated against defined options without double-counting formatting
  const runCliExpectExit2 = (payload) => {
    let code = 0;
    let parsed = null;
    try {
      execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(payload),
        encoding: 'utf8'
      });
    } catch (err) {
      code = err.status;
      parsed = JSON.parse(err.stdout);
    }
    assert.equal(code, 2);
    return parsed;
  };

  const ssMiss = runCliExpectExit2({
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'static_select', action_id: 'ss_m', options: [optA, optB], initial_option: optC }]
      }
    ]
  });
  assert.ok(ssMiss.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));

  const ssTextMiss = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'static_select',
            action_id: 'ss_tm',
            options: [optA, optB],
            initial_option: { text: { type: 'plain_text', text: 'Wrong' }, value: 'a' }
          }
        ]
      }
    ]
  });
  assert.ok(ssTextMiss.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));

  const msMiss = runCliExpectExit2({
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'multi_static_select', action_id: 'ms_m', options: [optA, optB], initial_options: [optC] }]
      }
    ]
  });
  assert.ok(msMiss.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));

  const msDup = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'multi_static_select', action_id: 'ms_d', options: [optA, optB], initial_options: [optA, optA] }]
      }
    ]
  });
  assert.ok(msDup.errors.some((e) => e.code === 'DUPLICATE_OPTION_VALUE'));

  const msNonArr = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [{ type: 'multi_static_select', action_id: 'ms_na', options: [optA, optB], initial_options: optA }]
      }
    ]
  });
  assert.ok(msNonArr.errors.some((e) => e.code === 'INVALID_INITIAL_OPTIONS'));

  const msTooMany = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_static_select',
            action_id: 'ms_max',
            max_selected_items: 1,
            options: [optA, optB],
            initial_options: [optA, optB]
          }
        ]
      }
    ]
  });
  assert.ok(msTooMany.errors.some((e) => e.code === 'TOO_MANY_INITIAL_OPTIONS'));

  const grpOk = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'static_select',
            action_id: 'sg_ok_init',
            option_groups: [{ label: { type: 'plain_text', text: 'G1' }, options: [optA, optB] }],
            initial_option: optB
          },
          {
            type: 'multi_static_select',
            action_id: 'msg_ok_init',
            option_groups: [{ label: { type: 'plain_text', text: 'G1' }, options: [optA, optB] }],
            initial_options: [optA, optB]
          }
        ]
      }
    ]
  });
  assert.equal(grpOk.valid, true);

  const grpBad = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'static_select',
            action_id: 'sg_bad_init',
            option_groups: [{ label: { type: 'plain_text', text: 'G1' }, options: [optA] }],
            initial_option: optC
          },
          {
            type: 'multi_static_select',
            action_id: 'msg_bad_init',
            option_groups: [{ label: { type: 'plain_text', text: 'G1' }, options: [optA] }],
            initial_options: [optC]
          }
        ]
      }
    ]
  });
  assert.equal(grpBad.errors.filter((e) => e.code === 'INVALID_INITIAL_OPTION').length, 2);

  const mdOptA = { text: { type: 'mrkdwn', text: '*Alpha*' }, value: 'a' };
  const mdOptB = { text: { type: 'mrkdwn', text: '_Beta_' }, value: 'b' };
  const choiceInitOk = {
    blocks: [
      {
        type: 'actions',
        elements: [
          { type: 'radio_buttons', action_id: 'rb_init', options: [mdOptA, mdOptB], initial_option: mdOptA },
          { type: 'checkboxes', action_id: 'cb_init', options: [mdOptA, mdOptB], initial_options: [mdOptA, mdOptB] }
        ]
      }
    ]
  };
  const choiceInitOkReport = validatePayload(choiceInitOk);
  assert.equal(choiceInitOkReport.valid, true);
  assert.equal(choiceInitOkReport.formatting.bold, 2);
  assert.equal(choiceInitOkReport.formatting.italic, 2);
  assert.equal(countTags(renderPayload(choiceInitOk), 'strong'), 2);
  assert.equal(countTags(renderPayload(choiceInitOk), 'em'), 2);

  const choiceInitBad = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          { type: 'radio_buttons', action_id: 'rb_bad_init', options: [mdOptA], initial_option: mdOptB },
          { type: 'checkboxes', action_id: 'cb_bad_init', options: [mdOptA], initial_options: [mdOptB] }
        ]
      }
    ]
  });
  assert.equal(choiceInitBad.errors.filter((e) => e.code === 'INVALID_INITIAL_OPTION').length, 2);

  // mailto: preserves literal "+" per RFC 6068 and rejects authority syntax on mailto:/tel:
  for (const goodPlus of ['mailto:?to=ops+alerts@example.com', 'mailto:ops+alerts@example.com']) {
    for (const kind of ['button', 'overflow']) {
      const payload = {
        blocks: [
          {
            type: 'actions',
            elements: [
              kind === 'button'
                ? { type: 'button', action_id: 'mp_ok', text: { type: 'plain_text', text: 'Mail' }, url: goodPlus }
                : {
                    type: 'overflow',
                    action_id: 'mp_ov_ok',
                    options: [
                      { text: { type: 'plain_text', text: 'Mail' }, value: '1', url: goodPlus },
                      { text: { type: 'plain_text', text: 'Two' }, value: '2' }
                    ]
                  }
            ]
          }
        ]
      };
      const out = execFileSync(process.execPath, [CLI_PATH], {
        input: JSON.stringify(payload),
        encoding: 'utf8'
      });
      assert.equal(JSON.parse(out).valid, true, `expected valid for ${kind} ${goodPlus}`);
      assert.ok(renderPayload(payload).includes('<a class="sk-'));
    }
  }

  for (const badAuth of [
    'mailto://example.com/ops@example.com',
    'mailto://ops@example.com',
    'mailto:?to=ops@example.com#frag',
    'tel://+15551234567'
  ]) {
    for (const kind of ['button', 'overflow']) {
      const payload = {
        blocks: [
          {
            type: 'actions',
            elements: [
              kind === 'button'
                ? { type: 'button', action_id: 'ma_bad', text: { type: 'plain_text', text: 'Open' }, url: badAuth }
                : {
                    type: 'overflow',
                    action_id: 'ma_ov_bad',
                    options: [
                      { text: { type: 'plain_text', text: 'Open' }, value: '1', url: badAuth },
                      { text: { type: 'plain_text', text: 'Two' }, value: '2' }
                    ]
                  }
            ]
          }
        ]
      };
      const parsed = runCliExpectExit2(payload);
      assert.equal(parsed.valid, false);
      const html = renderPayload(payload);
      assert.ok(html.includes('<button'), `expected <button for ${kind} ${badAuth}`);
      assert.ok(!html.includes('<a class="sk-'), `unexpected <a> for ${kind} ${badAuth}`);
    }
  }

  // max_selected_items must be an integer >= 1 across multi-select types
  for (const elType of ['multi_static_select', 'multi_external_select']) {
    for (const badMax of [0, -1, 1.5, '1', null]) {
      const el = {
        type: elType,
        action_id: `bad_max_${elType}`,
        max_selected_items: badMax,
        ...(elType === 'multi_static_select' ? { options: [optA], initial_options: [optA] } : {})
      };
      const parsed = runCliExpectExit2({
        blocks: [{ type: 'actions', elements: [el] }]
      });
      assert.ok(
        parsed.errors.some(
          (e) =>
            e.code === 'INVALID_MAX_SELECTED_ITEMS' &&
            e.path === '$.blocks[0].elements[0].max_selected_items'
        ),
        `expected INVALID_MAX_SELECTED_ITEMS for ${elType} max_selected_items=${JSON.stringify(badMax)}`
      );
    }
  }
  assert.equal(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'multi_static_select',
              action_id: 'ok_max',
              max_selected_items: 1,
              options: [optA, optB],
              initial_options: [optA]
            }
          ]
        }
      ]
    }).valid,
    true
  );

  // Initial-option matching checks emoji, verbatim, and description exactly
  const descOpt1 = {
    text: { type: 'plain_text', text: 'A' },
    description: { type: 'plain_text', text: 'First' },
    value: 'a'
  };
  const descOpt2 = {
    text: { type: 'plain_text', text: 'A' },
    description: { type: 'plain_text', text: 'Second' },
    value: 'a'
  };
  const descOptNone = { text: { type: 'plain_text', text: 'A' }, value: 'a' };
  for (const badInit of [descOpt2, descOptNone]) {
    const parsedMs = runCliExpectExit2({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'multi_static_select',
              action_id: 'ms_desc_mm',
              options: [descOpt1],
              initial_options: [badInit]
            }
          ]
        }
      ]
    });
    assert.ok(parsedMs.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));
    const parsedSs = runCliExpectExit2({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'static_select',
              action_id: 'ss_desc_mm',
              options: [descOpt1],
              initial_option: badInit
            }
          ]
        }
      ]
    });
    assert.ok(parsedSs.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));
  }
  assert.equal(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'static_select',
              action_id: 'ss_desc_ok',
              options: [descOpt1],
              initial_option: descOpt1
            }
          ]
        }
      ]
    }).valid,
    true
  );

  const emojiOpt = { text: { type: 'plain_text', text: 'A', emoji: true }, value: 'a' };
  for (const badEmojiInit of [
    { text: { type: 'plain_text', text: 'A', emoji: false }, value: 'a' },
    { text: { type: 'plain_text', text: 'A' }, value: 'a' }
  ]) {
    const r = validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'static_select',
              action_id: 'ss_emoji_mm',
              options: [emojiOpt],
              initial_option: badEmojiInit
            }
          ]
        }
      ]
    });
    assert.ok(r.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));
  }

  const verbOpt = { text: { type: 'mrkdwn', text: '*A*', verbatim: true }, value: 'a' };
  for (const badVerbInit of [
    { text: { type: 'mrkdwn', text: '*A*', verbatim: false }, value: 'a' },
    { text: { type: 'mrkdwn', text: '*A*' }, value: 'a' }
  ]) {
    const r = validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            { type: 'checkboxes', action_id: 'cb_verb_mm', options: [verbOpt], initial_options: [badVerbInit] },
            { type: 'radio_buttons', action_id: 'rb_verb_mm', options: [verbOpt], initial_option: badVerbInit }
          ]
        }
      ]
    });
    assert.equal(r.errors.filter((e) => e.code === 'INVALID_INITIAL_OPTION').length, 2);
  }
  const verbOk = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          { type: 'checkboxes', action_id: 'cb_verb_ok', options: [verbOpt], initial_options: [verbOpt] },
          { type: 'radio_buttons', action_id: 'rb_verb_ok', options: [verbOpt], initial_option: verbOpt }
        ]
      }
    ]
  });
  assert.equal(verbOk.valid, true);
  assert.equal(verbOk.formatting.bold, 2);

  const cbDescMm = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'checkboxes',
            action_id: 'cb_desc_mm',
            options: [
              {
                text: { type: 'mrkdwn', text: '*A*' },
                description: { type: 'mrkdwn', text: '_First_' },
                value: 'a'
              }
            ],
            initial_options: [
              {
                text: { type: 'mrkdwn', text: '*A*' },
                description: { type: 'mrkdwn', text: '_Second_' },
                value: 'a'
              }
            ]
          }
        ]
      }
    ]
  });
  assert.ok(cbDescMm.errors.some((e) => e.code === 'INVALID_INITIAL_OPTION'));

  // Schemeless-authority HTTP(S) and empty ?/# delimiters rejected across validator and renderer
  for (const badActionUrl of [
    'https:example.com',
    'http:example.com',
    'https:/example.com',
    'https:///example.com',
    'https:\\example.com',
    'mailto:?to=ops@example.com#',
    'mailto:ops@example.com?',
    'mailto:?to=ops@example.com&',
    'tel:+15551234567?',
    'tel:+15551234567#'
  ]) {
    for (const kind of ['button', 'overflow']) {
      const payload = {
        blocks: [
          {
            type: 'actions',
            elements: [
              kind === 'button'
                ? { type: 'button', action_id: 'rel_bad', text: { type: 'plain_text', text: 'Open' }, url: badActionUrl }
                : {
                    type: 'overflow',
                    action_id: 'rel_ov_bad',
                    options: [
                      { text: { type: 'plain_text', text: 'Open' }, value: '1', url: badActionUrl },
                      { text: { type: 'plain_text', text: 'Two' }, value: '2' }
                    ]
                  }
            ]
          }
        ]
      };
      const parsed = runCliExpectExit2(payload);
      assert.equal(parsed.valid, false);
      assert.ok(
        parsed.errors.some(
          (e) => e.code === (kind === 'button' ? 'INVALID_BUTTON_URL' : 'INVALID_OPTION_URL')
        ),
        `expected URL error for ${kind} ${badActionUrl}`
      );
      const html = renderPayload(payload);
      assert.ok(html.includes('<button'), `expected <button for ${kind} ${badActionUrl}`);
      assert.ok(!html.includes('<a class="sk-'), `unexpected <a> for ${kind} ${badActionUrl}`);
    }
  }
  const wfRelBad = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'workflow_button',
            action_id: 'wf_rel_bad',
            text: { type: 'plain_text', text: 'Run' },
            workflow: { trigger: { url: 'https:example.com' } }
          }
        ]
      }
    ]
  });
  assert.ok(wfRelBad.errors.some((e) => e.code === 'INVALID_WORKFLOW_TRIGGER'));

  // External select and entity select initial defaults & max_selected_items enforcement
  const extTooMany = runCliExpectExit2({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_external_select',
            action_id: 'ext_max',
            max_selected_items: 1,
            initial_options: [optA, optB]
          }
        ]
      }
    ]
  });
  assert.ok(extTooMany.errors.some((e) => e.code === 'TOO_MANY_INITIAL_OPTIONS'));

  const extNullVal = runCliExpectExit2({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_external_select',
            action_id: 'ext_null',
            initial_options: [{ text: { type: 'plain_text', text: 'A' }, value: null }]
          }
        ]
      }
    ]
  });
  assert.ok(extNullVal.errors.some((e) => e.code === 'INVALID_OPTION_VALUE'));

  const extDup = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_external_select',
            action_id: 'ext_dup',
            initial_options: [optA, optA]
          }
        ]
      }
    ]
  });
  assert.ok(extDup.errors.some((e) => e.code === 'DUPLICATE_OPTION_VALUE'));

  assert.equal(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'multi_external_select',
              action_id: 'ext_ok',
              max_selected_items: 2,
              initial_options: [optA, optB]
            }
          ]
        }
      ]
    }).valid,
    true
  );

  assert.ok(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [
            {
              type: 'external_select',
              action_id: 'es_null',
              initial_option: { text: { type: 'plain_text', text: 'A' }, value: null }
            }
          ]
        }
      ]
    }).errors.some((e) => e.code === 'INVALID_OPTION_VALUE')
  );
  assert.equal(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [{ type: 'external_select', action_id: 'es_ok', initial_option: optA }]
        }
      ]
    }).valid,
    true
  );

  const usersTooMany = validatePayload({
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'multi_users_select',
            action_id: 'mu_max',
            max_selected_items: 1,
            initial_users: ['U1', 'U2']
          }
        ]
      }
    ]
  });
  assert.ok(usersTooMany.errors.some((e) => e.code === 'TOO_MANY_INITIAL_OPTIONS'));
  assert.ok(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [{ type: 'multi_users_select', action_id: 'mu_dup', initial_users: ['U1', 'U1'] }]
        }
      ]
    }).errors.some((e) => e.code === 'DUPLICATE_OPTION_VALUE')
  );
  assert.ok(
    validatePayload({
      blocks: [
        {
          type: 'actions',
          elements: [{ type: 'multi_users_select', action_id: 'mu_bad', initial_users: [null] }]
        }
      ]
    }).errors.some((e) => e.code === 'INVALID_INITIAL_OPTION')
  );

  // Entity select initial selections render selected IDs without placeholder or sample_1
  for (const [elType, field, id] of [
    ['users_select', 'initial_user', 'U12345678'],
    ['conversations_select', 'initial_conversation', 'D12345678'],
    ['channels_select', 'initial_channel', 'C12345678']
  ]) {
    const payload = {
      blocks: [{ type: 'actions', elements: [{ type: elType, action_id: `es_${elType}`, [field]: id }] }]
    };
    assert.equal(validatePayload(payload).valid, true);
    const html = renderPayload(payload);
    assert.deepEqual(getSelectedSelectValues(html), { isMultiple: false, values: [id] });
    assert.ok(!html.includes('sample_1'));
    assert.ok(!html.includes('<option value="" disabled selected>'));
  }
  for (const [elType, field, ids] of [
    ['multi_users_select', 'initial_users', ['U1', 'U2']],
    ['multi_conversations_select', 'initial_conversations', ['D1', 'D2']],
    ['multi_channels_select', 'initial_channels', ['C1', 'C2']]
  ]) {
    const payload = {
      blocks: [{ type: 'actions', elements: [{ type: elType, action_id: `em_${elType}`, [field]: ids }] }]
    };
    assert.equal(validatePayload(payload).valid, true);
    const html = renderPayload(payload);
    assert.deepEqual(getSelectedSelectValues(html), { isMultiple: true, values: ids });
    assert.ok(!html.includes('sample_1'));
    assert.ok(!html.includes('<option value="" disabled selected>'));
  }
  const emptyUserSelHtml = renderPayload({
    blocks: [{ type: 'actions', elements: [{ type: 'users_select', action_id: 'eu_empty' }] }]
  });
  assert.ok(emptyUserSelHtml.includes('<option value="" disabled selected>Select a user</option>'));
  assert.ok(emptyUserSelHtml.includes('value="sample_1"'));

  // workflow_button renders from workflow.trigger.url and ignores top-level url
  const wfUrlPayload = {
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'workflow_button',
            action_id: 'wf_trigger_url',
            text: { type: 'plain_text', text: 'Run' },
            url: 'https://example.net/',
            workflow: { trigger: { url: 'https://example.com/trigger' } }
          }
        ]
      }
    ]
  };
  const wfUrlHtml = renderPayload(wfUrlPayload);
  assert.ok(wfUrlHtml.includes('<a class="sk-btn" href="https://example.com/trigger"'));
  assert.ok(!wfUrlHtml.includes('https://example.net/'));

  const wfBadTriggerPayload = {
    blocks: [
      {
        type: 'actions',
        elements: [
          {
            type: 'workflow_button',
            action_id: 'wf_bad_trigger_url',
            text: { type: 'plain_text', text: 'Run' },
            url: 'https://example.net/',
            workflow: { trigger: { url: 'not-a-url' } }
          }
        ]
      }
    ]
  };
  assert.ok(validatePayload(wfBadTriggerPayload).errors.some((e) => e.code === 'INVALID_WORKFLOW_TRIGGER'));
  const wfBadTriggerHtml = renderPayload(wfBadTriggerPayload);
  assert.ok(wfBadTriggerHtml.includes('<button type="button"'));
  assert.ok(!wfBadTriggerHtml.includes('<a class="sk-btn"'));
  assert.ok(!wfBadTriggerHtml.includes('example.net'));

  // Markdown tables preserve column alignments across top-level and deep-quoted tables
  const alignedTableReport = validatePayload({
    blocks: [
      {
        type: 'markdown',
        text: '| Left | Center | Right | Default |\n| :--- | :---: | ---: | --- |\n| **L** | *C* | R | D |'
      }
    ]
  });
  const alignedTableHtml = renderPayload(alignedTableReport.payload);
  assert.ok(alignedTableHtml.includes('<th style="text-align:left">Left</th>'));
  assert.ok(alignedTableHtml.includes('<th style="text-align:center">Center</th>'));
  assert.ok(alignedTableHtml.includes('<th style="text-align:right">Right</th>'));
  assert.ok(alignedTableHtml.includes('<th>Default</th>'));
  assert.ok(alignedTableHtml.includes('<td style="text-align:left"><strong>L</strong></td>'));
  assert.ok(alignedTableHtml.includes('<td style="text-align:center"><em>C</em></td>'));
  assert.ok(alignedTableHtml.includes('<td style="text-align:right">R</td>'));
  assert.ok(alignedTableHtml.includes('<td>D</td>'));
  assert.deepEqual(alignedTableReport.formatting, { bold: 1, italic: 1, italicSamples: ['C'] });
  assert.ok(alignedTableReport.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));

  const q9Align = '> '.repeat(9);
  const deepAlignedHtml = renderPayload({
    blocks: [
      {
        type: 'markdown',
        text: `${q9Align}| L | R |\n${q9Align}| :--- | ---: |\n${q9Align}| a | b |`
      }
    ]
  });
  assert.ok(deepAlignedHtml.includes('<th style="text-align:left">L</th>'));
  assert.ok(deepAlignedHtml.includes('<th style="text-align:right">R</th>'));
  assert.ok(deepAlignedHtml.includes('<td style="text-align:left">a</td>'));
  assert.ok(deepAlignedHtml.includes('<td style="text-align:right">b</td>'));

  // Oversized 100k-line Markdown block rejects immediately without rendering emphasis
  const hugeMdPayload = {
    blocks: [{ type: 'markdown', text: '**term** _description_\n'.repeat(100_000) }]
  };
  const tHugeMdVal = performance.now();
  const hugeMdReport = validatePayload(hugeMdPayload);
  const hugeMdValMs = performance.now() - tHugeMdVal;
  assert.equal(hugeMdReport.valid, false);
  assert.ok(hugeMdReport.errors.some((e) => e.code === 'TEXT_TOO_LONG'));
  assert.deepEqual(hugeMdReport.formatting, { bold: 0, italic: 0, italicSamples: [] });
  assert.equal(hugeMdReport.warnings.length, 0);
  assert.ok(hugeMdValMs < 100, `Expected oversized markdown validate < 100ms, took ${hugeMdValMs.toFixed(1)}ms`);

  const tHugeMdRen = performance.now();
  const hugeMdHtml = renderPayload(hugeMdPayload);
  const hugeMdRenMs = performance.now() - tHugeMdRen;
  assert.equal(countTags(hugeMdHtml, 'strong'), 0);
  assert.equal(countTags(hugeMdHtml, 'em'), 0);
  assert.ok(hugeMdRenMs < 100, `Expected oversized markdown render < 100ms, took ${hugeMdRenMs.toFixed(1)}ms`);

  // Padded Markdown table cells preserve column alignments (small and large tables)
  const padded2Html = renderPayload({
    blocks: [{ type: 'markdown', text: '| L | R |\n| :--- | ---: |\n| x |' }]
  });
  assert.ok(padded2Html.includes('<td style="text-align:left">x</td><td style="text-align:right"></td>'));

  const padded4Html = renderPayload({
    blocks: [{ type: 'markdown', text: '| L | C | R | D |\n| :--- | :---: | ---: | --- |\n| x |' }]
  });
  assert.ok(
    padded4Html.includes(
      '<td style="text-align:left">x</td><td style="text-align:center"></td><td style="text-align:right"></td><td></td>'
    )
  );

  const wideRightTable = [
    Array.from({ length: 800 }, (_, c) => `H${c}`).join(' | '),
    Array.from({ length: 800 }, () => '---:').join(' | '),
    ...Array.from({ length: 800 }, () => 'x')
  ].join('\n');
  const wideRightHtml = renderStandardMarkdownWithMeta(wideRightTable).html;
  assert.ok(wideRightHtml.includes('<td colspan="799" style="text-align:right"></td>'));

  // Tall valid 17-column table (501 rows) keeps full 17-column padding on the final row
  const countRowCols = (rowHtml) => {
    let total = 0;
    for (const m of rowHtml.matchAll(/<td\b([^>]*)>/g)) {
      const spanMatch = m[1].match(/\bcolspan="(\d+)"/);
      total += spanMatch ? Number(spanMatch[1]) : 1;
    }
    return total;
  };
  const tall17Table = [
    Array.from({ length: 17 }, (_, c) => `H${c}`).join('|'),
    Array.from({ length: 17 }, (_, c) => (c === 16 ? '-:' : '-')).join('|'),
    ...Array.from({ length: 501 }, () => '|x|')
  ].join('\n');
  const tall17Payload = { blocks: [{ type: 'markdown', text: tall17Table }] };
  assert.equal(validatePayload(tall17Payload).valid, true);
  const tall17Html = renderPayload(tall17Payload);
  const tall17Rows = Array.from(tall17Html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g))[0][1].match(
    /<tr>[\s\S]*?<\/tr>/g
  );
  assert.equal(tall17Rows.length, 501);
  assert.equal(countRowCols(tall17Rows[tall17Rows.length - 1]), 17);

  // Alternating-alignment 800x800 table still spans all 800 columns on its last row cleanly
  const alt800Table = [
    Array.from({ length: 800 }, (_, c) => `H${c}`).join('|'),
    Array.from({ length: 800 }, (_, c) => (c % 2 === 0 ? ':-' : '-:')).join('|'),
    ...Array.from({ length: 800 }, () => 'x')
  ].join('\n');
  const alt800Html = renderStandardMarkdownWithMeta(alt800Table).html;
  const alt800Rows = Array.from(alt800Html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g))[0][1].match(
    /<tr>[\s\S]*?<\/tr>/g
  );
  assert.equal(countRowCols(alt800Rows[alt800Rows.length - 1]), 800);

  // 1,002-column alternating table never emits colspan > 1000 (HTML browser clamp limit)
  const alt1002Table = [
    Array.from({ length: 1002 }, (_, c) => `H${c}`).join('|'),
    Array.from({ length: 1002 }, (_, c) => (c % 2 === 0 ? ':-' : '-:')).join('|'),
    ...Array.from({ length: 12 }, () => '|x|')
  ].join('\n');
  const alt1002Payload = { blocks: [{ type: 'markdown', text: alt1002Table }] };
  assert.equal(validatePayload(alt1002Payload).valid, true);
  const alt1002Html = renderPayload(alt1002Payload);
  for (const m of alt1002Html.matchAll(/\bcolspan="(\d+)"/g)) {
    assert.ok(Number(m[1]) <= 1000, `colspan exceeded HTML limit 1000: ${m[1]}`);
  }
  const alt1002Rows = Array.from(alt1002Html.matchAll(/<tbody>([\s\S]*?)<\/tbody>/g))[0][1].match(
    /<tr>[\s\S]*?<\/tr>/g
  );
  let clampedCols = 0;
  for (const m of alt1002Rows[alt1002Rows.length - 1].matchAll(/<td\b([^>]*)>/g)) {
    const sm = m[1].match(/\bcolspan="(\d+)"/);
    clampedCols += sm ? Math.min(Number(sm[1]), 1000) : 1;
  }
  assert.equal(clampedCols, 1002);

  // decodeHash preserves verbatim raw JSON and full Slack-encoded hashes,
  // and rejects truncated escapes or partially encoded browser-normalized fragments
  await assert.rejects(() => decodeHash('#%7B%22text%22%3A%22Hello%22%7'));
  assert.equal(await decodeHash('#{"text":"Hello"}'), '{"text":"Hello"}');
  assert.equal(await decodeHash('#{"text":"50% done"}'), '{"text":"50% done"}');
  assert.equal(await decodeHash('# {"text":"50% done"}'), ' {"text":"50% done"}');
  assert.equal(
    await decodeHash('#{"text":"https://example.com/a%2Fb"}'),
    '{"text":"https://example.com/a%2Fb"}'
  );
  assert.equal(
    await decodeHash('#{"text":"https://example.com/a%22b"}'),
    '{"text":"https://example.com/a%22b"}'
  );
  assert.equal(
    await decodeHash('#{"text":"https://example.com/a%20b"}'),
    '{"text":"https://example.com/a%20b"}'
  );
  assert.equal(
    await decodeHash(encodeSlackHash({ text: 'https://example.com/a%2Fb' })),
    '{"text":"https://example.com/a%2Fb"}'
  );
  assert.equal(
    await decodeHash(encodeSlackHash({ text: 'https://example.com/a%22b' })),
    '{"text":"https://example.com/a%22b"}'
  );
  assert.equal(
    await decodeHash(encodeSlackHash({ text: 'https://example.com/a%20b' })),
    '{"text":"https://example.com/a%20b"}'
  );
  assert.equal(
    await decodeHash('#' + encodeURIComponent(' {"text":"50% done 🚀"}')),
    ' {"text":"50% done 🚀"}'
  );
  for (const partialHash of [
    '#{%22text%22:%22https://example.com/a%22b%22}',
    '#{%22text%22:%22https://example.com/a%20b%22}',
    '#{%22text%22:%2250%%20done%22}',
    '#%20{%22text%22:%2250%%20done%22}',
    '#%7B%22text%22:%22https://example.com/a%2Fb%22%7D',
    '#%7B%22text%22%3A%22https://example.com/a%2Fb%22%7D'
  ]) {
    await assert.rejects(() => decodeHash(partialHash), /partially encoded/i);
  }

  // Bare URLs expose closing emphasis delimiters before prose and ASCII punctuation (mrkdwn & parse: "none")
  const round87ParseNone = validatePayload({
    text: '*https://example.com/path*—details',
    parse: 'none'
  });
  assert.equal(round87ParseNone.formatting.bold, 1);
  assert.equal(round87ParseNone.formatting.italic, 0);
  const round87ParseNoneHtml = renderPayload(round87ParseNone.payload);
  assert.ok(round87ParseNoneHtml.includes('<strong>https://example.com/path</strong>—details'));
  assert.doesNotMatch(round87ParseNoneHtml, /<a /);

  const round87AutoLink = validatePayload({
    text: '*https://example.com/path*—details'
  });
  assert.equal(round87AutoLink.formatting.bold, 1);
  assert.equal(round87AutoLink.formatting.italic, 0);
  assert.ok(
    renderPayload(round87AutoLink.payload).includes(
      '<strong><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>—details'
    )
  );

  const round87Cases = [
    { text: '*See https://example.com/path*—details', bold: 1, italic: 0, html: '<strong>See <a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>—details' },
    { text: '_https://example.com/path_—details', bold: 0, italic: 1, html: '<em><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></em>—details' },
    { text: '~https://example.com/path~—details', bold: 0, italic: 0, html: '<del><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></del>—details' },
    { text: '*_https://example.com/path_*—details', bold: 1, italic: 1, html: '<strong><em><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></em></strong>—details' },
    { text: '_*https://example.com/path*_—details', bold: 1, italic: 1, html: '<strong><em><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></em></strong>—details' },
    { text: '*_https://example.com/path*—details', bold: 1, italic: 0, html: '<strong>_<a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>—details' },
    { text: '*https://example.com/path*,details', bold: 1, italic: 0, html: '<strong><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>,details' },
    { text: '*https://example.com/path*:rocket:', bold: 1, italic: 0, html: '<strong><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong><span class="sk-emoji" title=":rocket:">🚀</span>' },
    { text: '*https://example.com/path*-details', bold: 1, italic: 0, html: '<strong><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>-details' },
    { text: '(*https://example.com/path*)—details', bold: 1, italic: 0, html: '(<strong><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>)—details' },
    { text: '*bold _https://example.com/path_—details*', bold: 1, italic: 1, html: '<strong>bold <em><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></em>—details</strong>' }
  ];
  for (const tc of round87Cases) {
    const autoReport = validatePayload({ text: tc.text });
    assert.equal(autoReport.formatting.bold, tc.bold, `auto bold: ${tc.text}`);
    assert.equal(autoReport.formatting.italic, tc.italic, `auto italic: ${tc.text}`);
    assert.ok(renderPayload(autoReport.payload).includes(tc.html), `auto html: ${tc.text}`);

    const noneReport = validatePayload({ text: tc.text, parse: 'none' });
    assert.equal(noneReport.formatting.bold, tc.bold, `none bold: ${tc.text}`);
    assert.equal(noneReport.formatting.italic, tc.italic, `none italic: ${tc.text}`);
    assert.doesNotMatch(renderPayload(noneReport.payload), /<a /, `none no-link: ${tc.text}`);
  }

  // Paired bold URLs separated by opening-eligible punctuation produce bold: 2 with clean hrefs
  for (const [text, sep] of [
    ['*https://example.com/a*—*https://example.com/b*', '—'],
    ['*https://example.com/a*-*https://example.com/b*', '-'],
    ['*https://example.com/a*, *https://example.com/b*', ', ']
  ]) {
    const r = validatePayload({ text });
    assert.equal(r.formatting.bold, 2, `paired bold: ${text}`);
    const html = renderPayload(r.payload);
    assert.ok(
      html.includes(
        `<strong><a class="sk-link" href="https://example.com/a" target="_blank" rel="noopener noreferrer">https://example.com/a</a></strong>${sep}<strong><a class="sk-link" href="https://example.com/b" target="_blank" rel="noopener noreferrer">https://example.com/b</a></strong>`
      ),
      `paired html: ${text}`
    );
  }

  // Comma without space does not open Slack bold (*a*,*b* parity)
  const commaPair = validatePayload({ text: '*https://example.com/a*,*https://example.com/b*' });
  assert.equal(commaPair.formatting.bold, 1);
  const commaPairHtml = renderPayload(commaPair.payload);
  assert.ok(
    commaPairHtml.includes(
      '<strong><a class="sk-link" href="https://example.com/a" target="_blank" rel="noopener noreferrer">https://example.com/a</a></strong>,*<a class="sk-link" href="https://example.com/b*"'
    )
  );

  // Preserved anti-regression cases for URL underscores and openerless closers
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const dashEmDash = validatePayload({
      ...base,
      text: '_Read https://example.com/docs_-v2_—details'
    });
    assert.equal(dashEmDash.formatting.italic, 1);
    assert.deepEqual(dashEmDash.formatting.italicSamples, ['Read https://example.com/docs_-v2']);
    if (!parseMode) {
      assert.ok(renderPayload(dashEmDash.payload).includes('href="https://example.com/docs_-v2"'));
    }

    const dashAndMore = validatePayload({
      ...base,
      text: '_Read https://example.com/docs_-v2 and more_'
    });
    assert.equal(dashAndMore.formatting.italic, 1);
    assert.deepEqual(dashAndMore.formatting.italicSamples, [
      'Read https://example.com/docs_-v2 and more'
    ]);
    if (!parseMode) {
      assert.ok(renderPayload(dashAndMore.payload).includes('href="https://example.com/docs_-v2"'));
    }
  }
  assert.equal(validatePayload({ text: 'https://example.com/path*—details' }).formatting.bold, 0);

  // Double-star/tilde lint parity before punctuation
  assert.ok(
    validatePayload({ text: '**https://example.com/path**—details' }).warnings.some(
      (w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'
    )
  );
  assert.ok(
    validatePayload({ text: '~~https://example.com/path~~—details' }).warnings.some(
      (w) => w.code === 'MRKDWN_DOUBLE_TILDE'
    )
  );
  assert.equal(
    validatePayload({ text: 'https://example.com/path**—details' }).warnings.filter(
      (w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'
    ).length,
    0
  );
  assert.equal(
    validatePayload({ text: 'https://example.com/path~~—details' }).warnings.filter(
      (w) => w.code === 'MRKDWN_DOUBLE_TILDE'
    ).length,
    0
  );

  // Linear-time scaling with repeated URLs containing punctuation-adjacent asterisks
  const tUrlScale = performance.now();
  validatePayload({ text: '*' + 'https://example.com/a*-b '.repeat(2000) });
  assert.ok(
    performance.now() - tUrlScale < 500,
    'Expected bare-URL emphasis splitting to remain linear'
  );

  // Round 88 Finding 1: O(N) scaling for adjacent emphasized URLs without spaces
  const tAdjBold = performance.now();
  const adjBoldReport = validatePayload({ text: '*https://example.com/a*—'.repeat(1500) });
  assert.equal(adjBoldReport.formatting.bold, 1500);
  assert.ok(
    performance.now() - tAdjBold < 500,
    'Expected adjacent *url*— scaling to remain linear'
  );

  const tAdjDouble = performance.now();
  const adjDoubleReport = validatePayload({ text: '**https://example.com/a**—'.repeat(1500) });
  assert.ok(adjDoubleReport.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'));
  assert.ok(
    performance.now() - tAdjDouble < 500,
    'Expected adjacent **url**— lint scaling to remain linear'
  );

  const tAdjMix = performance.now();
  validatePayload({ text: '*https://example.com/a*,x-_https://example.com/b_,x-'.repeat(750) });
  assert.ok(
    performance.now() - tAdjMix < 500,
    'Expected mixed adjacent emphasized URL scaling to remain linear'
  );

  // Round 88 Finding 2: unmatched opener cleared by intervening non-closing delimiter
  const unmatchedStar = validatePayload({ text: '*oops*foo https://example.com/releases*—2026' });
  assert.equal(unmatchedStar.formatting.bold, 0);
  assert.ok(
    renderPayload(unmatchedStar.payload).includes('href="https://example.com/releases*—2026"')
  );

  const unmatchedTilde = validatePayload({ text: '~oops~foo https://example.com/releases~—2026' });
  assert.ok(
    renderPayload(unmatchedTilde.payload).includes('href="https://example.com/releases~—2026"')
  );

  const intraUnder = validatePayload({ text: '_oops_foo https://example.com/releases_—2026' });
  assert.equal(intraUnder.formatting.italic, 1);
  assert.ok(renderPayload(intraUnder.payload).includes('href="https://example.com/releases"'));

  const reopenedStar = validatePayload({ text: '*oops *ok https://example.com/releases*—2026' });
  assert.equal(reopenedStar.formatting.bold, 1);
  assert.ok(renderPayload(reopenedStar.payload).includes('href="https://example.com/releases"'));

  // Round 88 Finding 3: multi-punctuation `--` separator between emphasized URLs
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const dashDashBold = validatePayload({
      ...base,
      text: '*https://example.com/a*--*https://example.com/b*'
    });
    assert.equal(dashDashBold.formatting.bold, 2);
    const dashDashBoldHtml = renderPayload(dashDashBold.payload);
    if (!parseMode) {
      assert.ok(
        dashDashBoldHtml.includes(
          '<strong><a class="sk-link" href="https://example.com/a" target="_blank" rel="noopener noreferrer">https://example.com/a</a></strong>--<strong><a class="sk-link" href="https://example.com/b" target="_blank" rel="noopener noreferrer">https://example.com/b</a></strong>'
        )
      );
    } else {
      assert.ok(
        dashDashBoldHtml.includes('<strong>https://example.com/a</strong>--<strong>https://example.com/b</strong>')
      );
    }
  }
  const dashDashItalic = validatePayload({
    text: '_https://example.com/a_--_https://example.com/b_'
  });
  assert.equal(dashDashItalic.formatting.italic, 2);
  assert.ok(
    renderPayload(dashDashItalic.payload).includes(
      '<em><a class="sk-link" href="https://example.com/a" target="_blank" rel="noopener noreferrer">https://example.com/a</a></em>--<em><a class="sk-link" href="https://example.com/b" target="_blank" rel="noopener noreferrer">https://example.com/b</a></em>'
    )
  );

  // Round 88 Finding 4: nested italic/strike closers inside *_ / *~
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const nestedItalic = validatePayload({
      ...base,
      text: '*_https://example.com/path_—details*'
    });
    assert.deepEqual(nestedItalic.formatting, {
      bold: 1,
      italic: 1,
      italicSamples: ['https://example.com/path']
    });
    const nestedItalicHtml = renderPayload(nestedItalic.payload);
    if (!parseMode) {
      assert.ok(
        nestedItalicHtml.includes(
          '<strong><em><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></em>—details</strong>'
        )
      );
    } else {
      assert.ok(nestedItalicHtml.includes('<strong><em>https://example.com/path</em>—details</strong>'));
      assert.doesNotMatch(nestedItalicHtml, /<a /);
    }
  }
  const nestedItalicDash = validatePayload({ text: '*_https://example.com/path_-details*' });
  assert.equal(nestedItalicDash.formatting.bold, 1);
  assert.equal(nestedItalicDash.formatting.italic, 1);
  assert.ok(renderPayload(nestedItalicDash.payload).includes('href="https://example.com/path"'));

  const nestedStrike = validatePayload({ text: '*~https://example.com/path~—details*' });
  assert.equal(nestedStrike.formatting.bold, 1);
  assert.ok(
    renderPayload(nestedStrike.payload).includes(
      '<strong><del><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></del>—details</strong>'
    )
  );

  const nestedDocsDash = validatePayload({
    text: '*_Read https://example.com/docs_-v2 and more_*'
  });
  assert.equal(nestedDocsDash.formatting.bold, 1);
  assert.equal(nestedDocsDash.formatting.italic, 1);
  assert.ok(renderPayload(nestedDocsDash.payload).includes('href="https://example.com/docs_-v2"'));

  const quotedBoldUrl = validatePayload({ text: "*'https://example.com/O'Reilly'*—details" });
  assert.equal(quotedBoldUrl.formatting.bold, 1);
  assert.ok(renderPayload(quotedBoldUrl.payload).includes('href="https://example.com/O&#39;Reilly"'));

  // Round 88 Finding 5: maskBareUrlsForLint respects single-marker splits before following syntax
  const lintAfterSingleBold = validatePayload({
    text: '*https://example.com/path*—**Details**'
  });
  assert.equal(lintAfterSingleBold.formatting.bold, 1);
  assert.ok(lintAfterSingleBold.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'));
  assert.ok(
    renderPayload(lintAfterSingleBold.payload).includes(
      '<strong><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></strong>—**Details**'
    )
  );

  const lintAfterSingleBoldLink = validatePayload({
    text: '*https://example.com/path*—[Docs](https://example.com/docs)'
  });
  assert.equal(lintAfterSingleBoldLink.formatting.bold, 1);
  assert.ok(lintAfterSingleBoldLink.warnings.some((w) => w.code === 'MRKDWN_MARKDOWN_LINK'));

  // Round 89 Finding 1: Tier 3 early exit must not truncate URLs containing _-_ or *-*
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const dashUnderUrl = validatePayload({
      ...base,
      text: '_See https://example.com/page_-_draft_ (today)'
    });
    assert.deepEqual(dashUnderUrl.formatting, {
      bold: 0,
      italic: 1,
      italicSamples: ['See https://example.com/page_-_draft']
    });
    if (!parseMode) {
      assert.ok(
        renderPayload(dashUnderUrl.payload).includes('href="https://example.com/page_-_draft"')
      );
    }
  }
  const dashUnderEmDash = validatePayload({
    text: '_See https://example.com/page_-_draft_—details'
  });
  assert.equal(dashUnderEmDash.formatting.italic, 1);
  const dashUnderEmDashHtml = renderPayload(dashUnderEmDash.payload);
  assert.ok(dashUnderEmDashHtml.includes('href="https://example.com/page_-_draft"'));
  assert.ok(dashUnderEmDashHtml.includes('</a></em>—details'));

  const dashStarUrl = validatePayload({
    text: '*See https://example.com/page*-*draft* (today)'
  });
  assert.equal(dashStarUrl.formatting.bold, 1);
  assert.ok(renderPayload(dashStarUrl.payload).includes('href="https://example.com/page*-*draft"'));

  const tAdjWordBetween = performance.now();
  validatePayload({
    text: '*https://example.com/a*,x-*y-https://example.com/b*,x-*y-'.repeat(750)
  });
  assert.ok(
    performance.now() - tAdjWordBetween < 500,
    'Expected scaling with word between opener and URL to remain linear'
  );

  // Round 89 Finding 2: balanced URL (), [], {} prevent splitting emphasis inside containers
  const parenEmDash = validatePayload({ text: '*https://example.com/docs/(a*—b)*' });
  assert.equal(parenEmDash.formatting.bold, 1);
  assert.ok(
    renderPayload(parenEmDash.payload).includes(
      '<strong><a class="sk-link" href="https://example.com/docs/(a*—b)" target="_blank" rel="noopener noreferrer">https://example.com/docs/(a*—b)</a></strong>'
    )
  );
  const parenEmDashAfter = validatePayload({ text: '*https://example.com/docs/(a*—b)*—details' });
  assert.equal(parenEmDashAfter.formatting.bold, 1);
  const parenEmDashAfterHtml = renderPayload(parenEmDashAfter.payload);
  assert.ok(parenEmDashAfterHtml.includes('href="https://example.com/docs/(a*—b)"'));
  assert.ok(parenEmDashAfterHtml.includes('</a></strong>—details'));

  for (const containerUrl of [
    '*https://example.com/docs/[a*—b]*',
    '*https://example.com/docs/{a*—b}*'
  ]) {
    const r = validatePayload({ text: containerUrl });
    assert.equal(r.formatting.bold, 1, containerUrl);
    const inner = containerUrl.slice(1, -1);
    assert.ok(renderPayload(r.payload).includes(`href="${inner}"`), containerUrl);
  }
  const tOpenParenScale = performance.now();
  validatePayload({ text: '*https://example.com/docs/(a*—'.repeat(1500) });
  assert.ok(
    performance.now() - tOpenParenScale < 500,
    'Expected repeated unclosed paren URL emphasis to remain linear'
  );

  // Round 89 Finding 3: adjacent strike + emphasis closers preserve strikethrough and href
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const strikeItalic = validatePayload({
      ...base,
      text: '_~https://example.com/path~_—details'
    });
    assert.equal(strikeItalic.formatting.italic, 1);
    const html = renderPayload(strikeItalic.payload);
    if (!parseMode) {
      assert.ok(
        html.includes(
          '<em><del><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></del></em>—details'
        )
      );
    } else {
      assert.ok(html.includes('<em><del>https://example.com/path</del></em>—details'));
      assert.doesNotMatch(html, /<a /);
    }
  }
  const strikeBold = validatePayload({ text: '*~https://example.com/path~*—details' });
  assert.equal(strikeBold.formatting.bold, 1);
  assert.ok(
    renderPayload(strikeBold.payload).includes(
      '<strong><del><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></del></strong>—details'
    )
  );
  for (const combo of [
    '*_~https://example.com/path~_*—details',
    '_*~https://example.com/path~*_—details'
  ]) {
    const r = validatePayload({ text: combo });
    assert.equal(r.formatting.bold, 1, combo);
    assert.equal(r.formatting.italic, 1, combo);
    assert.ok(
      renderPayload(r.payload).includes(
        '<strong><em><del><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></del></em></strong>—details'
      ),
      combo
    );
  }
  const nestedStrikeOuterBold = validatePayload({
    text: '*_~https://example.com/path~_—details*'
  });
  assert.equal(nestedStrikeOuterBold.formatting.bold, 1);
  assert.equal(nestedStrikeOuterBold.formatting.italic, 1);
  assert.ok(
    renderPayload(nestedStrikeOuterBold.payload).includes(
      '<strong><em><del><a class="sk-link" href="https://example.com/path" target="_blank" rel="noopener noreferrer">https://example.com/path</a></del></em>—details</strong>'
    )
  );
  const literalTildeNoOpener = validatePayload({
    text: '*_https://example.com/path~_—details*'
  });
  assert.equal(literalTildeNoOpener.formatting.bold, 1);
  assert.equal(literalTildeNoOpener.formatting.italic, 1);
  assert.ok(
    renderPayload(literalTildeNoOpener.payload).includes('href="https://example.com/path~"')
  );

  // Round 89 Finding 4: maskBareUrlsForLint strips no-space > and >>> quote prefixes
  for (const quoted of [
    '>*https://example.com/path*—**Details**',
    '>>>*https://example.com/path*—**Details**',
    '>**https://example.com/path**—details'
  ]) {
    const r = validatePayload({ text: quoted });
    assert.ok(
      r.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'),
      `Expected MRKDWN_DOUBLE_ASTERISK for ${quoted}`
    );
  }
  const quotedMdLink = validatePayload({
    text: '>*https://example.com/path*—[Docs](https://example.com/docs)'
  });
  assert.equal(quotedMdLink.formatting.bold, 1);
  assert.ok(quotedMdLink.warnings.some((w) => w.code === 'MRKDWN_MARKDOWN_LINK'));

  // Round 90 Finding 1: embedded URL inside balanced container must not trigger early split
  const nestedRedirect = validatePayload({
    text: '*https://example.com/redirect?dest=(v*—*https://docs.example.org/help)*'
  });
  assert.equal(nestedRedirect.formatting.bold, 1);
  const nestedRedirectHtml = renderPayload(nestedRedirect.payload);
  assert.equal((nestedRedirectHtml.match(/<a /g) || []).length, 1);
  assert.ok(
    nestedRedirectHtml.includes(
      '<strong><a class="sk-link" href="https://example.com/redirect?dest=(v*—*https://docs.example.org/help)" target="_blank" rel="noopener noreferrer">https://example.com/redirect?dest=(v*—*https://docs.example.org/help)</a></strong>'
    )
  );
  const nestedRedirectAfter = validatePayload({
    text: '*https://example.com/redirect?dest=(v*—*https://docs.example.org/help)*—after'
  });
  assert.equal(nestedRedirectAfter.formatting.bold, 1);
  const nestedRedirectAfterHtml = renderPayload(nestedRedirectAfter.payload);
  assert.equal((nestedRedirectAfterHtml.match(/<a /g) || []).length, 1);
  assert.ok(
    nestedRedirectAfterHtml.includes(
      'href="https://example.com/redirect?dest=(v*—*https://docs.example.org/help)"'
    )
  );
  assert.ok(nestedRedirectAfterHtml.includes('</a></strong>—after'));

  // Round 90 Finding 2: 16,000 balanced URL segments remain linear
  const tBalanced = performance.now();
  const bal = validatePayload({
    text: '*https://example.com/' + '(a*—b)/'.repeat(16000) + 'z*'
  });
  assert.equal(bal.formatting.bold, 1);
  assert.ok(
    performance.now() - tBalanced < 500,
    'Expected 16,000 balanced URL segments to remain linear'
  );
  const unbalancedOuterInnerBalanced = validatePayload({
    text: '*https://example.com/docs/((a*—b)*'
  });
  assert.equal(unbalancedOuterInnerBalanced.formatting.bold, 1);
  assert.ok(
    renderPayload(unbalancedOuterInnerBalanced.payload).includes(
      'href="https://example.com/docs/((a*—b)"'
    )
  );

  // Round 90 Finding 3: URL trailing _ or * immediately before combined strike closer
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const urlTrailingUnderStrike = validatePayload({
      ...base,
      text: '_~https://example.com/path_~_—details'
    });
    assert.equal(urlTrailingUnderStrike.formatting.italic, 1);
    const html = renderPayload(urlTrailingUnderStrike.payload);
    if (!parseMode) {
      assert.ok(
        html.includes(
          '<em><del><a class="sk-link" href="https://example.com/path_" target="_blank" rel="noopener noreferrer">https://example.com/path_</a></del></em>—details'
        )
      );
    } else {
      assert.ok(html.includes('<em><del>https://example.com/path_</del></em>—details'));
      assert.doesNotMatch(html, /<a /);
    }
  }
  const urlTrailingStarStrike = validatePayload({
    text: '*~https://example.com/path*~*—details'
  });
  assert.equal(urlTrailingStarStrike.formatting.bold, 1);
  assert.ok(
    renderPayload(urlTrailingStarStrike.payload).includes(
      '<strong><del><a class="sk-link" href="https://example.com/path*" target="_blank" rel="noopener noreferrer">https://example.com/path*</a></del></strong>—details'
    )
  );
  const urlTrailingUnderNestedStrike = validatePayload({
    text: '*_~https://example.com/path_~_*—details'
  });
  assert.equal(urlTrailingUnderNestedStrike.formatting.bold, 1);
  assert.equal(urlTrailingUnderNestedStrike.formatting.italic, 1);
  assert.ok(
    renderPayload(urlTrailingUnderNestedStrike.payload).includes(
      '<strong><em><del><a class="sk-link" href="https://example.com/path_" target="_blank" rel="noopener noreferrer">https://example.com/path_</a></del></em></strong>—details'
    )
  );
  const urlDoubleTildeNoStrike = validatePayload({
    text: '_~https://example.com/path~~_—details'
  });
  assert.equal(urlDoubleTildeNoStrike.formatting.italic, 1);
  assert.ok(
    renderPayload(urlDoubleTildeNoStrike.payload).includes('href="https://example.com/path~~"')
  );

  // Round 90 Finding 4: inline code keeps non-whitespace presence before URL masking
  const inlineCodeNoSpaceUrl = validatePayload({
    text: '>`curl`https://example.com—**Read this**'
  });
  assert.ok(inlineCodeNoSpaceUrl.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'));
  assert.doesNotMatch(renderPayload(inlineCodeNoSpaceUrl.payload), /<a /);

  const inlineCodeSpaceBoldUrl = validatePayload({
    text: '*`foo` https://example.com/path*—**Details**'
  });
  assert.equal(inlineCodeSpaceBoldUrl.formatting.bold, 1);
  assert.ok(inlineCodeSpaceBoldUrl.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'));

  const inlineCodeSpaceSwallows = validatePayload({
    text: '`curl` https://example.com—**Read this**'
  });
  assert.equal(
    inlineCodeSpaceSwallows.warnings.filter((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK').length,
    0
  );
  assert.ok(
    renderPayload(inlineCodeSpaceSwallows.payload).includes(
      'href="https://example.com—**Read"'
    )
  );

  // Round 91 Finding 1: nested balanced URL containers keep firstTier3 early exit O(N)
  const tNested1 = performance.now();
  validatePayload({
    text: '*' + 'https://example.com/a*,x-*word('.repeat(1600) + 'https://example.com/z' + ')'.repeat(1600)
  });
  assert.ok(
    performance.now() - tNested1 < 500,
    'Expected nested word(...) balanced URL containers to remain linear'
  );
  const tNested2 = performance.now();
  validatePayload({
    text: '*' + 'https://example.com/a*,(*'.repeat(1600) + 'https://example.com/z' + ')'.repeat(1600)
  });
  assert.ok(
    performance.now() - tNested2 < 500,
    'Expected nested (* balanced URL containers to remain linear'
  );

  // Round 91 Finding 2: exact active closer suffixes at end of line
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const endStrikeBold = validatePayload({
      ...base,
      text: '*~https://example.com/path*~*'
    });
    assert.equal(endStrikeBold.formatting.bold, 1);
    const html = renderPayload(endStrikeBold.payload);
    if (!parseMode) {
      assert.ok(
        html.includes(
          '<strong><del><a class="sk-link" href="https://example.com/path*" target="_blank" rel="noopener noreferrer">https://example.com/path*</a></del></strong>'
        )
      );
    } else {
      assert.ok(html.includes('<strong><del>https://example.com/path*</del></strong>'));
      assert.doesNotMatch(html, /<a /);
    }
  }
  const endStrikeBoldDot = validatePayload({ text: '*~https://example.com/path*~*.' });
  assert.equal(endStrikeBoldDot.formatting.bold, 1);
  assert.ok(
    renderPayload(endStrikeBoldDot.payload).includes(
      '<strong><del><a class="sk-link" href="https://example.com/path*" target="_blank" rel="noopener noreferrer">https://example.com/path*</a></del></strong>.'
    )
  );
  const endStrikeItalic = validatePayload({ text: '_~https://example.com/path_~_' });
  assert.equal(endStrikeItalic.formatting.italic, 1);
  assert.ok(
    renderPayload(endStrikeItalic.payload).includes(
      '<em><del><a class="sk-link" href="https://example.com/path_" target="_blank" rel="noopener noreferrer">https://example.com/path_</a></del></em>'
    )
  );
  for (const combo of ['*_~https://example.com/path*~_*', '_*~https://example.com/path*~*_']) {
    const r = validatePayload({ text: combo });
    assert.equal(r.formatting.bold, 1, combo);
    assert.equal(r.formatting.italic, 1, combo);
    assert.ok(
      renderPayload(r.payload).includes(
        '<strong><em><del><a class="sk-link" href="https://example.com/path*" target="_blank" rel="noopener noreferrer">https://example.com/path*</a></del></em></strong>'
      ),
      combo
    );
  }
  const unmatchedDoubleStarUrl = validatePayload({ text: '*https://example.com/path**' });
  assert.equal(unmatchedDoubleStarUrl.formatting.bold, 0);
  assert.ok(
    renderPayload(unmatchedDoubleStarUrl.payload).includes('href="https://example.com/path**"')
  );

  // Round 91 Finding 3: code spans and Slack angle tokens act as hard URL boundaries in maskBareUrlsForLint
  const urlCodeEmDashBold = validatePayload({
    text: 'https://example.com`curl`—**Read this**'
  });
  assert.ok(urlCodeEmDashBold.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'));
  const urlCodeEmDashBoldHtml = renderPayload(urlCodeEmDashBold.payload);
  assert.ok(
    urlCodeEmDashBoldHtml.includes(
      'href="https://example.com" target="_blank" rel="noopener noreferrer">https://example.com</a><code class="sk-code">curl</code>—**Read this**'
    )
  );

  for (const text of [
    'https://example.com<https://docs.example.org|Docs>—**Read this**',
    'https://example.com<@U12345>—**Read this**',
    '<https://docs.example.org|Docs>https://example.com—**Read this**'
  ]) {
    const r = validatePayload({ text });
    assert.ok(
      r.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'),
      `Expected MRKDWN_DOUBLE_ASTERISK for ${text}`
    );
  }
  assert.ok(
    validatePayload({ text: 'https://example.com`curl`—[Docs](https://example.com/docs)' }).warnings.some(
      (w) => w.code === 'MRKDWN_MARKDOWN_LINK'
    )
  );
  assert.ok(
    validatePayload({ text: 'https://example.com`curl`—~~old~~' }).warnings.some(
      (w) => w.code === 'MRKDWN_DOUBLE_TILDE'
    )
  );
  assert.equal(
    validatePayload({ text: '<mailto:ops@example.com|**bold**>' }).warnings.filter(
      (w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'
    ).length,
    0
  );

  // Round 92 Finding 1: nested URL inside balanced parens preserves single enclosing bold link
  for (const parseMode of [undefined, 'none']) {
    const base = parseMode ? { parse: parseMode } : {};
    const nestedBalanced = validatePayload({
      ...base,
      text: '*https://example.com/a*,x-(*https://docs.example.org/help)*'
    });
    assert.equal(nestedBalanced.formatting.bold, 1);
    const html = renderPayload(nestedBalanced.payload);
    if (!parseMode) {
      assert.equal((html.match(/<a /g) || []).length, 1);
      assert.ok(
        html.includes(
          '<strong><a class="sk-link" href="https://example.com/a*,x-(*https://docs.example.org/help)" target="_blank" rel="noopener noreferrer">https://example.com/a*,x-(*https://docs.example.org/help)</a></strong>'
        )
      );
    } else {
      assert.ok(
        html.includes(
          '<strong>https://example.com/a*,x-(*https://docs.example.org/help)</strong>'
        )
      );
      assert.doesNotMatch(html, /<a /);
    }
  }
  const tNestedDots = performance.now();
  validatePayload({
    text:
      '*' +
      'https://example.com/a*,(*'.repeat(1600) +
      'https://example.com/z' +
      ')'.repeat(1600) +
      '.'.repeat(1600)
  });
  assert.ok(
    performance.now() - tNestedDots < 500,
    'Expected nested (* URLs with trailing dots to remain linear'
  );

  // Round 92 Finding 2: doubled-delimiter warnings survive adjacent code spans and Slack tokens
  for (const text of [
    '**https://example.com/path**<@U12345>',
    '**https://example.com/path**`curl`'
  ]) {
    const r = validatePayload({
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }]
    });
    assert.ok(
      r.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'),
      `Expected MRKDWN_DOUBLE_ASTERISK for ${text}`
    );
  }
  const tildeCode = validatePayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '~~https://example.com/path~~`curl`' } }]
  });
  assert.ok(tildeCode.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_TILDE'));
  const tildeMention = validatePayload({ text: '~~https://example.com/path~~<@U12345>' });
  assert.ok(tildeMention.warnings.some((w) => w.code === 'MRKDWN_DOUBLE_TILDE'));

  assert.equal(validatePayload({ text: '*https://example.com/path*`curl`' }).formatting.bold, 0);
  assert.equal(validatePayload({ text: '*https://example.com/path*<@U12345>' }).formatting.bold, 0);
  assert.equal(
    validatePayload({ text: 'https://example.com/path**`curl`' }).warnings.filter(
      (w) => w.code === 'MRKDWN_DOUBLE_ASTERISK'
    ).length,
    0
  );

  // Round 93: apostrophe, smart-quote, and authority-phase nested URLs jump matched containers cleanly
  const r93Exact = "*'" + "https://x.co/a*,(*'".repeat(1600) + 'https://x.co/z' + ')'.repeat(1600);
  const tR93Exact = performance.now();
  const r93ExactReport = validatePayload({ text: r93Exact });
  renderPayload(r93ExactReport.payload);
  assert.ok(
    performance.now() - tR93Exact < 500,
    'Expected apostrophe-prefixed nested URLs to validate and render linearly'
  );

  for (const [label, sample] of [
    ['smart quote', '*“' + 'https://x.co/a*,(*“'.repeat(1600) + 'https://x.co/z' + ')'.repeat(1600)],
    ['apostrophe prior close', "*'" + "https://x.co/a*,x'.(*'".repeat(1600) + 'https://x.co/z' + ')'.repeat(1600)],
    ['authority parens', '*' + 'https://x*,(*'.repeat(1600) + 'https://z' + ')'.repeat(1600)]
  ]) {
    const t = performance.now();
    validatePayload({ text: sample });
    assert.ok(performance.now() - t < 500, `Expected ${label} nested URLs to remain linear`);
  }

  const smartQuoteBalanced = validatePayload({ text: '*“https://example.com/docs/(a*—b)”*' });
  assert.equal(smartQuoteBalanced.formatting.bold, 1);
  assert.ok(
    renderPayload(smartQuoteBalanced.payload).includes('href="https://example.com/docs/(a*—b)"')
  );

  const smartQuoteCloseInside = validatePayload({ text: '*“https://example.com/docs/(a”*—details)' });
  assert.equal(smartQuoteCloseInside.formatting.bold, 1);
  const smartQuoteCloseInsideHtml = renderPayload(smartQuoteCloseInside.payload);
  assert.ok(smartQuoteCloseInsideHtml.includes('href="https://example.com/docs/(a"'));
  assert.ok(smartQuoteCloseInsideHtml.includes('>https://example.com/docs/(a</a>”'));

  // Round 94 Finding 1: crossed containers are not jumped so outer closing brackets still stop the URL
  for (const [plain, wrapped, expectedHref] of [
    [
      '[https://example.com/api(foo]bar)',
      '*[https://example.com/api(foo]bar)*',
      'https://example.com/api(foo'
    ],
    [
      '[https://example.com/api(foo]bar)',
      '[*https://example.com/api(foo]bar)*',
      'https://example.com/api(foo'
    ],
    [
      '(https://example.com/api[foo)bar]',
      '*(https://example.com/api[foo)bar]*',
      'https://example.com/api[foo'
    ],
    [
      '{https://example.com/api(foo}bar)',
      '*{https://example.com/api(foo}bar)*',
      'https://example.com/api(foo'
    ],
    [
      '[https://example.com/api(foo[bar)baz]',
      '*[https://example.com/api(foo[bar)baz]*',
      'https://example.com/api(foo[bar)baz]'
    ]
  ]) {
    assert.ok(
      renderMrkdwn(plain).includes(`href="${expectedHref}"`),
      `Expected plain ${plain} to link to ${expectedHref}`
    );
    const wrappedReport = validatePayload({ text: wrapped });
    assert.equal(wrappedReport.formatting.bold, 1, `Expected bold=1 for ${wrapped}`);
    assert.ok(
      renderMrkdwn(wrapped).includes(`href="${expectedHref}"`),
      `Expected wrapped ${wrapped} to link to ${expectedHref}`
    );
  }
  const crossedSplit = validatePayload({ text: '*[https://example.com/api(foo*—bar]baz)*' });
  assert.equal(crossedSplit.formatting.bold, 1);
  const crossedSplitHtml = renderMrkdwn('*[https://example.com/api(foo*—bar]baz)*');
  assert.ok(
    crossedSplitHtml.includes(
      '<strong>[<a class="sk-link" href="https://example.com/api(foo" target="_blank" rel="noopener noreferrer">https://example.com/api(foo</a></strong>—bar]baz)*'
    )
  );
  const r94CrossedScale = '[*' + 'https://x.co/a*,(*'.repeat(1600) + ']https://x.co/z' + ')'.repeat(1600);
  const tR94Crossed = performance.now();
  validatePayload({ text: r94CrossedScale });
  assert.ok(
    performance.now() - tR94Crossed < 500,
    'Expected crossed bracket nested URLs to remain linear'
  );

  // Round 94 Finding 2: Markdown link destinations and titles unescape entities and escapes in one order
  for (const [mdText, expectedSubstr, forbiddenSubstr] of [
    [
      '[open](https://example.com/?q=\\&quot;)',
      'href="https://example.com/?q=&amp;quot;"',
      'href="https://example.com/?q=&quot;"'
    ],
    [
      '[open](https://example.com "literal \\&lt;")',
      'title="literal &amp;lt;"',
      'title="literal &lt;"'
    ],
    [
      '[open](https://example.com "literal \\&quot;")',
      'title="literal &amp;quot;"',
      'title="literal &quot;"'
    ],
    [
      '[open](https://example.com "say \\"hi\\"")',
      'title="say &quot;hi&quot;"',
      null
    ],
    [
      '[open](https://example.com/?a=1&b=2)',
      'href="https://example.com/?a=1&amp;b=2"',
      null
    ],
    [
      '[open](<https://example.com/?a=\\<b\\>>)',
      'href="https://example.com/?a=&lt;b&gt;"',
      null
    ],
    [
      '[open](https://example.com/?q=\\\\&quot;)',
      'href="https://example.com/?q=\\&quot;"',
      'href="https://example.com/?q=\\&amp;quot;"'
    ],
    [
      '[open](https://example.com/?q=\\\\\\&quot;)',
      'href="https://example.com/?q=\\&amp;quot;"',
      null
    ]
  ]) {
    const mdPayload = { blocks: [{ type: 'markdown', text: mdText }] };
    const mdReport = validatePayload(mdPayload);
    const mdHtml = renderPayload(mdReport.payload);
    assert.ok(mdHtml.includes(expectedSubstr), `Expected ${mdText} to include ${expectedSubstr}, got ${mdHtml}`);
    if (forbiddenSubstr) {
      assert.ok(
        !mdHtml.includes(forbiddenSubstr),
        `Expected ${mdText} not to include ${forbiddenSubstr}, got ${mdHtml}`
      );
    }
  }

  // Round 95 Finding 1: escaped brackets and code spans inside bare URLs within Markdown link labels
  for (const labelText of [
    '[see https://example.com/a\\[](https://example.org "*title*")',
    '[see https://example.com/a\\]b](https://example.org "*title*")',
    '[see https://example.com/a\\\\](https://example.org "*title*")',
    '[see https://example.com/a`[`b](https://example.org "*title*")'
  ]) {
    const report = validatePayload({ blocks: [{ type: 'markdown', text: labelText }] });
    assert.equal(report.formatting.italic, 0, `Expected italic=0 for ${labelText}`);
    assert.ok(
      !report.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${labelText}`
    );
    const html = renderPayload(report.payload);
    assert.ok(
      html.includes('href="https://example.org" title="*title*"'),
      `Expected link+title for ${labelText}, got ${html}`
    );
  }
  const escapedCloserReport = validatePayload({
    blocks: [{ type: 'markdown', text: '[see https://example.com/a\\](https://example.org "*title*")' }]
  });
  assert.ok(
    !renderPayload(escapedCloserReport.payload).includes('href="https://example.org" title="*title*"'),
    'Expected escaped closing bracket not to form a Markdown link'
  );
  const queryBracketLink = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://example.com/?q=[*draft*](https://other.test)' }]
  });
  assert.equal(queryBracketLink.formatting.italic, 0);
  assert.ok(!queryBracketLink.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(!renderPayload(queryBracketLink.payload).includes('href="https://other.test"'));

  // Round 95 Finding 2: unescaped vs backslash-escaped HTML entities and numeric refs in Markdown links
  for (const [mdText, expectedSubstr, forbiddenSubstr] of [
    [
      '[open](https://example.com/?a=1&amp;b=2 "A &quot;quote&quot;")',
      'href="https://example.com/?a=1&amp;b=2" title="A &quot;quote&quot;"',
      '&amp;amp;'
    ],
    [
      '[open](https://example.com "A &lt;b&gt; &apos;c&apos; &#34;d&#34; &#x27;e&#x27;")',
      'title="A &lt;b&gt; &#39;c&#39; &quot;d&quot; &#39;e&#39;"',
      null
    ],
    [
      '[open](https://example.com "&#0; &#x110000; &#xD800;")',
      'title="\uFFFD \uFFFD \uFFFD"',
      null
    ],
    [
      '[open](https://example.com "A &amp;quot; B")',
      'title="A &amp;quot; B"',
      null
    ],
    [
      '[open](https://example.com/?q=&#x26;quot;)',
      'href="https://example.com/?q=&amp;quot;"',
      null
    ],
    [
      '[open](https://example.com "safe &toString; &notreal;")',
      'title="safe &amp;toString; &amp;notreal;"',
      null
    ]
  ]) {
    const mdReport = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    const mdHtml = renderPayload(mdReport.payload);
    assert.ok(mdHtml.includes(expectedSubstr), `Expected ${mdText} to include ${expectedSubstr}, got ${mdHtml}`);
    if (forbiddenSubstr) {
      assert.ok(!mdHtml.includes(forbiddenSubstr), `Expected ${mdText} not to include ${forbiddenSubstr}, got ${mdHtml}`);
    }
  }

  // Round 95 Finding 3: crossed-wrapper parity with and without active bold across modes
  for (const [plain, wrapped, expectedHref, mdMaskText] of [
    [
      '[(https://example.com/docs]more)',
      '*[(https://example.com/docs]more)*',
      'https://example.com/docs',
      '[(https://example.com/docs]*draft*)'
    ],
    [
      '([https://example.com/docs)more]',
      '*([https://example.com/docs)more]*',
      'https://example.com/docs',
      '([https://example.com/docs)*draft*]'
    ],
    [
      '{(https://example.com/docs}more)',
      '*{(https://example.com/docs}more)*',
      'https://example.com/docs',
      '{(https://example.com/docs}*draft*)'
    ]
  ]) {
    const exactAttr = `href="${expectedHref}"`;
    assert.ok(renderMrkdwn(plain).includes(exactAttr), `Expected plain mrkdwn ${plain} to include ${exactAttr}`);
    assert.ok(renderMrkdwn(wrapped).includes(exactAttr), `Expected wrapped mrkdwn ${wrapped} to include ${exactAttr}`);
    assert.ok(
      renderPayload({ text: plain, mrkdwn: false }).includes(exactAttr),
      `Expected plain auto-link ${plain} to include ${exactAttr}`
    );
    assert.ok(
      renderPayload({ text: wrapped, mrkdwn: false }).includes(exactAttr),
      `Expected wrapped auto-link ${wrapped} to include ${exactAttr}`
    );
    const mdMaskReport = validatePayload({ blocks: [{ type: 'markdown', text: mdMaskText }] });
    assert.equal(mdMaskReport.formatting.italic, 1, `Expected italic=1 for ${mdMaskText}`);
    assert.ok(
      renderPayload(mdMaskReport.payload).includes('<em>draft</em>'),
      `Expected markdown ${mdMaskText} to stop bare URL range before *draft*`
    );
  }
  assert.ok(
    renderMrkdwn('https://example.com/a)b').includes('href="https://example.com/a)b"'),
    'Expected unwrapped bare URL to retain trailing )b'
  );

  // Round 96 Finding 1 (P1): numeric refs cannot inject placeholder delimiters or cause exponential expansion
  for (const [mdText, expectedSubstr, forbiddenSubstr, expectedLinks] of [
    [
      '[first](https://example.test) [second](https://example.test "&#57344;MD0&#57345;")',
      'title="\uE000MD0\uE001"',
      'title="<a',
      2
    ],
    [
      '[first](https://example.test) [second](https://example.test "&#xE000;MD0&#xE001;")',
      'title="\uE000MD0\uE001"',
      'title="<a',
      2
    ],
    [
      '[first](https://example.test) [second](https://example.test/&#57344;MD0&#57345;)',
      'href="https://example.test/\uE000MD0\uE001"',
      'href="https://example.test/<a',
      2
    ],
    [
      '[first](https://example.test "&#57346;0")',
      'title="\uE0020"',
      'title="\uE000"',
      1
    ],
    [
      '[first](https://example.test) ![](https://example.test/&#57344;MD0&#57345;)',
      'href="https://example.test/\uE000MD0\uE001"',
      'href="https://example.test/<a',
      2
    ]
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    const html = renderPayload(rep.payload);
    assert.equal(countTags(html, 'a'), expectedLinks, `Expected ${expectedLinks} links for ${mdText}, got ${html}`);
    assert.ok(html.includes(expectedSubstr), `Expected ${mdText} to include ${expectedSubstr}, got ${html}`);
    assert.ok(!html.includes(forbiddenSubstr), `Expected ${mdText} not to include ${forbiddenSubstr}, got ${html}`);
  }
  const dagParts = ['[l0](https://example.test)'];
  for (let k = 1; k <= 12; k += 1) {
    const prev = `&#57344;MD${k - 1}&#57345;`;
    dagParts.push(`[l${k}](https://example.test "${prev}${prev}")`);
  }
  const tDag = performance.now();
  const dagReport = validatePayload({ blocks: [{ type: 'markdown', text: dagParts.join(' ') }] });
  const dagHtml = renderPayload(dagReport.payload);
  assert.ok(performance.now() - tDag < 50, 'Expected sentinel DAG payload to stay linear and fast');
  assert.ok(dagHtml.length < 5000, `Expected bounded HTML output, got ${dagHtml.length} chars`);

  // Round 96 Finding 2 (P2): escaped punctuation inside bare Markdown URLs preserves emphasis masking
  for (const maskedText of [
    'https://example.test/a\\[*draft*\\]',
    'https://example.test/a\\(*draft*\\)',
    '\\(https://example.test/a\\[*draft*\\]\\)',
    '[see https://example.test/a\\[*draft*\\]](https://example.org)'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: maskedText }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${maskedText}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${maskedText}`
    );
    assert.equal(countTags(renderPayload(rep.payload), 'em'), 0, `Expected zero <em> for ${maskedText}`);
  }
  const escapedWrappedUrl = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.test/a\\[foo\\]*' }]
  });
  assert.equal(escapedWrappedUrl.formatting.italic, 1);
  assert.ok(escapedWrappedUrl.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(renderPayload(escapedWrappedUrl.payload).includes('<em>https://example.test/a[foo]</em>'));
  for (const brokenUrlText of [
    'https://example.test/a\\<*draft*\\>',
    'https://example.test/a\\"*draft*\\"',
    'https://example.test/a`code`*draft*'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: brokenUrlText }] });
    assert.equal(rep.formatting.italic, 1, `Expected italic=1 for ${brokenUrlText}`);
    assert.ok(renderPayload(rep.payload).includes('<em>draft</em>'), `Expected <em>draft</em> for ${brokenUrlText}`);
  }

  // Round 96 Finding 3 (P3): empty CommonMark link labels keep title out of emphasis linter
  const emptyLinkTitle = validatePayload({
    blocks: [{ type: 'markdown', text: '[](https://example.test "*title*")' }]
  });
  assert.equal(emptyLinkTitle.formatting.italic, 0);
  assert.ok(!emptyLinkTitle.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(
    renderPayload(emptyLinkTitle.payload).includes(
      '<a class="sk-link" href="https://example.test" title="*title*" target="_blank" rel="noopener noreferrer"></a>'
    )
  );
  const emptyLinkPlain = validatePayload({
    blocks: [{ type: 'markdown', text: '[](https://example.test)' }]
  });
  assert.ok(
    renderPayload(emptyLinkPlain.payload).includes(
      '<a class="sk-link" href="https://example.test" target="_blank" rel="noopener noreferrer"></a>'
    )
  );

  // Round 96 Finding 4 (P3): full WHATWG HTML5 named entities decode in Markdown link destinations and titles
  for (const [mdText, expectedSubstr] of [
    [
      '[Café](https://example.test/caf&eacute; "Caf&eacute;")',
      'href="https://example.test/café" title="Café"'
    ],
    [
      '[Ref](https://example.test/&uuml;&ntilde;&alpha;&ohm; "&NotEqualTilde;&CounterClockwiseContourIntegral;")',
      'href="https://example.test/üñαΩ" title="≂̸∳"'
    ],
    [
      '[Esc](https://example.test/\\&eacute; "\\&eacute; &toString; &notreal;")',
      'href="https://example.test/&amp;eacute;" title="&amp;eacute; &amp;toString; &amp;notreal;"'
    ]
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    const html = renderPayload(rep.payload);
    assert.ok(html.includes(expectedSubstr), `Expected ${mdText} to include ${expectedSubstr}, got ${html}`);
  }

  // Round 97 Finding 1 (P2): escaped @ / [ / &commat; before IPv6 host in Markdown bare URLs
  for (const ipv6Text of [
    'https://user\\@[::1]/a/*draft*',
    'https://user\\@\\[::1\\]/a/*draft*',
    'https://user@\\[::1\\]/a/*draft*',
    'https://user&commat;[::1]/a/*draft*'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: ipv6Text }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${ipv6Text}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${ipv6Text}`
    );
    assert.equal(countTags(renderPayload(rep.payload), 'em'), 0, `Expected zero <em> for ${ipv6Text}`);
  }
  const authBracketBreak = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://x\\[a\\]*draft*' }]
  });
  assert.equal(authBracketBreak.formatting.italic, 1);
  assert.ok(renderPayload(authBracketBreak.payload).includes('<em>draft</em>'));

  // Round 97 Finding 2 (P2): escaped/entity-encoded Markdown link schemes keep titles out of linter
  for (const mdLinkText of [
    '[x](https&colon;//example.test "*title*")',
    '[x](https\\://example.test "*title*")',
    '[x](<https&colon;//example.test> "*title*")',
    '[x](<https\\://example.test> "*title*")',
    '[x](&#104;ttps://example.test "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: mdLinkText }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${mdLinkText}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${mdLinkText}`
    );
    assert.ok(
      renderPayload(rep.payload).includes(
        '<a class="sk-link" href="https://example.test" title="*title*" target="_blank" rel="noopener noreferrer">x</a>'
      ),
      `Expected safe link for ${mdLinkText}`
    );
  }
  for (const badSchemeText of [
    '[xss](javascript&colon;alert(1) "*title*")',
    '[xss](&#106;avascript:alert(1))',
    '[xss](javascript\\://x)'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: badSchemeText }] });
    assert.equal(countTags(renderPayload(rep.payload), 'a'), 0, `Expected unsafe scheme blocked for ${badSchemeText}`);
  }
  const tAngleDest = performance.now();
  const angleDestRep = validatePayload({
    blocks: [{ type: 'markdown', text: '[a](<foo'.repeat(1400) + ')' }]
  });
  assert.equal(angleDestRep.valid, true);
  assert.ok(performance.now() - tAngleDest < 100, 'Expected unclosed angle destinations to remain linear');

  // Round 97 Finding 4 (P3): HTML5 named & numeric entities in Markdown inline text & link labels
  const entDirect = validatePayload({ blocks: [{ type: 'markdown', text: '*AT&amp;T*' }] });
  assert.ok(renderPayload(entDirect.payload).includes('<em>AT&amp;T</em>'));
  assert.deepEqual(entDirect.formatting.italicSamples, ['AT&T']);

  const entLink = validatePayload({ blocks: [{ type: 'markdown', text: '*[AT&amp;T](https://example.test)*' }] });
  assert.ok(renderPayload(entLink.payload).includes('>AT&amp;T</a>'));
  assert.deepEqual(entLink.formatting.italicSamples, ['AT&T']);

  const entNamed = validatePayload({ blocks: [{ type: 'markdown', text: '*Caf&eacute; &copy;*' }] });
  assert.ok(renderPayload(entNamed.payload).includes('<em>Café ©</em>'));
  assert.deepEqual(entNamed.formatting.italicSamples, ['Café ©']);

  const entEscaped = validatePayload({ blocks: [{ type: 'markdown', text: '*AT\\&amp;T*' }] });
  assert.ok(renderPayload(entEscaped.payload).includes('<em>AT&amp;amp;T</em>'));
  assert.deepEqual(entEscaped.formatting.italicSamples, ['AT&amp;T']);

  const entCode = validatePayload({ blocks: [{ type: 'markdown', text: '*`AT&amp;T`*' }] });
  assert.deepEqual(entCode.formatting.italicSamples, ['AT&amp;T']);

  const entStar = validatePayload({ blocks: [{ type: 'markdown', text: '&#42;not italic&#42;' }] });
  assert.equal(entStar.formatting.italic, 0);
  assert.ok(renderPayload(entStar.payload).includes('*not italic*'));

  const entXss = validatePayload({ blocks: [{ type: 'markdown', text: '*&#60;script&#62;*' }] });
  assert.ok(renderPayload(entXss.payload).includes('<em>&lt;script&gt;</em>'));
  assert.deepEqual(entXss.formatting.italicSamples, ['<script>']);

  const entSent = validatePayload({
    blocks: [{ type: 'markdown', text: '[first](https://example.test) *&#57344;MD0&#57345;*' }]
  });
  assert.ok(renderPayload(entSent.payload).includes('<em>\uE000MD0\uE001</em>'));
  assert.deepEqual(entSent.formatting.italicSamples, ['\uE000MD0\uE001']);

  const entBareUrl = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://example.test/?a=1&amp;b=*draft*' }]
  });
  assert.equal(entBareUrl.formatting.italic, 0);

  for (const wsEntUrl of [
    'https://example.test/a&NewLine;*draft*',
    'https://example.test/a&nbsp;*draft*'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: wsEntUrl }] });
    assert.equal(rep.formatting.italic, 1, `Expected italic=1 for ${wsEntUrl}`);
    assert.ok(renderPayload(rep.payload).includes('<em>draft</em>'), `Expected <em>draft</em> for ${wsEntUrl}`);
  }

  // Round 98 Finding 1 (P2): nested rejected link destinations stay linear within 12k block limit
  const nestedRejected = '['.repeat(1000) + '](x&#58;'.repeat(1000) + ')'.repeat(1000);
  const tNestedRejected = performance.now();
  const nestedRejectedRep = validatePayload({ blocks: [{ type: 'markdown', text: nestedRejected }] });
  assert.equal(nestedRejectedRep.valid, true);
  renderPayload(nestedRejectedRep.payload);
  assert.ok(
    performance.now() - tNestedRejected < 100,
    'Expected nested rejected link destinations to validate and render linearly'
  );

  // Round 98 Finding 2 (P2): entity whitespace/boundary after bare URL before Markdown link
  for (const entBreakLink of [
    'https://example.test/a&nbsp;[x](https://two.test "*title*")',
    'https://example.test/a&NewLine;[x](https://two.test "*title*")',
    'https://example.test/a&#32;[x](https://two.test "*title*")',
    'https://example.test/a&lt;[x](https://two.test "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: entBreakLink }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${entBreakLink}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${entBreakLink}`
    );
    assert.ok(
      renderPayload(rep.payload).includes(
        '<a class="sk-link" href="https://two.test" title="*title*" target="_blank" rel="noopener noreferrer">x</a>'
      ),
      `Expected link parsed after entity boundary for ${entBreakLink}`
    );
  }
  const afterWsEntBareUrl = validatePayload({
    blocks: [{ type: 'markdown', text: '&nbsp;https://example.test/?q=[*draft*](https://other.test)' }]
  });
  assert.equal(afterWsEntBareUrl.formatting.italic, 0);
  assert.ok(!renderPayload(afterWsEntBareUrl.payload).includes('href="https://other.test"'));

  // Round 98 Finding 3 (P2): CommonMark source-delimiter flanking with decoded entities
  const entFlankStar = validatePayload({ blocks: [{ type: 'markdown', text: '*&#32;Draft*' }] });
  assert.equal(entFlankStar.formatting.italic, 1);
  assert.ok(entFlankStar.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(renderPayload(entFlankStar.payload).includes('<em> Draft</em>'));
  assert.deepEqual(entFlankStar.formatting.italicSamples, ['Draft']);

  const entFlankBold = validatePayload({ blocks: [{ type: 'markdown', text: '**&nbsp;Draft**' }] });
  assert.equal(entFlankBold.formatting.bold, 1);
  assert.ok(renderPayload(entFlankBold.payload).includes('<strong>\u00A0Draft</strong>'));

  const entFlankUnder = validatePayload({ blocks: [{ type: 'markdown', text: '_&#32;Draft_' }] });
  assert.equal(entFlankUnder.formatting.italic, 1);
  assert.ok(renderPayload(entFlankUnder.payload).includes('<em> Draft</em>'));

  const entFlankIntraword = validatePayload({ blocks: [{ type: 'markdown', text: 'foo*&#32;bar*' }] });
  assert.equal(entFlankIntraword.formatting.italic, 0);

  // Round 98 Finding 4 (P3): entity placeholders inside bare URLs do not trigger emoji expansion
  const urlAmpEmojiEm = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.test/?x=1&amp;y=:warning:*' }]
  });
  const urlAmpEmojiEmHtml = renderPayload(urlAmpEmojiEm.payload);
  assert.ok(urlAmpEmojiEmHtml.includes('<em>https://example.test/?x=1&amp;y=:warning:</em>'));
  assert.ok(!urlAmpEmojiEmHtml.includes('⚠️'));
  assert.deepEqual(urlAmpEmojiEm.formatting.italicSamples, ['https://example.test/?x=1&y=:warning:']);

  const urlAmpEmojiPlain = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://example.test/?x=1&amp;y=:warning:' }]
  });
  assert.ok(!renderPayload(urlAmpEmojiPlain.payload).includes('⚠️'));

  const urlNbspEmoji = validatePayload({
    blocks: [{ type: 'markdown', text: '*https://example.test/?x=1&nbsp;:warning:*' }]
  });
  assert.ok(renderPayload(urlNbspEmoji.payload).includes('⚠️'));
  assert.deepEqual(urlNbspEmoji.formatting.italicSamples, ['https://example.test/?x=1 ⚠️']);

  // Round 99 Finding 1 (P2): destination scheme is validated on the exact href emitted
  for (const badLeadWs of [
    '[Open](&nbsp;https://example.test)',
    '[Open](&#32;https://example.test)'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: badLeadWs }] });
    assert.equal(countTags(renderPayload(rep.payload), 'a'), 0, `Expected rejected leading ws for ${badLeadWs}`);
  }
  const literalLeadWs = validatePayload({
    blocks: [{ type: 'markdown', text: '[Open](  https://example.test)' }]
  });
  assert.ok(
    renderPayload(literalLeadWs.payload).includes(
      '<a class="sk-link" href="https://example.test" target="_blank" rel="noopener noreferrer">Open</a>'
    )
  );

  // Round 99 Finding 2 (P2): decoded/escaped/raw < starts the next bare URL
  for (const ltPrefixUrl of [
    '&lt;https://example.test/?q=[*draft*](https://other.test)',
    '\\<https://example.test/?q=[*draft*](https://other.test)',
    '<https://example.test/?q=[*draft*](https://other.test)'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: ltPrefixUrl }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${ltPrefixUrl}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${ltPrefixUrl}`
    );
    assert.ok(
      !renderPayload(rep.payload).includes('href="https://other.test"'),
      `Expected query link masked for ${ltPrefixUrl}`
    );
  }

  // Round 99 Finding 3 (P3): emoji expansion matches bare-URL boundaries on escapes and quotes
  for (const escAmpUrl of [
    '*https://example.test/?x=1\\&y=:warning:*',
    '*https://example.test/?x=1&amp;y=:warning:*'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: escAmpUrl }] });
    const html = renderPayload(rep.payload);
    assert.ok(!html.includes('⚠️'), `Expected literal :warning: for ${escAmpUrl}, got ${html}`);
    assert.deepEqual(rep.formatting.italicSamples, ['https://example.test/?x=1&y=:warning:']);
  }
  for (const quoteBreakUrl of [
    '*https://example.test/a":warning:*',
    '*https://example.test/a&quot;:warning:*',
    '*https://example.test/a\\":warning:*'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: quoteBreakUrl }] });
    const html = renderPayload(rep.payload);
    assert.ok(html.includes('⚠️'), `Expected expanded emoji after quote for ${quoteBreakUrl}, got ${html}`);
    assert.deepEqual(rep.formatting.italicSamples, ['https://example.test/a"⚠️']);
  }

  // Round 99 Finding 4 (P3): CommonMark email autolinks avoid false emphasis diagnostics
  const emailAuto = validatePayload({
    blocks: [{ type: 'markdown', text: '<ops.*alert*@example.test>' }]
  });
  assert.equal(emailAuto.formatting.italic, 0);
  assert.ok(!emailAuto.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
  assert.ok(
    renderPayload(emailAuto.payload).includes(
      '<a class="sk-link" href="mailto:ops.*alert*@example.test" target="_blank" rel="noopener noreferrer">ops.*alert*@example.test</a>'
    )
  );
  for (const extraEmail of ['<ops_team+alerts@example.test>', "<o'reilly&co@example.test>"]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: extraEmail }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${extraEmail}`);
    assert.equal(countTags(renderPayload(rep.payload), 'a'), 1, `Expected mailto link for ${extraEmail}`);
  }
  const emEmailAuto = validatePayload({
    blocks: [{ type: 'markdown', text: '*<ops.*alert*@example.test>*' }]
  });
  assert.equal(emEmailAuto.formatting.italic, 1);
  assert.deepEqual(emEmailAuto.formatting.italicSamples, ['ops.*alert*@example.test']);
  assert.ok(
    renderPayload(emEmailAuto.payload).includes(
      '<em><a class="sk-link" href="mailto:ops.*alert*@example.test" target="_blank" rel="noopener noreferrer">ops.*alert*@example.test</a></em>'
    )
  );
  for (const invalidAuto of ['<not-an-email>', '<user@bad_host>']) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: invalidAuto }] });
    assert.equal(countTags(renderPayload(rep.payload), 'a'), 0, `Expected no autolink for ${invalidAuto}`);
  }
  const tLtScan = performance.now();
  validatePayload({ blocks: [{ type: 'markdown', text: '<a'.repeat(5000) }] });
  assert.ok(performance.now() - tLtScan < 50, 'Expected repeated unclosed angle tokens to stay linear');

  // Round 100 Finding 1 (P2): delimiters inside balanced URL containers cannot close outer emphasis early
  for (const [text, expectedHtml, expectedSample] of [
    [
      '*See https://example.test/?q=(*draft*) for details*',
      '<em>See https://example.test/?q=(*draft*) for details</em>',
      'See https://example.test/?q=(*draft*) for details'
    ],
    [
      '*See https://example.test/?q=[*draft*] for details*',
      '<em>See https://example.test/?q=[*draft*] for details</em>',
      'See https://example.test/?q=[*draft*] for details'
    ],
    [
      '*See https://example.test/?q={*draft*} for details*',
      '<em>See https://example.test/?q={*draft*} for details</em>',
      'See https://example.test/?q={*draft*} for details'
    ],
    [
      '_See https://example.test/?q=(_draft_) for details_',
      '<em>See https://example.test/?q=(_draft_) for details</em>',
      'See https://example.test/?q=(_draft_) for details'
    ],
    [
      '*See https://example.test/(a)*',
      '<em>See https://example.test/(a)</em>',
      'See https://example.test/(a)'
    ]
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text }] });
    assert.equal(rep.formatting.italic, 1, `Expected italic=1 for ${text}`);
    assert.ok(renderPayload(rep.payload).includes(expectedHtml), `Expected ${expectedHtml} for ${text}`);
    assert.deepEqual(rep.formatting.italicSamples, [expectedSample], `Expected full sample for ${text}`);
    if (text.startsWith('*')) {
      assert.ok(rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'));
    }
  }
  const boldBalancedQuery = validatePayload({
    blocks: [{ type: 'markdown', text: '**See https://example.test/?q=(**bold**) for details**' }]
  });
  assert.equal(boldBalancedQuery.formatting.bold, 1);
  assert.ok(
    renderPayload(boldBalancedQuery.payload).includes(
      '<strong>See https://example.test/?q=(**bold**) for details</strong>'
    )
  );

  // Round 100 Finding 2 (P2): entity-encoded closing quotes end quoted bare URLs before emphasis/links
  for (const quotedEntEm of [
    '“https://example.test&rdquo;*draft*',
    '“https://example.test&#8221;*draft*',
    '&ldquo;https://example.test&rdquo;*draft*',
    '‘https://example.test&rsquo;*draft*',
    '‘https://example.test&#8217;*draft*',
    "'https://example.test&apos;*draft*"
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: quotedEntEm }] });
    assert.equal(rep.formatting.italic, 1, `Expected italic=1 for ${quotedEntEm}`);
    assert.ok(
      rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected MARKDOWN_SINGLE_ASTERISK for ${quotedEntEm}`
    );
    assert.ok(renderPayload(rep.payload).includes('<em>draft</em>'), `Expected <em>draft</em> for ${quotedEntEm}`);
  }
  const quotedEntLink = validatePayload({
    blocks: [{ type: 'markdown', text: '“https://example.test&rdquo;[x](https://two.test "*title*")' }]
  });
  assert.equal(quotedEntLink.formatting.italic, 0);
  assert.ok(
    renderPayload(quotedEntLink.payload).includes(
      '<a class="sk-link" href="https://two.test" title="*title*" target="_blank" rel="noopener noreferrer">x</a>'
    )
  );
  for (const nonClosingQuote of [
    'https://example.test/a&rdquo;b*draft*',
    "'https://example.test/O&apos;Reilly*draft*'"
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: nonClosingQuote }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${nonClosingQuote}`);
  }

  // Round 100 Finding 3 (P2): percent-encode email autolink local parts in mailto: href
  for (const [mdText, expectedHref, expectedDisplay] of [
    ['<ops?alert@example.test>', 'mailto:ops%3Falert@example.test', 'ops?alert@example.test'],
    ['<ops#1@example.test>', 'mailto:ops%231@example.test', 'ops#1@example.test'],
    ['<ops%20@example.test>', 'mailto:ops%2520@example.test', 'ops%20@example.test'],
    ["<o'reilly&co@example.test>", 'mailto:o&#39;reilly%26co@example.test', 'o&#39;reilly&amp;co@example.test']
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: mdText }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${mdText}`);
    assert.ok(
      renderPayload(rep.payload).includes(`href="${expectedHref}"`) &&
        renderPayload(rep.payload).includes(`>${expectedDisplay}</a>`),
      `Expected href=${expectedHref} and display=${expectedDisplay} for ${mdText}`
    );
  }

  // Round 100 Finding 4 (P3): emoji expansion shares bare-URL wrapper boundaries via scanBareUrlEnd
  for (const [text, expectedSample] of [
    ['*(https://example.test):warning:*', '(https://example.test)⚠️'],
    ['*[https://example.test]:warning:*', '[https://example.test]⚠️'],
    ['*“https://example.test”:warning:*', '“https://example.test”⚠️'],
    ['*“https://example.test&rdquo;:warning:*', '“https://example.test”⚠️']
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text }] });
    assert.ok(renderPayload(rep.payload).includes('⚠️'), `Expected ⚠️ for ${text}`);
    assert.deepEqual(rep.formatting.italicSamples, [expectedSample], `Expected sample for ${text}`);
  }
  const innerUrlEmoji = validatePayload({
    blocks: [{ type: 'markdown', text: '*(https://example.test/:warning:)*' }]
  });
  assert.ok(!renderPayload(innerUrlEmoji.payload).includes('⚠️'));
  assert.deepEqual(innerUrlEmoji.formatting.italicSamples, ['(https://example.test/:warning:)']);

  // Round 101 Finding 1 (P2): escaped/entity-encoded URL brackets match inside URL containers
  for (const [text, expectedHtml] of [
    [
      '**See https://example.test/?q=(*draft*&rpar; for details**',
      '<strong>See https://example.test/?q=(*draft*) for details</strong>'
    ],
    [
      '**See https://example.test/?q=&lpar;*draft*) for details**',
      '<strong>See https://example.test/?q=(*draft*) for details</strong>'
    ],
    [
      '**See https://example.test/?q=\\(*draft*\\) for details**',
      '<strong>See https://example.test/?q=(*draft*) for details</strong>'
    ],
    [
      '**See https://example.test/?q=\\[*draft*\\] for details**',
      '<strong>See https://example.test/?q=[*draft*] for details</strong>'
    ],
    [
      '**See https://example.test/?q=&lsqb;*draft*&rsqb; for details**',
      '<strong>See https://example.test/?q=[*draft*] for details</strong>'
    ],
    [
      '**See https://example.test/?q=&lcub;*draft*&rcub; for details**',
      '<strong>See https://example.test/?q={*draft*} for details</strong>'
    ],
    [
      '**See https://example.test/?q=(*draft*&rpar;**',
      '<strong>See https://example.test/?q=(*draft*)</strong>'
    ]
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text }] });
    assert.equal(rep.formatting.bold, 1, `Expected bold=1 for ${text}`);
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${text}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${text}`
    );
    assert.ok(renderPayload(rep.payload).includes(expectedHtml), `Expected ${expectedHtml} for ${text}`);
  }

  // Round 101 Finding 2 (P2): entity immediately after internal apostrophe stays inside quoted URL
  for (const internalAposEnt of [
    "'https://example.test/O&apos;&eacute;Reilly*draft*'",
    "'https://example.test/O'&eacute;Reilly*draft*'"
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: internalAposEnt }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${internalAposEnt}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${internalAposEnt}`
    );
  }
  for (const closingAposEnt of [
    "'https://example.test/a&apos;&nbsp;*draft*",
    "'https://example.test/a&apos;&comma;*draft*"
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: closingAposEnt }] });
    assert.equal(rep.formatting.italic, 1, `Expected italic=1 for ${closingAposEnt}`);
    assert.ok(renderPayload(rep.payload).includes('<em>draft</em>'), `Expected <em>draft</em> for ${closingAposEnt}`);
  }

  // Round 101 Finding 3 (P2): adjacent entity-quoted URLs stay linear within 12k limit
  const adjEntQuoted = '&lsquo;https://x.co/a&rsquo;*('.repeat(390) + 'z';
  const tAdjEnt = performance.now();
  const adjEntRep = validatePayload({ blocks: [{ type: 'markdown', text: adjEntQuoted }] });
  assert.equal(adjEntRep.valid, true);
  renderPayload(adjEntRep.payload);
  assert.ok(
    performance.now() - tAdjEnt < 100,
    'Expected adjacent entity-quoted URLs to validate and render linearly'
  );

  // Round 101 Finding 4 (P2): prose words inside URL wrappers still close at outer wrapper
  for (const wrappedProseLink of [
    '(see https://example.test/)[next](https://two.test "*title*")',
    '(see https://example.test/a(b))[next](https://two.test "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: wrappedProseLink }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${wrappedProseLink}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${wrappedProseLink}`
    );
    assert.ok(
      renderPayload(rep.payload).includes(
        '<a class="sk-link" href="https://two.test" title="*title*" target="_blank" rel="noopener noreferrer">next</a>'
      ),
      `Expected link rendered for ${wrappedProseLink}`
    );
  }
  for (const [text, expectedSample] of [
    ['*(see https://example.test/):warning:*', '(see https://example.test/)⚠️'],
    ['*(see **foo** https://example.test/):warning:*', '(see foo https://example.test/)⚠️']
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text }] });
    assert.ok(renderPayload(rep.payload).includes('⚠️'), `Expected ⚠️ for ${text}`);
    assert.deepEqual(rep.formatting.italicSamples, [expectedSample], `Expected sample for ${text}`);
  }
  const unwrappedParenTail = validatePayload({
    blocks: [{ type: 'markdown', text: 'https://example.com/a)b*Draft*' }]
  });
  assert.equal(unwrappedParenTail.formatting.italic, 0);

  // Round 102 (P2): escaped/entity-encoded brackets update URL depth and bracket match index
  for (const wrappedDecodedLink of [
    '(see https://example.test/a(b&rpar;)[next](https://two.test "*title*")',
    '(see https://example.test/a(b\\))[next](https://two.test "*title*")',
    '(see https://example.test/a&rpar;[next](https://two.test "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: wrappedDecodedLink }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${wrappedDecodedLink}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${wrappedDecodedLink}`
    );
    assert.ok(
      renderPayload(rep.payload).includes(
        '<a class="sk-link" href="https://two.test" title="*title*" target="_blank" rel="noopener noreferrer">next</a>'
      ),
      `Expected link rendered for ${wrappedDecodedLink}`
    );
  }
  for (const quotedDecodedBracketUrl of [
    "'https://example.test/?q=&lpar;O&apos;&comma;*draft*&rpar;'",
    "'https://example.test/?q=\\(O\\'&comma;*draft*\\)'",
    "'https://example.test/?q=&lsqb;O&apos;&comma;*draft*&rsqb;'",
    "'https://example.test/?q=&lcub;O&apos;&comma;*draft*&rcub;'"
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: quotedDecodedBracketUrl }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${quotedDecodedBracketUrl}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${quotedDecodedBracketUrl}`
    );
  }
  const decodedWrappedEmoji = validatePayload({
    blocks: [{ type: 'markdown', text: '*(see https://example.test/a(b&rpar;):warning:*' }]
  });
  assert.ok(renderPayload(decodedWrappedEmoji.payload).includes('⚠️'));
  assert.deepEqual(
    decodedWrappedEmoji.formatting.italicSamples,
    ['(see https://example.test/a(b))⚠️']
  );
  for (const labelEscBracket of [
    '[see https://example.com/a\\[](https://example.org "*title*")',
    '[see https://example.com/a&lsqb;](https://example.org "*title*")',
    '[see https://example.com/a\\[b\\]](https://example.org "*title*")',
    '[see https://example.com/a&lsqb;b&rsqb;](https://example.org "*title*")',
    '[see https://example.com/a\\]b](https://example.org "*title*")',
    '[see https://example.com/a&rsqb;b](https://example.org "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: labelEscBracket }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${labelEscBracket}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${labelEscBracket}`
    );
    assert.ok(
      renderPayload(rep.payload).includes('href="https://example.org"'),
      `Expected link to https://example.org for ${labelEscBracket}`
    );
  }

  // Round 103 Finding 1 (P2): mixed raw and escaped/entity brackets keep link-label depth intact
  for (const mixedLabelBracket of [
    '[see https://example.com/a[b&rsqb;c]](https://example.org "*title*")',
    '[see https://example.com/a[b\\]c]](https://example.org "*title*")',
    '[see https://example.com/a[b\\[c]](https://example.org "*title*")',
    '[see https://example.com/a[b[c&rsqb;d]]](https://example.org "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: mixedLabelBracket }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${mixedLabelBracket}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${mixedLabelBracket}`
    );
    const rendered = renderPayload(rep.payload);
    assert.ok(
      rendered.includes('href="https://example.org"') && rendered.includes('title="*title*"'),
      `Expected link with title="*title*" for ${mixedLabelBracket}`
    );
  }

  // Round 103 Finding 2 (P2): invalid tel: URLs fail linearly without regex backtracking
  const longBadTel = 'tel:' + '1'.repeat(2995) + 'x';
  assert.equal(isValidActionUrl(longBadTel), false);
  assert.equal(isValidActionUrl('tel:+1-555-0100'), true);
  assert.equal(isValidActionUrl('tel:+---'), false);
  const telBlocks = Array.from({ length: 10 }, (_, bi) => ({
    type: 'actions',
    block_id: `tel_${bi}`,
    elements: Array.from({ length: 25 }, (_, ei) => ({
      type: 'button',
      action_id: `b_${bi}_${ei}`,
      text: { type: 'plain_text', text: 'Call' },
      url: longBadTel
    }))
  }));
  const tTel = performance.now();
  const telRep = validatePayload({ blocks: telBlocks });
  renderPayload(telRep.payload);
  assert.equal(telRep.valid, false);
  assert.ok(
    performance.now() - tTel < 250,
    'Expected 250 invalid long tel: buttons to validate and render linearly'
  );

  // Round 104 (P2): preserve raw bracket pairing across bare-URL boundaries
  for (const crossUrlLabel of [
    '[see (https://example.com/a[b&rpar;c]) for details](https://example.org "*title*")',
    '[see (https://example.com/a[b)c]) for details](https://example.org "*title*")',
    '[see https://example.com/a[b c] for details](https://example.org "*title*")',
    '[see https://example.com/a[b`c`] for details](https://example.org "*title*")',
    '[see https://one.test/a[b https://two.test/c] d](https://example.org "*title*")',
    '[see (https://example.com/a[b&rpar;c])](https://example.org "*title*")'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: crossUrlLabel }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${crossUrlLabel}`);
    assert.ok(
      !rep.warnings.some((w) => w.code === 'MARKDOWN_SINGLE_ASTERISK'),
      `Expected no MARKDOWN_SINGLE_ASTERISK for ${crossUrlLabel}`
    );
    const rendered = renderPayload(rep.payload);
    assert.ok(
      rendered.includes('href="https://example.org"') && rendered.includes('title="*title*"'),
      `Expected link with title="*title*" for ${crossUrlLabel}`
    );
  }
  for (const bareUrlSuppressed of [
    'https://example.com/?q=[*draft*](https://other.test)',
    'https://example.com/?q=![*draft*](https://other.test)'
  ]) {
    const rep = validatePayload({ blocks: [{ type: 'markdown', text: bareUrlSuppressed }] });
    assert.equal(rep.formatting.italic, 0, `Expected italic=0 for ${bareUrlSuppressed}`);
    const rendered = renderPayload(rep.payload);
    assert.ok(
      !rendered.includes('<a ') && !rendered.includes('<img '),
      `Expected no link/image rendered inside bare URL for ${bareUrlSuppressed}`
    );
  }
  const round104PreviewUrl = buildPreviewUrl(
    {
      blocks: [
        {
          type: 'markdown',
          text: '[see (https://example.com/a[b&rpar;c]) for details](https://example.org "*title*")'
        }
      ]
    },
    'https://example.test/'
  );
  assert.ok(round104PreviewUrl);
  const round104Decoded = await decodeHash(new URL(round104PreviewUrl).hash);
  const round104RoundTrip = validatePayload(round104Decoded);
  assert.equal(round104RoundTrip.formatting.italic, 0);
  assert.equal(round104RoundTrip.warnings.length, 0);

  // app.js DOM harnesses: corrupt gzip hash (#gz=AAAA) recovery & selection toasts
  const appUrl = new URL('../app.js', import.meta.url).href;
  const corruptHashScript = `
    import assert from 'node:assert/strict';

    function makeEl(tag = 'div', id = '') {
      const attrs = new Map();
      const listeners = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        hidden: false,
        href: '',
        dataset: {},
        style: { setProperty() {}, removeProperty() {} },
        classList: {
          add(c) { classes.add(c); },
          remove(c) { classes.delete(c); },
          toggle(c, force) {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c); else classes.delete(c);
            return next;
          }
        },
        appendChild() {},
        setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'href') this.href = String(v); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        removeAttribute(k) { attrs.delete(k); if (k === 'href') this.href = ''; },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { height: 230 }; },
        clientHeight: 600,
        scrollTop: 0
      };
    }

    const byId = new Map();
    const getEl = (id, tag = 'div') => {
      if (!byId.has(id)) byId.set(id, makeEl(tag, id));
      return byId.get(id);
    };
    const editor = getEl('json-editor', 'textarea');
    const docEl = makeEl('html');
    const openSlack = getEl('btn-open-slack', 'a');
    const previewLink = getEl('btn-preview-link', 'a');
    const btnFormat = getEl('btn-format', 'button');
    const previewRoot = getEl('slack-preview-root', 'div');
    const toast = getEl('toast', 'div');
    const darkBtn = makeEl('button');
    darkBtn.dataset.themeBtn = 'dark';
    const modalBtn = makeEl('button');
    modalBtn.dataset.surface = 'modal';
    const autoBtn = makeEl('button');
    autoBtn.dataset.surface = 'auto';
    const winListeners = new Map();

    globalThis.document = {
      documentElement: docEl,
      body: makeEl('body'),
      getElementById: (id) => getEl(id),
      querySelector: () => makeEl('section'),
      querySelectorAll: (sel) => {
        if (sel === '[data-theme-btn]') return [darkBtn];
        if (sel === '[data-surface]') return [autoBtn, modalBtn];
        return [];
      },
      createElement: (tag) => makeEl(tag)
    };
    globalThis.window = {
      location: { pathname: '/', search: '', hash: '#gz=AAAA', origin: 'https://example.com' },
      history: { replaceState() {} },
      localStorage: { getItem() { return null; }, setItem() {} },
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      }
    };

    await import(${JSON.stringify(appUrl)});
    await new Promise((r) => setTimeout(r, 100));

    // Corrupt gzip hash produces INVALID_HASH with full counts shape, empty editor, and disabled links
    assert.equal(docEl.dataset.ready, 'true');
    assert.equal(docEl.dataset.valid, 'false');
    assert.equal(editor.value, '');
    assert.deepEqual(globalThis.window.__BLOCKKIT_REPORT__.counts, {
      blocks: 0,
      attachments: 0,
      errors: 1,
      warnings: 0
    });
    assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_HASH'));
    assert.ok(!globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'MISSING_BLOCKS'));
    assert.equal(openSlack.getAttribute('aria-disabled'), 'true');
    assert.equal(openSlack.getAttribute('href'), null);
    assert.equal(previewLink.getAttribute('aria-disabled'), 'true');
    assert.equal(previewLink.getAttribute('href'), null);

    // Clicking Format on a corrupt hash reports decode failure and keeps INVALID_HASH
    btnFormat.dispatchEvent({ type: 'click' });
    assert.equal(toast.textContent, 'Cannot format: failed to decode payload from URL hash');
    assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_HASH'));

    // Theme toggle keeps INVALID_HASH intact
    darkBtn.dispatchEvent({ type: 'click' });
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.theme, 'dark');
    assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_HASH'));
    assert.equal(openSlack.getAttribute('aria-disabled'), 'true');

    // Selecting Modal then removing the fragment recovers cleanly to a valid modal example
    modalBtn.dispatchEvent({ type: 'click' });
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.surface, 'modal');
    globalThis.window.location.hash = '';
    for (const fn of winListeners.get('hashchange') || []) {
      await fn({});
    }
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.surface, 'modal');
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.errors.length, 0);
    assert.ok(editor.value.trim().length > 0);
    assert.equal(openSlack.getAttribute('aria-disabled'), null);
    assert.equal(previewLink.getAttribute('aria-disabled'), null);
    darkBtn.dispatchEvent({ type: 'click' });
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);

    // Truncated Slack-compatible hash produces INVALID_HASH and recovers cleanly on fragment removal
    globalThis.window.location.hash = '#%7B%22text%22%3A%22Hello%22%7';
    for (const fn of winListeners.get('hashchange') || []) {
      await fn({});
    }
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, false);
    assert.equal(editor.value, '');
    assert.deepEqual(globalThis.window.__BLOCKKIT_REPORT__.counts, {
      blocks: 0,
      attachments: 0,
      errors: 1,
      warnings: 0
    });
    assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_HASH'));
    assert.equal(openSlack.getAttribute('aria-disabled'), 'true');
    btnFormat.dispatchEvent({ type: 'click' });
    assert.equal(toast.textContent, 'Cannot format: failed to decode payload from URL hash');
    globalThis.window.location.hash = '';
    for (const fn of winListeners.get('hashchange') || []) {
      await fn({});
    }
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);
    assert.equal(openSlack.getAttribute('aria-disabled'), null);
    assert.equal(previewLink.getAttribute('aria-disabled'), null);

    // Partially encoded browser-normalized raw JSON fragments produce INVALID_HASH and recover cleanly on clear
    autoBtn.dispatchEvent({ type: 'click' });
    for (const partialHash of [
      '#{%22text%22:%22https://example.com/a%22b%22}',
      '#{%22text%22:%22https://example.com/a%20b%22}',
      '#%20{%22text%22:%2250%%20done%22}',
      '#%7B%22text%22:%22https://example.com/a%2Fb%22%7D'
    ]) {
      globalThis.window.location.hash = partialHash;
      for (const fn of winListeners.get('hashchange') || []) {
        await fn({});
      }
      assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, false);
      assert.equal(editor.value, '');
      assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_HASH'));
      assert.equal(openSlack.getAttribute('aria-disabled'), 'true');
      assert.equal(previewLink.getAttribute('aria-disabled'), 'true');
      globalThis.window.location.hash = '';
      for (const fn of winListeners.get('hashchange') || []) {
        await fn({});
      }
      assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);
      assert.equal(openSlack.getAttribute('aria-disabled'), null);
      assert.equal(previewLink.getAttribute('aria-disabled'), null);
    }

    // Properly Slack-encoded hash preserves literal "%" and percent escapes verbatim
    globalThis.window.location.hash =
      '#' + encodeURIComponent('{"text":"50% done https://example.com/a%22b"}');
    for (const fn of winListeners.get('hashchange') || []) {
      await fn({});
    }
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);
    assert.deepEqual(JSON.parse(editor.value), {
      text: '50% done https://example.com/a%22b'
    });
    assert.equal(openSlack.getAttribute('aria-disabled'), null);
    assert.equal(previewLink.getAttribute('aria-disabled'), null);

    // Truncated percent-encoded JSON hash (missing closing brace) shows INVALID_JSON and recovers on clear
    globalThis.window.location.hash = '#%7B%22text%22%3A%22Hello%22';
    for (const fn of winListeners.get('hashchange') || []) {
      await fn({});
    }
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, false);
    assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_JSON'));
    assert.equal(openSlack.getAttribute('aria-disabled'), 'true');
    assert.equal(previewLink.getAttribute('aria-disabled'), 'true');
    darkBtn.dispatchEvent({ type: 'click' });
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.theme, 'dark');
    assert.ok(globalThis.window.__BLOCKKIT_REPORT__.errors.some((e) => e.code === 'INVALID_JSON'));
    globalThis.window.location.hash = '';
    for (const fn of winListeners.get('hashchange') || []) {
      await fn({});
    }
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.errors.length, 0);
    assert.equal(openSlack.getAttribute('aria-disabled'), null);
    assert.equal(previewLink.getAttribute('aria-disabled'), null);

    // Editing recovers cleanly on auto surface
    autoBtn.dispatchEvent({ type: 'click' });
    editor.value = '{"text":"*Recovered*"}';
    editor.dispatchEvent({ type: 'input' });
    assert.equal(globalThis.window.__BLOCKKIT_REPORT__.valid, true);
    assert.equal(openSlack.getAttribute('aria-disabled'), null);
    assert.equal(previewLink.getAttribute('aria-disabled'), null);

    // Multi-select change toast excludes disabled placeholder and reports all selected options or (none)
    const placeholderOpt = { value: '', selected: true, disabled: true };
    const opt1 = { value: 'U1', selected: true, disabled: false };
    const opt2 = { value: 'U2', selected: true, disabled: false };
    const multiSel = {
      tagName: 'SELECT',
      multiple: true,
      dataset: { actionId: 'pick_users' },
      options: [placeholderOpt, opt1, opt2],
      get selectedOptions() { return this.options.filter((o) => o.selected); },
      value: 'U1',
      closest(sel) { return sel === '[data-action-id]' ? this : null; }
    };
    previewRoot.dispatchEvent({ type: 'change', target: multiSel });
    assert.equal(toast.textContent, 'Input changed: pick_users = U1, U2');

    opt2.selected = false;
    previewRoot.dispatchEvent({ type: 'change', target: multiSel });
    assert.equal(toast.textContent, 'Input changed: pick_users = U1');

    opt1.selected = false;
    previewRoot.dispatchEvent({ type: 'change', target: multiSel });
    assert.equal(toast.textContent, 'Input changed: pick_users = (none)');

    // Checkbox group change toast reports all checked boxes or (none)
    const cbA = { tagName: 'INPUT', type: 'checkbox', value: 'A', checked: true, dataset: { actionId: 'cb1' } };
    const cbB = { tagName: 'INPUT', type: 'checkbox', value: 'B', checked: false, dataset: { actionId: 'cb1' } };
    const cbGroup = {
      querySelectorAll(sel) {
        return sel === 'input[type="checkbox"]' ? [cbA, cbB] : [];
      }
    };
    for (const cb of [cbA, cbB]) {
      cb.closest = (sel) => {
        if (sel === '[data-action-id]') return cb;
        if (sel === '.sk-choices') return cbGroup;
        return null;
      };
    }
    cbB.checked = true;
    previewRoot.dispatchEvent({ type: 'change', target: cbB });
    assert.equal(toast.textContent, 'Input changed: cb1 = A, B');

    cbA.checked = false;
    previewRoot.dispatchEvent({ type: 'change', target: cbA });
    assert.equal(toast.textContent, 'Input changed: cb1 = B');

    cbB.checked = false;
    previewRoot.dispatchEvent({ type: 'change', target: cbB });
    assert.equal(toast.textContent, 'Input changed: cb1 = (none)');
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', corruptHashScript], {
    stdio: 'inherit'
  });
});
