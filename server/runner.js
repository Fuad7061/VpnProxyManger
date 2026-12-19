'use strict';

const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');
const { ENV, findWireproxy } = require('./config');
const { buildWireproxyConfig } = require('./wgconf');
const { UpstreamRelayManager } = require('./relay');
const { OpenVpnManager } = require('./ovpn-runner');

function findFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function checkPortInUse(host, port) {
  return new Promise((resolve) => {
    if (!port || port <= 0) return resolve(false);
    const srv = net.createServer();
    srv.once('error', (err) => {
      resolve(err.code === 'EADDRINUSE');
    });
    srv.once('listening', () => {
      srv.close(() => resolve(false));
    });
    srv.listen(port, host);
  });
}

function parsePrometheusMetrics(text) {
  let rxBytes = 0;
  let txBytes = 0;
  let handshake = 0;
  for (const line of String(text).split('\n')) {
    if (!line || line.startsWith('#')) continue;
    if (line.includes('rx_bytes') || line.includes('receive_bytes')) {
      const val = Number.parseFloat(line.split(/\s+/).pop());
      if (Number.isFinite(val)) rxBytes += val;
    } else if (line.includes('tx_bytes') || line.includes('transmit_bytes')) {
      const val = Number.parseFloat(line.split(/\s+/).pop());
      if (Number.isFinite(val)) txBytes += val;
    } else if (line.includes('last_handshake')) {
      const val = Number.parseFloat(line.split(/\s+/).pop());
      if (Number.isFinite(val) && val > handshake) handshake = Math.floor(val);
    }
  }
  return { rxBytes, txBytes, handshake };
}

class WireproxyRunner {
  constructor(store, onChange) {
    this.store = store;
    this.onChange = onChange;
    this.wireproxyPath = findWireproxy();
    this.procs = new Map(); // id -> { child, infoPort, stopping, startedAt, restartCount, restartTimer, prevRx, prevTx, prevTs }
    this.logs = new Map(); // id -> string[]
    this.runtime = new Map(); // id -> { status, message, exit_ip, country, latency_ms, last_check, checking, rx_bytes, tx_bytes, rx_rate, tx_rate, handshake }
    this.relays = new UpstreamRelayManager();
    this.ovpn = new OpenVpnManager(
      (id, line) => this.appendLog(id, line),
      (id, status, message) => {
        const rt = this.getRuntime(id);
        rt.status = status;
        rt.message = message || '';
        this.onChange();
      }
    );
    this._metricsTimer = null;
    this._shuttingDown = false;
  }

  refreshBinary() {
    this.wireproxyPath = findWireproxy();
    return Boolean(this.wireproxyPath);
  }

  getRuntime(id) {
    if (!this.runtime.has(id)) {
      this.runtime.set(id, {
        status: 'stopped',
        message: '',
        exit_ip: '',
        country: '',
        latency_ms: null,
        last_check: 0,
        checking: false,
        rx_bytes: 0,
        tx_bytes: 0,
        rx_rate: 0,
        tx_rate: 0,
        handshake: 0,
      });
    }
    return this.runtime.get(id);
  }

  appendLog(id, line) {
    const clean = String(line || '').trimEnd();
    if (!clean) return;
    const maxLines = Math.max(50, Math.min(2000, Number(this.store.settings.max_log_lines) || 300));
    let buf = this.logs.get(id);
    if (!buf) {
      buf = [];
      this.logs.set(id, buf);
    }
    buf.push(clean);
    if (buf.length > maxLines) {
      buf.splice(0, buf.length - maxLines);
    }

    // Persist to disk only when enabled, with strict byte cap to protect VPS storage
    if (this.store.settings.persist_logs !== false) {
      try {
        const logPath = this.store.getLogPath(id);
        let size = 0;
        if (fs.existsSync(logPath)) {
          size = fs.statSync(logPath).size;
        }
        if (size > ENV.maxLogBytes) {
          const tail = buf.slice(-Math.min(100, maxLines)).join('\n') + '\n';
          fs.writeFileSync(logPath, tail, { mode: 0o600 });
        } else {
          fs.appendFileSync(logPath, `${clean}\n`, { mode: 0o600 });
        }
      } catch {
        // ignore disk log errors
      }
    }
  }

