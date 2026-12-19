'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { PATHS } = require('./config');

function hasBinary(name) {
  try {
    return Boolean(execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return false;
  }
}

function hasTunDevice() {
  try {
    return fs.existsSync('/dev/net/tun');
  } catch {
    return false;
  }
}

class OpenVpnManager {
  constructor(appendLog, onStatus) {
    this.appendLog = appendLog;
    this.onStatus = onStatus;
    this.sessions = new Map(); // id -> { ovpnProc, socksProc, devName, authFile, confFile, startedAt, stopping }
    this.nextTunIndex = 10;
  }

  getCapabilities() {
    const ovpnBin = hasBinary('openvpn');
    const microsocksBin = hasBinary('microsocks');
    const tun = hasTunDevice();
    return {
      openvpn: ovpnBin,
      microsocks: microsocksBin,
      tun,
      ready: ovpnBin && tun,
    };
  }

  isRunning(id) {
    return this.sessions.has(id);
  }

  getStartedAt(id) {
    return this.sessions.get(id)?.startedAt || 0;
  }

  async start({ id, ovpnConfig, username, password, bindHost, socksPort }) {
    if (this.sessions.has(id)) return;
    const caps = this.getCapabilities();
    if (!caps.openvpn) {
      throw new Error('openvpn binary is not installed in this container.');
    }
    if (!caps.tun) {
      throw new Error('OpenVPN needs /dev/net/tun and NET_ADMIN. Redeploy with docker-compose.yml (already configured).');
    }

    const dir = path.join(PATHS.dataDir, 'ovpn');
    fs.mkdirSync(dir, { recursive: true });
    const confFile = path.join(dir, `${id}.ovpn`);
    const authFile = path.join(dir, `${id}.auth`);

    const rawHasAuthDirective = /^\s*auth-user-pass\b/im.test(String(ovpnConfig || ''));
    // Ensure safe isolated tunnel (does not hijack container default route or kill Coolify dashboard!)
    let clean = String(ovpnConfig || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((l) => {
        const t = l.trim().toLowerCase();
        return !t.startsWith('auth-user-pass') && !t.startsWith('script-security') && !t.startsWith('up ') && !t.startsWith('down ');
      })
      .join('\n');

    if (!clean.includes('data-ciphers')) {
      clean += '\ndata-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305:AES-128-CBC:AES-256-CBC\n';
    }
    clean += '\nroute-nopull\nauth-nocache\n';
    fs.writeFileSync(confFile, clean, { mode: 0o600 });

    const args = ['--config', confFile, '--verb', '3'];
    const devName = `tun${this.nextTunIndex++}`;
    args.push('--dev', devName, '--dev-type', 'tun');

    // Only pass --auth-user-pass when credentials are provided AND either the .ovpn asks for it
    // (e.g., VPNBook) or the user explicitly supplied them. VPN Gate SoftEther uses anonymous auth
    // when no auth-user-pass directive is sent, avoiding false AUTH_FAILED rejections.
    if (username && password && rawHasAuthDirective) {
      fs.writeFileSync(authFile, `${username}\n${password}\n`, { mode: 0o600 });
      args.push('--auth-user-pass', authFile);
    } else if (username && password && !/opengw\.net|vpngate/i.test(clean)) {
      fs.writeFileSync(authFile, `${username}\n${password}\n`, { mode: 0o600 });
      args.push('--auth-user-pass', authFile);
    }

    const session = {
      ovpnProc: null,
      socksProc: null,
      devName,
      authFile,
      confFile,
      startedAt: Date.now(),
      stopping: false,
      localIp: '',
    };
    this.sessions.set(id, session);

    this.appendLog(id, `--- Starting OpenVPN (${devName}) ---`);
    const ovpnProc = spawn('openvpn', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    session.ovpnProc = ovpnProc;

    const handleLine = (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line) continue;
        this.appendLog(id, line);

        // Capture assigned tunnel IP for binding microsocks when tunnel comes up
        const ipMatch = line.match(/TUN\/TAP device .* opened|ifconfig\s+(\d+\.\d+\.\d+\.\d+)/i);
        if (ipMatch && ipMatch[1]) session.localIp = ipMatch[1];

        if (/Initialization Sequence Completed/i.test(line)) {
          this.appendLog(id, `--- OpenVPN connected (${devName}) ---`);
          // Launch lightweight microsocks bound to tunnel IP if available
          if (caps.microsocks && !session.socksProc) {
            const msArgs = ['-i', bindHost, '-p', String(socksPort)];
            if (session.localIp) msArgs.push('-b', session.localIp);
            try {
              const sp = spawn('microsocks', msArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
              session.socksProc = sp;
              sp.stderr.on('data', (d) => this.appendLog(id, `[socks] ${d.toString('utf8').trim()}`));
              sp.on('error', (e) => this.appendLog(id, `[socks] ERROR: ${e.message}`));
              this.appendLog(id, `--- SOCKS5 proxy listening on ${bindHost}:${socksPort} via ${devName} ---`);
            } catch (e) {
              this.appendLog(id, `ERROR starting microsocks: ${e.message}`);
            }
          }
          this.onStatus(id, 'running', '');
        }

        if (/AUTH_FAILED/i.test(line)) {
          this.onStatus(id, 'error', 'OpenVPN authentication failed (check username/password)');
        }
      }
    };

    ovpnProc.stdout.on('data', handleLine);
    ovpnProc.stderr.on('data', handleLine);

    ovpnProc.on('error', (err) => {
      this.appendLog(id, `ERROR launching openvpn: ${err.message}`);
      this.sessions.delete(id);
      this.onStatus(id, 'error', `OpenVPN error: ${err.message}`);
    });

    ovpnProc.on('exit', (code, signal) => {
      const wasStopping = session.stopping;
      if (session.socksProc) {
        try { session.socksProc.kill('SIGTERM'); } catch {}
      }
      this.sessions.delete(id);
      if (wasStopping) {
        this.appendLog(id, '--- OpenVPN stopped ---');
        this.onStatus(id, 'stopped', '');
      } else {
        this.appendLog(id, `OpenVPN exited unexpectedly (code=${code}, signal=${signal})`);
        this.onStatus(id, 'error', `OpenVPN exited (code ${code ?? signal})`);
      }
    });
  }

  async stop(id) {
    const session = this.sessions.get(id);
    if (!session) return;
    session.stopping = true;
    if (session.socksProc) {
      try { session.socksProc.kill('SIGTERM'); } catch {}
    }
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { session.ovpnProc?.kill('SIGKILL'); } catch {}
        resolve();
      }, 2500);
      t.unref();
      if (!session.ovpnProc) {
        clearTimeout(t);
        return resolve();
      }
      session.ovpnProc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      try { session.ovpnProc.kill('SIGTERM'); } catch {
        clearTimeout(t);
        resolve();
      }
    });
    this.sessions.delete(id);
  }

  async stopAll() {
    const ids = Array.from(this.sessions.keys());
    await Promise.allSettled(ids.map((id) => this.stop(id)));
  }
}

module.exports = { OpenVpnManager };
