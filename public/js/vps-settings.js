// VPS / Server Customization panel injected cleanly into Settings -> General tab.
// Adds health check interval tuning (for CPU savings) and live server status.

import { invoke } from './api.js';
import { toast } from './toast.js';

function formatUptime(secs) {
  const s = Math.floor(secs || 0);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  return d > 0 ? `${d}d ${h % 24}h` : `${h}h ${m % 60}m`;
}

function mountVpsPanel() {
  const panel = document.querySelector('[data-panel="general"]');
  if (!panel || document.getElementById('vpm-vps-panel')) return;

  const box = document.createElement('div');
  box.id = 'vpm-vps-panel';
  box.style.cssText = 'margin-top:14px;padding-top:14px;border-top:1px solid var(--border, rgba(128,128,128,0.22));display:flex;flex-direction:column;gap:10px;';

  box.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
      <div style="font-size:12px;font-weight:700;opacity:0.9">VPS Server &amp; Performance</div>
      <span id="vpm-vps-status" style="font-size:11px;opacity:0.7">Checking...</span>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px">
      <label for="vpm-check-interval" style="opacity:0.85">Health check interval (higher = lower CPU)</label>
      <div style="display:flex;align-items:center;gap:6px">
        <select id="vpm-check-interval" class="cb-select" style="padding:4px 8px;font-size:12px">
          <option value="30">30s (fast)</option>
          <option value="60">60s (balanced)</option>
          <option value="90">90s (recommended)</option>
          <option value="180">3 min (low CPU)</option>
          <option value="300">5 min (ultra-low CPU)</option>
        </select>
        <button type="button" id="vpm-check-save" class="btn secondary" style="padding:4px 10px;font-size:12px">Apply</button>
      </div>
    </div>
  `;

  panel.appendChild(box);

  async function refresh() {
    try {
      const [hzRes, st] = await Promise.all([
        fetch('/healthz').then((r) => r.json()).catch(() => null),
        invoke('get_state').catch(() => null),
      ]);
      if (hzRes) {
        box.querySelector('#vpm-vps-status').textContent =
          `v${hzRes.version} · Up ${formatUptime(hzRes.uptime_secs)} · ${hzRes.running}/${hzRes.total} active · wireproxy ${hzRes.wireproxy ? '✓' : '✕'}`;
      }
      if (st?.settings?.check_interval_secs) {
        const sel = box.querySelector('#vpm-check-interval');
        const val = String(st.settings.check_interval_secs);
        if ([...sel.options].some((o) => o.value === val)) sel.value = val;
      }
    } catch {
      // ignore
    }
  }

  box.querySelector('#vpm-check-save').addEventListener('click', async () => {
    try {
      const st = await invoke('get_state');
      const next = {
        ...st.settings,
        check_interval_secs: Number(box.querySelector('#vpm-check-interval').value) || 90,
      };
      await invoke('save_settings', { settings: next });
      toast(`Health check interval set to ${next.check_interval_secs}s`);
    } catch (e) {
      toast(e.message, 'error');
    }
  });

  const dlg = panel.closest('dialog');
  if (dlg) {
    new MutationObserver(() => {
      if (dlg.open) refresh();
    }).observe(dlg, { attributes: true, attributeFilter: ['open'] });
  }
  refresh();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountVpsPanel);
} else {
  mountVpsPanel();
}