  getLog(id) {
    const mem = this.logs.get(id);
    if (mem && mem.length > 0) return mem.slice();
    try {
      const logPath = this.store.getLogPath(id);
      if (fs.existsSync(logPath)) {
        const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
        const maxLines = Math.max(50, Math.min(2000, Number(this.store.settings.max_log_lines) || 300));
        return lines.slice(-maxLines);
      }
    } catch {
      // ignore
    }
    return [];
  }

  clearAllMemoryLogs() {
    this.logs.clear();
  }

  isRunning(id) {
    return this.procs.has(id) || this.relays.isRunning(id) || this.ovpn.isRunning(id);
  }

  getRunningCount() {
    return this.procs.size + this.relays.relays.size + this.ovpn.sessions.size;
  }

  getStartedAt(id) {
    const entry = this.procs.get(id);
    if (entry) return entry.startedAt;
    return this.relays.getStartedAt(id) || this.ovpn.getStartedAt(id);
  }

  async start(id, { isAutoRestart = false } = {}) {
    const profile = this.store.findProfile(id);
    if (!profile) throw new Error('Proxy not found');
    if (this.isRunning(id)) return;

    // Built-in OpenVPN mode for VPN Gate / VPNBook
    if (profile.kind === 'openvpn') {
      const bindHost = this.store.settings.listen_lan ? '0.0.0.0' : '127.0.0.1';
      const ovpnText = this.store.readConfig(id);
      if (!ovpnText) throw new Error('OpenVPN config missing');
      const rt = this.getRuntime(id);
      rt.status = 'starting';
      rt.message = '';
      profile.enabled = true;
      this.store.scheduleSave();
      await this.ovpn.start({
        id,
        ovpnConfig: ovpnText,
        username: profile.username || '',
        password: this.store.getProfilePassword(profile) || '',
        bindHost,
        socksPort: profile.socks_port,
      });
      this.onChange();
      return;
    }

    // Lightweight pure-Node TCP relay mode for free country proxies (Monosans/GeoNode/ProxyScrape)
    if (profile.kind === 'relay' && profile.upstream_host && profile.upstream_port) {
      const bindHost = this.store.settings.listen_lan ? '0.0.0.0' : '127.0.0.1';
      const rt = this.getRuntime(id);
      const isHttpRelay = profile.upstream_protocol === 'http';
      const listenPort = isHttpRelay ? (profile.http_port || profile.socks_port) : (profile.socks_port || profile.http_port);
      if (await checkPortInUse(bindHost, listenPort)) {
        rt.status = 'error';
        rt.message = `Port ${listenPort} is already in use`;
        this.onChange();
        throw new Error(rt.message);
      }
      await this.relays.start({
        id,
        bindHost,
        port: listenPort,
        upstreamHost: profile.upstream_host,
        upstreamPort: profile.upstream_port,
        upstreamProtocol: profile.upstream_protocol || 'socks5',
      });
      profile.enabled = true;
      this.store.scheduleSave();
      rt.status = 'starting';
      rt.message = '';
      this.appendLog(id, `--- Relay started (:${listenPort}) -> ${profile.upstream_protocol || 'socks5'}://${profile.upstream_host}:${profile.upstream_port} (${profile.target_country || '?'}) ---`);
      this.onChange();
      return;
    }

    if (!this.wireproxyPath) {
      this.refreshBinary();
    }
    if (!this.wireproxyPath) {
      const rt = this.getRuntime(id);
      rt.status = 'error';
      rt.message = 'wireproxy binary not found';
      this.onChange();
      throw new Error('wireproxy binary not found on server');
    }

    const bindHost = this.store.settings.listen_lan ? '0.0.0.0' : '127.0.0.1';
    const rt = this.getRuntime(id);

    // Check port conflicts before spawning
    if (await checkPortInUse(bindHost, profile.socks_port)) {
      rt.status = 'error';
      rt.message = `Port ${profile.socks_port} is already in use`;
      this.onChange();
      throw new Error(rt.message);
    }
    if (profile.http_port > 0 && await checkPortInUse(bindHost, profile.http_port)) {
      rt.status = 'error';
      rt.message = `Port ${profile.http_port} is already in use`;
      this.onChange();
      throw new Error(rt.message);
    }

    const wgText = this.store.readConfig(id);
    if (!wgText) {
      rt.status = 'error';
      rt.message = 'WireGuard config file is missing';
      this.onChange();
      throw new Error(rt.message);
    }

    const password = this.store.getProfilePassword(profile);
    const wpText = buildWireproxyConfig({
      wgText,
      bindHost,
      socksPort: profile.socks_port,
      httpPort: profile.http_port,
      username: profile.username,
      password,
      tunnelDomains: profile.tunnel_domains,
    });

    const wpPath = this.store.getWireproxyPath(id);
    fs.writeFileSync(wpPath, wpText, { mode: 0o600 });

    const infoPort = await findFreeLocalPort();

    profile.enabled = true;
    this.store.scheduleSave();

    rt.status = 'starting';
    rt.message = '';
    rt.checking = false;
    rt.rx_rate = 0;
    rt.tx_rate = 0;
    if (!isAutoRestart) {
      this.appendLog(id, '--- Proxy started ---');
    } else {
      this.appendLog(id, '--- Auto-restarting proxy ---');
    }

    const child = spawn(this.wireproxyPath, ['-c', wpPath, '-i', `127.0.0.1:${infoPort}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const entry = {
      child,
      infoPort,
      stopping: false,
      startedAt: Date.now(),
      restartCount: isAutoRestart ? ((this.procs.get(id)?.restartCount || 0) + 1) : 0,
      restartTimer: null,
      prevRx: 0,
      prevTx: 0,
      prevTs: Date.now(),
    };
    this.procs.set(id, entry);
    this.onChange();

    const handleStream = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue;
        this.appendLog(id, line);
        if (/handshake response|received handshake/i.test(line)) {
          rt.handshake = Math.floor(Date.now() / 1000);
        }
      }
    };

    child.stdout.on('data', handleStream);
    child.stderr.on('data', handleStream);

    child.on('error', (err) => {
      this.appendLog(id, `ERROR: Failed to launch wireproxy: ${err.message}`);
      rt.status = 'error';
      rt.message = `Could not start wireproxy: ${err.message}`;
      this.procs.delete(id);
      this.onChange();
    });

    child.on('exit', (code, signal) => {
      const current = this.procs.get(id);
      const wasStopping = current?.stopping || this._shuttingDown;
      const restarts = current?.restartCount || 0;
      this.procs.delete(id);

      if (wasStopping) {
        this.appendLog(id, '--- wireproxy stopped ---');
        rt.status = 'stopped';
        rt.exit_ip = '';
        rt.country = '';
        rt.latency_ms = null;
        rt.rx_rate = 0;
        rt.tx_rate = 0;
        rt.checking = false;
        this.onChange();
        return;
      }

      this.appendLog(id, `wireproxy stopped unexpectedly (code=${code}, signal=${signal})`);
      rt.rx_rate = 0;
      rt.tx_rate = 0;
      rt.checking = false;

      // Exponential backoff auto-restart (max 5 attempts) so broken configs never burn CPU
      if (this.store.settings.auto_restart && profile.enabled && restarts < 5) {
        const delayMs = Math.min(30000, 2000 * (2 ** restarts));
        rt.status = 'unstable';
        rt.message = `Exited unexpectedly (code ${code ?? signal}). Restarting in ${Math.round(delayMs / 1000)}s...`;
        this.onChange();
        const timer = setTimeout(() => {
          if (!this._shuttingDown && profile.enabled && !this.procs.has(id)) {
            this.start(id, { isAutoRestart: true }).catch(() => {});
          }
        }, delayMs);
        timer.unref();
      } else {
        rt.status = 'error';
        rt.message = `wireproxy stopped unexpectedly (code ${code ?? signal})`;
        this.onChange();
      }
    });
  }

  async stop(id, { keepEnabled = false } = {}) {
    const profile = this.store.findProfile(id);
    if (profile && !keepEnabled) {
      profile.enabled = false;
      this.store.scheduleSave();
    }

    if (this.ovpn.isRunning(id)) {
      await this.ovpn.stop(id);
      rt.status = 'stopped';
      rt.exit_ip = '';
      rt.latency_ms = null;
      rt.rx_rate = 0;
      rt.tx_rate = 0;
      rt.checking = false;
      this.onChange();
      return;
    }

    if (this.relays.isRunning(id)) {
      await this.relays.stop(id);
      this.appendLog(id, '--- Relay stopped ---');
      rt.status = 'stopped';
      rt.exit_ip = '';
      rt.latency_ms = null;
      rt.rx_rate = 0;
      rt.tx_rate = 0;
      rt.checking = false;
      this.onChange();
      return;
    }

    const entry = this.procs.get(id);
    const rt = this.getRuntime(id);

    if (!entry) {
      rt.status = 'stopped';
      rt.message = '';
      rt.exit_ip = '';
      rt.country = '';
      rt.latency_ms = null;
      rt.rx_rate = 0;
      rt.tx_rate = 0;
      rt.checking = false;
      this.onChange();
      return;
    }

    entry.stopping = true;
    if (entry.restartTimer) {
      clearTimeout(entry.restartTimer);
      entry.restartTimer = null;
    }

    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        try {
          entry.child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 3000);
      killTimer.unref();

      entry.child.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });

      try {
        entry.child.kill('SIGTERM');
      } catch {
        clearTimeout(killTimer);
        resolve();
      }
    });
  }

  async restart(id) {
    await this.stop(id, { keepEnabled: true });
    await this.start(id);
  }

  async stopAll() {
    this._shuttingDown = true;
    this.stopMetricsLoop();
    const ids = Array.from(this.procs.keys());
    await Promise.allSettled([
      ...ids.map((id) => this.stop(id, { keepEnabled: true })),
      this.relays.stopAll(),
      this.ovpn.stopAll(),
    ]);
  }

  startMetricsLoop(hasActiveClientsFn) {
    if (this._metricsTimer) return;
    this._metricsTimer = setInterval(async () => {
      if (this.procs.size === 0) return;
      // Only poll wireproxy info endpoint aggressively when a browser client is watching
      if (hasActiveClientsFn && !hasActiveClientsFn()) return;

      let changed = false;
      const now = Date.now();
      const tasks = Array.from(this.procs.entries()).map(async ([id, entry]) => {
        try {
          const controller = new AbortController();
          const t = setTimeout(() => controller.abort(), 1500);
          const res = await fetch(`http://127.0.0.1:${entry.infoPort}/metrics`, { signal: controller.signal });
          clearTimeout(t);
          if (!res.ok) return;
          const text = await res.text();
          const parsed = parsePrometheusMetrics(text);
          const rt = this.getRuntime(id);
          const dtSec = Math.max(0.5, (now - entry.prevTs) / 1000);
          if (parsed.rxBytes >= entry.prevRx && entry.prevRx > 0) {
            rt.rx_rate = Math.round((parsed.rxBytes - entry.prevRx) / dtSec);
          }
          if (parsed.txBytes >= entry.prevTx && entry.prevTx > 0) {
            rt.tx_rate = Math.round((parsed.txBytes - entry.prevTx) / dtSec);
          }
          rt.rx_bytes = Math.max(rt.rx_bytes, Math.round(parsed.rxBytes));
          rt.tx_bytes = Math.max(rt.tx_bytes, Math.round(parsed.txBytes));
          if (parsed.handshake > 0) rt.handshake = parsed.handshake;
          entry.prevRx = parsed.rxBytes;
          entry.prevTx = parsed.txBytes;
          entry.prevTs = now;
          changed = true;
        } catch {
          // ignore metrics polling error (older wireproxy or starting up)
        }
      });
      await Promise.allSettled(tasks);
      if (changed) this.onChange();
    }, ENV.metricsIntervalMs);
    this._metricsTimer.unref();
  }

  stopMetricsLoop() {
    if (this._metricsTimer) {
      clearInterval(this._metricsTimer);
      this._metricsTimer = null;
    }
  }
}

module.exports = { WireproxyRunner };
