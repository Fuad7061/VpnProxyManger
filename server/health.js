'use strict';

const { execFile } = require('child_process');
const { ENV } = require('./config');

function buildCurlProxyUrl(profile, password) {
  const host = '127.0.0.1';
  if (profile.kind === 'relay') {
    const isHttp = profile.upstream_protocol === 'http';
    const port = isHttp ? (profile.http_port || profile.socks_port) : (profile.socks_port || profile.http_port);
    return `${isHttp ? 'http' : 'socks5h'}://${host}:${port}`;
  }
  const auth = profile.username && password
    ? `${encodeURIComponent(profile.username)}:${encodeURIComponent(password)}@`
    : '';
  return `socks5h://${auth}${host}:${profile.socks_port}`;
}

function runCurl(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = execFile('curl', args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message));
      resolve(stdout.trim());
    });
    child.on('error', reject);
  });
}

class HealthChecker {
  constructor(store, runner, onChange, catalog = null) {
    this.store = store;
    this.runner = runner;
    this.onChange = onChange;
    this.catalog = catalog;
    this._queue = [];
    this._active = 0;
    this._timer = null;
    this._failedUpstreams = new Map();
  }

  enqueue(id) {
    if (!this.runner.isRunning(id)) return;
    if (this._queue.includes(id)) return;
    this._queue.push(id);
    this._drain();
  }

  _drain() {
    while (this._active < ENV.maxConcurrentChecks && this._queue.length > 0) {
      const id = this._queue.shift();
      this._active += 1;
      this.checkOne(id)
        .catch(() => {})
        .finally(() => {
          this._active -= 1;
          this._drain();
        });
    }
  }

  async checkOne(id) {
    const profile = this.store.findProfile(id);
    if (!profile || !this.runner.isRunning(id)) return;
    const rt = this.runner.getRuntime(id);
    if (rt.checking) return;

    rt.checking = true;
    this.onChange();

    const password = this.store.getProfilePassword(profile);
    const proxyUrl = buildCurlProxyUrl(profile, password);
    const started = Date.now();
    const timeoutSec = Math.max(4, Math.ceil(ENV.healthTimeoutMs / 1000));

    try {
      // Lightweight Cloudflare trace endpoint: fast, reliable, no rate limits, returns ip + loc
      // Force IPv4 (--socks5 + -4) for OpenVPN tunnels so microsocks bound to IPv4 tun IP never drops on AAAA records.
      const curlArgs = profile.kind === 'openvpn'
        ? ['-4', '-sS', '-m', String(timeoutSec), '--socks5', `127.0.0.1:${profile.socks_port}`, 'https://www.cloudflare.com/cdn-cgi/trace']
        : ['-sS', '-m', String(timeoutSec), '--proxy', proxyUrl, 'https://www.cloudflare.com/cdn-cgi/trace'];
      const out = await runCurl(curlArgs, ENV.healthTimeoutMs + 2000);

      if (!this.runner.isRunning(id)) return;

      const latency = Date.now() - started;
      const ipMatch = out.match(/^ip=(.+)$/m);
      const locMatch = out.match(/^loc=(.+)$/m);
      const ip = ipMatch ? ipMatch[1].trim() : '';
      const country = locMatch ? locMatch[1].trim().toUpperCase() : '';

      if (!ip) {
        throw new Error('Empty response from trace endpoint');
      }

      rt.status = 'running';
      rt.exit_ip = ip;
      rt.country = country;
      rt.latency_ms = latency;
      rt.message = '';
      rt.last_check = Math.floor(Date.now() / 1000);

      profile.last = { ip, country, latency_ms: latency, at: rt.last_check };
      this.store.scheduleSave();
    } catch (err) {
      if (!this.runner.isRunning(id)) return;
      rt.status = 'unstable';
      rt.latency_ms = null;
      rt.message = 'Cannot reach the internet through the proxy';
      rt.last_check = Math.floor(Date.now() / 1000);
      this.runner.appendLog(id, `Health check failed: ${err.message}`);

      // Same-country Auto-Fallback for free relay proxies (never switches if pinned/static)
      if (profile.kind === 'relay' && !profile.pinned && profile.auto_fallback && profile.target_country && this.catalog) {
        await this.tryFallback(profile, rt);
      }
    } finally {
      rt.checking = false;
      this.onChange();
    }
  }

