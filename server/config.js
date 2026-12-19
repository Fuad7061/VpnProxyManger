'use strict';

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

const DATA_DIR = path.resolve(process.env.DATA_DIR || (fs.existsSync('/data') ? '/data' : path.join(__dirname, '..', 'data')));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const PATHS = {
  dataDir: DATA_DIR,
  dbFile: path.join(DATA_DIR, 'data.json'),
  secretFile: path.join(DATA_DIR, '.secret'),
  configsDir: path.join(DATA_DIR, 'configs'),
  wireproxyDir: path.join(DATA_DIR, 'wireproxy'),
  logsDir: path.join(DATA_DIR, 'logs'),
};

function ensureDirs() {
  for (const dir of [PATHS.dataDir, PATHS.configsDir, PATHS.wireproxyDir, PATHS.logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function findWireproxy() {
  const candidates = [
    process.env.WIREPROXY_PATH,
    '/usr/local/bin/wireproxy',
    '/usr/bin/wireproxy',
    path.join(__dirname, '..', 'bin', 'wireproxy'),
    path.join(__dirname, '..', '..', 'VPN Proxy Manager.app', 'Contents', 'MacOS', 'wireproxy'),
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      // ignore
    }
  }

  try {
    const out = execFileSync('which', ['wireproxy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) return out;
  } catch {
    // ignore
  }
  return null;
}

const ENV = {
  port: Number.parseInt(process.env.PORT || '3000', 10) || 3000,
  host: process.env.BIND_HOST || '0.0.0.0',
  publicHost: (process.env.PUBLIC_HOST || '').trim(),
  adminUsername: (process.env.ADMIN_USERNAME || 'admin').trim(),
  adminPassword: process.env.ADMIN_PASSWORD || '',
  apiToken: (process.env.API_TOKEN || '').trim(),
  firstPort: Number.parseInt(process.env.FIRST_PORT || '21080', 10) || 21080,
  listenLan: process.env.LISTEN_LAN ? /^(1|true|yes)$/i.test(process.env.LISTEN_LAN) : true,
  maxConcurrentChecks: Number.parseInt(process.env.MAX_CONCURRENT_CHECKS || '3', 10) || 3,
  maxLogBytes: Number.parseInt(process.env.MAX_LOG_BYTES || '262144', 10) || 262144, // 256 KB per proxy on disk
  persistLogsDefault: process.env.PERSIST_LOGS ? /^(1|true|yes)$/i.test(process.env.PERSIST_LOGS) : true,
  metricsIntervalMs: Number.parseInt(process.env.METRICS_INTERVAL_MS || '4000', 10) || 4000,
  healthTimeoutMs: Number.parseInt(process.env.HEALTH_TIMEOUT_MS || '12000', 10) || 12000,
  speedTestUrl: process.env.SPEED_TEST_URL || 'https://speed.cloudflare.com/__down?bytes=10000000',
  version: '2.0.0',
};

module.exports = {
  PATHS,
  PUBLIC_DIR,
  ENV,
  ensureDirs,
  findWireproxy,
};
