// Storage Management UI injected into Settings -> Backup tab.
// Shows live /data disk usage, log persistence toggle, max log lines, and cleanup actions.

import { toast } from './toast.js';

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i += 1;
  }
  return `${val < 10 && i > 0 ? val.toFixed(1) : Math.round(val)} ${units[i]}`;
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

function createStoragePanel() {
  const wrap = document.createElement('div');
  wrap.id = 'vpm-storage-panel';
  wrap.style.cssText = 'margin-top:18px;padding-top:16px;border-top:1px solid var(--border, rgba(128,128,128,0.22));display:flex;flex-direction:column;gap:12px;';

  wrap.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <div>
        <div style="font-weight:600;font-size:13px">Persistent Storage & Cleanup</div>
        <div id="vpm-storage-path" style="font-size:11px;opacity:0.65">Data persists across redeploys in /data</div>
      </div>
      <span id="vpm-storage-total" style="font-size:12px;font-weight:600;padding:3px 9px;border-radius:999px;background:rgba(128,128,128,0.16)">...</span>
    </div>

    <div id="vpm-storage-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:11px">
      <div style="padding:8px;border-radius:8px;background:rgba(128,128,128,0.08)">
        <div style="opacity:0.65">Configs</div>
        <div id="vpm-st-configs" style="font-weight:600;margin-top:2px">-</div>
      </div>
      <div style="padding:8px;border-radius:8px;background:rgba(128,128,128,0.08)">
        <div style="opacity:0.65">Logs</div>
        <div id="vpm-st-logs" style="font-weight:600;margin-top:2px">-</div>
      </div>
      <div style="padding:8px;border-radius:8px;background:rgba(128,128,128,0.08)">
        <div style="opacity:0.65">Database</div>
        <div id="vpm-st-db" style="font-weight:600;margin-top:2px">-</div>
      </div>
    </div>

    <label style="display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer">
      <input id="vpm-st-persist-logs" type="checkbox">
      <span>Save proxy logs to disk (turn off to keep logs in RAM only & save storage)</span>
    </label>

    <div style="display:flex;align-items:center;gap:8px;font-size:12px">
      <label for="vpm-st-max-lines" style="opacity:0.8">Max log lines per proxy:</label>
      <input id="vpm-st-max-lines" type="number" min="50" max="2000" step="50"
        style="width:82px;padding:4px 8px;border-radius:6px;border:1px solid var(--border,rgba(128,128,128,0.3));background:transparent;color:inherit">
      <button type="button" id="vpm-st-save-opts" class="btn secondary" style="padding:4px 10px;font-size:12px">Apply</button>
    </div>

    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:2px">
      <button type="button" id="vpm-st-clear-logs" class="btn secondary" style="font-size:12px">Clear all logs</button>
      <button type="button" id="vpm-st-prune" class="btn secondary" style="font-size:12px">Clean unused files</button>
      <button type="button" id="vpm-st-del-stopped" class="btn secondary" style="font-size:12px">Delete stopped proxies</button>
      <button type="button" id="vpm-st-reset" class="btn danger" style="font-size:12px">Delete all data</button>
    </div>
  `;

  async function refresh() {
    try {
      const s = await apiJson('/api/storage');
      wrap.querySelector('#vpm-storage-path').textContent = `Stored in ${s.data_dir} (${s.profile_count} proxies)`;
      wrap.querySelector('#vpm-storage-total').textContent = formatBytes(s.total_bytes);
      wrap.querySelector('#vpm-st-configs').textContent = `${formatBytes(s.configs_bytes + s.wireproxy_bytes)} (${s.configs_files})`;
      wrap.querySelector('#vpm-st-logs').textContent = `${formatBytes(s.logs_bytes)} (${s.logs_files})`;
      wrap.querySelector('#vpm-st-db').textContent = formatBytes(s.db_bytes);
      wrap.querySelector('#vpm-st-persist-logs').checked = Boolean(s.persist_logs);
      wrap.querySelector('#vpm-st-max-lines').value = s.max_log_lines || 300;
    } catch {
      // ignore if unauthenticated
    }
  }

  wrap.querySelector('#vpm-st-save-opts').addEventListener('click', async () => {
    try {
      await apiJson('/api/storage/settings', {
        method: 'POST',
        body: JSON.stringify({
          persist_logs: wrap.querySelector('#vpm-st-persist-logs').checked,
          max_log_lines: Number(wrap.querySelector('#vpm-st-max-lines').value) || 300,
        }),
      });
      toast('Storage settings saved');
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  wrap.querySelector('#vpm-st-clear-logs').addEventListener('click', async () => {
    try {
      const r = await apiJson('/api/storage/clear-logs', { method: 'POST' });
      toast(`Cleared logs (freed ${formatBytes(r.freed_bytes)})`);
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  wrap.querySelector('#vpm-st-prune').addEventListener('click', async () => {
    try {
      const r = await apiJson('/api/storage/prune-orphans', { method: 'POST' });
      toast(`Cleaned ${r.removed} unused file(s) (freed ${formatBytes(r.freed_bytes)})`);
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  wrap.querySelector('#vpm-st-del-stopped').addEventListener('click', async () => {
    if (!window.confirm('Delete all stopped proxies and their saved config/log files?')) return;
    try {
      const r = await apiJson('/api/storage/delete-stopped', { method: 'POST' });
      toast(`Deleted ${r.deleted} stopped proxy(ies)`);
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  wrap.querySelector('#vpm-st-reset').addEventListener('click', async () => {
    const answer = window.prompt('This deletes ALL proxies, configs, and logs permanently. Type DELETE to confirm:');
    if (answer !== 'DELETE') return;
    try {
      await apiJson('/api/storage/reset', {
        method: 'POST',
        body: JSON.stringify({ confirm: 'DELETE' }),
      });
      toast('All proxy data deleted');
      refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  wrap._refresh = refresh;
  return wrap;
}

function mountStoragePanel() {
  const backupPane = document.querySelector('#pane-backup')
    || document.querySelector('[data-panel="backup"]')
    || document.querySelector('#settings-backup')?.closest('section, div[role="tabpanel"], .tab-pane, .settings-pane');

  if (!backupPane || document.getElementById('vpm-storage-panel')) return;
  const panel = createStoragePanel();
  backupPane.appendChild(panel);
  panel._refresh();

  // Refresh stats every time the Settings dialog opens
  const observer = new MutationObserver(() => {
    const dlg = backupPane.closest('dialog');
    if (dlg && dlg.open) panel._refresh();
  });
  const dlg = backupPane.closest('dialog');
  if (dlg) observer.observe(dlg, { attributes: true, attributeFilter: ['open'] });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountStoragePanel);
} else {
  mountStoragePanel();
}
