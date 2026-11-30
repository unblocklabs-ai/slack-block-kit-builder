import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDrift,
  extractSlackTypes,
  formatMarkdownReport
} from '../scripts/check-slack-types-drift.mjs';

test('extractSlackTypes parses KnownBlock union and element type literals', () => {
  const blocksDts = `
    export type KnownBlock = HeaderBlock | FancyNewBlock;
    export interface HeaderBlock extends Block {
      type: 'header';
    }
    export interface FancyNewBlock extends Block {
      type: 'fancy_new';
    }
  `;
  const elementsDts = `
    export interface Button { type: 'button'; }
    export interface SparkleControl { type: 'sparkle_control'; }
  `;

  const extracted = extractSlackTypes({ blocksDts, elementsDts });
  assert.deepEqual(extracted.blockTypes, ['fancy_new', 'header']);
  assert.deepEqual(extracted.elementTypes, ['button', 'sparkle_control']);
  assert.deepEqual(extracted.unresolvedBlocks, []);

  const drift = computeDrift(extracted);
  assert.equal(drift.hasDrift, true);
  assert.deepEqual(drift.missingBlocks, ['fancy_new']);
  assert.deepEqual(drift.missingElements, ['sparkle_control']);

  const md = formatMarkdownReport('9.9.9', drift);
  assert.match(md, /fancy_new/);
  assert.match(md, /sparkle_control/);
});

test('computeDrift reports zero drift when all upstream types are present locally', () => {
  const drift = computeDrift({
    blockTypes: ['header', 'section', 'plan', 'task_card'],
    elementTypes: ['button', 'static_select', 'feedback_buttons'],
    unresolvedBlocks: []
  });
  assert.equal(drift.hasDrift, false);
  assert.deepEqual(drift.missingBlocks, []);
  assert.deepEqual(drift.missingElements, []);
});
