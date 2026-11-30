import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createBlockKitGuard, isSlackToolCall } from '../plugin/guard.js';
import plugin from '../plugin/index.js';

function makeTempAuditPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-guard-test-'));
  return { dir, file: path.join(dir, 'audit.jsonl') };
}

test('plain-text Slack replies bypass guard with zero audit writes', () => {
  const { dir, file } = makeTempAuditPath();
  try {
    const guard = createBlockKitGuard({ pluginConfig: { auditLogPath: file } });
    const res = guard(
      {
        toolName: 'message',
        params: { action: 'send', channel: 'slack', target: 'C123', message: 'On it!' }
      },
      { channelId: 'slack' }
    );
    assert.equal(res, undefined);
    assert.equal(fs.existsSync(file), false, 'Plain-text Slack reply should not write telemetry');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('non-Slack tools with blocks are ignored completely', () => {
  assert.equal(
    isSlackToolCall({ toolName: 'notion_append_blocks', params: { blocks: [] } }, {}),
    false
  );
  assert.equal(
    isSlackToolCall({ toolName: 'message', params: { channel: 'telegram', blocks: [] } }, {}),
    false
  );
  assert.equal(
    isSlackToolCall({ toolName: 'message', params: { blocks: [] } }, { channelId: 'slack' }),
    true
  );
});

test('valid Slack Block Kit tool call (array or JSON string) passes and logs telemetry', () => {
  const { dir, file } = makeTempAuditPath();
  try {
    const guard = createBlockKitGuard({ pluginConfig: { auditLogPath: file } });
    const blocks = [
      { type: 'header', text: { type: 'plain_text', text: 'Deploy Complete' } },
      { type: 'section', text: { type: 'mrkdwn', text: '*api* is live.' } }
    ];

    const resArray = guard({
      toolName: 'message',
      params: { action: 'send', channel: 'slack', target: 'C123', blocks }
    });
    assert.equal(resArray, undefined);

    const resString = guard({
      toolName: 'message',
      params: { action: 'send', channel: 'slack', target: 'C123', blocks: JSON.stringify(blocks) }
    });
    assert.equal(resString, undefined);

    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].verdict, 'pass');
    assert.equal(lines[0].blocks, 2);
    assert.equal(JSON.stringify(lines).includes('Deploy Complete'), false, 'Audit log must not store message text');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid Slack Block Kit payload is blocked before send with actionable fix & preview URL', () => {
  const { dir, file } = makeTempAuditPath();
  try {
    const guard = createBlockKitGuard({ pluginConfig: { auditLogPath: file } });
    const res = guard({
      toolName: 'message',
      params: {
        action: 'send',
        channel: 'slack',
        target: 'C123',
        blocks: [
          { type: 'header', text: { type: 'mrkdwn', text: '*Bad Header*' } }
        ]
      }
    });

    assert.equal(res?.block, true);
    assert.match(res.blockReason, /INVALID_TEXT_TYPE/);
    assert.match(res.blockReason, /https:\/\/unblocklabs-ai\.github\.io\/slack-block-kit-builder\/\?preview=1#/);

    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].verdict, 'blocked');
    assert.deepEqual(lines[0].errorCodes, ['INVALID_TEXT_TYPE']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('malformed JSON string in params.blocks is blocked cleanly', () => {
  const guard = createBlockKitGuard({ pluginConfig: { auditLogPath: '' } });
  const res = guard({
    toolName: 'message',
    params: { channel: 'slack', blocks: '[{"type": "divider"' }
  });
  assert.equal(res?.block, true);
  assert.match(res.blockReason, /INVALID_JSON/);
});

test('soft mrkdwn warnings pass by default and block when configured in blockWarningCodes', () => {
  const params = {
    channel: 'slack',
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'This is **bold**' } }]
  };

  const lenient = createBlockKitGuard({ pluginConfig: { auditLogPath: '' } });
  assert.equal(lenient({ toolName: 'message', params }), undefined);

  const strict = createBlockKitGuard({
    pluginConfig: { auditLogPath: '', blockWarningCodes: ['MRKDWN_DOUBLE_ASTERISK'] }
  });
  const res = strict({ toolName: 'message', params });
  assert.equal(res?.block, true);
  assert.match(res.blockReason, /MRKDWN_DOUBLE_ASTERISK/);
});

test('plugin.register attaches before_tool_call only in full registrationMode', () => {
  const calls = [];
  plugin.register({
    registrationMode: 'metadata',
    on(name, fn) {
      calls.push({ name, fn });
    }
  });
  assert.equal(calls.length, 0);

  plugin.register({
    registrationMode: 'full',
    on(name, fn) {
      calls.push({ name, fn });
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'before_tool_call');
});

test('bundled skill CLI validate.mjs validates stdin JSON and returns previewUrl', () => {
  const scriptPath = path.resolve('skills/slack-block-kit/scripts/validate.mjs');
  const out = execFileSync(process.execPath, [scriptPath], {
    input: JSON.stringify({ blocks: [{ type: 'divider' }] }),
    encoding: 'utf8'
  });
  const parsed = JSON.parse(out);
  assert.equal(parsed.valid, true);
  assert.match(parsed.previewUrl, /slack-block-kit-builder\/\?preview=1#/);
});
