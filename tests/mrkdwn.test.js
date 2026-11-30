import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMrkdwn, renderPlainText, renderStandardMarkdown } from '../core/mrkdwn.js';

test('mrkdwn formats single-star bold, italic, strike, and ignores snake_case & **double**', () => {
  const html = renderMrkdwn('Hello *world* _italic_ ~old~ snake_case_var **not_bold**');
  assert.match(html, /<strong>world<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<del>old<\/del>/);
  assert.match(html, /snake_case_var/);
  assert.doesNotMatch(html, /<em>case<\/em>/);
  assert.match(html, /\*\*not_bold\*\*/);
});

test('mrkdwn escapes HTML and blocks javascript: URLs (XSS safety)', () => {
  const html = renderMrkdwn('<script>alert(1)</script> <javascript:alert(1)|click>');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /href="javascript:/i);
});

test('mrkdwn parses Slack links, mentions, broadcasts, code, quotes, and emojis', () => {
  const html = renderMrkdwn(
    ':rocket: <https://unblocklabs.ai|Unblock Labs> <@U123|rico> <#C999|ops> <!here>\n> quoted *line*\n`code_*raw*`\n```\nconst x = *1*;\n```'
  );
  assert.match(html, /🚀/);
  assert.match(html, /<a class="sk-link" href="https:\/\/unblocklabs\.ai"[^>]*>Unblock Labs<\/a>/);
  assert.match(html, /<span class="sk-mention">@rico<\/span>/);
  assert.match(html, /<span class="sk-mention">#ops<\/span>/);
  assert.match(html, /<span class="sk-mention sk-mention-broadcast">@here<\/span>/);
  assert.match(html, /<blockquote class="sk-quote">quoted <strong>line<\/strong><\/blockquote>/);
  assert.match(html, /<code class="sk-code">code_\*raw\*<\/code>/);
  assert.match(html, /<pre class="sk-pre"><code>const x = \*1\*;<\/code><\/pre>/);
});

test('plain_text respects emoji flag and escapes HTML', () => {
  assert.match(renderPlainText(':rocket: <b>hi</b>', { emoji: true }), /🚀.*&lt;b&gt;hi&lt;\/b&gt;/);
  assert.doesNotMatch(renderPlainText(':rocket:', { emoji: false }), /🚀/);
});

test('standard markdown block renders headings, bold, links, and lists', () => {
  const html = renderStandardMarkdown('## Summary\n**Bold** and [docs](https://example.com)\n- Item 1\n- Item 2');
  assert.match(html, /<div class="sk-md-h sk-md-h2">Summary<\/div>/);
  assert.match(html, /<strong>Bold<\/strong>/);
  assert.match(html, /<a class="sk-link" href="https:\/\/example\.com"/);
  assert.match(html, /<ul class="sk-list"><li>Item 1<\/li><li>Item 2<\/li><\/ul>/);
});
