'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { PATHS } = require('./config');

function runIp(args) {
  try {
    execFileSync('ip', args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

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

    const args = [
      '--config', confFile,
      '--verb', '3',
      '--connect-retry-max', '2',
      '--connect-timeout', '10',
    ];
    const tunIndex = this.nextTunIndex++;
    const devName = `tun${tunIndex}`;
    const tableId = 100 + tunIndex;
    args.push('--dev', devName, '--dev-type', 'tun');

    // Pass --auth-user-pass whenever the user supplied explicit username & password OR the .ovpn asks for it
    if (username && password) {
      fs.writeFileSync(authFile, `${username}\n${password}\n`, { mode: 0o600 });
      args.push('--auth-user-pass', authFile);
    } else if (rawHasAuthDirective) {
      this.appendLog(id, 'WARNING: This .ovpn requires auth-user-pass but no username/password was provided.');
    }

    const session = {
      ovpnProc: null,
      socksProc: null,
      devName,
      tableId,
      authFile,
      confFile,
      startedAt: Date.now(),
      stopping: false,
      connected: false,
      watchdog: null,
      failReason: '',
      localIp: '',
      peerIp: '',
    };
    this.sessions.set(id, session);

    // Watchdog: kill stuck OpenVPN processes so dead servers never linger as zombies
    session.watchdog = setTimeout(() => {
      if (!session.connected && !session.stopping) {
        session.failReason = session.failReason || 'OpenVPN connection timed out (server unreachable)';
        this.appendLog(id, `ERROR: ${session.failReason} — stopping process to prevent zombie.`);
        try { session.socksProc?.kill('SIGKILL'); } catch {}
        try { session.ovpnProc?.kill('SIGKILL'); } catch {}
      }
    }, 25000);
    session.watchdog.unref();

    this.appendLog(id, `--- Starting OpenVPN (${devName}) ---`);
    const ovpnProc = spawn('openvpn', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    session.ovpnProc = ovpnProc;

    const handleLine = (chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line) continue;
        this.appendLog(id, line);

        // Capture assigned tunnel IP for policy routing + microsocks binding (supports OpenVPN 2.6 & 2.7 logs)
        const ptpMatch = line.match(/net_addr_ptp_v4_add:\s*(\d+\.\d+\.\d+\.\d+)\s+peer\s+(\d+\.\d+\.\d+\.\d+)/i);
        if (ptpMatch) {
          session.localIp = ptpMatch[1];
          session.peerIp = ptpMatch[2];
        } else {
          const ifcMatch = line.match(/ifconfig\s+(\d+\.\d+\.\d+\.\d+)/i);
          if (ifcMatch) session.localIp = ifcMatch[1];
        }

        if (/Initialization Sequence Completed/i.test(line)) {
          session.connected = true;
          if (session.watchdog) {
            clearTimeout(session.watchdog);
            session.watchdog = null;
          }
          this.appendLog(id, `--- OpenVPN connected (${devName}${session.localIp ? ` @ ${session.localIp}` : ''}) ---`);

          // Isolated Linux policy routing table: packets bound to session.localIp exit ONLY via devName
          // without modifying the container's default route or affecting Coolify.
          if (session.localIp) {
            const routeArgs = session.peerIp
              ? ['route', 'replace', 'default', 'via', session.peerIp, 'dev', devName, 'table', String(session.tableId)]
              : ['route', 'replace', 'default', 'dev', devName, 'table', String(session.tableId)];
            runIp(routeArgs);
            runIp(['rule', 'del', 'from', session.localIp, 'table', String(session.tableId)]);
            const okRule = runIp(['rule', 'add', 'from', session.localIp, 'table', String(session.tableId)]);
            this.appendLog(id, okRule
              ? `--- Policy route ready: from ${session.localIp} -> ${session.peerIp || devName} (table ${session.tableId}) ---`
              : `WARNING: Could not add ip rule for ${session.localIp} (check NET_ADMIN)`);
          }

          // Launch lightweight microsocks bound to tunnel IPv4 address
          if (caps.microsocks && !session.socksProc) {
            const msArgs = ['-i', bindHost, '-p', String(socksPort)];
            if (session.localIp) msArgs.push('-b', session.localIp);
            try {
              const sp = spawn('microsocks', msArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
              session.socksProc = sp;
              sp.stdout.on('data', (d) => this.appendLog(id, `[socks] ${d.toString('utf8').trim()}`));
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
          session.failReason = 'OpenVPN authentication failed (check username/password or server full)';
          this.onStatus(id, 'error', session.failReason);
        } else if (/Host is unreachable|Network unreachable|All tap-windows adapters|Connection refused/i.test(line)) {
          session.failReason = 'Server unreachable (connection refused / host unreachable)';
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
      if (session.watchdog) {
        clearTimeout(session.watchdog);
        session.watchdog = null;
      }
      const wasStopping = session.stopping;
      if (session.socksProc) {
        try { session.socksProc.kill('SIGTERM'); } catch {}
      }
      if (session.localIp) {
        runIp(['rule', 'del', 'from', session.localIp, 'table', String(session.tableId)]);
        runIp(['route', 'flush', 'table', String(session.tableId)]);
      }
      this.sessions.delete(id);
      if (wasStopping) {
        this.appendLog(id, '--- OpenVPN stopped ---');
        this.onStatus(id, 'stopped', '');
      } else {
        const msg = session.failReason || `OpenVPN failed to connect (code ${code ?? signal})`;
        this.appendLog(id, `FAILED: ${msg}`);
        this.onStatus(id, 'error', msg);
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
