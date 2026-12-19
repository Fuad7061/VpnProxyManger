'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { PATHS } = require('./config');

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes — keeps CPU & network usage near zero
const VPNGATE_DISK_TTL_MS = 45 * 60 * 1000; // 45-minute disk cache fallback (from YOURVPN)
const VPNGATE_CACHE_FILE = path.join(PATHS.dataDir, 'vpngate.csv');

const VPNBOOK_COUNTRIES = {
  us: ['United States', 'US'],
  ca: ['Canada', 'CA'],
  uk: ['United Kingdom', 'GB'],
  de: ['Germany', 'DE'],
  fr: ['France', 'FR'],
  pl: ['Poland', 'PL'],
};

function fixOvpn(conf) {
  const lines = String(conf || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith('#') && !t.startsWith(';');
    });
  let out = lines.join('\n');
  if (!out.includes('data-ciphers')) {
    out += '\ndata-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305:AES-128-CBC:AES-256-CBC\n';
  }
  return out;
}

// Common ISO-3166 alpha-2 country names
const COUNTRY_NAMES = {
  US: 'United States', GB: 'United Kingdom', UK: 'United Kingdom', DE: 'Germany',
  FR: 'France', NL: 'Netherlands', JP: 'Japan', KR: 'Korea Republic of',
  SG: 'Singapore', CA: 'Canada', AU: 'Australia', IN: 'India', BR: 'Brazil',
  RU: 'Russia', VN: 'Vietnam', TH: 'Thailand', ID: 'Indonesia', PH: 'Philippines',
  MY: 'Malaysia', TW: 'Taiwan', HK: 'Hong Kong', CN: 'China', IT: 'Italy',
  ES: 'Spain', PL: 'Poland', SE: 'Sweden', NO: 'Norway', FI: 'Finland',
  DK: 'Denmark', CH: 'Switzerland', AT: 'Austria', BE: 'Belgium', IE: 'Ireland',
  PT: 'Portugal', CZ: 'Czechia', RO: 'Romania', UA: 'Ukraine', TR: 'Turkey',
  MX: 'Mexico', AR: 'Argentina', CL: 'Chile', CO: 'Colombia', ZA: 'South Africa',
  EG: 'Egypt', AE: 'UAE', IL: 'Israel', SA: 'Saudi Arabia', NZ: 'New Zealand',
  BD: 'Bangladesh', PK: 'Pakistan', KH: 'Cambodia', BG: 'Bulgaria', HU: 'Hungary',
  GR: 'Greece', SK: 'Slovakia', HR: 'Croatia', RS: 'Serbia', LV: 'Latvia',
  LT: 'Lithuania', EE: 'Estonia', IS: 'Iceland', LU: 'Luxembourg',
};

function countryName(code, fallback) {
  if (fallback && String(fallback).trim()) return String(fallback).trim();
  const c = String(code || '').toUpperCase();
  return COUNTRY_NAMES[c] || c || 'Unknown';
}

function stableId(source, protocol, host, port) {
  return crypto.createHash('sha1').update(`${source}:${protocol}:${host}:${port}`).digest('hex').slice(0, 12);
}

