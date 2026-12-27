#!/usr/bin/env node
/**
 * Zero-dependency CLI validator for Slack Block Kit JSON.
 *
 * Usage:
 *   node skills/slack-block-kit/scripts/validate.mjs [file.json] [--surface=auto|message|modal|home]
 *   cat payload.json | node skills/slack-block-kit/scripts/validate.mjs
 *
 * Exit codes:
 *   0 — valid (0 hard errors)
 *   2 — invalid (1+ hard errors that Slack API will reject)
 */

import fs from 'node:fs';
import { validatePayload } from '../../../core/validator.js';
import { buildPreviewUrl } from '../../../core/url-state.js';

const PREVIEW_BASE = 'https://unblocklabs-ai.github.io/slack-block-kit-builder/';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const args = process.argv.slice(2);
  let filePath = null;
  let surface = 'auto';

  for (const arg of args) {
    if (arg.startsWith('--surface=')) {
      surface = arg.slice('--surface='.length);
    } else if (!arg.startsWith('-')) {
      filePath = arg;
    }
  }

  const raw = filePath ? fs.readFileSync(filePath, 'utf8') : await readStdin();
  const report = validatePayload(raw, { surface });
  const previewUrl = report.payload ? buildPreviewUrl(report.payload, PREVIEW_BASE, { surface }) : null;

  const output = {
    valid: report.valid,
    surface: report.surface,
    counts: report.counts,
    formatting: report.formatting,
    errors: report.errors,
    warnings: report.warnings,
    previewUrl
  };

  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  process.exitCode = report.valid ? 0 : 2;
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
