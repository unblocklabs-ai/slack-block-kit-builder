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
  assert.equal(
    isSlackToolCall(
      { toolName: 'mcp__openclaw__message', params: { presentation: { blocks: [] } } },
      { requester: { channel: 'slack' } }
    ),
    true
  );
  assert.equal(
    isSlackToolCall(
      { toolName: 'message', params: { target: 'D0B9Z7CD1U1', presentation: { blocks: [] } } },
      {}
    ),
    true
  );
  assert.equal(
    isSlackToolCall(
      { toolName: 'message', params: { channel: 'discord', presentation: { blocks: [] } } },
      {}
    ),
    false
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

test('plugin.register attaches before_tool_call handler', () => {
  const calls = [];
  plugin.register({
    registrationMode: 'full',
    on(name, fn) {
      calls.push({ name, fn });
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'before_tool_call');
});

test('OpenClaw presentation with raw Slack header block is blocked with actionable hint', () => {
  const { dir, file } = makeTempAuditPath();
  try {
    const guard = createBlockKitGuard({ pluginConfig: { auditLogPath: file } });
    const res = guard(
      {
        toolName: 'message',
        params: {
          action: 'send',
          message: 'Fallback',
          presentation: {
            blocks: [{ type: 'header', text: { type: 'mrkdwn', text: '*Guard Test*' } }]
          }
        }
      },
      { channelId: 'slack' }
    );
    assert.equal(res?.block, true);
    assert.match(res.blockReason, /PRESENTATION_RAW_SLACK_BLOCK/);
    assert.match(res.blockReason, /presentation\.title/);

    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].verdict, 'blocked');
    assert.deepEqual(lines[0].errorCodes, ['PRESENTATION_RAW_SLACK_BLOCK']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('valid OpenClaw presentation passes and logs mrkdwn warnings when present', () => {
  const { dir, file } = makeTempAuditPath();
  try {
    const guard = createBlockKitGuard({ pluginConfig: { auditLogPath: file } });
    const res = guard(
      {
        toolName: 'message',
        params: {
          action: 'send',
          message: 'Guard Test',
          presentation: {
            title: 'Guard Test',
            blocks: [
              { type: 'text', text: '*api-gateway* is live.' },
              { type: 'context', text: 'Checked by **Fred**' }
            ]
          }
        }
      },
      { channelId: 'slack' }
    );
    assert.equal(res, undefined);

    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].verdict, 'warn');
    assert.equal(lines[0].blocks, 3);
    assert.deepEqual(lines[0].warningCodes, ['MRKDWN_DOUBLE_ASTERISK']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