function parseCsvLine(line) {
  const result = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

async function fetchText(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'VPNProxyManagerWeb/2.0' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

async function fetchVpnGate(force = false) {
  let text = '';
  try {
    if (!force && fs.existsSync(VPNGATE_CACHE_FILE)) {
      const stat = fs.statSync(VPNGATE_CACHE_FILE);
      if (Date.now() - stat.mtimeMs < VPNGATE_DISK_TTL_MS) {
        text = fs.readFileSync(VPNGATE_CACHE_FILE, 'utf8');
      }
    }
    if (!text) {
      text = await fetchText('http://www.vpngate.net/api/iphone/', 14000);
      try { fs.writeFileSync(VPNGATE_CACHE_FILE, text, 'utf8'); } catch {}
    }
  } catch (err) {
    if (fs.existsSync(VPNGATE_CACHE_FILE)) {
      text = fs.readFileSync(VPNGATE_CACHE_FILE, 'utf8');
    } else {
      throw err;
    }
  }
  const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith('*') && !l.startsWith('#'));
  const servers = [];
  // Skip header if present
  for (const line of lines) {
    const cols = parseCsvLine(line);
    if (cols.length < 15) continue;
    const hostName = cols[0]?.trim();
    const ip = cols[1]?.trim();
    const score = Number.parseInt(cols[2], 10) || 0;
    const ping = Number.parseInt(cols[3], 10);
    const speedBps = Number.parseInt(cols[4], 10) || 0;
    const cLong = cols[5]?.trim();
    const cShort = (cols[6]?.trim() || '').toUpperCase();
    const sessions = Number.parseInt(cols[7], 10) || 0;
    const ovpnB64 = cols[14]?.trim();
    if (!ip || !cShort || !ovpnB64) continue;

    servers.push({
      id: stableId('vpngate', 'ovpn', ip, 0),
      source: 'vpngate',
      source_label: 'VPN Gate',
      protocol: 'ovpn',
      host: ip,
      port: 0,
      hostname: hostName || ip,
      country: cShort,
      country_name: countryName(cShort, cLong),
      latency_ms: Number.isFinite(ping) && ping > 0 ? ping : null,
      speed_mbps: speedBps > 0 ? Math.round((speedBps / 1_000_000) * 10) / 10 : 0,
      score,
      sessions,
      uptime: 0,
      ovpn_b64: ovpnB64,
      connectable: false, // downloadable .ovpn
    });
  }
  // Sort by score descending, limit to top 120 for speed & memory
  servers.sort((a, b) => (b.score || 0) - (a.score || 0));
  return servers.slice(0, 120);
}

async function fetchVpnBook() {
  const page = await fetchText('https://www.vpnbook.com/freevpn/openvpn', 12000);
  const passMatches = [...page.matchAll(/Password:\s*([A-Za-z0-9]{4,20})/g)].map((m) => m[1]);
  const pass = passMatches.find((p) => p.toLowerCase() !== 'password') || '';
  const hosts = [...new Set([...page.matchAll(/\b([a-z]{2})(\d{1,4})\.vpnbook\.com/g)].map((m) => m[0]))];
  const out = [];
  for (const h of hosts) {
    const pre = h.slice(0, 2);
    const meta = VPNBOOK_COUNTRIES[pre];
    if (!meta) continue;
    const [cName, cc] = meta;
    out.push({
      id: stableId('vpnbook', 'ovpn', h, 443),
      source: 'vpnbook',
      source_label: 'VPNBook',
      protocol: 'ovpn',
      host: h,
      port: 443,
      hostname: h.split('.')[0].toUpperCase(),
      country: cc,
      country_name: cName,
      latency_ms: null,
      speed_mbps: 0,
      score: 500,
      sessions: 0,
      uptime: 0,
      auth_user: 'vpnbook',
      auth_pass: pass,
      connectable: false,
    });
  }
  return out;
}

async function fetchMonosans() {
  const text = await fetchText('https://raw.githubusercontent.com/monosans/proxy-list/main/proxies.json', 14000);
  const list = JSON.parse(text);
  if (!Array.isArray(list)) return [];
  const servers = [];
  for (const item of list) {
    const protocol = String(item.protocol || '').toLowerCase();
    if (!['socks5', 'http'].includes(protocol)) continue;
    const host = item.host || item.ip;
    const port = Number.parseInt(item.port, 10);
    const code = String(item.geolocation?.country?.iso_code || item.country || '').toUpperCase();
    if (!host || !port || !code) continue;
    const latency = item.timeout ? Math.round(Number(item.timeout) * 1000) : null;
    servers.push({
      id: stableId('monosans', protocol, host, port),
      source: 'monosans',
      source_label: 'Monosans',
      protocol,
      host,
      port,
      hostname: `${host}:${port}`,
      country: code,
      country_name: countryName(code, item.geolocation?.country?.names?.en),
      latency_ms: latency && latency > 0 && latency < 60000 ? latency : null,
      speed_mbps: 0,
      score: (protocol === 'socks5' ? 1200 : 800) + (latency ? Math.max(10, 5000 - latency) : 100),
      sessions: 0,
      uptime: 0,
      connectable: true,
    });
  }
  servers.sort((a, b) => (b.score - a.score));
  return servers.slice(0, 200);
}

async function fetchGeonode() {
  const url = 'https://proxylist.geonode.com/api/proxy-list?limit=150&page=1&sort_by=lastChecked&sort_type=desc&protocols=socks5%2Chttp';
  const text = await fetchText(url, 12000);
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed?.data) ? parsed.data : [];
  const servers = [];
  for (const item of list) {
    const host = item.ip;
    const port = Number.parseInt(item.port, 10);
    const code = String(item.country || '').toUpperCase();
    const protocols = Array.isArray(item.protocols) ? item.protocols : [];
    const protocol = protocols.includes('socks5') ? 'socks5' : (protocols.includes('http') ? 'http' : '');
    if (!host || !port || !code || !protocol) continue;
    const latency = Number.parseInt(item.latency, 10);
    const uptime = Number.parseFloat(item.upTime) || 0;
    servers.push({
      id: stableId('geonode', protocol, host, port),
      source: 'geonode',
      source_label: 'GeoNode',
      protocol,
      host,
      port,
      hostname: `${host}:${port}`,
      country: code,
      country_name: countryName(code),
      latency_ms: Number.isFinite(latency) && latency > 0 ? latency : null,
      speed_mbps: Number.parseFloat(item.speed) > 0 ? Math.round((Number(item.speed) / 1000) * 10) / 10 : 0,
      score: Math.round(uptime * 100) + (protocol === 'socks5' ? 600 : 0) - (Number.isFinite(latency) ? Math.min(latency, 5000) : 2000),
      sessions: 0,
      uptime: Math.round(uptime),
      connectable: true,
    });
  }
  servers.sort((a, b) => (b.uptime - a.uptime) || ((a.latency_ms ?? 99999) - (b.latency_ms ?? 99999)));
  return servers.slice(0, 150);
}

