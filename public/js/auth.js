// Lightweight session login overlay for VPS deployments with ADMIN_PASSWORD configured.

let authPromise = null;
let authenticated = false;

function buildLoginOverlay() {
  const overlay = document.createElement('div');
  overlay.id = 'vpm-login-overlay';
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:99999',
    'display:flex', 'align-items:center', 'justify-content:center',
    'background:var(--bg, #0d1117)', 'padding:16px',
  ].join(';');

  overlay.innerHTML = `
    <form id="vpm-login-form" style="
      width:100%;max-width:360px;padding:28px 24px;border-radius:14px;
      background:var(--surface, #161b22);border:1px solid var(--border, #30363d);
      box-shadow:0 20px 50px rgba(0,0,0,0.35);display:flex;flex-direction:column;gap:14px;
      color:var(--text, #e6edf3);font-family:inherit;
    ">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px">
        <img src="/img/logo.png" alt="" style="width:28px;height:28px;border-radius:6px">
        <div>
          <div style="font-size:16px;font-weight:600">VPN Proxy Manager</div>
          <div style="font-size:12px;opacity:0.7">Sign in to manage proxies</div>
        </div>
      </div>
      <label style="display:flex;flex-direction:column;gap:6px;font-size:12px">
        <span>Username</span>
        <input id="vpm-login-user" type="text" autocomplete="username" value="admin" required
          style="padding:9px 11px;border-radius:8px;border:1px solid var(--border,#30363d);background:var(--bg,#0d1117);color:inherit;font-size:14px">
      </label>
      <label style="display:flex;flex-direction:column;gap:6px;font-size:12px">
        <span>Password</span>
        <input id="vpm-login-pass" type="password" autocomplete="current-password" required
          style="padding:9px 11px;border-radius:8px;border:1px solid var(--border,#30363d);background:var(--bg,#0d1117);color:inherit;font-size:14px">
      </label>
      <div id="vpm-login-err" style="font-size:12px;color:#f85149;min-height:16px"></div>
      <button type="submit" style="
        padding:10px 14px;border-radius:8px;border:none;cursor:pointer;
        background:var(--accent, #2f81f7);color:#fff;font-weight:600;font-size:14px
      ">Sign in</button>
    </form>
  `;
  return overlay;
}

function promptLogin() {
  return new Promise((resolve) => {
    const existing = document.getElementById('vpm-login-overlay');
    if (existing) existing.remove();
    const overlay = buildLoginOverlay();
    document.body.appendChild(overlay);
    const form = overlay.querySelector('#vpm-login-form');
    const userInput = overlay.querySelector('#vpm-login-user');
    const passInput = overlay.querySelector('#vpm-login-pass');
    const errEl = overlay.querySelector('#vpm-login-err');
    passInput.focus();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errEl.textContent = '';
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username: userInput.value, password: passInput.value }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          errEl.textContent = d.error || 'Invalid credentials';
          return;
        }
        authenticated = true;
        overlay.remove();
        resolve();
      } catch (err) {
        errEl.textContent = err.message || 'Connection error';
      }
    });
  });
}

export async function ensureAuthenticated() {
  if (authenticated) return;
  if (authPromise) return authPromise;
  authPromise = (async () => {
    const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
    const status = await res.json().catch(() => ({ required: false, authenticated: true }));
    if (!status.required || status.authenticated) {
      authenticated = true;
      return;
    }
    await promptLogin();
  })().finally(() => {
    authPromise = null;
  });
  return authPromise;
}

window.addEventListener('vpm-unauthorized', () => {
  authenticated = false;
  promptLogin().then(() => window.location.reload());
});
