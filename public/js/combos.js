// Combo Fallback Profiles Modal
// Build ordered failover chains mixing specific static/WireGuard proxies and country rules per task.

import { invoke } from './api.js';
import { toast } from './toast.js';

const COMMON_COUNTRIES = [
  ['US', 'United States'], ['GB', 'United Kingdom'], ['CA', 'Canada'], ['DE', 'Germany'],
  ['FR', 'France'], ['NL', 'Netherlands'], ['JP', 'Japan'], ['KR', 'Korea Republic of'],
  ['SG', 'Singapore'], ['AU', 'Australia'], ['IN', 'India'], ['BR', 'Brazil'],
  ['VN', 'Vietnam'], ['TH', 'Thailand'], ['ID', 'Indonesia'], ['PL', 'Poland'],
  ['SE', 'Sweden'], ['CH', 'Switzerland'], ['ES', 'Spain'], ['IT', 'Italy'],
  ['TR', 'Turkey'], ['RU', 'Russia'], ['UA', 'Ukraine'], ['HK', 'Hong Kong'], ['TW', 'Taiwan'],
];

let dlgEl = null;
let combos = [];
let profiles = [];
let editing = null; // { id?, name, description, steps: [] }

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) throw new Error(data.error || 'Request failed');
  return data;
}

function stepLabel(step) {
  if (step.type === 'proxy') {
    const p = profiles.find((x) => x.id === step.proxy_id);
    if (!p) return 'Deleted proxy';
    return `${p.pinned ? '📌 ' : ''}${p.name}`;
  }
  return `🌍 ${step.country} (auto)`;
}

function createDialog() {
  const dlg = document.createElement('dialog');
  dlg.id = 'dlg-combos';
  dlg.innerHTML = `
    <div class="cb-wrap">
      <div class="cb-header">
        <div style="display:flex;align-items:center;gap:10px">
          <button type="button" class="sp-icon-btn" id="cb-close" aria-label="Close">✕</button>
          <div>
            <h2 style="margin:0;font-size:17px;font-weight:700">Combo Fallback Profiles</h2>
            <div style="font-size:12px;opacity:0.65">Chain specific static proxies &amp; country fallbacks per task</div>
          </div>
        </div>
        <button type="button" class="btn primary" id="cb-new" style="font-size:12px">+ New Combo</button>
      </div>
      <div class="cb-body" id="cb-body"></div>
    </div>
  `;
  dlg.querySelector('#cb-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg.querySelector('#cb-new').addEventListener('click', () => {
    editing = { name: '', description: '', steps: [] };
    render();
  });
  document.body.appendChild(dlg);
  return dlg;
}

function renderEditor() {
  const proxyOpts = profiles.map((p) => (
    `<option value="${esc(p.id)}">${esc(p.pinned ? '[Static] ' : '')}${esc(p.name)} (:${p.socks_port})</option>`
  )).join('');

  const countryOpts = COMMON_COUNTRIES.map(([code, name]) => (
    `<option value="${code}">${code} — ${name}</option>`
  )).join('');

  const stepsHtml = editing.steps.length === 0
    ? `<div style="font-size:12px;opacity:0.6">No steps yet. Add a primary proxy first, then add fallback proxies or countries.</div>`
    : editing.steps.map((s, idx) => `
      <div class="cb-step-row">
        <span><strong>#${idx + 1}</strong> ${esc(stepLabel(s))}</span>
        <span style="display:flex;gap:4px">
          <button type="button" class="cb-mini-btn" data-up="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="cb-mini-btn" data-down="${idx}" ${idx === editing.steps.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="cb-mini-btn danger" data-rm="${idx}">✕</button>
        </span>
      </div>
    `).join('');

  return `
    <div class="cb-editor">
      <div style="font-weight:700;font-size:13px">${editing.id ? 'Edit Combo' : 'New Combo'}</div>
      <div class="cb-row">
        <input id="cb-name" class="cb-input" style="flex:1;min-width:180px" placeholder="Task name (e.g. US Checkout)" value="${esc(editing.name)}">
        <input id="cb-desc" class="cb-input" style="flex:1;min-width:160px" placeholder="Optional note" value="${esc(editing.description)}">
      </div>

      <div style="display:flex;flex-direction:column;gap:6px">${stepsHtml}</div>

      <div class="cb-row">
        <select id="cb-add-proxy-sel" class="cb-select" style="flex:1;min-width:180px">
          <option value="">Choose a specific proxy...</option>
          ${proxyOpts}
        </select>
        <button type="button" class="cb-mini-btn" id="cb-add-proxy">+ Add proxy</button>
      </div>

      <div class="cb-row">
        <select id="cb-add-country-sel" class="cb-select" style="flex:1;min-width:180px">
          ${countryOpts}
        </select>
        <button type="button" class="cb-mini-btn" id="cb-add-country">+ Add country fallback</button>
      </div>

      <div class="cb-row" style="justify-content:flex-end;margin-top:4px">
        <button type="button" class="btn secondary" id="cb-cancel" style="font-size:12px">Cancel</button>
        <button type="button" class="btn primary" id="cb-save" style="font-size:12px">Save Combo</button>
      </div>
    </div>
  `;
}