async function fetchProxyScrape() {
  const url = 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=displayproxies&protocol=socks5&proxy_format=ipport&format=json&timeout=4000';
  const text = await fetchText(url, 12000);
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed?.proxies) ? parsed.proxies : [];
  const servers = [];
  for (const item of list) {
    if (item.alive === false) continue;
    const host = item.ip;
    const port = Number.parseInt(item.port, 10);
    const code = String(item.ip_data?.countryCode || item.country || '').toUpperCase();
    const protocol = String(item.protocol || 'socks5').toLowerCase();
    if (!host || !port || !code || !['socks5', 'http'].includes(protocol)) continue;
    const latency = item.timeout ? Math.round(Number(item.timeout)) : null;
    const uptime = Number.parseFloat(item.uptime) || 0;
    servers.push({
      id: stableId('proxyscrape', protocol, host, port),
      source: 'proxyscrape',
      source_label: 'ProxyScrape',
      protocol,
      host,
      port,
      hostname: `${host}:${port}`,
      country: code,
      country_name: countryName(code, item.ip_data?.country),
      latency_ms: latency && latency > 0 ? latency : null,
      speed_mbps: 0,
      score: Math.round(uptime * 100) + 500 - (latency ? Math.min(latency, 5000) : 2000),
      sessions: 0,
      uptime: Math.round(uptime),
      connectable: true,
    });
  }
  servers.sort((a, b) => (b.uptime - a.uptime) || ((a.latency_ms ?? 99999) - (b.latency_ms ?? 99999)));
  return servers.slice(0, 150);
}

function probeProxyFromVps(server, timeoutSec = 5) {
  return new Promise((resolve) => {
    const scheme = server.protocol === 'http' ? 'http' : 'socks5h';
    const proxyUrl = `${scheme}://${server.host}:${server.port}`;
    const started = Date.now();
    execFile(
      'curl',
      ['-sS', '-m', String(timeoutSec), '--proxy', proxyUrl, 'https://www.cloudflare.com/cdn-cgi/trace'],
      { timeout: (timeoutSec + 2) * 1000, maxBuffer: 256 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve({ ok: false, error: err?.message || 'timeout' });
        const ipMatch = stdout.match(/^ip=(.+)$/m);
        const locMatch = stdout.match(/^loc=(.+)$/m);
        if (!ipMatch) return resolve({ ok: false, error: 'invalid trace response' });
        resolve({
          ok: true,
          exit_ip: ipMatch[1].trim(),
          country: (locMatch ? locMatch[1].trim() : server.country).toUpperCase(),
          latency_ms: Date.now() - started,
        });
      }
    );
  });
}

class ServerCatalog {
  constructor(store) {
    this.store = store;
    this.servers = [];
    this.ovpnMap = new Map(); // id -> base64
    this.lastFetch = 0;
    this.errors = {};
    this._inFlight = null;
    this.counts = { all: 0, vpngate: 0, vpnbook: 0, geonode: 0, monosans: 0, proxyscrape: 0 };
    this.verifiedMap = new Map(); // id -> { exit_ip, country, latency_ms, at }
    this.deadSet = new Set(); // ids that failed live probe from this VPS
  }

