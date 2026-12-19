'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { URL } = require('url');

const { ENV, PUBLIC_DIR } = require('./config');
const { Store, SECRET_KEY } = require('./store');
const { WireproxyRunner } = require('./runner');
const { HealthChecker } = require('./health');
const { ServerCatalog } = require('./catalog');
const { createIpcHandler } = require('./ipc');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);
const SESSION_COOKIE = 'vpm_session';

function signSession(username) {
  const exp = Date.now() + 7 * 24 * 3600 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: username, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET_KEY).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySession(token) {
  if (!token || !token.includes('.')) return false;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SECRET_KEY).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.exp > Date.now();
  } catch {
    return false;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

function readJsonBody(req, limitBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (total === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function formatProxyLine(p, host, format) {
  const auth = p.username ? `${p.username}:${p.password}@` : '';
  const port = format.startsWith('http') ? p.http_port : p.socks_port;
  if (!port) return null;
  switch (format) {
    case 'socks-url':
      return `socks5://${auth}${host}:${p.socks_port}`;
    case 'http-url':
      return `http://${auth}${host}:${p.http_port}`;
    case 'host-port-user-pass':
      return p.username ? `${host}:${port}:${p.username}:${p.password}` : `${host}:${port}`;
    case 'user-pass-host-port':
      return p.username ? `${p.username}:${p.password}@${host}:${port}` : `${host}:${port}`;
    default:
      return `socks5://${auth}${host}:${p.socks_port}`;
  }
}

async function main() {
  const store = new Store();
  const sseClients = new Set();
  let changeTimer = null;

  function broadcastChange() {
    if (sseClients.size === 0) return;
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      const payload = `event: changed\ndata: {}\n\n`;
      for (const client of sseClients) {
        try {
          client.write(payload);
        } catch {
          sseClients.delete(client);
        }
      }
    }, 150);
  }

  const runner = new WireproxyRunner(store, broadcastChange);
  const catalog = new ServerCatalog(store);
  const health = new HealthChecker(store, runner, broadcastChange, catalog);
  const ipc = createIpcHandler({ store, runner, health, onChange: broadcastChange });

  const authRequired = Boolean(ENV.adminPassword);

  function isSessionAuthed(req) {
    if (!authRequired) return true;
    const cookies = parseCookies(req);
    return verifySession(cookies[SESSION_COOKIE]);
  }

  function isApiTokenValid(req, url) {
    const token = store.settings.api_token;
    if (!token) return false;
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const provided = authHeader.slice(7).trim();
      const a = Buffer.from(provided);
      const b = Buffer.from(token);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    const qToken = url.searchParams.get('token');
    if (qToken) {
      const a = Buffer.from(qToken);
      const b = Buffer.from(token);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return false;
  }

  // Static file cache in memory (tiny ~200 KB total) for instant sub-millisecond UI serving
  const staticCache = new Map();
  function serveStatic(req, res, pathname) {
    let rel = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    let filePath = resolved;
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (!path.extname(pathname)) {
        filePath = path.join(PUBLIC_DIR, 'index.html');
      } else {
        res.writeHead(404);
        return res.end('Not found');
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const stat = fs.statSync(filePath);
    const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      return res.end();
    }

    let cached = staticCache.get(filePath);
    if (!cached || cached.etag !== etag) {
      const raw = fs.readFileSync(filePath);
      const gz = COMPRESSIBLE.has(ext) ? zlib.gzipSync(raw, { level: 6 }) : null;
      cached = { etag, raw, gz };
      staticCache.set(filePath, cached);
    }

    const acceptGz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const headers = {
      'Content-Type': mime,
      'ETag': etag,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };

    if (acceptGz && cached.gz) {
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = cached.gz.length;
      res.writeHead(200, headers);
      res.end(cached.gz);
    } else {
      headers['Content-Length'] = cached.raw.length;
      res.writeHead(200, headers);
      res.end(cached.raw);
    }
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = reqUrl.pathname;
    const reqHost = req.headers.host || '';

    try {
      // Health check for Docker / Coolify
      if (pathname === '/healthz') {
        return sendJson(res, 200, {
          ok: true,
          version: ENV.version,
          wireproxy: Boolean(runner.wireproxyPath),
          running: runner.getRunningCount(),
          total: store.profiles.length,
          uptime_secs: Math.floor(process.uptime()),
        });
      }

      // Auth endpoints
      if (pathname === '/api/auth/status' && req.method === 'GET') {
        return sendJson(res, 200, {
          required: authRequired,
          authenticated: isSessionAuthed(req),
          username: authRequired ? ENV.adminUsername : '',
        });
      }

      if (pathname === '/api/auth/login' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const u = String(body.username || '').trim();
        const p = String(body.password || '');
        if (!authRequired || (u === ENV.adminUsername && p === ENV.adminPassword)) {
          const cookie = `${SESSION_COOKIE}=${encodeURIComponent(signSession(u || 'admin'))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`;
          res.setHeader('Set-Cookie', cookie);
          return sendJson(res, 200, { ok: true });
        }
        return sendJson(res, 401, { error: 'Invalid username or password' });
      }

      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
        return sendJson(res, 200, { ok: true });
      }

      // SSE real-time events for dashboard
      if (pathname === '/api/events' && req.method === 'GET') {
        if (!isSessionAuthed(req)) return sendJson(res, 401, { error: 'Unauthorized' });
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        const keepAlive = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(keepAlive);
            sseClients.delete(res);
          }
        }, 25000);
        keepAlive.unref();
        req.on('close', () => {
          clearInterval(keepAlive);
          sseClients.delete(res);
        });
        return;
      }

      // IPC bridge for dashboard UI
      if (pathname.startsWith('/api/ipc/') && req.method === 'POST') {
        if (!isSessionAuthed(req)) return sendJson(res, 401, { error: 'Unauthorized' });
        const command = decodeURIComponent(pathname.slice('/api/ipc/'.length));
        const args = await readJsonBody(req);
        try {
          const result = await ipc.handle(command, args, reqHost);
          return sendJson(res, 200, { ok: true, result });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message || String(err) });
        }
      }

      // Combo Fallback Profiles (ordered chains of specific proxies and/or country rules per task)
      if (pathname.startsWith('/api/combos')) {
        if (!isSessionAuthed(req) && !isApiTokenValid(req, reqUrl)) {
          return sendJson(res, 401, { error: 'Unauthorized' });
        }
        if (!Array.isArray(store.data.combos)) store.data.combos = [];

        const resolveCombo = async (combo, host) => {
          const steps = Array.isArray(combo.steps) ? combo.steps : [];
          let active = null;
          let activeStepIndex = -1;

          for (let i = 0; i < steps.length; i += 1) {
            const step = steps[i];
            if (step.type === 'proxy' && step.proxy_id) {
              const p = store.findProfile(step.proxy_id);
              if (!p) continue;
              const s = ipc.serializeProfile(p);
              if (s.status === 'running') {
                const auth = s.username ? `${s.username}:${s.password}@` : '';
                active = {
                  step_type: 'proxy',
                  step_index: i,
                  id: s.id,
                  name: s.name,
                  provider: s.provider || (s.is_warp ? 'Cloudflare WARP' : 'WireGuard'),
                  country: s.country || s.target_country,
                  exit_ip: s.exit_ip,
                  latency_ms: s.latency_ms,
                  pinned: s.pinned,
                  socks5: `socks5://${auth}${host}:${s.socks_port}`,
                  http: s.http_port ? `http://${auth}${host}:${s.http_port}` : null,
                  socks_port: s.socks_port,
                  http_port: s.http_port,
                  host,
                  username: s.username,
                  password: s.password,
                };
                activeStepIndex = i;
                break;
              }
            } else if (step.type === 'country' && step.country) {
              const code = String(step.country).toUpperCase();
              // First prefer any already-running local proxy in that country (zero extra latency!)
              const runningLocal = store.profiles
                .map((p) => ipc.serializeProfile(p))
                .filter((s) => s.status === 'running' && String(s.country || s.target_country || '').toUpperCase() === code)
                .sort((a, b) => (a.latency_ms ?? 99999) - (b.latency_ms ?? 99999))[0];

              if (runningLocal) {
                const auth = runningLocal.username ? `${runningLocal.username}:${runningLocal.password}@` : '';
                active = {
                  step_type: 'country-local',
                  step_index: i,
                  id: runningLocal.id,
                  name: runningLocal.name,
                  provider: runningLocal.provider || 'Local',
                  country: code,
                  exit_ip: runningLocal.exit_ip,
                  latency_ms: runningLocal.latency_ms,
                  pinned: runningLocal.pinned,
                  socks5: `socks5://${auth}${host}:${runningLocal.socks_port}`,
                  http: runningLocal.http_port ? `http://${auth}${host}:${runningLocal.http_port}` : null,
                  socks_port: runningLocal.socks_port,
                  http_port: runningLocal.http_port,
                  host,
                  username: runningLocal.username,
                  password: runningLocal.password,
                };
                activeStepIndex = i;
                break;
              }

              // Fallback to live free catalog server for that country (no extra polling CPU)
              if (catalog.servers.length > 0) {
                const pick = catalog.pickFallback(code);
                if (pick) {
                  active = {
                    step_type: 'country-catalog',
                    step_index: i,
                    id: pick.id,
                    name: `${pick.country_name} (${pick.source_label})`,
                    provider: pick.source_label,
                    country: code,
                    exit_ip: pick.host,
                    latency_ms: pick.latency_ms,
                    pinned: false,
                    socks5: pick.protocol === 'socks5' ? `socks5://${pick.host}:${pick.port}` : null,
                    http: pick.protocol === 'http' ? `http://${pick.host}:${pick.port}` : null,
                    host: pick.host,
                    socks_port: pick.protocol === 'socks5' ? pick.port : 0,
                    http_port: pick.protocol === 'http' ? pick.port : 0,
                    username: '',
                    password: '',
                  };
                  activeStepIndex = i;
                  break;
                }
              }
            }
          }

          return { ...combo, active, active_step_index: activeStepIndex };
        };

        const host = ipc.resolveHost(reqHost);

        if (pathname === '/api/combos' && req.method === 'GET') {
          const resolved = await Promise.all(store.data.combos.map((c) => resolveCombo(c, host)));
          return sendJson(res, 200, { ok: true, combos: resolved });
        }

        if (pathname === '/api/combos' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          if (!name) return sendJson(res, 400, { ok: false, error: 'Combo name is required' });
          const rawSteps = Array.isArray(body.steps) ? body.steps : [];
          const steps = rawSteps
            .map((s) => {
              if (s.type === 'proxy' && s.proxy_id) return { type: 'proxy', proxy_id: String(s.proxy_id) };
              if (s.type === 'country' && s.country) return { type: 'country', country: String(s.country).trim().toUpperCase().slice(0, 2) };
              return null;
            })
            .filter(Boolean);

          const slug = String(body.slug || name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'combo';
          let existing = body.id ? store.data.combos.find((c) => c.id === body.id) : null;
          if (existing) {
            existing.name = name;
            existing.slug = slug;
            existing.description = String(body.description || '').trim();
            existing.steps = steps;
          } else {
            existing = {
              id: crypto.randomBytes(5).toString('hex'),
              name,
              slug,
              description: String(body.description || '').trim(),
              steps,
              created_at: Date.now(),
            };
            store.data.combos.push(existing);
          }
          store.saveNow();
          const resolved = await resolveCombo(existing, host);
          return sendJson(res, 200, { ok: true, combo: resolved });
        }

        const comboProxyMatch = pathname.match(/^\/api\/combos\/([^/]+)\/proxy(\.txt)?$/);
        if (comboProxyMatch && req.method === 'GET') {
          const key = decodeURIComponent(comboProxyMatch[1]).toLowerCase();
          const asText = Boolean(comboProxyMatch[2]);
          const combo = store.data.combos.find((c) => c.id.toLowerCase() === key || c.slug.toLowerCase() === key);
          if (!combo) return sendJson(res, 404, { ok: false, error: 'Combo not found' });
          const resolved = await resolveCombo(combo, host);
          if (!resolved.active) {
            if (asText) return sendText(res, 503, '');
            return sendJson(res, 503, { ok: false, error: 'No healthy proxy available in this combo chain' });
          }
          if (asText) {
            const fmt = reqUrl.searchParams.get('format') || 'socks-url';
            const line = fmt.startsWith('http') && resolved.active.http
              ? resolved.active.http
              : (resolved.active.socks5 || resolved.active.http || '');
            return sendText(res, 200, line ? `${line}\n` : '');
          }
          return sendJson(res, 200, {
            ok: true,
            combo: { id: combo.id, name: combo.name, slug: combo.slug },
            active: {
              ...resolved.active,
              password: resolved.active.password ? '***' : '',
            },
          });
        }

        const comboDelMatch = pathname.match(/^\/api\/combos\/([^/]+)$/);
        if (comboDelMatch && req.method === 'DELETE') {
          const id = decodeURIComponent(comboDelMatch[1]);
          store.data.combos = store.data.combos.filter((c) => c.id !== id);
          store.saveNow();
          return sendJson(res, 200, { ok: true });
        }
      }

      // Free multi-source Server Catalog (VPN Gate, GeoNode, Monosans, ProxyScrape)
      if (pathname.startsWith('/api/catalog')) {
        if (!isSessionAuthed(req) && !isApiTokenValid(req, reqUrl)) {
          return sendJson(res, 401, { error: 'Unauthorized' });
        }

        if (pathname === '/api/catalog' && req.method === 'GET') {
          const force = reqUrl.searchParams.get('refresh') === '1';
          await catalog.ensureFresh(force);
          const data = catalog.query({
            source: reqUrl.searchParams.get('source') || 'all',
            q: reqUrl.searchParams.get('q') || '',
            country: reqUrl.searchParams.get('country') || '',
            onlyConnectable: reqUrl.searchParams.get('connectable') === '1',
          });
          return sendJson(res, 200, { ok: true, ...data });
        }

        if (pathname === '/api/catalog/favorite' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const favs = catalog.toggleFavorite(String(body.id || ''));
          return sendJson(res, 200, { ok: true, favorites: favs });
        }

        if (pathname === '/api/catalog/verify' && req.method === 'POST') {
          const body = await readJsonBody(req);
          await catalog.ensureFresh(false);
          const result = await catalog.verifyServer(String(body.id || ''), 5);
          return sendJson(res, 200, { ok: true, ...result });
        }

        if (pathname === '/api/catalog/find-working' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const country = String(body.country || '').trim().toUpperCase();
          const pinned = Boolean(body.pinned);
          const autoFallback = pinned ? false : (body.auto_fallback !== false);
          const found = await catalog.findWorkingForCountry(country, { maxTries: 16, batchSize: 4 });
          if (!found) {
            return sendJson(res, 404, {
              ok: false,
              error: `No working free proxy found for ${country || 'any country'} from your VPS right now. Try Refresh or another country.`,
            });
          }
          const { srv, probe } = found;
          const isHttp = srv.protocol === 'http';
          const { socksPort } = store.allocatePortPair();
          const id = crypto.randomBytes(6).toString('hex');
          const profile = {
            id,
            name: String(body.name || `${srv.country_name} (${srv.source_label})`).trim(),
            account: `Free · ${srv.country}`,
            server: `${srv.source_label} · ${srv.host}:${srv.port}`,
            endpoint: `${srv.host}:${srv.port}`,
            key_id: '',
            socks_port: isHttp ? 0 : socksPort,
            http_port: isHttp ? socksPort : 0,
            username: '',
            password_enc: '',
            enabled: true,
            tunnel_domains: [],
            via: '',
            last: { ip: probe.exit_ip, country: probe.country, latency_ms: probe.latency_ms, at: Math.floor(Date.now() / 1000) },
            is_warp: false,
            kind: 'relay',
            provider: srv.source_label,
            target_country: srv.country,
            auto_fallback: autoFallback,
            pinned,
            upstream_protocol: srv.protocol,
            upstream_host: srv.host,
            upstream_port: srv.port,
          };
          store.profiles.push(profile);
          store.saveNow();
          await runner.start(id);
          const rt = runner.getRuntime(id);
          rt.status = 'running';
          rt.exit_ip = probe.exit_ip;
          rt.country = probe.country;
          rt.latency_ms = probe.latency_ms;
          rt.last_check = Math.floor(Date.now() / 1000);
          broadcastChange();
          return sendJson(res, 200, {
            ok: true,
            id,
            protocol: srv.protocol,
            port: socksPort,
            socks_port: profile.socks_port,
            http_port: profile.http_port,
            exit_ip: probe.exit_ip,
            latency_ms: probe.latency_ms,
            profile: ipc.serializeProfile(profile),
          });
        }

        if (pathname === '/api/catalog/connect' && req.method === 'POST') {
          const body = await readJsonBody(req);
          await catalog.ensureFresh(false);
          let srv = catalog.getById(String(body.id || ''));
          if (!srv) return sendJson(res, 404, { ok: false, error: 'Server not found in catalog' });

          // One-click OpenVPN connect (VPN Gate & VPNBook)
          if (srv.protocol === 'ovpn') {
            const caps = runner.ovpn.getCapabilities();
            if (!caps.ready) {
              return sendJson(res, 400, {
                ok: false,
                error: !caps.openvpn
                  ? 'openvpn is not installed in this container.'
                  : 'OpenVPN needs /dev/net/tun and NET_ADMIN. Redeploy using docker-compose.yml (already configured).',
              });
            }
            const ovpnText = await catalog.getOvpnConfig(srv.id);
            if (!ovpnText) return sendJson(res, 502, { ok: false, error: 'Could not download OpenVPN config from provider.' });

            const user = body.username || srv.auth_user || (srv.source === 'vpngate' ? 'vpn' : '');
            const pass = body.password || srv.auth_pass || (srv.source === 'vpngate' ? 'vpn' : '');
            const { socksPort } = store.allocatePortPair();
            const id = crypto.randomBytes(6).toString('hex');
            const profile = {
              id,
              name: String(body.name || `${srv.country_name} (${srv.source_label})`).trim(),
              account: `Free · ${srv.country}`,
              server: `${srv.source_label} · ${srv.hostname}`,
              endpoint: srv.host,
              key_id: '',
              socks_port: socksPort,
              http_port: 0,
              username: user,
              password_enc: '',
              enabled: true,
              tunnel_domains: [],
              via: '',
              last: {},
              is_warp: false,
              kind: 'openvpn',
              provider: srv.source_label,
              target_country: srv.country,
              auto_fallback: false,
              pinned: Boolean(body.pinned),
            };
            if (pass) store.setProfilePassword(profile, pass);
            store.writeConfig(id, ovpnText);
            store.profiles.push(profile);
            store.saveNow();

            try {
              await runner.start(id);
              setTimeout(() => health.enqueue(id), 4500).unref();
            } catch (err) {
              return sendJson(res, 400, { ok: false, error: err.message });
            }
            broadcastChange();
            return sendJson(res, 200, {
              ok: true,
              id,
              protocol: 'ovpn',
              port: socksPort,
              socks_port: socksPort,
              http_port: 0,
              exit_ip: '',
              latency_ms: srv.latency_ms,
              profile: ipc.serializeProfile(profile),
            });
          }

          const pinned = Boolean(body.pinned);
          const autoFallback = pinned ? false : (body.auto_fallback !== false);

          // Pre-flight verify straight from the VPS so we never create a dead "Connection lost" row
          let probe = await catalog.verifyServer(srv.id, 5);
          let switchedFrom = null;
          if (!probe.ok) {
            if (autoFallback && srv.country) {
              const alt = await catalog.findWorkingForCountry(srv.country, { maxTries: 12, batchSize: 4, preferredProtocol: srv.protocol });
              if (alt) {
                switchedFrom = `${srv.host}:${srv.port}`;
                srv = alt.srv;
                probe = alt.probe;
              }
            }
          }
          if (!probe.ok) {
            return sendJson(res, 502, {
              ok: false,
              error: `${srv.host}:${srv.port} is unreachable from your VPS. Try "Auto-fallback" mode or click "Find working" for ${srv.country}.`,
            });
          }

          const isHttp = srv.protocol === 'http';
          const { socksPort } = store.allocatePortPair();
          const id = crypto.randomBytes(6).toString('hex');
          const profile = {
            id,
            name: String(body.name || `${srv.country_name} (${srv.source_label})`).trim(),
            account: `Free · ${srv.country}`,
            server: `${srv.source_label} · ${srv.host}:${srv.port}`,
            endpoint: `${srv.host}:${srv.port}`,
            key_id: '',
            socks_port: isHttp ? 0 : socksPort,
            http_port: isHttp ? socksPort : 0,
            username: '',
            password_enc: '',
            enabled: true,
            tunnel_domains: [],
            via: '',
            last: { ip: probe.exit_ip, country: probe.country, latency_ms: probe.latency_ms, at: Math.floor(Date.now() / 1000) },
            is_warp: false,
            kind: 'relay',
            provider: srv.source_label,
            target_country: srv.country,
            auto_fallback: autoFallback,
            pinned,
            upstream_protocol: srv.protocol,
            upstream_host: srv.host,
            upstream_port: srv.port,
          };

          store.profiles.push(profile);
          store.saveNow();
          try {
            await runner.start(id);
            const rt = runner.getRuntime(id);
            rt.status = 'running';
            rt.exit_ip = probe.exit_ip;
            rt.country = probe.country;
            rt.latency_ms = probe.latency_ms;
            rt.last_check = Math.floor(Date.now() / 1000);
            if (switchedFrom) {
              runner.appendLog(id, `Pre-flight: ${switchedFrom} was unreachable, auto-selected working ${srv.country} server ${srv.host}:${srv.port} (${probe.latency_ms}ms)`);
            }
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
          broadcastChange();
          return sendJson(res, 200, {
            ok: true,
            id,
            protocol: srv.protocol,
            port: socksPort,
            socks_port: profile.socks_port,
            http_port: profile.http_port,
            exit_ip: probe.exit_ip,
            latency_ms: probe.latency_ms,
            switched_from: switchedFrom,
            profile: ipc.serializeProfile(profile),
          });
        }

        const bestMatch = pathname === '/api/catalog/best' && req.method === 'GET';
        if (bestMatch) {
          await catalog.ensureFresh(false);
          const pick = catalog.best(reqUrl.searchParams.get('country') || '');
          if (!pick) return sendJson(res, 404, { ok: false, error: 'No server found for that country' });
          return sendJson(res, 200, { ok: true, server: pick });
        }

        const ovpnMatch = pathname.match(/^\/api\/catalog\/ovpn\/([^/]+)$/);
        if (ovpnMatch && req.method === 'GET') {
          const id = decodeURIComponent(ovpnMatch[1]);
          const srv = catalog.getById(id);
          if (!srv) return sendJson(res, 404, { error: 'OpenVPN config not found' });
          try {
            const ovpn = await catalog.getOvpnConfig(id);
            if (!ovpn) return sendJson(res, 404, { error: 'OpenVPN config not found' });
            const safeName = `${srv.country}_${srv.hostname}`.replace(/[^a-zA-Z0-9_-]/g, '_') + '.ovpn';
            res.writeHead(200, {
              'Content-Type': 'application/x-openvpn-profile; charset=utf-8',
              'Content-Disposition': `attachment; filename="${safeName}"`,
              'Content-Length': Buffer.byteLength(ovpn, 'utf8'),
            });
            return res.end(ovpn);
          } catch (err) {
            return sendJson(res, 502, { error: err.message });
          }
        }
      }

      // Storage Management API (dashboard session or bearer token)
      if (pathname.startsWith('/api/storage')) {
        if (!isSessionAuthed(req) && !isApiTokenValid(req, reqUrl)) {
          return sendJson(res, 401, { error: 'Unauthorized' });
        }
        if (pathname === '/api/storage' && req.method === 'GET') {
          return sendJson(res, 200, { ok: true, ...store.getStorageStats() });
        }
        if (pathname === '/api/storage/settings' && req.method === 'POST') {
          const body = await readJsonBody(req);
          if (typeof body.persist_logs === 'boolean') store.settings.persist_logs = body.persist_logs;
          if (typeof body.max_log_lines === 'number') {
            store.settings.max_log_lines = Math.max(50, Math.min(2000, Math.floor(body.max_log_lines)));
          }
          store.saveNow();
          broadcastChange();
          return sendJson(res, 200, { ok: true, ...store.getStorageStats() });
        }
        if (pathname === '/api/storage/clear-logs' && req.method === 'POST') {
          runner.clearAllMemoryLogs();
          const resClear = store.clearAllLogsOnDisk();
          broadcastChange();
          return sendJson(res, 200, { ok: true, ...resClear, storage: store.getStorageStats() });
        }
        if (pathname === '/api/storage/prune-orphans' && req.method === 'POST') {
          const resPrune = store.pruneOrphanFiles();
          return sendJson(res, 200, { ok: true, ...resPrune, storage: store.getStorageStats() });
        }
        if (pathname === '/api/storage/delete-stopped' && req.method === 'POST') {
          // Protect pinned/static proxies from accidental cleanup
          const stoppedIds = store.profiles.filter((p) => !runner.isRunning(p.id) && !p.pinned).map((p) => p.id);
          await ipc.handle('delete_many', { ids: stoppedIds }, reqHost);
          return sendJson(res, 200, { ok: true, deleted: stoppedIds.length, storage: store.getStorageStats() });
        }
        if (pathname === '/api/storage/reset' && req.method === 'POST') {
          const body = await readJsonBody(req);
          if (body.confirm !== 'DELETE') {
            return sendJson(res, 400, { ok: false, error: 'Confirmation required' });
          }
          const allIds = store.profiles.map((p) => p.id);
          await ipc.handle('delete_many', { ids: allIds }, reqHost);
          runner.clearAllMemoryLogs();
          store.clearAllLogsOnDisk();
          store.pruneOrphanFiles();
          return sendJson(res, 200, { ok: true, deleted: allIds.length, storage: store.getStorageStats() });
        }
      }

      // Public Automation REST API (Bearer token or ?token=... or session)
      if (pathname === '/api/proxies' || pathname === '/api/proxies.txt' || pathname.startsWith('/api/proxies/') || pathname === '/api/metrics') {
        if (!isApiTokenValid(req, reqUrl) && !isSessionAuthed(req)) {
          return sendJson(res, 401, { error: 'Invalid or missing API token' });
        }
        const host = ipc.resolveHost(reqHost);

        if (pathname === '/api/proxies' && req.method === 'GET') {
          const cFilter = (reqUrl.searchParams.get('country') || '').trim().toUpperCase();
          const pinnedFilter = reqUrl.searchParams.get('pinned');
          const list = store.profiles.map((p) => {
            const s = ipc.serializeProfile(p);
            const auth = s.username ? `${s.username}:***@` : '';
            return {
              id: s.id,
              name: s.name,
              account: s.account,
              kind: s.kind,
              provider: s.provider,
              status: s.status,
              exit_ip: s.exit_ip,
              country: s.country || s.target_country,
              target_country: s.target_country,
              pinned: s.pinned,
              auto_fallback: s.auto_fallback,
              latency_ms: s.latency_ms,
              host,
              socks_port: s.socks_port,
              http_port: s.http_port,
              username: s.username,
              password: s.username ? '***' : '',
              socks5: `socks5://${auth}${host}:${s.socks_port}`,
              http: s.http_port ? `http://${auth}${host}:${s.http_port}` : null,
              rx_bytes: s.rx_bytes,
              tx_bytes: s.tx_bytes,
            };
          }).filter((item) => {
            if (cFilter && String(item.country || '').toUpperCase() !== cFilter) return false;
            if (pinnedFilter === 'true' && !item.pinned) return false;
            if (pinnedFilter === 'false' && item.pinned) return false;
            return true;
          });
          return sendJson(res, 200, list);
        }

        if (pathname === '/api/proxies.txt' && req.method === 'GET') {
          const format = reqUrl.searchParams.get('format') || 'socks-url';
          const cFilter = (reqUrl.searchParams.get('country') || '').trim().toUpperCase();
          const lines = store.profiles
            .map((p) => ipc.serializeProfile(p))
            .filter((s) => s.status === 'running')
            .filter((s) => !cFilter || String(s.country || s.target_country || '').toUpperCase() === cFilter)
            .map((s) => formatProxyLine(s, host, format))
            .filter(Boolean);
          return sendText(res, 200, lines.join('\n') + (lines.length ? '\n' : ''));
        }

        const pinMatch = pathname.match(/^\/api\/proxies\/([^/]+)\/pin$/);
        if (pinMatch && req.method === 'POST') {
          const id = decodeURIComponent(pinMatch[1]);
          const body = await readJsonBody(req);
          const p = store.findProfile(id);
          if (!p) return sendJson(res, 404, { ok: false, error: 'Proxy not found' });
          p.pinned = Boolean(body.pinned);
          if (p.pinned) p.auto_fallback = false;
          else if (typeof body.auto_fallback === 'boolean') p.auto_fallback = body.auto_fallback;
          store.saveNow();
          broadcastChange();
          return sendJson(res, 200, { ok: true, pinned: p.pinned, auto_fallback: Boolean(p.auto_fallback) });
        }

        const actionMatch = pathname.match(/^\/api\/proxies\/([^/]+)\/(start|stop|restart|check)$/);
        if (actionMatch && req.method === 'POST') {
          const id = decodeURIComponent(actionMatch[1]);
          const action = actionMatch[2];
          try {
            if (action === 'start') await ipc.handle('start', { id }, reqHost);
            else if (action === 'stop') await ipc.handle('stop', { id }, reqHost);
            else if (action === 'restart') await runner.restart(id);
            else if (action === 'check') health.enqueue(id);
            return sendJson(res, 200, { ok: true });
          } catch (err) {
            return sendJson(res, 400, { ok: false, error: err.message });
          }
        }

        if (pathname === '/api/metrics' && req.method === 'GET') {
          const lines = [
            '# HELP vpm_proxies_total Total configured proxies',
            '# TYPE vpm_proxies_total gauge',
            `vpm_proxies_total ${store.profiles.length}`,
            '# HELP vpm_proxies_running Currently running proxies',
            '# TYPE vpm_proxies_running gauge',
            `vpm_proxies_running ${runner.getRunningCount()}`,
          ];
          for (const p of store.profiles) {
            const rt = runner.getRuntime(p.id);
            const label = `id="${p.id}",name="${String(p.name).replace(/"/g, '\\"')}"`;
            lines.push(`vpm_proxy_up{${label}} ${rt.status === 'running' ? 1 : 0}`);
            if (rt.latency_ms !== null) lines.push(`vpm_proxy_latency_ms{${label}} ${rt.latency_ms}`);
            lines.push(`vpm_proxy_rx_bytes{${label}} ${rt.rx_bytes || 0}`);
            lines.push(`vpm_proxy_tx_bytes{${label}} ${rt.tx_bytes || 0}`);
          }
          return sendText(res, 200, lines.join('\n') + '\n', 'text/plain; version=0.0.4; charset=utf-8');
        }
      }

      // Everything else serves the dashboard UI static files
      serveStatic(req, res, pathname);
    } catch (err) {
      console.error('[http] Unhandled error:', err);
      sendJson(res, 500, { error: 'Internal server error' });
    }
  });

  // Start background loops
  runner.startMetricsLoop(() => sseClients.size > 0);
  health.startLoop();

  // Restore previously running proxies if enabled
  if (store.settings.restore_on_launch) {
    const toRestore = store.profiles.filter((p) => p.enabled);
    if (toRestore.length > 0) {
      console.log(`[startup] Restoring ${toRestore.length} proxy profile(s)...`);
      // Stagger starts slightly so CPU stays calm on VPS boot
      toRestore.forEach((p, i) => {
        setTimeout(() => {
          runner.start(p.id).then(() => health.enqueue(p.id)).catch((err) => {
            console.warn(`[startup] Could not restore "${p.name}": ${err.message}`);
          });
        }, i * 400).unref();
      });
    }
  }

  server.listen(ENV.port, ENV.host, () => {
    console.log(`[vpm-web] Listening on http://${ENV.host}:${ENV.port}`);
    console.log(`[vpm-web] Data directory: ${store.getStorageStats().data_dir}`);
    console.log(`[vpm-web] wireproxy: ${runner.wireproxyPath || 'NOT FOUND'}`);
    if (!authRequired) {
      console.warn('[vpm-web] WARNING: ADMIN_PASSWORD is not set — dashboard is unprotected!');
    }
  });

  // Graceful shutdown for Coolify redeploys
  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[vpm-web] Received ${signal}, stopping proxies gracefully...`);
    health.stopLoop();
    server.close();
    await runner.stopAll();
    store.saveNow();
    process.exit(0);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[vpm-web] Fatal startup error:', err);
  process.exit(1);
});
