import { EXAMPLES } from './core/examples.js';
import { escapeHtml } from './core/mrkdwn.js';
import { renderPayload } from './core/renderer.js';
import {
  buildOfficialSlackBuilderUrl,
  decodeHash,
  encodeCompressedHash,
  encodeSlackHash,
  parseQueryOptions
} from './core/url-state.js';
import { validatePayload } from './core/validator.js';

const state = {
  ...parseQueryOptions(window.location.search),
  jsonText: ''
};

const els = {
  templateSelect: document.getElementById('template-select'),
  editor: document.getElementById('json-editor'),
  lineNumbers: document.getElementById('line-numbers'),
  editorMeta: document.getElementById('editor-meta'),
  statusBadges: document.getElementById('status-badges'),
  diagnosticsList: document.getElementById('diagnostics-list'),
  surfacePill: document.getElementById('surface-pill'),
  previewStage: document.getElementById('preview-stage'),
  previewRoot: document.getElementById('slack-preview-root'),
  previewIssuesStrip: document.getElementById('preview-issues-strip'),
  btnFormat: document.getElementById('btn-format'),
  btnCopyJson: document.getElementById('btn-copy-json'),
  btnCopyLink: document.getElementById('btn-copy-link'),
  btnPreviewLink: document.getElementById('btn-preview-link'),
  btnOpenSlack: document.getElementById('btn-open-slack'),
  reportScript: document.getElementById('blockkit-report'),
  toast: document.getElementById('toast')
};

let toastTimer = null;
function showToast(msg) {
  if (!els.toast) return;
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2400);
}

function updateLineNumbers() {
  const lines = (els.editor.value.match(/\n/g) || []).length + 1;
  let out = '';
  for (let i = 1; i <= lines; i += 1) {
    out += i === lines ? `${i}` : `${i}\n`;
  }
  els.lineNumbers.textContent = out;
}

function syncToolbarState() {
  document.documentElement.classList.toggle('is-preview', state.preview);
  document.documentElement.dataset.theme = state.theme;
  els.previewStage.classList.toggle('is-dark', state.theme === 'dark');

  document.querySelectorAll('[data-surface]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.surface === state.surface);
  });
  document.querySelectorAll('[data-width]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.width === state.width);
  });
  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.themeBtn === state.theme);
  });
}

function renderDiagnostics(report) {
  const { errors, warnings, counts } = report;
  els.editorMeta.textContent = `${counts.blocks} block${counts.blocks === 1 ? '' : 's'}${
    counts.attachments ? ` · ${counts.attachments} attachment${counts.attachments === 1 ? '' : 's'}` : ''
  }`;
  els.surfacePill.textContent = report.surface;

  const badges = [];
  if (errors.length === 0) {
    badges.push('<span class="badge badge-ok">Valid</span>');
  } else {
    badges.push(
      `<span class="badge badge-err">${errors.length} error${errors.length === 1 ? '' : 's'}</span>`
    );
  }
  if (warnings.length > 0) {
    badges.push(
      `<span class="badge badge-warn">${warnings.length} warning${warnings.length === 1 ? '' : 's'}</span>`
    );
  }
  els.statusBadges.innerHTML = badges.join('');

  if (errors.length === 0 && warnings.length === 0) {
    els.diagnosticsList.innerHTML =
      '<div class="diag-ok">No schema errors or mrkdwn lint issues detected.</div>';
    els.previewIssuesStrip.hidden = true;
    els.previewIssuesStrip.innerHTML = '';
    return;
  }

  const itemsHtml = [
    ...errors.map((e) => renderDiagItem(e, 'error')),
    ...warnings.map((w) => renderDiagItem(w, 'warning'))
  ].join('');
  els.diagnosticsList.innerHTML = itemsHtml;

  if (state.preview && state.issues) {
    els.previewIssuesStrip.hidden = false;
    els.previewIssuesStrip.innerHTML = itemsHtml;
  } else {
    els.previewIssuesStrip.hidden = true;
    els.previewIssuesStrip.innerHTML = '';
  }
}