  markVerified(id, info) {
    this.deadSet.delete(id);
    this.verifiedMap.set(id, { ...info, at: Date.now() });
  }

  markDead(id) {
    this.verifiedMap.delete(id);
    this.deadSet.add(id);
  }

  async verifyServer(id, timeoutSec = 5) {
    const srv = this.getById(id);
    if (!srv || !srv.connectable) return { ok: false, error: 'Not a connectable proxy' };
    const res = await probeProxyFromVps(srv, timeoutSec);
    if (res.ok) this.markVerified(id, res);
    else this.markDead(id);
    return res;
  }

  async findWorkingForCountry(country, { maxTries = 12, batchSize = 4, preferredProtocol = null } = {}) {
    await this.ensureFresh(false);
    const c = String(country || '').toUpperCase();
    const candidates = this.servers
      .filter((s) => s.connectable && (!c || s.country === c) && !this.deadSet.has(s.id))
      .sort((a, b) => {
        const av = this.verifiedMap.has(a.id) ? 1 : 0;
        const bv = this.verifiedMap.has(b.id) ? 1 : 0;
        if (av !== bv) return bv - av;
        if (preferredProtocol) {
          const ap = a.protocol === preferredProtocol ? 0 : 1;
          const bp = b.protocol === preferredProtocol ? 0 : 1;
          if (ap !== bp) return ap - bp;
        }
        return (b.uptime - a.uptime) || (b.score - a.score);
      })
      .slice(0, maxTries);

    for (let i = 0; i < candidates.length; i += batchSize) {
      const batch = candidates.slice(i, i + batchSize);
      const results = await Promise.all(batch.map(async (srv) => {
        const probe = await probeProxyFromVps(srv, 5);
        if (probe.ok) this.markVerified(srv.id, probe);
        else this.markDead(srv.id);
        return { srv, probe };
      }));
      const working = results.filter((r) => r.probe.ok).sort((a, b) => a.probe.latency_ms - b.probe.latency_ms)[0];
      if (working) return working;
    }
    return null;
  }

  getFavoritesSet() {
    return new Set(Array.isArray(this.store.settings.favorite_servers) ? this.store.settings.favorite_servers : []);
  }

  toggleFavorite(id) {
    const favs = this.getFavoritesSet();
    if (favs.has(id)) favs.delete(id);
    else favs.add(id);
    this.store.settings.favorite_servers = Array.from(favs);
    this.store.saveNow();
    return Array.from(favs);
  }

  async ensureFresh(force = false) {
    const age = Date.now() - this.lastFetch;
    if (!force && this.servers.length > 0 && age < CACHE_TTL_MS) {
      return this;
    }
    if (this._inFlight) return this._inFlight;

    this._inFlight = (async () => {
      const errors = {};
      const [vg, vb, gn, ms, ps] = await Promise.allSettled([
        fetchVpnGate(force),
        fetchVpnBook(),
        fetchGeonode(),
        fetchMonosans(),
        fetchProxyScrape(),
      ]);

      const merged = [];
      const newOvpn = new Map();

      if (vg.status === 'fulfilled') {
        for (const s of vg.value) {
          if (s.ovpn_b64) {
            newOvpn.set(s.id, s.ovpn_b64);
            const { ovpn_b64, ...rest } = s;
            merged.push(rest);
          }
        }
      } else {
        errors.vpngate = vg.reason?.message || 'Failed';
      }

      if (vb.status === 'fulfilled') merged.push(...vb.value);
      else errors.vpnbook = vb.reason?.message || 'Failed';

      if (gn.status === 'fulfilled') merged.push(...gn.value);
      else errors.geonode = gn.reason?.message || 'Failed';

      if (ms.status === 'fulfilled') merged.push(...ms.value);
      else errors.monosans = ms.reason?.message || 'Failed';

      if (ps.status === 'fulfilled') merged.push(...ps.value);
      else errors.proxyscrape = ps.reason?.message || 'Failed';

      // Deduplicate by protocol:host:port keeping highest scored record
      const seen = new Map();
      for (const s of merged) {
        const key = s.protocol === 'ovpn' ? `ovpn:${s.host}` : `${s.protocol}:${s.host}:${s.port}`;
        if (!seen.has(key) || (s.score || 0) > (seen.get(key).score || 0)) {
          seen.set(key, s);
        }
      }

      this.servers = Array.from(seen.values());
      this.ovpnMap = newOvpn;
      this.errors = errors;
      this.lastFetch = Date.now();

      this.counts = {
        all: this.servers.length,
        vpngate: this.servers.filter((s) => s.source === 'vpngate').length,
        vpnbook: this.servers.filter((s) => s.source === 'vpnbook').length,
        geonode: this.servers.filter((s) => s.source === 'geonode').length,
        monosans: this.servers.filter((s) => s.source === 'monosans').length,
        proxyscrape: this.servers.filter((s) => s.source === 'proxyscrape').length,
      };
      return this;
    })().finally(() => {
      this._inFlight = null;
    });

    return this._inFlight;
  }

