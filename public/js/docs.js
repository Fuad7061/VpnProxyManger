// Built-in Dashboard Docs & Live cURL API Reference Modal

import { invoke } from './api.js';
import { toast } from './toast.js';

let dlgEl = null;
let activeTab = 'quickstart';
let realToken = '';
let showToken = false;

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function maskToken(t) {
  if (!t) return '<YOUR_API_TOKEN>';
  if (showToken) return t;
  return t.length > 8 ? `${t.slice(0, 4)}${'*'.repeat(Math.min(12, t.length - 8))}${t.slice(-4)}` : '********';
}

function codeBlock(cmdDisplay, cmdCopy) {
  const safeCopy = encodeURIComponent(cmdCopy);
  return `
    <div class="doc-code-wrap">
      <pre class="doc-code">${esc(cmdDisplay)}</pre>
      <button type="button" class="doc-copy" data-copy="${safeCopy}">Copy</button>
    </div>
  `;
}

function renderTab(tab, origin) {
  const tokDisp = maskToken(realToken);
  const tokReal = realToken || '<YOUR_API_TOKEN>';

  if (tab === 'quickstart') {
    return `
      <div class="doc-grid">
        <div class="doc-card">
          <h3>⚡ WireGuard &amp; Cloudflare WARP</h3>
          <p>Click <strong>Add proxy</strong> to import <code>.conf</code> / <code>.zip</code> files (Proton, Mullvad, Surfshark, Windscribe, self-hosted) or click <strong>Create free Cloudflare WARP</strong> for instant proxies running side-by-side via <code>wireproxy</code>.</p>
        </div>
        <div class="doc-card">
          <h3>🌍 Pick a Server (Free Catalog)</h3>
          <p>Browse live servers from <strong>VPN Gate</strong> (90+ OpenVPN), <strong>VPNBook</strong> (live rotating login), <strong>GeoNode</strong>, <strong>Monosans</strong>, and <strong>ProxyScrape</strong>. Star favorites (★) or click <strong>Connect</strong> to turn any country proxy into a local port.</p>
        </div>
        <div class="doc-card">
          <h3>📌 Static Lock vs Auto-Fallback</h3>
          <p><strong>Auto-fallback</strong> hot-swaps a dead free proxy with another working server from the <em>same country</em> on the same port. <strong>Keep static (pinned)</strong> locks the exact IP permanently and protects it from cleanup.</p>
        </div>
        <div class="doc-card">
          <h3>🔀 Combo Fallback Profiles</h3>
          <p>Build ordered failover chains per task (e.g. <code>Static US → Backup WireGuard → US (auto) → CA (auto)</code>). Every combo exposes one stable API URL that always returns the best healthy proxy.</p>
        </div>
        <div class="doc-card">
          <h3>💾 Persistent Storage &amp; Cleanup</h3>
          <p>All profiles, keys, favorites, and combos persist in <code>/data</code> across Coolify redeploys. Visit <strong>Settings → Backup</strong> anytime to view disk usage, turn off disk logs, or clear unused files.</p>
        </div>
        <div class="doc-card">
          <h3>🔒 Security Tip</h3>
          <p>Set <code>ADMIN_PASSWORD</code> in Coolify for dashboard login, and always set a proxy username/password when exposing SOCKS5/HTTP ports publicly.</p>
        </div>
      </div>
    `;
  }

  if (tab === 'proxies') {
    return `
      <div class="doc-card">
        <h3>List all proxies (JSON) — filter by country or static/pinned</h3>
        <p>Returns status, exit IP, country, latency, SOCKS5/HTTP URLs, and traffic counters.</p>
        ${codeBlock(
          `curl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/proxies"`,
          `curl -H "Authorization: Bearer ${tokReal}" "${origin}/api/proxies"`
        )}
        ${codeBlock(
          `curl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/proxies?country=US&pinned=true"`,
          `curl -H "Authorization: Bearer ${tokReal}" "${origin}/api/proxies?country=US&pinned=true"`
        )}
      </div>
      <div class="doc-card">
        <h3>Plain-text list (ready to paste into bots/scrapers)</h3>
        <p>Supports <code>format=socks-url</code>, <code>http-url</code>, <code>host-port-user-pass</code>, and optional <code>&amp;country=US</code>.</p>
        ${codeBlock(
          `curl "${origin}/api/proxies.txt?format=socks-url&country=US&token=${tokDisp}"`,
          `curl "${origin}/api/proxies.txt?format=socks-url&country=US&token=${tokReal}"`
        )}
      </div>
      <div class="doc-card">
        <h3>Control a proxy (start / stop / restart / check / pin static)</h3>
        ${codeBlock(
          `curl -X POST -H "Authorization: Bearer ${tokDisp}" "${origin}/api/proxies/<ID>/start"\ncurl -X POST -H "Authorization: Bearer ${tokDisp}" "${origin}/api/proxies/<ID>/stop"\ncurl -X POST -H "Authorization: Bearer ${tokDisp}" "${origin}/api/proxies/<ID>/restart"\ncurl -X POST -H "Authorization: Bearer ${tokDisp}" "${origin}/api/proxies/<ID>/check"`,
          `curl -X POST -H "Authorization: Bearer ${tokReal}" "${origin}/api/proxies/<ID>/start"\ncurl -X POST -H "Authorization: Bearer ${tokReal}" "${origin}/api/proxies/<ID>/stop"\ncurl -X POST -H "Authorization: Bearer ${tokReal}" "${origin}/api/proxies/<ID>/restart"\ncurl -X POST -H "Authorization: Bearer ${tokReal}" "${origin}/api/proxies/<ID>/check"`
        )}
        ${codeBlock(
          `curl -X POST -H "Authorization: Bearer ${tokDisp}" -H "Content-Type: application/json" \\\n  -d '{"pinned":true}' "${origin}/api/proxies/<ID>/pin"`,
          `curl -X POST -H "Authorization: Bearer ${tokReal}" -H "Content-Type: application/json" \\\n  -d '{"pinned":true}' "${origin}/api/proxies/<ID>/pin"`
        )}
      </div>
    `;
  }

  if (tab === 'catalog') {
    return `
      <div class="doc-card">
        <h3>Browse free servers (VPN Gate, VPNBook, GeoNode, Monosans, ProxyScrape)</h3>
        <p>Filter by <code>source=all|favorites|vpngate|vpnbook|geonode|monosans|proxyscrape</code>, <code>country=KR</code>, or <code>refresh=1</code>.</p>
        ${codeBlock(
          `curl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/catalog?source=all&country=US"`,
          `curl -H "Authorization: Bearer ${tokReal}" "${origin}/api/catalog?source=all&country=US"`
        )}
      </div>
      <div class="doc-card">
        <h3>Get the single best server for a country</h3>
        ${codeBlock(
          `curl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/catalog/best?country=JP"`,
          `curl -H "Authorization: Bearer ${tokReal}" "${origin}/api/catalog/best?country=JP"`
        )}
      </div>
      <div class="doc-card">
        <h3>Convert any catalog proxy into a live managed port</h3>
        <p>Set <code>pinned: true</code> to lock as static, or <code>auto_fallback: true</code> for same-country failover.</p>
        ${codeBlock(
          `curl -X POST -H "Authorization: Bearer ${tokDisp}" -H "Content-Type: application/json" \\\n  -d '{"id":"<SERVER_ID>","auto_fallback":true,"pinned":false}' \\\n  "${origin}/api/catalog/connect"`,
          `curl -X POST -H "Authorization: Bearer ${tokReal}" -H "Content-Type: application/json" \\\n  -d '{"id":"<SERVER_ID>","auto_fallback":true,"pinned":false}' \\\n  "${origin}/api/catalog/connect"`
        )}
      </div>
      <div class="doc-card">
        <h3>Download OpenVPN config (.ovpn) — VPN Gate &amp; VPNBook</h3>
        <p>Includes automatic OpenVPN 2.6 cipher compatibility fix (<code>data-ciphers</code>).</p>
        ${codeBlock(
          `curl -H "Authorization: Bearer ${tokDisp}" -OJ "${origin}/api/catalog/ovpn/<SERVER_ID>"`,
          `curl -H "Authorization: Bearer ${tokReal}" -OJ "${origin}/api/catalog/ovpn/<SERVER_ID>"`
        )}
      </div>
    `;
  }

  return `
    <div class="doc-card">
      <h3>Combo Fallback Profiles (per-task failover chains)</h3>
      <p>Always returns the highest-priority currently healthy proxy in your combo chain.</p>
      ${codeBlock(
        `curl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/combos"`,
        `curl -H "Authorization: Bearer ${tokReal}" "${origin}/api/combos"`
      )}
      ${codeBlock(
        `curl "${origin}/api/combos/<COMBO_SLUG>/proxy.txt?format=socks-url&token=${tokDisp}"`,
        `curl "${origin}/api/combos/<COMBO_SLUG>/proxy.txt?format=socks-url&token=${tokReal}"`
      )}
      ${codeBlock(
        `curl -X POST -H "Authorization: Bearer ${tokDisp}" -H "Content-Type: application/json" \\\n  -d '{"name":"US Task","steps":[{"type":"proxy","proxy_id":"<ID>"},{"type":"country","country":"US"}]}' \\\n  "${origin}/api/combos"`,
        `curl -X POST -H "Authorization: Bearer ${tokReal}" -H "Content-Type: application/json" \\\n  -d '{"name":"US Task","steps":[{"type":"proxy","proxy_id":"<ID>"},{"type":"country","country":"US"}]}' \\\n  "${origin}/api/combos"`
      )}
    </div>
    <div class="doc-card">
      <h3>Storage, Metrics &amp; Health</h3>
      ${codeBlock(
        `curl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/storage"\ncurl -X POST -H "Authorization: Bearer ${tokDisp}" "${origin}/api/storage/clear-logs"\ncurl -H "Authorization: Bearer ${tokDisp}" "${origin}/api/metrics"\ncurl "${origin}/healthz"`,
        `curl -H "Authorization: Bearer ${tokReal}" "${origin}/api/storage"\ncurl -X POST -H "Authorization: Bearer ${tokReal}" "${origin}/api/storage/clear-logs"\ncurl -H "Authorization: Bearer ${tokReal}" "${origin}/api/metrics"\ncurl "${origin}/healthz"`
      )}
    </div>
  `;
}

function render() {
  const origin = location.origin;
  dlgEl.querySelector('#doc-token-val').textContent = maskToken(realToken);
  dlgEl.querySelector('#doc-token-toggle').textContent = showToken ? 'Hide' : 'Show';

  dlgEl.querySelectorAll('.doc-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === activeTab);
  });

  const body = dlgEl.querySelector('#doc-body');
  body.innerHTML = renderTab(activeTab, origin);
  body.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(decodeURIComponent(btn.dataset.copy));
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
      } catch {
        toast('Could not copy', 'error');
      }
    });
  });
}

function createDialog() {
  const dlg = document.createElement('dialog');
  dlg.id = 'dlg-docs';
  dlg.innerHTML = `
    <div class="doc-wrap">
      <div class="doc-header">
        <div style="display:flex;align-items:center;gap:10px">
          <button type="button" class="sp-icon-btn" id="doc-close" aria-label="Close">✕</button>
          <div>
            <h2 style="margin:0;font-size:17px;font-weight:700">Guide &amp; API Docs</h2>
            <div style="font-size:12px;opacity:0.65">Interactive cURL examples using your live server URL &amp; API token</div>
          </div>
        </div>
      </div>
      <div style="padding:10px 20px 0">
        <div class="doc-token-bar">
          <span>API Bearer Token: <code id="doc-token-val">...</code></span>
          <span style="display:flex;gap:6px">
            <button type="button" class="cb-mini-btn" id="doc-token-toggle">Show</button>
            <button type="button" class="cb-mini-btn" id="doc-token-copy">Copy token</button>
          </span>
        </div>
      </div>
      <div class="doc-tabs">
        <button type="button" class="doc-tab active" data-tab="quickstart">Quick Start</button>
        <button type="button" class="doc-tab" data-tab="proxies">Proxies API</button>
        <button type="button" class="doc-tab" data-tab="catalog">Catalog &amp; VPNBook</button>
        <button type="button" class="doc-tab" data-tab="combos">Combos &amp; Storage</button>
      </div>
      <div class="doc-body" id="doc-body"></div>
    </div>
  `;

  dlg.querySelector('#doc-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });
  dlg.querySelectorAll('.doc-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      render();
    });
  });
  dlg.querySelector('#doc-token-toggle').addEventListener('click', () => {
    showToken = !showToken;
    render();
  });
  dlg.querySelector('#doc-token-copy').addEventListener('click', async () => {
    if (!realToken) return toast('No API token found', 'error');
    await navigator.clipboard.writeText(realToken).catch(() => {});
    toast('API token copied');
  });

  document.body.appendChild(dlg);
  return dlg;
}

export async function openDocs() {
  if (!dlgEl) dlgEl = createDialog();
  showToken = false;
  dlgEl.showModal();
  const st = await invoke('get_state').catch(() => null);
  realToken = st?.settings?.api_token || '';
  render();
}

function mountButton() {
  if (document.getElementById('btn-docs')) return;
  const anchor = document.querySelector('#btn-combos') || document.querySelector('#btn-pick-server') || document.querySelector('#btn-add');
  if (!anchor || !anchor.parentElement) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'btn-docs';
  btn.className = 'btn doc-trigger-btn';
  btn.innerHTML = '<span>📖</span><span>Docs</span>';
  btn.addEventListener('click', openDocs);
  anchor.parentElement.insertBefore(btn, anchor);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountButton);
} else {
  mountButton();
}
