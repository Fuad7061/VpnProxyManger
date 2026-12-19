'use strict';

const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { ENV } = require('./config');
const { splitConfigs, parseWireGuardConfig, guessNameFromFilename } = require('./wgconf');
const { registerWarpDevice } = require('./warp');
const { createEncryptedBackup, openEncryptedBackup } = require('./backup');

function createIpcHandler({ store, runner, health, onChange }) {
  function resolveHost(reqHost) {
    if (ENV.publicHost) return ENV.publicHost;
    if (reqHost) {
      // Strip port if present
      return String(reqHost).replace(/:\d+$/, '');
    }
    return store.settings.listen_lan ? '0.0.0.0' : '127.0.0.1';
  }

  function serializeProfile(p) {
    const rt = runner.getRuntime(p.id);
    return {
      id: p.id,
      name: p.name,
      account: p.account || '',
      server: p.server || '',
      endpoint: p.endpoint || '',
      socks_port: p.socks_port,
      http_port: p.http_port || 0,
      username: p.username || '',
      password: store.getProfilePassword(p),
      enabled: Boolean(p.enabled),
      status: rt.status || 'stopped',
      exit_ip: rt.exit_ip || '',
      country: rt.country || '',
      latency_ms: rt.latency_ms ?? null,
      last: p.last || {},
      message: rt.message || '',
      last_check: rt.last_check || 0,
      checking: Boolean(rt.checking),
      rx_bytes: rt.rx_bytes || 0,
      tx_bytes: rt.tx_bytes || 0,
      rx_rate: rt.rx_rate || 0,
      tx_rate: rt.tx_rate || 0,
      handshake: rt.handshake || 0,
      tunnel_domains: Array.isArray(p.tunnel_domains) ? p.tunnel_domains : [],
      via: p.via || '',
      is_warp: Boolean(p.is_warp),
      kind: p.kind || 'wireguard',
      provider: p.provider || '',
      target_country: p.target_country || '',
      auto_fallback: Boolean(p.auto_fallback),
      pinned: Boolean(p.pinned),
      upstream_protocol: p.upstream_protocol || '',
      upstream_host: p.upstream_host || '',
      upstream_port: p.upstream_port || 0,
    };
  }

  function buildSnapshot(reqHost) {
    return {
      host: resolveHost(reqHost),
      version: ENV.version,
      wireproxy_found: Boolean(runner.wireproxyPath),
      api_running: true,
      default_password: store.getDefaultPassword(),
      settings: {
        ...store.settings,
        api_enabled: true,
        api_port: ENV.port,
      },
      profiles: store.profiles.map(serializeProfile),
    };
  }

  function getGroupLimit(groupName) {
    if (!groupName) return Number(store.settings.account_limit) || 0;
    const overrides = store.settings.account_limits || {};
    if (groupName in overrides && overrides[groupName] !== null && overrides[groupName] !== undefined) {
      return Number(overrides[groupName]) || 0;
    }
    return Number(store.settings.account_limit) || 0;
  }

  async function maybeRotateGroup(profile) {
    const group = profile.account;
    if (!group) return;
    const cfg = store.settings.groups?.[group];
    if (!cfg || !cfg.rotate) return;
    const limit = getGroupLimit(group);
    if (limit <= 0) return;

    const runningInGroup = store.profiles
      .filter((p) => p.id !== profile.id && p.account === group && runner.isRunning(p.id))
      .sort((a, b) => runner.getStartedAt(a.id) - runner.getStartedAt(b.id));

    while (runningInGroup.length >= limit) {
      const oldest = runningInGroup.shift();
      await runner.stop(oldest.id);
    }
  }

  async function startProfile(id) {
    const p = store.findProfile(id);
    if (!p) throw new Error('Proxy not found');
    await maybeRotateGroup(p);
    await runner.start(id);
    setTimeout(() => health.enqueue(id), 1800).unref();
  }

  function addSingleConfig(item, options = {}) {
    const parsed = parseWireGuardConfig(item.text);
    const dup = store.profiles.find((p) => p.key_id && p.key_id === parsed.keyId);
    if (dup) {
      throw new Error(`uses the same WireGuard key as "${dup.name}"`);
    }

    const id = crypto.randomBytes(6).toString('hex');
    const { socksPort, httpPort } = store.allocatePortPair();
    const defaultUser = options.username ?? store.settings.default_username ?? '';
    const defaultPass = options.password ?? store.getDefaultPassword() ?? '';

    const profile = {
      id,
      name: guessNameFromFilename(item.name, store.profiles.length + 1),
      account: (options.account || '').trim(),
      server: parsed.server || parsed.endpoint,
      endpoint: parsed.endpoint,
      key_id: parsed.keyId,
      socks_port: socksPort,
      http_port: httpPort,
      username: defaultUser,
      password_enc: '',
      enabled: false,
      tunnel_domains: [],
      via: '',
      last: {},
      is_warp: Boolean(options.is_warp),
    };
    if (defaultUser && defaultPass) {
      store.setProfilePassword(profile, defaultPass);
    }

    store.writeConfig(id, parsed.normalized);
    store.profiles.push(profile);
    return profile;
  }

  async function handle(command, args = {}, reqHost = '') {
    switch (command) {
      case 'get_state':
        return buildSnapshot(reqHost);

      case 'start':
        await startProfile(args.id);
        onChange();
        return null;

      case 'stop':
        await runner.stop(args.id);
        onChange();
        return null;

      case 'start_many': {
        const ids = Array.isArray(args.ids) ? args.ids : [];
        const started = [];
        for (const id of ids) {
          try {
            await startProfile(id);
            started.push(id);
          } catch {
            // individual error already recorded in runtime state
          }
        }
        onChange();
        return [];
      }

      case 'stop_many': {
        const ids = Array.isArray(args.ids) ? args.ids : [];
        await Promise.allSettled(ids.map((id) => runner.stop(id)));
        onChange();
        return null;
      }

      case 'delete_many': {
        const ids = Array.isArray(args.ids) ? args.ids : [];
        const idSet = new Set(ids);
        await Promise.allSettled(ids.map((id) => runner.stop(id)));
        store.data.profiles = store.profiles.filter((p) => !idSet.has(p.id));
        for (const id of ids) {
          store.deleteProfileFiles(id);
          runner.logs.delete(id);
          runner.runtime.delete(id);
        }
        store.saveNow();
        onChange();
        return null;
      }

      case 'import_confs': {
        const items = Array.isArray(args.items) ? args.items : [];
        const options = args.options || {};
        const result = { added: 0, ids: [], errors: [], failed: [] };

        items.forEach((item, idx) => {
          const chunks = splitConfigs(item.text);
          if (chunks.length <= 1) {
            try {
              const p = addSingleConfig(item, options);
              result.added += 1;
              result.ids.push(p.id);
            } catch (err) {
              result.errors.push(`${item.name}: ${err.message}`);
              result.failed.push(idx);
            }
          } else {
            let anyAdded = false;
            chunks.forEach((chunk, ci) => {
              const numberedName = `${guessNameFromFilename(item.name, idx + 1)} ${ci + 1}`;
              try {
                const p = addSingleConfig({ name: numberedName, text: chunk }, options);
                result.added += 1;
                result.ids.push(p.id);
                anyAdded = true;
              } catch (err) {
                result.errors.push(`${numberedName}: ${err.message}`);
              }
            });
            if (!anyAdded) result.failed.push(idx);
          }
        });

        if (result.added > 0) {
          store.saveNow();
          onChange();
        }
        return result;
      }

      case 'read_zip': {
        const buf = Buffer.from(String(args.data || ''), 'base64');
        const zip = new AdmZip(buf);
        const out = [];
        for (const entry of zip.getEntries()) {
          if (entry.isDirectory) continue;
          if (!/\.(conf|txt)$/i.test(entry.entryName)) continue;
          const baseName = entry.entryName.split('/').pop();
          out.push({ name: baseName, text: entry.getData().toString('utf8') });
        }
        return out;
      }

      case 'replace_conf': {
        const p = store.findProfile(args.id);
        if (!p) throw new Error('Proxy not found');
        const parsed = parseWireGuardConfig(args.text);
        const dup = store.profiles.find((x) => x.id !== p.id && x.key_id && x.key_id === parsed.keyId);
        if (dup) {
          throw new Error(`This config uses the same WireGuard key as "${dup.name}"`);
        }
        store.writeConfig(p.id, parsed.normalized);
        p.key_id = parsed.keyId;
        p.endpoint = parsed.endpoint;
        p.server = parsed.server || parsed.endpoint;
        store.saveNow();
        if (runner.isRunning(p.id)) {
          await runner.restart(p.id);
        }
        onChange();
        return null;
      }

      case 'update_profile': {
        const p = store.findProfile(args.id);
        if (!p) throw new Error('Proxy not found');
        const patch = args.patch || {};
        const wasRunning = runner.isRunning(p.id);
        let needsRestart = false;

        if (typeof patch.name === 'string') {
          const name = patch.name.trim();
          if (!name) throw new Error('The proxy name cannot be empty');
          p.name = name;
        }
        if (typeof patch.account === 'string') {
          p.account = patch.account.trim();
        }
        if (typeof patch.socks_port === 'number') {
          const sp = Math.floor(patch.socks_port);
          if (sp < 1024 || sp > 65535) throw new Error('SOCKS5 port must be between 1024 and 65535');
          const used = store.getUsedPorts(p.id);
          if (used.has(sp)) throw new Error(`Port ${sp} is already used by another proxy`);
          if (p.socks_port !== sp) needsRestart = true;
          p.socks_port = sp;
        }
        if (typeof patch.http_port === 'number') {
          const hp = Math.floor(patch.http_port);
          if (hp !== 0 && (hp < 1024 || hp > 65535)) throw new Error('HTTP port must be 0 or between 1024 and 65535');
          if (hp === p.socks_port) throw new Error('SOCKS5 and HTTP ports must be different');
          const used = store.getUsedPorts(p.id);
          if (hp > 0 && used.has(hp)) throw new Error(`Port ${hp} is already used by another proxy`);
          if (p.http_port !== hp) needsRestart = true;
          p.http_port = hp;
        }
        if (typeof patch.username === 'string' || typeof patch.password === 'string') {
          const u = (patch.username ?? p.username ?? '').trim();
          const pw = patch.password ?? store.getProfilePassword(p);
          if ((u && !pw) || (!u && pw)) throw new Error('Enter both a username and a password');
          if (u !== p.username || pw !== store.getProfilePassword(p)) needsRestart = true;
          p.username = u;
          store.setProfilePassword(p, pw);
        }
        if (Array.isArray(patch.tunnel_domains)) {
          p.tunnel_domains = patch.tunnel_domains.map((d) => String(d).trim()).filter(Boolean);
          needsRestart = true;
        }
        if (typeof patch.via === 'string') {
          p.via = patch.via.trim();
          needsRestart = true;
        }
        if (typeof patch.auto_fallback === 'boolean') {
          p.auto_fallback = patch.auto_fallback;
          if (patch.auto_fallback) p.pinned = false;
        }
        if (typeof patch.pinned === 'boolean') {
          p.pinned = patch.pinned;
          if (patch.pinned) p.auto_fallback = false;
        }

        store.saveNow();
        if (wasRunning && needsRestart) {
          await runner.restart(p.id);
        }
        onChange();
        return null;
      }

      case 'set_account': {
        const ids = Array.isArray(args.ids) ? args.ids : [];
        const account = String(args.account || '').trim();
        for (const id of ids) {
          const p = store.findProfile(id);
          if (p) p.account = account;
        }
        store.saveNow();
        onChange();
        return null;
      }

      case 'set_credentials': {
        const ids = Array.isArray(args.ids) ? args.ids : [];
        const username = String(args.username || '').trim();
        const password = String(args.password || '');
        if ((username && !password) || (!username && password)) {
          throw new Error('Enter both a username and a password');
        }
        for (const id of ids) {
          const p = store.findProfile(id);
          if (!p) continue;
          p.username = username;
          store.setProfilePassword(p, password);
          if (runner.isRunning(id)) {
            await runner.restart(id);
          }
        }
        store.saveNow();
        onChange();
        return null;
      }

      case 'set_default_login': {
        const username = String(args.username || '').trim();
        const password = String(args.password || '');
        store.settings.default_username = username;
        store.setDefaultPassword(password);
        store.saveNow();
        onChange();
        return null;
      }

      case 'rename_group': {
        const oldName = String(args.old || '').trim();
        const newName = String(args.new || '').trim();
        if (!newName) throw new Error('Group name cannot be empty');
        for (const p of store.profiles) {
          if (p.account === oldName) p.account = newName;
        }
        if (store.settings.groups?.[oldName]) {
          store.settings.groups[newName] = store.settings.groups[oldName];
          delete store.settings.groups[oldName];
        }
        if (store.settings.account_limits && oldName in store.settings.account_limits) {
          store.settings.account_limits[newName] = store.settings.account_limits[oldName];
          delete store.settings.account_limits[oldName];
        }
        store.saveNow();
        onChange();
        return null;
      }

      case 'set_group': {
        const name = String(args.name || '').trim();
        if (!name) throw new Error('Group name cannot be empty');
        store.settings.groups = store.settings.groups || {};
        store.settings.groups[name] = {
          color: args.color ?? store.settings.groups[name]?.color ?? 0,
          rotate: Boolean(args.rotate),
        };
        store.settings.account_limits = store.settings.account_limits || {};
        if (args.limit === null || args.limit === undefined || args.limit === '') {
          delete store.settings.account_limits[name];
        } else {
          store.settings.account_limits[name] = Math.max(0, Math.floor(Number(args.limit) || 0));
        }
        store.saveNow();
        onChange();
        return null;
      }

      case 'save_settings': {
        const next = args.settings || {};
        const prevLan = store.settings.listen_lan;
        store.data.settings = {
          ...store.settings,
          ...next,
          api_enabled: true,
          api_port: ENV.port,
          api_token: next.api_token || store.settings.api_token,
          default_password_enc: store.settings.default_password_enc,
        };
        store.saveNow();
        if (prevLan !== store.settings.listen_lan) {
          for (const p of store.profiles) {
            if (runner.isRunning(p.id)) {
              await runner.restart(p.id);
            }
          }
        }
        onChange();
        return null;
      }

      case 'set_language':
        store.settings.lang = String(args.lang || 'en');
        store.saveNow();
        onChange();
        return null;

      case 'new_api_token': {
        const token = crypto.randomBytes(16).toString('hex');
        store.settings.api_token = token;
        store.saveNow();
        onChange();
        return token;
      }

      case 'get_log':
        return runner.getLog(args.id);

      case 'check_now':
        health.enqueue(args.id);
        return null;

      case 'check_many': {
        const ids = Array.isArray(args.ids) ? args.ids : [];
        ids.forEach((id) => health.enqueue(id));
        return null;
      }

      case 'speed_test':
        return await health.speedTest(args.id);

      case 'create_warp': {
        const count = Math.max(1, Math.min(10, Math.floor(Number(args.count) || 1)));
        const options = args.options || {};
        const result = { added: 0, ids: [], errors: [], failed: [] };

        for (let i = 0; i < count; i += 1) {
          try {
            const warp = await registerWarpDevice();
            const existingCount = store.profiles.filter((p) => p.is_warp || /^Cloudflare WARP/i.test(p.name)).length;
            const p = addSingleConfig(
              { name: `Cloudflare WARP ${existingCount + 1}`, text: warp.text },
              { ...options, account: options.account || 'Cloudflare WARP', is_warp: true }
            );
            result.added += 1;
            result.ids.push(p.id);
          } catch (err) {
            result.errors.push(err.message);
            break;
          }
        }
        if (result.added > 0) {
          store.saveNow();
          onChange();
        }
        return result;
      }

      case 'renew_warp': {
        const p = store.findProfile(args.id);
        if (!p) throw new Error('Proxy not found');
        const warp = await registerWarpDevice();
        const parsed = parseWireGuardConfig(warp.text);
        store.writeConfig(p.id, parsed.normalized);
        p.key_id = parsed.keyId;
        p.endpoint = parsed.endpoint;
        p.is_warp = true;
        store.saveNow();
        if (runner.isRunning(p.id)) {
          await runner.restart(p.id);
        }
        onChange();
        return null;
      }

      case 'export_backup': {
        const payload = {
          version: 2,
          settings: store.settings,
          profiles: store.profiles.map((p) => ({
            ...p,
            password: store.getProfilePassword(p),
            conf: store.readConfig(p.id),
          })),
        };
        const encrypted = createEncryptedBackup(payload, args.password);
        return { filename: 'vpn-proxy-manager.vpmbackup', content: encrypted };
      }

      case 'import_backup': {
        const payload = openEncryptedBackup(args.content, args.password);
        const result = { added: 0, ids: [], errors: [], failed: [] };
        const incoming = Array.isArray(payload.profiles) ? payload.profiles : [];
        for (const item of incoming) {
          if (!item.conf) continue;
          try {
            const p = addSingleConfig(
              { name: item.name, text: item.conf },
              {
                account: item.account || '',
                username: item.username || '',
                password: item.password || '',
                is_warp: Boolean(item.is_warp),
              }
            );
            result.added += 1;
            result.ids.push(p.id);
          } catch (err) {
            result.errors.push(`${item.name}: ${err.message}`);
          }
        }
        if (result.added > 0) {
          store.saveNow();
          onChange();
        }
        return result;
      }

      case 'check_update':
        return { available: false, current_version: ENV.version, latest_version: ENV.version, error: '' };

      case 'apply_update':
        throw new Error('To update the Docker deployment, push/pull the latest image and redeploy in Coolify.');

      case 'close_choice':
      case 'open_url':
      case 'save_text':
        return null;

      default:
        throw new Error(`Unknown command: ${command}`);
    }
  }

  return { handle, buildSnapshot, serializeProfile, resolveHost };
}

module.exports = { createIpcHandler };