  query({ source = 'all', q = '', country = '', onlyConnectable = false, limit = 120 } = {}) {
    const favs = this.getFavoritesSet();
    const needle = String(q || '').trim().toLowerCase();
    const cFilter = String(country || '').trim().toUpperCase();

    let items = this.servers.filter((s) => {
      if (onlyConnectable && !s.connectable) return false;
      if (source === 'favorites' && !favs.has(s.id)) return false;
      if (source !== 'all' && source !== 'favorites' && s.source !== source) return false;
      if (cFilter && s.country !== cFilter) return false;
      if (needle) {
        const hay = `${s.country} ${s.country_name} ${s.hostname} ${s.host} ${s.source_label} ${s.protocol}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    const mapped = items.slice(0, Math.min(250, limit)).map((s) => {
      const v = this.verifiedMap.get(s.id);
      return {
        ...s,
        favorite: favs.has(s.id),
        verified: Boolean(v),
        failed_here: this.deadSet.has(s.id),
        vps_latency_ms: v ? v.latency_ms : null,
        exit_ip: v ? v.exit_ip : '',
      };
    });
    mapped.sort((a, b) => {
      if (a.verified !== b.verified) return a.verified ? -1 : 1;
      if (a.failed_here !== b.failed_here) return a.failed_here ? 1 : -1;
      return 0;
    });

    return {
      servers: mapped,
      total_matched: items.length,
      counts: {
        ...this.counts,
        favorites: this.servers.filter((s) => favs.has(s.id)).length,
      },
      last_fetch: this.lastFetch,
      errors: this.errors,
    };
  }

  getById(id) {
    return this.servers.find((s) => s.id === id) || null;
  }

  async getOvpnConfig(id) {
    const srv = this.getById(id);
    if (!srv) return null;
    if (srv.source === 'vpnbook') {
      const conf = await fetchText(`https://www.vpnbook.com/api/openvpn?hostname=${encodeURIComponent(srv.host)}&protocol=tcp443`, 15000);
      if (!conf.includes('<ca>')) throw new Error('VPNBook did not return a valid OpenVPN config');
      return fixOvpn(conf);
    }
    const b64 = this.ovpnMap.get(id);
    if (!b64) return null;
    return fixOvpn(Buffer.from(b64, 'base64').toString('utf8'));
  }

  best(country = '') {
    const c = String(country || '').toUpperCase();
    const connectable = this.servers
      .filter((s) => s.connectable && (!c || s.country === c))
      .sort((a, b) => (b.uptime - a.uptime) || ((a.latency_ms ?? 99999) - (b.latency_ms ?? 99999)));
    if (connectable[0]) return connectable[0];
    const ovpn = this.servers
      .filter((s) => !c || s.country === c)
      .sort((a, b) => (b.score || 0) - (a.score || 0));
    return ovpn[0] || null;
  }

  pickFallback(country, excludeSet = new Set(), preferredProtocol = null) {
    const c = String(country || '').toUpperCase();
    const candidates = this.servers
      .filter((s) => s.connectable && s.country === c && !excludeSet.has(`${s.host}:${s.port}`))
      .sort((a, b) => {
        if (preferredProtocol) {
          const ap = a.protocol === preferredProtocol ? 0 : 1;
          const bp = b.protocol === preferredProtocol ? 0 : 1;
          if (ap !== bp) return ap - bp;
        }
        return (b.uptime - a.uptime) || ((a.latency_ms ?? 99999) - (b.latency_ms ?? 99999));
      });
    return candidates[0] || null;
  }
}

module.exports = { ServerCatalog, countryName, probeProxyFromVps };
