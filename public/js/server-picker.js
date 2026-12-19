// "Pick a Server" Free VPN & Country Proxy Browser Modal
// Supports VPN Gate (.ovpn), GeoNode, Monosans, ProxyScrape with Favorites,
// Same-Country Auto-Fallback, and Static/Pinned Lock.

import { toast } from './toast.js';

let modalEl = null;
let currentSource = 'all';
let searchQuery = '';
let searchTimer = null;
let lastCounts = { all: 0, favorites: 0, vpngate: 0, vpnbook: 0, geonode: 0, monosans: 0, proxyscrape: 0 };
let loading = false;

function flagEmoji(code) {
  const c = String(code || '').toUpperCase();
  if (c.length !== 2) return '🌐';
  const offset = 127397;
  return String.fromCodePoint(c.charCodeAt(0) + offset, c.charCodeAt(1) + offset);
}

function signalLevel(server) {
  if (server.source === 'vpngate') {
    if (server.speed_mbps >= 100 && (server.latency_ms ?? 999) < 100) return { bars: 4, cls: 'good' };
    if (server.speed_mbps >= 40) return { bars: 3, cls: 'good' };
    if (server.speed_mbps >= 10) return { bars: 2, cls: 'ok' };
    return { bars: 1, cls: 'weak' };
  }
  const lat = server.latency_ms;
  if (lat !== null && lat < 300) return { bars: 4, cls: 'good' };
  if (lat !== null && lat < 900) return { bars: 3, cls: 'good' };
  if (server.uptime >= 80 || (lat !== null && lat < 2000)) return { bars: 2, cls: 'ok' };
  return { bars: 1, cls: 'weak' };
}

function renderSignal(server) {
  const { bars, cls } = signalLevel(server);
  return `<span class="sp-signal ${cls}" title="${server.latency_ms ? `${server.latency_ms} ms` : 'Signal'}">${
    [1, 2, 3, 4].map((n) => `<span class="${n <= bars ? 'on' : ''}"></span>`).join('')
  }</span>`;
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) throw new Error(data.error || 'Request failed');
  return data;
}