function renderDiagItem(item, level) {
  const hint = item.hint ? `<div class="diag-hint">Fix: ${escapeHtml(item.hint)}</div>` : '';
  return `
    <div class="diag-item diag-item-${level}">
      <div class="diag-head">
        <span class="diag-code">${escapeHtml(item.code)}</span>
        <span class="diag-path">${escapeHtml(item.path)}</span>
      </div>
      <div class="diag-msg">${escapeHtml(item.message)}</div>
      ${hint}
    </div>
  `;
}

function wireBrokenImages(root) {
  root.querySelectorAll('img[data-sk-img]').forEach((img) => {
    img.addEventListener(
      'error',
      () => {
        const fallback = document.createElement('div');
        fallback.className = 'sk-img-fallback';
        fallback.textContent = `Broken image (${img.alt || img.getAttribute('src') || 'no alt'})`;
        img.replaceWith(fallback);
      },
      { once: true }
    );
  });
}

let hashTimer = null;
function scheduleUrlSync(payload) {
  if (state.preview) return;
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    try {
      const target = payload ? JSON.stringify(payload) : els.editor.value.trim();
      const hash = encodeSlackHash(target);
      updateActionLinks(target, hash);
      if (hash.length <= 16000) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
      }
    } catch {
      // Ignore invalid intermediate states while typing
    }
  }, 180);
}

function updateActionLinks(compactJson, hash) {
  els.btnOpenSlack.href = buildOfficialSlackBuilderUrl(compactJson);
  const previewParams = new URLSearchParams();
  previewParams.set('preview', '1');
  if (state.theme !== 'light') previewParams.set('theme', state.theme);
  if (state.surface !== 'auto') previewParams.set('surface', state.surface);
  if (state.width !== 'desktop') previewParams.set('width', state.width);
  els.btnPreviewLink.href = `${window.location.pathname}?${previewParams.toString()}${hash}`;
}

function updateAll({ syncHash = true } = {}) {
  const raw = els.editor.value;
  state.jsonText = raw;
  updateLineNumbers();
  syncToolbarState();

  const report = validatePayload(raw, { surface: state.surface });

  // Publish machine-readable report for browser-capable agents
  const publicReport = {
    valid: report.valid,
    surface: report.surface,
    theme: state.theme,
    width: state.width,
    counts: report.counts,
    errors: report.errors,
    warnings: report.warnings
  };
  els.reportScript.textContent = JSON.stringify(publicReport);
  window.__BLOCKKIT_REPORT__ = publicReport;

  document.documentElement.dataset.valid = String(report.valid);
  document.documentElement.dataset.errorCount = String(report.counts.errors);
  document.documentElement.dataset.warningCount = String(report.counts.warnings);
  document.documentElement.dataset.surface = report.surface;

  renderDiagnostics(report);

  if (report.payload) {
    els.previewRoot.innerHTML = renderPayload(report.payload, {
      surface: state.surface,
      theme: state.theme,
      width: state.width,
      botName: state.bot
    });
    wireBrokenImages(els.previewRoot);
    const compact = JSON.stringify(report.payload);
    const hash = encodeSlackHash(compact);
    updateActionLinks(compact, hash);
    if (syncHash) scheduleUrlSync(report.payload);
  } else {
    els.previewRoot.innerHTML = `
      <div class="sk-surface sk-theme-${escapeHtml(state.theme)} sk-surface-message">
        <div class="sk-unknown">
          Cannot render preview: ${escapeHtml(report.errors[0]?.message || 'Invalid JSON')}
        </div>
      </div>
    `;
  }

  document.documentElement.dataset.ready = 'true';
}

function populateTemplates() {
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Templates…';
  placeholder.disabled = true;
  els.templateSelect.appendChild(placeholder);

  EXAMPLES.forEach((ex) => {
    const opt = document.createElement('option');
    opt.value = ex.id;
    opt.textContent = ex.name;
    els.templateSelect.appendChild(opt);
  });
}

function loadPayloadObject(obj, templateId = '') {
  els.editor.value = JSON.stringify(obj, null, 2);
  if (templateId) els.templateSelect.value = templateId;
  updateAll({ syncHash: true });
}

