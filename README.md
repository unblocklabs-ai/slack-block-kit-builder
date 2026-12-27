# Slack Block Kit Builder

Zero-dependency, static, login-free **Slack Block Kit Builder** built for both humans and AI agents.

Hosted live on GitHub Pages: **https://unblocklabs-ai.github.io/slack-block-kit-builder/**

## Why this exists

Slack's official Block Kit Builder (`app.slack.com/block-kit-builder`) requires workspace authentication, which blocks autonomous agents (and quick unauthenticated previews) from rendering, linting, and visually inspecting Slack payloads before posting them.

This project is a drop-in, client-side replacement that runs 100% statically with zero build step and zero runtime dependencies.

## Features

- **Drop-in Slack URL hash compatibility** — swap the hostname from `https://app.slack.com/block-kit-builder/#<url-encoded-json>` to `https://unblocklabs-ai.github.io/slack-block-kit-builder/#<url-encoded-json>`. Also supports gzip-compressed `#gz=<base64url>` hashes for large payloads. Fragments must be encoded with `encodeURIComponent` (`#%7B...%7D`) or `#gz=`; partially encoded or browser-normalized raw JSON fragments (e.g. `#{%22text%22:...}`) are intentionally rejected with `INVALID_HASH` to avoid corrupting literal `%` sequences in URLs and text.
- **Chromeless agent screenshot mode (`?preview=1`)** — hides the editor and chrome so browser-capable agents capture pure Slack pixels without wasting vision tokens.
- **Schema validator + LLM/agent `mrkdwn` linter** — catches both hard Slack API rejections (block/char limits, `mrkdwn` in `header`, `emoji` on `mrkdwn`, duplicate `action_id`/`block_id`, missing `alt_text`) and classic LLM formatting bugs (`**bold**`, `[label](url)`, `### Heading`, `~~strike~~`, raw HTML, pipe tables, manual `• ` / `- ` / `1. ` lists inside `mrkdwn`, single `*text*` in `markdown` blocks, and suspicious bold-shaped italics).
- **Machine-readable DOM report** — every render updates `<script id="blockkit-report" type="application/json">`, `window.__BLOCKKIT_REPORT__`, and `data-valid` / `data-error-count` / `data-warning-count` / `data-bold-count` / `data-italic-count` / `data-ready` attributes on `<html>`.
- **Three Slack surfaces** — `message` (including legacy `attachments[]`), `modal`, and `home` (App Home), with `light`/`dark` themes and `desktop`/`mobile` widths.
- **Broad block coverage** — `header`, `section` (`text`, `fields`, `accessory`), `divider`, `context`, `actions`, `image`, `input`, `rich_text`, `table`, `markdown`, `video`, `file`, and `call`.
- **One-click "Open in Slack"** — forwards a normalized Block Kit `#<json>` hash to Slack's official Block Kit Builder (stripping `chat.postMessage` envelope keys, converting short top-level `text` into an expanded `section` block, and disabling itself with an explanation when a legacy payload cannot be represented losslessly).

## Agent usage

### 1. Chromeless preview URL

```text
https://unblocklabs-ai.github.io/slack-block-kit-builder/?preview=1&theme=dark&width=desktop#<encodeURIComponent(JSON)>
```

Query parameters:

| Param | Values | Default | Description |
| --- | --- | --- | --- |
| `preview` | `1` / `true` | off | Chromeless render mode for tight screenshots |
| `theme` | `light` \| `dark` | `light` | Slack Light or Dark theme |
| `surface` | `auto` \| `message` \| `modal` \| `home` | `auto` | Auto-infers `modal` / `home` from `payload.type` |
| `width` | `desktop` \| `mobile` \| `wide` \| `<px>` | `desktop` | Viewport width (`mobile` = 375px) |
| `bot` | string | `Unblock Agent` | Display name in the message/App Home header |
| `issues` | `1` / `true` | off | Show error/warning strip below preview in `?preview=1` mode |

### 2. Reading the lint report in a browser agent / Playwright

```js
await page.waitForSelector('html[data-ready="true"]');
const report = await page.evaluate(() => window.__BLOCKKIT_REPORT__);
// { valid, surface, theme, width, counts: { blocks, attachments, errors, warnings }, formatting: { bold, italic, italicSamples }, errors: [...], warnings: [...] }
await page.locator('#slack-preview-root').screenshot({ path: 'slack-preview.png' });
```

## Agent Skill & CLI Validator

This repo also includes a standalone [`slack-block-kit`](./skills/slack-block-kit/SKILL.md) agent skill and zero-dependency CLI validator ([`skills/slack-block-kit/scripts/validate.mjs`](./skills/slack-block-kit/scripts/validate.mjs)):

```bash
node skills/slack-block-kit/scripts/validate.mjs payload.json
# or from stdin:
echo '{"blocks":[{"type":"header","text":{"type":"plain_text","text":"Hi"}}]}' | node skills/slack-block-kit/scripts/validate.mjs
```

It prints structured JSON with hard Slack API schema errors (exit code `2`), rendered `formatting` counts (`bold`, `italic`, `italicSamples` — full canonical message content counted once, including text below a collapsible section's "Show more" fold), LLM `mrkdwn` / `markdown` warnings, and a ready-to-open `?preview=1#...` link.

## Slack API Drift Watcher

A weekly GitHub Action ([slack-types-drift.yml](./.github/workflows/slack-types-drift.yml)) checks [core/validator.js](./core/validator.js) against Slack's official `@slack/types@latest` npm declarations via `npm run drift` and opens/updates a `slack-api-drift` issue whenever Slack adds new block or element types.

## Local development & tests

Zero install required — just Node.js (for running unit tests) and any static HTTP server:

```bash
npm test          # runs node --test tests/*.test.js
npm run drift     # checks block & element parity against @slack/types@latest
npm run serve     # serves on http://localhost:8787
```

## Architecture

```text
index.html        # Builder UI + chromeless ?preview=1 entry
app.js            # Client controller, URL hash sync, DOM report bridge
core/
  html-entities.js # Complete WHATWG HTML5 named entity map for CommonMark decoding
  mrkdwn.js       # XSS-safe Slack mrkdwn + standard markdown renderer
  validator.js    # Structural Slack schema validator + LLM mrkdwn linter
  renderer.js     # Pure HTML renderer for Message, Modal, and App Home
  url-state.js    # Slack-compatible hash + gzip codec + query parser
  examples.js     # Curated templates (including Broken Agent Demo)
styles/
  slack.css       # Slack Light & Dark Block Kit visual styles
  app.css         # Builder chrome + ?preview=1 overrides
skills/
  slack-block-kit/ # Standalone agent skill + zero-dep CLI validator
tests/            # Zero-dep Node test suite
```

## License

MIT — © Unblock Labs