  async tryFallback(profile, rt) {
    let failed = this._failedUpstreams.get(profile.id);
    if (!failed) {
      failed = new Set();
      this._failedUpstreams.set(profile.id, failed);
    }
    failed.add(`${profile.upstream_host}:${profile.upstream_port}`);
    if (failed.size > 40) failed.clear();

    await this.catalog.ensureFresh(false).catch(() => {});

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const candidate = this.catalog.pickFallback(profile.target_country, failed, profile.upstream_protocol);
      if (!candidate) {
        this.runner.appendLog(profile.id, `Fallback: no more working ${profile.target_country} servers available`);
        return;
      }
      const oldLabel = `${profile.upstream_host}:${profile.upstream_port}`;
      this.runner.relays.updateUpstream(profile.id, {
        upstreamHost: candidate.host,
        upstreamPort: candidate.port,
        upstreamProtocol: candidate.protocol,
      });

      const probeProto = candidate.protocol === 'http' ? 'http' : 'socks5h';
      const probeUrl = `${probeProto}://127.0.0.1:${profile.socks_port}`;
      const started = Date.now();
      try {
        const out = await runCurl(['-sS', '-m', '8', '--proxy', probeUrl, 'https://www.cloudflare.com/cdn-cgi/trace'], 9500);
        const ipMatch = out.match(/^ip=(.+)$/m);
        const locMatch = out.match(/^loc=(.+)$/m);
        if (!ipMatch) throw new Error('empty trace');

        profile.upstream_host = candidate.host;
        profile.upstream_port = candidate.port;
        profile.upstream_protocol = candidate.protocol;
        profile.provider = candidate.source_label;
        profile.endpoint = `${candidate.host}:${candidate.port}`;
        profile.server = `${candidate.source_label} · ${candidate.host}:${candidate.port}`;
        this.store.scheduleSave();

        rt.status = 'running';
        rt.exit_ip = ipMatch[1].trim();
        rt.country = (locMatch ? locMatch[1].trim() : profile.target_country).toUpperCase();
        rt.latency_ms = Date.now() - started;
        rt.message = '';
        rt.last_check = Math.floor(Date.now() / 1000);
        this.runner.appendLog(profile.id, `Fallback switched: ${oldLabel} -> ${candidate.host}:${candidate.port} (${candidate.source_label}, ${rt.latency_ms}ms)`);
        this.onChange();
        return;
      } catch {
        failed.add(`${candidate.host}:${candidate.port}`);
      }
    }
    this.runner.appendLog(profile.id, `Fallback failed after 3 attempts for ${profile.target_country}`);
  }

  async speedTest(id) {
    const profile = this.store.findProfile(id);
    if (!profile) throw new Error('Proxy not found');
    if (!this.runner.isRunning(id)) throw new Error('Proxy is not running');

    const password = this.store.getProfilePassword(profile);
    const proxyUrl = buildCurlProxyUrl(profile, password);

    const out = await runCurl([
      '-sS',
      '-o', '/dev/null',
      '-w', '%{speed_download}',
      '-m', '45',
      '--proxy', proxyUrl,
      ENV.speedTestUrl,
    ], 48000);

    const bytesPerSec = Number.parseFloat(out);
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
      throw new Error('Speed test failed');
    }
    const mbps = (bytesPerSec * 8) / 1_000_000;
    return Math.round(mbps * 10) / 10;
  }

  startLoop() {
    if (this._timer) return;
    let tick = 0;
    this._timer = setInterval(() => {
      tick += 5;
      const interval = Math.max(20, Number(this.store.settings.check_interval_secs) || 90);
      const nowSec = Math.floor(Date.now() / 1000);
      for (const p of this.store.profiles) {
        if (!this.runner.isRunning(p.id)) continue;
        const rt = this.runner.getRuntime(p.id);
        const age = nowSec - (rt.last_check || 0);
        // Don't probe OpenVPN tunnels until Initialization Sequence Completed sets status=running
        if (p.kind === 'openvpn' && rt.status !== 'running') continue;
        // Check newly started proxies quickly, others at configured interval
        const due = (rt.status === 'starting' && age >= 5) || age >= interval;
        if (due && !rt.checking) {
          this.enqueue(p.id);
        }
      }
    }, 5000);
    this._timer.unref();
  }

  stopLoop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

module.exports = { HealthChecker };