function bindEvents() {
  els.templateSelect.addEventListener('change', () => {
    const found = EXAMPLES.find((e) => e.id === els.templateSelect.value);
    if (found) {
      state.surface = 'auto';
      loadPayloadObject(found.payload, found.id);
    }
  });

  els.editor.addEventListener('input', () => {
    els.templateSelect.value = '';
    updateAll({ syncHash: true });
  });

  els.editor.addEventListener('scroll', () => {
    els.lineNumbers.scrollTop = els.editor.scrollTop;
  });

  // Tab inserts 2 spaces
  els.editor.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = els.editor.selectionStart;
      const end = els.editor.selectionEnd;
      els.editor.setRangeText('  ', start, end, 'end');
      updateAll({ syncHash: true });
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      formatEditorJson();
    }
  });

  // Drag & drop JSON file onto editor
  els.editor.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.editor.classList.add('is-dragover');
  });
  els.editor.addEventListener('dragleave', () => {
    els.editor.classList.remove('is-dragover');
  });
  els.editor.addEventListener('drop', async (e) => {
    e.preventDefault();
    els.editor.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const text = await file.text();
    els.editor.value = text;
    els.templateSelect.value = '';
    updateAll({ syncHash: true });
    showToast(`Loaded ${file.name}`);
  });

  document.querySelectorAll('[data-surface]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.surface = btn.dataset.surface;
      updateAll({ syncHash: false });
    });
  });

  document.querySelectorAll('[data-width]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.width = btn.dataset.width;
      updateAll({ syncHash: false });
    });
  });

  document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.theme = btn.dataset.themeBtn;
      updateAll({ syncHash: false });
    });
  });

  els.btnFormat.addEventListener('click', formatEditorJson);

  els.btnCopyJson.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.editor.value);
      showToast('Copied JSON to clipboard');
    } catch {
      showToast('Could not access clipboard');
    }
  });

  els.btnCopyLink.addEventListener('click', async () => {
    try {
      const parsed = JSON.parse(els.editor.value);
      const compact = JSON.stringify(parsed);
      let hash = encodeSlackHash(compact);
      if (hash.length > 6000) {
        hash = await encodeCompressedHash(compact);
      }
      const shareUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
      await navigator.clipboard.writeText(shareUrl);
      showToast(hash.startsWith('#gz=') ? 'Copied compressed share link' : 'Copied Slack-compatible link');
    } catch {
      showToast('Fix JSON syntax errors before copying link');
    }
  });

  // Simulated Slack interaction feedback when clicking preview controls
  els.previewRoot.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action-id]');
    if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      return;
    }
    if (el.tagName === 'A') return;
    const actionId = el.dataset.actionId;
    const value = el.dataset.actionValue;
    showToast(`Action triggered: ${actionId}${value ? ` (value="${value}")` : ''}`);
  });

  els.previewRoot.addEventListener('change', (e) => {
    const el = e.target.closest('[data-action-id]');
    if (!el) return;
    showToast(`Input changed: ${el.dataset.actionId} = ${el.value}`);
  });

  window.addEventListener('hashchange', () => {
    loadFromHash();
  });
}

function formatEditorJson() {
  try {
    const parsed = JSON.parse(els.editor.value);
    els.editor.value = JSON.stringify(parsed, null, 2);
    updateAll({ syncHash: true });
    showToast('Formatted JSON');
  } catch (err) {
    showToast(`Cannot format: ${err.message}`);
  }
}

async function loadFromHash() {
  if (!window.location.hash || window.location.hash === '#') {
    return false;
  }
  try {
    const decoded = await decodeHash(window.location.hash);
    if (!decoded) return false;
    try {
      const parsed = JSON.parse(decoded);
      els.editor.value = JSON.stringify(parsed, null, 2);
    } catch {
      els.editor.value = decoded;
    }
    els.templateSelect.value = '';
    updateAll({ syncHash: false });
    return true;
  } catch (err) {
    els.editor.value = `{"error": ${JSON.stringify(err.message)}}`;
    updateAll({ syncHash: false });
    return true;
  }
}

async function init() {
  populateTemplates();
  bindEvents();

  const loadedFromHash = await loadFromHash();
  if (!loadedFromHash) {
    loadPayloadObject(EXAMPLES[0].payload, EXAMPLES[0].id);
  }
}

init();
