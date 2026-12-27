---
name: slack-block-kit
description: Build, validate, lint, and visually preview Slack Block Kit JSON payloads (blocks, attachments, modals, App Home, tables, interactive buttons, or debugging invalid_blocks errors). Do NOT use for ordinary plain-text or short conversational Slack replies.
---

# Slack Block Kit Builder & Validator

Use this skill **only** when constructing or debugging structured Slack Block Kit payloads (`blocks`, `attachments`, modals, App Home views, tables, interactive cards/buttons, or `invalid_blocks` errors).

**Do NOT use this skill** for normal conversational Slack replies or short plain-text updates — just send plain text.

## Fast workflow

### 1. Validate locally first (<50ms, no browser)

Pipe or pass a JSON file to the bundled zero-dependency validator:

```bash
node scripts/validate.mjs payload.json
# or from stdin:
echo '{"blocks":[...]}' | node scripts/validate.mjs
```

It prints:
- Hard Slack API schema errors (`valid: false`, exit code `2`)
- Rendered emphasis summary: `formatting` (`bold` / `italic` counts and `italicSamples`, counting the full canonical message content once including text below a collapsible section's "Show more" fold) so you can verify bold text did not turn into italics
- Common LLM syntax mistakes (`**bold**`, `[label](url)`, `### Heading`, `~~strike~~`, raw HTML, manual `• ` / `- ` / `1. ` lists in `mrkdwn`; `:emoji:` inside `table` `raw_text` cells)
- Heuristic bold-vs-italic warnings (`MARKDOWN_SINGLE_ASTERISK`, `SUSPICIOUS_ITALIC_EMPHASIS`, `ITALICS_WITHOUT_BOLD`) — review these to confirm intent rather than stripping intentional italics
- A ready-to-open chromeless preview URL (`previewUrl`)

Fix all hard errors and syntax warnings before posting to Slack. For heuristic italic warnings, review `formatting.bold`, `formatting.italic`, and `italicSamples` against what you intended (and in `markdown` blocks, prefer `_italic_` for intentional italics so `*text*` stays unambiguous).

### 2. Visual preview (only for complex layouts, tables, or modals)

Open the returned `previewUrl` in a browser tool:

```text
https://unblocklabs-ai.github.io/slack-block-kit-builder/?preview=1&theme=light&width=desktop#<url-encoded-json>
```

- Pass `&width=mobile` when using 2-column `fields` or `table` blocks to check wrapping.
- Pass `&theme=dark` to check dark-mode contrast.
- Wait for `html[data-ready="true"]`, inspect `window.__BLOCKKIT_REPORT__`, and screenshot `#slack-preview-root`.

## High-frequency Slack Block Kit rules

- Two dialects — **never mix them**:
  - `mrkdwn` (`section`, `context`, text-only messages): `*bold*`, `_italic_`, `~strike~`, `<https://example.com|label>` — never `**bold**`, `[label](url)`, or `### Heading`.
  - `markdown` block (`type: "markdown"`): `**bold**`, `_italic_` (or `*italic*`, though Slack treats single `*text*` as *italic* here — prefer `_italic_` for unambiguous agent output so `MARKDOWN_SINGLE_ASTERISK` stays quiet), `[label](url)`.
- Some Slack adapters convert standard Markdown to Slack `mrkdwn` and will turn `*bold*` into `_italic_`. Avoid validating `mrkdwn` `*bold*` before passing it through a Markdown-converting sender — send validated `blocks` directly, pass standard `**bold**` into Markdown-converting senders, or validate the final delivered payload and check `formatting.bold` / `formatting.italic`.
- Never fake bulleted or numbered lists with `• `, `- `, or `1. ` inside `mrkdwn` text (`section`, `section.fields`, or `context`) — Slack `mrkdwn` has no hanging-indent lists. Use a `rich_text` block with `rich_text_list` (`style: "bullet"` or `"ordered"`) instead (or a `markdown` block in messages; remember `markdown` blocks use `**bold**` and `_italic_`).
- `header` blocks require `plain_text` (max 150 chars), never `mrkdwn`.
- `mrkdwn` text objects cannot include `"emoji": true`.
- `table` `raw_text` cells do **not** parse `:emoji:` shortcodes — use Unicode emojis (`🟢`) or a `rich_text` emoji cell.
- Every interactive element (`button`, `select`, `overflow`, `input`) must have a unique `action_id`.
- Modals with `input` blocks require `submit`, and modal `title` / `submit` / `close` are capped at 24 chars.
- Avoid long `section` blocks (>~280 chars or >=5 lines) without `"expand": true` — Slack collapses them behind a `Show more` / `Show less` toggle (flagged as `SECTION_TEXT_WILL_COLLAPSE`). Use `rich_text` or `markdown` blocks for multi-line prose (using `**bold**` and `_italic_` inside `markdown` blocks), set `"expand": true`, or shorten/split the section.
