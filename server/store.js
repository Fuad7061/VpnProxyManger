'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { PATHS, ENV, ensureDirs } = require('./config');

const DEFAULT_SETTINGS = {
  listen_lan: ENV.listenLan,
  restore_on_launch: true,
  auto_restart: true,
  minimize_to_tray: false,
  check_interval_secs: 90,
  account_limit: 0,
  account_limits: { mullvad: 5 },
  first_port: ENV.firstPort,
  theme: '',
  groups: {},
  window_screen: null,
  autostart_default_done: true,
  tray_hint_shown: true,
  launch_at_login: false,
  lang: 'en',
  api_enabled: true,
  api_port: ENV.port,
  api_token: '',
  default_username: '',
  default_password_enc: '',
  persist_logs: ENV.persistLogsDefault,
  max_log_lines: 300,
};

function getOrCreateSecret() {
  ensureDirs();
  if (process.env.APP_SECRET && process.env.APP_SECRET.length >= 16) {
    return crypto.createHash('sha256').update(process.env.APP_SECRET).digest();
  }
  try {
    if (fs.existsSync(PATHS.secretFile)) {
      const hex = fs.readFileSync(PATHS.secretFile, 'utf8').trim();
      if (hex.length === 64) return Buffer.from(hex, 'hex');
    }
  } catch {
    // regenerate below
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(PATHS.secretFile, key.toString('hex'), { mode: 0o600 });
  return key;
}

const SECRET_KEY = getOrCreateSecret();

function encryptSecret(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SECRET_KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptSecret(token) {
  if (!token) return '';
  if (!token.startsWith('v1:')) return token;
  try {
    const [, ivB64, tagB64, dataB64] = token.split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', SECRET_KEY, Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function dirSize(dirPath) {
  let bytes = 0;
  let files = 0;
  try {
    if (!fs.existsSync(dirPath)) return { bytes: 0, files: 0 };
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          files += 1;
        } catch {
          // ignore race
        }
      }
    }
  } catch {
    // ignore
  }
  return { bytes, files };
}

class Store {
  constructor() {
    ensureDirs();
    this.data = {
      settings: { ...DEFAULT_SETTINGS },
      profiles: [],
    };
    this._saveTimer = null;
    this.load();
  }

  load() {
    ensureDirs();
    try {
      if (fs.existsSync(PATHS.dbFile)) {
        const raw = fs.readFileSync(PATHS.dbFile, 'utf8');
        const parsed = JSON.parse(raw);
        this.data.settings = {
          ...DEFAULT_SETTINGS,
          ...(parsed.settings || {}),
          groups: parsed.settings?.groups || {},
          account_limits: parsed.settings?.account_limits || { mullvad: 5 },
        };
        this.data.profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
      }
    } catch (err) {
      console.error('[store] Failed to load data.json, starting with defaults:', err.message);
    }

    if (!this.data.settings.api_token) {
      this.data.settings.api_token = ENV.apiToken || crypto.randomBytes(16).toString('hex');
      this.saveNow();
    } else if (ENV.apiToken && this.data.settings.api_token !== ENV.apiToken) {
      this.data.settings.api_token = ENV.apiToken;
      this.saveNow();
    }

    // Always keep API port synced with container port for examples
    this.data.settings.api_port = ENV.port;
    this.data.settings.api_enabled = true;
  }

  scheduleSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.saveNow();
    }, 120);
  }

  saveNow() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    ensureDirs();
    const tmp = `${PATHS.dbFile}.tmp`;
    const serialized = JSON.stringify(this.data, null, 2);
    fs.writeFileSync(tmp, serialized, { mode: 0o600 });
    fs.renameSync(tmp, PATHS.dbFile);
  }

  get settings() {
    return this.data.settings;
  }

  get profiles() {
    return this.data.profiles;
  }

  findProfile(id) {
    return this.data.profiles.find((p) => p.id === id) || null;
  }

  getConfigPath(id) {
    return path.join(PATHS.configsDir, `${id}.conf`);
  }

  getWireproxyPath(id) {
    return path.join(PATHS.wireproxyDir, `${id}.conf`);
  }

  getLogPath(id) {
    return path.join(PATHS.logsDir, `${id}.log`);
  }

  readConfig(id) {
    const p = this.getConfigPath(id);
    if (!fs.existsSync(p)) return '';
    return fs.readFileSync(p, 'utf8');
  }

  writeConfig(id, text) {
    ensureDirs();
    fs.writeFileSync(this.getConfigPath(id), text, { mode: 0o600 });
  }

  deleteProfileFiles(id) {
    for (const file of [this.getConfigPath(id), this.getWireproxyPath(id), this.getLogPath(id)]) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        // ignore
      }
    }
  }

  getProfilePassword(p) {
    return decryptSecret(p.password_enc || '');
  }

  setProfilePassword(p, plain) {
    p.password_enc = plain ? encryptSecret(plain) : '';
  }

  getDefaultPassword() {
    return decryptSecret(this.settings.default_password_enc || '');
  }

  setDefaultPassword(plain) {
    this.settings.default_password_enc = plain ? encryptSecret(plain) : '';
  }

  getUsedPorts(excludeId = null) {
    const used = new Set();
    for (const p of this.profiles) {
      if (excludeId && p.id === excludeId) continue;
      if (p.socks_port > 0) used.add(p.socks_port);
      if (p.http_port > 0) used.add(p.http_port);
    }
    return used;
  }

  allocatePortPair(excludeId = null) {
    const used = this.getUsedPorts(excludeId);
    const start = Math.max(1024, Number(this.settings.first_port) || ENV.firstPort);
    let port = start;
    while (port < 65534) {
      if (!used.has(port) && !used.has(port + 1)) {
        return { socksPort: port, httpPort: port + 1 };
      }
      port += 2;
    }
    throw new Error('No free ports available');
  }

  getStorageStats() {
    let dbBytes = 0;
    try {
      if (fs.existsSync(PATHS.dbFile)) dbBytes = fs.statSync(PATHS.dbFile).size;
    } catch {
      // ignore
    }
    const configs = dirSize(PATHS.configsDir);
    const wireproxy = dirSize(PATHS.wireproxyDir);
    const logs = dirSize(PATHS.logsDir);
    const totalBytes = dbBytes + configs.bytes + wireproxy.bytes + logs.bytes;
    return {
      data_dir: PATHS.dataDir,
      db_bytes: dbBytes,
      configs_bytes: configs.bytes,
      configs_files: configs.files,
      wireproxy_bytes: wireproxy.bytes,
      wireproxy_files: wireproxy.files,
      logs_bytes: logs.bytes,
      logs_files: logs.files,
      total_bytes: totalBytes,
      profile_count: this.profiles.length,
      persist_logs: this.settings.persist_logs !== false,
      max_log_lines: this.settings.max_log_lines || 300,
    };
  }

  pruneOrphanFiles() {
    const validIds = new Set(this.profiles.map((p) => p.id));
    let removed = 0;
    let freedBytes = 0;
    for (const dir of [PATHS.configsDir, PATHS.wireproxyDir, PATHS.logsDir]) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const name of fs.readdirSync(dir)) {
          const base = name.replace(/\.(conf|log)$/i, '');
          if (!validIds.has(base)) {
            const full = path.join(dir, name);
            try {
              freedBytes += fs.statSync(full).size;
              fs.unlinkSync(full);
              removed += 1;
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore
      }
    }
    return { removed, freed_bytes: freedBytes };
  }

  clearAllLogsOnDisk() {
    let removed = 0;
    let freedBytes = 0;
    try {
      if (fs.existsSync(PATHS.logsDir)) {
        for (const name of fs.readdirSync(PATHS.logsDir)) {
          const full = path.join(PATHS.logsDir, name);
          try {
            freedBytes += fs.statSync(full).size;
            fs.unlinkSync(full);
            removed += 1;
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    return { removed, freed_bytes: freedBytes };
  }
}

module.exports = {
  Store,
  encryptSecret,
  decryptSecret,
  SECRET_KEY,
};
