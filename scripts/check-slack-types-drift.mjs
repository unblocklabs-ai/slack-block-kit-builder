#!/usr/bin/env node
/**
 * Drift watcher comparing our validator's block & element sets against Slack's
 * official `@slack/types` npm package declarations.
 *
 * Usage:
 *   node scripts/check-slack-types-drift.mjs [--types-dir <path>] [--json | --markdown]
 *
 * Exit codes:
 *   0 — in sync with @slack/types
 *   2 — drift detected (missing block or element types)
 *   1 — runtime/network error
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { KNOWN_BLOCK_TYPES, KNOWN_ELEMENT_TYPES } from '../core/validator.js';

export function extractSlackTypes({ blocksDts, elementsDts }) {
  const knownMatch = blocksDts.match(/export\s+type\s+KnownBlock\s*=\s*([^;]+);/);
  if (!knownMatch) {
    throw new Error('Could not find `export type KnownBlock = ...;` in blocks.d.ts');
  }

  const blockNames = knownMatch[1]
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);

  const blockTypes = new Set();
  const unresolvedBlocks = [];

  for (const name of blockNames) {
    const re = new RegExp(
      `export\\s+(?:interface|type)\\s+${name}\\b[\\s\\S]*?\\btype:\\s*['"]([a-z0-9_]+)['"]`
    );
    const m = blocksDts.match(re);
    if (m) {
      blockTypes.add(m[1]);
    } else {
      unresolvedBlocks.push(name);
    }
  }

  const elementTypes = new Set();
  for (const m of elementsDts.matchAll(/\btype:\s*['"]([a-z0-9_]+)['"]/g)) {
    elementTypes.add(m[1]);
  }

  return {
    blockTypes: [...blockTypes].sort(),
    elementTypes: [...elementTypes].sort(),
    unresolvedBlocks
  };
}

export function computeDrift(upstream, local = {
  blockTypes: [...KNOWN_BLOCK_TYPES],
  elementTypes: [...KNOWN_ELEMENT_TYPES]
}) {
  const localBlocks = new Set(local.blockTypes);
  const localElements = new Set(local.elementTypes);
  const upstreamBlocks = new Set(upstream.blockTypes);
  const upstreamElements = new Set(upstream.elementTypes);

  const missingBlocks = upstream.blockTypes.filter((t) => !localBlocks.has(t));
  const missingElements = upstream.elementTypes.filter((t) => !localElements.has(t));
  const extraLocalBlocks = local.blockTypes.filter((t) => !upstreamBlocks.has(t)).sort();
  const extraLocalElements = local.elementTypes.filter((t) => !upstreamElements.has(t)).sort();

  const hasDrift =
    missingBlocks.length > 0 ||
    missingElements.length > 0 ||
    (upstream.unresolvedBlocks?.length || 0) > 0;

  return {
    hasDrift,
    missingBlocks,
    missingElements,
    extraLocalBlocks,
    extraLocalElements,
    unresolvedBlocks: upstream.unresolvedBlocks || [],
    counts: {
      upstreamBlocks: upstream.blockTypes.length,
      upstreamElements: upstream.elementTypes.length,
      localBlocks: local.blockTypes.length,
      localElements: local.elementTypes.length
    }
  };
}

async function fetchLatestSlackTypes(tmpDir) {
  const metaRes = await fetch('https://registry.npmjs.org/@slack/types/latest');
  if (!metaRes.ok) {
    throw new Error(`Failed to fetch @slack/types metadata: HTTP ${metaRes.status}`);
  }
  const meta = await metaRes.json();
  const tarballUrl = meta?.dist?.tarball;
  if (!tarballUrl) {
    throw new Error('No dist.tarball found in @slack/types npm metadata');
  }

  const tgzPath = path.join(tmpDir, 'slack-types.tgz');
  const tgzRes = await fetch(tarballUrl);
  if (!tgzRes.ok) {
    throw new Error(`Failed to download tarball ${tarballUrl}: HTTP ${tgzRes.status}`);
  }
  fs.writeFileSync(tgzPath, Buffer.from(await tgzRes.arrayBuffer()));
  execFileSync('tar', ['-xzf', tgzPath, '-C', tmpDir]);

  return {
    version: meta.version,
    pkgDir: path.join(tmpDir, 'package')
  };
}

export function formatMarkdownReport(version, drift) {
  const lines = [
    `## Slack Block Kit API Drift Report (\`@slack/types@${version}\`)`,
    '',
    `- Upstream blocks: **${drift.counts.upstreamBlocks}** · Local blocks: **${drift.counts.localBlocks}**`,
    `- Upstream elements: **${drift.counts.upstreamElements}** · Local elements: **${drift.counts.localElements}**`,
    ''
  ];

  if (!drift.hasDrift) {
    lines.push('No drift detected — all `@slack/types` blocks and elements are covered.');
    return lines.join('\n');
  }

  if (drift.missingBlocks.length > 0) {
    lines.push('### New/missing block types');
    drift.missingBlocks.forEach((b) => lines.push(`- \`${b}\``));
    lines.push('');
  }

  if (drift.missingElements.length > 0) {
    lines.push('### New/missing element types');
    drift.missingElements.forEach((e) => lines.push(`- \`${e}\``));
    lines.push('');
  }

  if (drift.unresolvedBlocks.length > 0) {
    lines.push('### Unresolved `KnownBlock` interfaces (parser needs update)');
    drift.unresolvedBlocks.forEach((u) => lines.push(`- \`${u}\``));
    lines.push('');
  }

  lines.push(
    'Update `core/validator.js`, `core/renderer.js`, and `tests/` to cover these additions.'
  );
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const markdownMode = args.includes('--markdown');
  const typesDirIdx = args.indexOf('--types-dir');
  const explicitDir = typesDirIdx >= 0 ? args[typesDirIdx + 1] : null;

  let tmpDir = null;
  try {
    let pkgDir = explicitDir;
    let version = 'local';

    if (pkgDir) {
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      if (fs.existsSync(pkgJsonPath)) {
        version = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')).version || 'local';
      }
    } else {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-types-drift-'));
      const fetched = await fetchLatestSlackTypes(tmpDir);
      pkgDir = fetched.pkgDir;
      version = fetched.version;
    }

    const blocksDts = fs.readFileSync(path.join(pkgDir, 'dist/block-kit/blocks.d.ts'), 'utf8');
    const elementsDts = fs.readFileSync(
      path.join(pkgDir, 'dist/block-kit/block-elements.d.ts'),
      'utf8'
    );

    const upstream = extractSlackTypes({ blocksDts, elementsDts });
    const drift = computeDrift(upstream);

    if (jsonMode) {
      console.log(JSON.stringify({ version, ...drift }, null, 2));
    } else if (markdownMode) {
      console.log(formatMarkdownReport(version, drift));
    } else {
      console.log(`@slack/types@${version}`);
      console.log(
        `Blocks: ${drift.counts.upstreamBlocks} upstream / ${drift.counts.localBlocks} local | ` +
          `Elements: ${drift.counts.upstreamElements} upstream / ${drift.counts.localElements} local`
      );
      if (drift.hasDrift) {
        if (drift.missingBlocks.length) {
          console.log(`Missing blocks: ${drift.missingBlocks.join(', ')}`);
        }
        if (drift.missingElements.length) {
          console.log(`Missing elements: ${drift.missingElements.join(', ')}`);
        }
        if (drift.unresolvedBlocks.length) {
          console.log(`Unresolved interfaces: ${drift.unresolvedBlocks.join(', ')}`);
        }
      } else {
        console.log('In sync with @slack/types.');
      }
    }

    process.exit(drift.hasDrift ? 2 : 0);
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
