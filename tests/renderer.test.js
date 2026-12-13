import test from 'node:test';
import assert from 'node:assert/strict';
import { renderPayload } from '../core/renderer.js';
import { EXAMPLES } from '../core/examples.js';

test('renders message, modal, and home surfaces cleanly', () => {
  const msg = renderPayload(EXAMPLES[0].payload, { theme: 'dark', width: 'mobile' });
  assert.match(msg, /sk-surface-message/);
  assert.match(msg, /sk-theme-dark/);
  assert.match(msg, /sk-width-mobile/);
  assert.match(msg, /Production Deploy Complete/);

  const modal = renderPayload(EXAMPLES.find((e) => e.id === 'approval-modal').payload);
  assert.match(modal, /sk-surface-modal/);
  assert.match(modal, /Approve Infra Change/);
  assert.match(modal, /Approve &amp; Apply/);

  const home = renderPayload(EXAMPLES.find((e) => e.id === 'app-home').payload);
  assert.match(home, /sk-surface-home/);
  assert.match(home, /Unblock Ops Control Room/);
});

test('renders table and rich_text blocks', () => {
  const payload = EXAMPLES.find((e) => e.id === 'table-and-rich-text').payload;
  const html = renderPayload(payload);
  assert.match(html, /<table class="sk-table">/);
  assert.match(html, /<ul class="sk-rt-list"/);
  assert.match(html, /triage-bot/);
  assert.match(html, /🟢/, 'rich_text emoji cells should render Unicode emoji');

  const rawEmojiTable = renderPayload({
    blocks: [
      {
        type: 'table',
        rows: [[{ type: 'raw_text', text: ':large_green_circle:' }]]
      }
    ]
  });
  assert.match(rawEmojiTable, /:large_green_circle:/);
  assert.doesNotMatch(rawEmojiTable, /🟢/, 'table raw_text cells must not parse :emoji: shortcodes');

  const offsetOrdered = renderPayload({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_list',
            style: 'ordered',
            offset: 4,
            elements: [
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'Fifth item' }] }
            ]
          },
          {
            type: 'rich_text_list',
            style: 'ordered',
            offset: 0,
            elements: [
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'Zero offset' }] }
            ]
          },
          {
            type: 'rich_text_list',
            style: 'ordered',
            offset: -2,
            elements: [
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'Negative offset' }] }
            ]
          },
          {
            type: 'rich_text_list',
            style: 'bullet',
            offset: 4,
            elements: [
              { type: 'rich_text_section', elements: [{ type: 'text', text: 'Bullet ignores offset' }] }
            ]
          }
        ]
      }
    ]
  });
  assert.match(offsetOrdered, /<ol[^>]*start="5"[^>]*>/);
  assert.equal((offsetOrdered.match(/start="/g) || []).length, 1);
});

test('renders legacy attachments with color bar', () => {
  const payload = EXAMPLES.find((e) => e.id === 'incident-attachment').payload;
  const html = renderPayload(payload);
  assert.match(html, /--sk-att-color:#E01E5A/);
  assert.match(html, /sk-overflow-menu/);
});

test('renders Show more toggle on collapsible section blocks and omits it when expand: true', () => {
  const longText =
    'Line 1 with enough text to wrap naturally across multiple lines in Slack desktop and thread views.\n' +
    'Line 2 explaining the outcome clearly with concrete numbers and context for the channel.\n' +
    'Line 3 summarizing what went live across static, video, and carousel routes today.\n' +
    'Line 4 with extra follow-up details that push this past the Slack collapse threshold.';

  const collapsedHtml = renderPayload({
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: longText } }]
  });
  assert.match(collapsedHtml, /data-sk-toggle="expand"/);
  assert.match(collapsedHtml, />Show more</);
  assert.match(collapsedHtml, /sk-section-collapsed-view/);

  const expandedHtml = renderPayload({
    blocks: [{ type: 'section', expand: true, text: { type: 'mrkdwn', text: longText } }]
  });
  assert.doesNotMatch(expandedHtml, /data-sk-toggle="expand"/);
  assert.doesNotMatch(expandedHtml, />Show more</);
});
