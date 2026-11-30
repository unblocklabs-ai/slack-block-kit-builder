import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOfficialSlackBuilderUrl,
  decodeHash,
  encodeCompressedHash,
  encodeSlackHash,
  parseQueryOptions
} from '../core/url-state.js';

test('Slack-compatible hash encode/decode round-trips cleanly', async () => {
  const payload = { blocks: [{ type: 'header', text: { type: 'plain_text', text: 'Hi 🚀' } }] };
  const hash = encodeSlackHash(payload);
  assert.ok(hash.startsWith('#%7B'));
  const decoded = await decodeHash(hash);
  assert.deepEqual(JSON.parse(decoded), payload);

  const official = buildOfficialSlackBuilderUrl(payload);
  assert.equal(official, `https://app.slack.com/block-kit-builder/${hash}`);

  const chatPostMsg = {
    channel: 'C123',
    text: 'Fallback text rejected by Slack Builder web UI',
    blocks: payload.blocks
  };
  const officialStripped = buildOfficialSlackBuilderUrl(chatPostMsg);
  assert.equal(
    officialStripped,
    `https://app.slack.com/block-kit-builder/${hash}`,
    'Open in Slack strips chat.postMessage envelope keys like text/channel'
  );
});

test('gzip compressed hash (#gz=) round-trips cleanly', async () => {
  const payload = {
    blocks: Array.from({ length: 15 }, (_, i) => ({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Item ${i}* with repeated text to test compression ratio` }
    }))
  };
  const gzHash = await encodeCompressedHash(payload);
  assert.ok(gzHash.startsWith('#gz='));
  const rawHash = encodeSlackHash(payload);
  assert.ok(gzHash.length < rawHash.length, 'Compressed hash should be shorter than raw URL-encoded hash');

  const decoded = await decodeHash(gzHash);
  assert.deepEqual(JSON.parse(decoded), payload);
});

test('parseQueryOptions parses preview, theme, surface, width, bot, issues', () => {
  const opts = parseQueryOptions('?preview=1&theme=dark&surface=modal&width=mobile&bot=OpsBot&issues=1');
  assert.deepEqual(opts, {
    preview: true,
    theme: 'dark',
    surface: 'modal',
    width: 'mobile',
    bot: 'OpsBot',
    issues: true
  });

  const defaults = parseQueryOptions('');
  assert.deepEqual(defaults, {
    preview: false,
    theme: 'light',
    surface: 'auto',
    width: 'desktop',
    bot: 'Unblock Agent',
    issues: false
  });
});