function render() {
  const body = dlgEl.querySelector('#cb-body');
  const parts = [];
  if (editing) parts.push(renderEditor());

  if (combos.length === 0 && !editing) {
    parts.push(`<div class="sp-empty">No combos yet. Click <strong>+ New Combo</strong> to build a failover chain for any task (e.g. Static US → Backup US → Free CA).</div>`);
  }

  for (const c of combos) {
    const chain = (c.steps || []).map((s, idx) => (
      `<span class="cb-step-pill ${idx === c.active_step_index ? 'active' : ''}">#${idx + 1} ${esc(stepLabel(s))}</span>`
    )).join('<span style="opacity:0.45">→</span>');

    const activeText = c.active
      ? `Active: ${c.active.socks5 || c.active.http} (${c.active.provider}${c.active.latency_ms ? `, ${c.active.latency_ms}ms` : ''})`
      : 'No healthy proxy currently available in chain';

    const apiPath = `${location.origin}/api/combos/${c.slug}/proxy.txt?format=socks-url`;

    parts.push(`
      <div class="cb-card">
        <div class="cb-card-top">
          <div>
            <div style="font-weight:700;font-size:14px">${esc(c.name)}</div>
            ${c.description ? `<div style="font-size:11px;opacity:0.65">${esc(c.description)}</div>` : ''}
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="cb-mini-btn" data-copy-api="${esc(apiPath)}" title="Copy task API URL">Copy API</button>
            <button type="button" class="cb-mini-btn" data-edit="${esc(c.id)}">Edit</button>
            <button type="button" class="cb-mini-btn danger" data-del="${esc(c.id)}">Delete</button>
          </div>
        </div>
        <div class="cb-chain">${chain || '<span style="opacity:0.5">Empty chain</span>'}</div>
        <div class="cb-active-line">${esc(activeText)}</div>
      </div>
    `);
  }

  body.innerHTML = parts.join('');

  if (editing) {
    body.querySelector('#cb-name').addEventListener('input', (e) => { editing.name = e.target.value; });
    body.querySelector('#cb-desc').addEventListener('input', (e) => { editing.description = e.target.value; });
    body.querySelector('#cb-cancel').addEventListener('click', () => { editing = null; render(); });
    body.querySelector('#cb-add-proxy').addEventListener('click', () => {
      const val = body.querySelector('#cb-add-proxy-sel').value;
      if (!val) return;
      editing.steps.push({ type: 'proxy', proxy_id: val });
      render();
    });
    body.querySelector('#cb-add-country').addEventListener('click', () => {
      const val = body.querySelector('#cb-add-country-sel').value;
      if (!val) return;
      editing.steps.push({ type: 'country', country: val });
      render();
    });
    body.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.up);
      if (i <= 0) return;
      [editing.steps[i - 1], editing.steps[i]] = [editing.steps[i], editing.steps[i - 1]];
      render();
    }));
    body.querySelectorAll('[data-down]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.down);
      if (i >= editing.steps.length - 1) return;
      [editing.steps[i], editing.steps[i + 1]] = [editing.steps[i + 1], editing.steps[i]];
      render();
    }));
    body.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => {
      editing.steps.splice(Number(b.dataset.rm), 1);
      render();
    }));
    body.querySelector('#cb-save').addEventListener('click', async () => {
      if (!editing.name.trim()) return toast('Enter a combo name', 'error');
      try {
        await apiJson('/api/combos', { method: 'POST', body: JSON.stringify(editing) });
        editing = null;
        toast('Combo saved');
        await loadAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  body.querySelectorAll('[data-copy-api]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.dataset.copyApi);
      toast('Combo API URL copied (append &token=YOUR_API_TOKEN for external scripts)');
    } catch {
      toast('Could not copy', 'error');
    }
  }));

  body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    const found = combos.find((x) => x.id === b.dataset.edit);
    if (!found) return;
    editing = { id: found.id, name: found.name, description: found.description || '', steps: structuredClone(found.steps || []) };
    render();
  }));

  body.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!window.confirm('Delete this combo profile?')) return;
    try {
      await apiJson(`/api/combos/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' });
      toast('Combo deleted');
      await loadAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  }));
}

async function loadAll() {
  const [st, cb] = await Promise.all([
    invoke('get_state').catch(() => ({ profiles: [] })),
    apiJson('/api/combos').catch(() => ({ combos: [] })),
  ]);
  profiles = st.profiles || [];
  combos = cb.combos || [];
  render();
}

export function openCombos() {
  if (!dlgEl) dlgEl = createDialog();
  editing = null;
  dlgEl.showModal();
  loadAll();
}

function mountButton() {
  if (document.getElementById('btn-combos')) return;
  const anchor = document.querySelector('#btn-pick-server') || document.querySelector('#btn-add');
  if (!anchor || !anchor.parentElement) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-combos';
  btn.className = 'btn cb-trigger-btn';
  btn.innerHTML = '<span>🔀</span><span>Combos</span>';
  btn.addEventListener('click', openCombos);
  anchor.parentElement.insertBefore(btn, anchor);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountButton);
} else {
  mountButton();
}