function createModal() {
  const dlg = document.createElement('dialog');
  dlg.id = 'dlg-server-picker';
  dlg.innerHTML = `
    <div class="sp-wrap">
      <div class="sp-header">
        <div class="sp-header-left">
          <button type="button" class="sp-icon-btn" id="sp-close" aria-label="Close">✕</button>
          <div>
            <h2 class="sp-title">Pick a server</h2>
            <div class="sp-subtitle" id="sp-subtitle">Loading free servers...</div>
          </div>
        </div>
        <button type="button" class="sp-icon-btn refresh" id="sp-refresh" title="Refresh all sources" aria-label="Refresh">↻</button>
      </div>

      <div class="sp-controls">
        <div class="sp-search-box">
          <span class="sp-search-icon">🔍</span>
          <input id="sp-search" type="text" placeholder="Search country, code (KR, US, JP), IP or host..." autocomplete="off">
          <button type="button" class="sp-clear-btn" id="sp-clear" hidden>✕</button>
        </div>

        <div class="sp-pills" id="sp-pills"></div>

        <div class="sp-quick-actions">
          <button type="button" class="sp-action-card green" id="sp-add-file">
            <span style="font-size:18px">📄</span>
            <div>
              <div class="sp-action-title">Add a file</div>
              <div class="sp-action-sub">WireGuard .conf or .zip</div>
            </div>
          </button>
          <button type="button" class="sp-action-card" id="sp-add-warp">
            <span style="font-size:18px">⚡</span>
            <div>
              <div class="sp-action-title">Cloudflare WARP</div>
              <div class="sp-action-sub">Free instant WireGuard proxy</div>
            </div>
          </button>
        </div>

        <div class="sp-mode-bar">
          <div class="sp-mode-group">
            <label class="sp-mode-label" title="If this proxy fails, automatically switch to another working proxy from the same country">
              <input type="radio" name="sp-mode" value="fallback" checked>
              <span><strong>Auto-fallback</strong> (same country)</span>
            </label>
            <label class="sp-mode-label" title="Lock this exact proxy IP & port permanently (never switches & protected from cleanup)">
              <input type="radio" name="sp-mode" value="static">
              <span><strong>Keep static</strong> (pinned)</span>
            </label>
          </div>
          <span style="opacity:0.6;font-size:11px">Connect mode</span>
        </div>

        <div class="sp-mode-bar" style="background:rgba(46,204,113,0.07);border-color:rgba(46,204,113,0.28)">
          <span style="font-size:12px"><strong>⚡ Auto-find verified proxy:</strong></span>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <select id="sp-find-country" class="cb-select" style="padding:4px 8px;font-size:12px">
              <option value="US">🇺🇸 US</option>
              <option value="GB">🇬🇧 GB</option>
              <option value="DE">🇩🇪 DE</option>
              <option value="CA">🇨🇦 CA</option>
              <option value="NL">🇳🇱 NL</option>
              <option value="FR">🇫🇷 FR</option>
              <option value="JP">🇯🇵 JP</option>
              <option value="KR">🇰🇷 KR</option>
              <option value="SG">🇸🇬 SG</option>
              <option value="IN">🇮🇳 IN</option>
              <option value="BR">🇧🇷 BR</option>
              <option value="VN">🇻🇳 VN</option>
              <option value="ID">🇮🇩 ID</option>
              <option value="PL">🇵🇱 PL</option>
              <option value="">🌐 Any</option>
            </select>
            <button type="button" id="sp-find-btn" class="sp-btn ovpn">Find &amp; Connect</button>
          </div>
        </div>
      </div>

      <div class="sp-list" id="sp-list">
        <div class="sp-empty">Fetching free servers from VPN Gate, GeoNode, Monosans & ProxyScrape...</div>
      </div>
    </div>
  `;

  dlg.querySelector('#sp-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });

  dlg.querySelector('#sp-refresh').addEventListener('click', () => loadCatalog(true));

  const searchInput = dlg.querySelector('#sp-search');
  const clearBtn = dlg.querySelector('#sp-clear');
  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    clearBtn.hidden = !searchQuery;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadCatalog(false), 120);
  });
  clearBtn.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    clearBtn.hidden = true;
    loadCatalog(false);
  });

  dlg.querySelector('#sp-add-file').addEventListener('click', () => {
    dlg.close();
    document.querySelector('#btn-add')?.click();
  });

  dlg.querySelector('#sp-add-warp').addEventListener('click', () => {
    dlg.close();
    document.querySelector('#btn-warp')?.click() || document.querySelector('#empty-warp')?.click();
  });

  dlg.querySelector('#sp-find-btn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const country = dlg.querySelector('#sp-find-country').value;
    const mode = dlg.querySelector('input[name="sp-mode"]:checked')?.value || 'fallback';
    const isStatic = mode === 'static';
    btn.disabled = true;
    btn.textContent = 'Testing...';
    try {
      const res = await fetchJson('/api/catalog/find-working', {
        method: 'POST',
        body: JSON.stringify({ country, pinned: isStatic, auto_fallback: !isStatic }),
      });
      toast(`Verified & connected! ${res.protocol.toUpperCase()} :${res.port} (${res.exit_ip}, ${res.latency_ms}ms)`);
      loadCatalog(false);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Find & Connect';
    }
  });

  document.body.appendChild(dlg);
  return dlg;
}

function renderPills(counts) {
  const pillsEl = modalEl.querySelector('#sp-pills');
  const defs = [
    { id: 'all', label: 'All' },
    { id: 'favorites', label: 'Favorites' },
    { id: 'vpngate', label: 'VPN Gate' },
    { id: 'vpnbook', label: 'VPNBook' },
    { id: 'geonode', label: 'GeoNode' },
    { id: 'monosans', label: 'Monosans' },
    { id: 'proxyscrape', label: 'ProxyScrape' },
  ];
  pillsEl.innerHTML = defs.map((d) => `
    <button type="button" class="sp-pill ${currentSource === d.id ? 'active' : ''}" data-source="${d.id}">
      <span>${d.label}</span>
      <span class="sp-count">${counts[d.id] ?? 0}</span>
    </button>
  `).join('');

  pillsEl.querySelectorAll('.sp-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentSource = btn.dataset.source;
      loadCatalog(false);
    });
  });
}

function renderServers(data) {
  const listEl = modalEl.querySelector('#sp-list');
  const subtitleEl = modalEl.querySelector('#sp-subtitle');
  lastCounts = data.counts || lastCounts;
  renderPills(lastCounts);

  const activeSources = ['vpngate', 'vpnbook', 'geonode', 'monosans', 'proxyscrape'].filter((k) => (lastCounts[k] || 0) > 0).length;
  subtitleEl.textContent = `${lastCounts.all} free servers from ${activeSources} sources${data.total_matched !== lastCounts.all ? ` · ${data.total_matched} shown` : ''}`;

  if (!data.servers || data.servers.length === 0) {
    listEl.innerHTML = `<div class="sp-empty">No servers match your filter. Try clearing the search or clicking Refresh (↻).</div>`;
    return;
  }

  const ovpnNotice = (currentSource === 'vpngate' || currentSource === 'vpnbook')
    ? `<div style="padding:10px 12px;border-radius:10px;border:1px solid rgba(59,130,246,0.32);background:rgba(59,130,246,0.08);font-size:11.5px;line-height:1.45;display:flex;flex-direction:column;gap:8px">
         <div>
           <strong>One-click OpenVPN (${currentSource === 'vpnbook' ? 'VPNBook' : 'VPN Gate'}):</strong>
           ${currentSource === 'vpnbook'
             ? 'Free login auto-filled from VPNBook page (rotates weekly).'
             : 'Leave blank for anonymous login, or enter credentials if a server asks (default: <code>vpn</code> / <code>vpn</code>).'}
         </div>
         <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
           <input id="sp-ovpn-user" class="cb-input" style="flex:1;min-width:110px;padding:5px 8px;font-size:11.5px" placeholder="Username" value="${currentSource === 'vpnbook' ? 'vpnbook' : 'vpn'}">
           <input id="sp-ovpn-pass" class="cb-input" type="text" style="flex:1;min-width:110px;padding:5px 8px;font-size:11.5px" placeholder="Password" value="${currentSource === 'vpnbook' ? escapeHtml(data.servers.find((x) => x.source === 'vpnbook' && x.auth_pass)?.auth_pass || '') : 'vpn'}">
         </div>
         <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:11px;opacity:0.88">
           <a href="https://www.vpnbook.com/freevpn/openvpn" target="_blank" rel="noopener" style="color:#60a5fa">VPNBook Password Page ↗</a>
           <a href="https://www.vpngate.net/en/" target="_blank" rel="noopener" style="color:#60a5fa">VPN Gate Guide ↗</a>
           <a href="https://account.protonvpn.com/signup?plan=free" target="_blank" rel="noopener" style="color:#34d399">Proton VPN Free (WireGuard) ↗</a>
         </div>
       </div>`
    : '';

  listEl.innerHTML = ovpnNotice + data.servers.map((s) => {
    const details = [];
    details.push(s.hostname);
    if (s.speed_mbps > 0) details.push(`${s.speed_mbps} Mbps`);
    if (s.latency_ms) details.push(`${s.latency_ms} ms`);
    if (s.uptime > 0) details.push(`${s.uptime}% up`);
    if (s.source === 'vpnbook' && s.auth_pass) details.push(`login: ${s.auth_user}/${s.auth_pass}`);
    if (s.verified) details.push(`✅ ${s.vps_latency_ms}ms here`);
    else if (s.failed_here) details.push('✕ unreachable here');

    const actionHtml = s.protocol === 'ovpn'
      ? `<button type="button" class="sp-btn" data-connect="${s.id}" data-ovpn="1">Connect</button>
         <a class="sp-btn ovpn" href="/api/catalog/ovpn/${encodeURIComponent(s.id)}" download title="Download .ovpn file" style="text-decoration:none;padding:5px 7px">↓</a>`
      : `<button type="button" class="sp-btn" data-connect="${s.id}">Connect</button>`;

    return `
      <div class="sp-card">
        <div class="sp-card-left">
          <div class="sp-flag">${flagEmoji(s.country)}</div>
          <div class="sp-info">
            <div class="sp-country">${escapeHtml(s.country_name)}</div>
            <div class="sp-meta">
              <span class="sp-badge ${s.source}">${escapeHtml(s.source_label)}</span>
              <span class="sp-badge proto">${escapeHtml(s.protocol)}</span>
              <span>${escapeHtml(details.join(' · '))}</span>
            </div>
          </div>
        </div>
        <div class="sp-card-right">
          ${renderSignal(s)}
          <button type="button" class="sp-star ${s.favorite ? 'fav' : ''}" data-fav="${s.id}" title="Favorite">${s.favorite ? '★' : '☆'}</button>
          ${actionHtml}
        </div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('[data-fav]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.fav;
      try {
        await fetchJson('/api/catalog/favorite', { method: 'POST', body: JSON.stringify({ id }) });
        loadCatalog(false);
      } catch (e) {
        toast(e.message, 'error');
      }
    });
  });

  listEl.querySelectorAll('[data-connect]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.connect;
      const mode = modalEl.querySelector('input[name="sp-mode"]:checked')?.value || 'fallback';
      const isStatic = mode === 'static';
      btn.disabled = true;
      btn.textContent = '...';
      try {
        const ovpnUser = modalEl.querySelector('#sp-ovpn-user')?.value.trim() || '';
        const ovpnPass = modalEl.querySelector('#sp-ovpn-pass')?.value || '';
        const res = await fetchJson('/api/catalog/connect', {
          method: 'POST',
          body: JSON.stringify({
            id,
            pinned: isStatic,
            auto_fallback: !isStatic,
            username: ovpnUser || undefined,
            password: ovpnPass || undefined,
          }),
        });
        if (res.protocol === 'ovpn') {
          toast(`Starting OpenVPN tunnel on SOCKS5 :${res.port} — check Logs tab for status`);
        } else {
          const extra = res.switched_from ? ' (auto-switched to working server)' : '';
          toast(`Connected ${res.protocol.toUpperCase()} :${res.port} · ${res.exit_ip} (${res.latency_ms}ms)${extra}`);
        }
        btn.textContent = '✓ On';
      } catch (e) {
        toast(e.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Connect';
      }
    });
  });
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

async function loadCatalog(force = false) {
  if (!modalEl || loading) return;
  loading = true;
  const refreshBtn = modalEl.querySelector('#sp-refresh');
  refreshBtn.classList.add('sp-spin');
  try {
    const qs = new URLSearchParams({
      source: currentSource,
      q: searchQuery,
      refresh: force ? '1' : '0',
    });
    const data = await fetchJson(`/api/catalog?${qs.toString()}`);
    renderServers(data);
  } catch (e) {
    modalEl.querySelector('#sp-list').innerHTML = `<div class="sp-empty">Failed to load servers: ${escapeHtml(e.message)}</div>`;
  } finally {
    loading = false;
    refreshBtn.classList.remove('sp-spin');
  }
}

export function openServerPicker() {
  if (!modalEl) modalEl = createModal();
  modalEl.showModal();
  loadCatalog(false);
}

function mountTriggerButton() {
  if (document.getElementById('btn-pick-server')) return;
  const addBtn = document.querySelector('#btn-add');
  if (!addBtn || !addBtn.parentElement) return;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-pick-server';
  btn.className = 'btn sp-trigger-btn';
  btn.innerHTML = '<span>🌍</span><span>Pick a server</span>';
  btn.addEventListener('click', openServerPicker);
  addBtn.parentElement.insertBefore(btn, addBtn);
}

function enhanceWarpDialog() {
  const warpDlg = document.querySelector('#dlg-warp');
  if (!warpDlg || document.getElementById('vpm-warp-country-tip')) return;
  const target = warpDlg.querySelector('form') || warpDlg;
  const tip = document.createElement('div');
  tip.id = 'vpm-warp-country-tip';
  tip.style.cssText = 'margin:10px 0 12px;padding:10px 12px;border-radius:10px;border:1px solid rgba(245,185,66,0.35);background:rgba(245,185,66,0.08);font-size:12px;line-height:1.45;';
  tip.innerHTML = `
    <div style="font-weight:600;color:#f5b942;margin-bottom:4px">ℹ️ Why does WARP show your VPS country?</div>
    <div style="opacity:0.85">Cloudflare WARP uses Anycast routing, so it always exits in the nearest datacenter to your VPS (e.g., Finland). Need a specific country IP like US, UK, JP, or DE?</div>
    <button type="button" id="vpm-warp-open-picker" class="btn sp-trigger-btn" style="margin-top:8px;font-size:12px;padding:5px 10px">🌍 Pick a verified country server →</button>
  `;
  const footer = target.querySelector('footer');
  if (footer) target.insertBefore(tip, footer);
  else target.appendChild(tip);

  tip.querySelector('#vpm-warp-open-picker').addEventListener('click', () => {
    warpDlg.close();
    openServerPicker();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    mountTriggerButton();
    enhanceWarpDialog();
  });
} else {
  mountTriggerButton();
  enhanceWarpDialog();
}
