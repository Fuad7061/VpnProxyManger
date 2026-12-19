'use strict';

const crypto = require('crypto');

function splitConfigs(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  const parts = text.split(/(?=^\[Interface\]\s*$)/im).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return [text];
  return parts;
}

function parseWireGuardConfig(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!text) throw new Error('Empty configuration');

  const sections = [];
  let current = null;

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const secMatch = line.match(/^\[([A-Za-z0-9_]+)\]$/);
    if (secMatch) {
      current = { name: secMatch[1], entries: [] };
      sections.push(current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0 && current) {
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      current.entries.push([key, value]);
    }
  }

  const iface = sections.find((s) => s.name.toLowerCase() === 'interface');
  const peer = sections.find((s) => s.name.toLowerCase() === 'peer');

  if (!iface) throw new Error('Missing [Interface] section');
  if (!peer) throw new Error('Missing [Peer] section');

  const getEntry = (sec, key) => {
    const found = sec.entries.find(([k]) => k.toLowerCase() === key.toLowerCase());
    return found ? found[1] : '';
  };

  const privateKey = getEntry(iface, 'PrivateKey');
  const address = getEntry(iface, 'Address');
  const publicKey = getEntry(peer, 'PublicKey');
  const endpoint = getEntry(peer, 'Endpoint');

  if (!privateKey) throw new Error('Missing PrivateKey in [Interface]');
  if (privateKey.includes('*') || privateKey.length < 40) {
    throw new Error('Invalid PrivateKey (masked as "*****" or cut off). Copy the real key right after creating the config.');
  }
  if (!address) throw new Error('Missing Address in [Interface]');
  if (!publicKey) throw new Error('Missing PublicKey in [Peer]');
  if (!endpoint) throw new Error('Missing Endpoint in [Peer]');

  // Derive a non-reversible fingerprint for duplicate detection
  const keyId = crypto.createHash('sha256').update(privateKey).digest('hex').slice(0, 16);

  // Extract server label from endpoint or comment
  let server = endpoint;
  const commentMatch = text.match(/#\s*(?:Server|Name|Location)?[:\s]*([^\n]+)/i);
  if (commentMatch && commentMatch[1].trim().length <= 48 && !commentMatch[1].includes('http')) {
    const candidate = commentMatch[1].trim();
    if (!/^(key|bouncing|moderate)/i.test(candidate)) {
      server = candidate;
    }
  }

  return {
    normalized: text,
    keyId,
    endpoint,
    server,
    publicKey,
    address,
    sections,
  };
}

function buildWireproxyConfig({ wgText, bindHost, socksPort, httpPort, username, password, tunnelDomains }) {
  const parsed = parseWireGuardConfig(wgText);
  const lines = [];

  for (const sec of parsed.sections) {
    const lower = sec.name.toLowerCase();
    // Skip any pre-existing proxy sections from imported file
    if (lower === 'socks5' || lower === 'http' || lower === 'tcptunnel' || lower === 'udptunnel') continue;

    lines.push(`[${sec.name}]`);
    let hasKeepalive = false;
    let hasAllowedIPs = false;

    for (const [k, v] of sec.entries) {
      const kl = k.toLowerCase();
      if (kl === 'persistentkeepalive') hasKeepalive = true;
      if (kl === 'allowedips') hasAllowedIPs = true;
      // Strip wg-quick-only hooks that wireproxy ignores or rejects
      if (lower === 'interface' && ['preup', 'postup', 'predown', 'postdown', 'saveconfig', 'table', 'fwmark'].includes(kl)) {
        continue;
      }
      lines.push(`${k} = ${v}`);
    }

    if (lower === 'peer') {
      if (!hasAllowedIPs) lines.push('AllowedIPs = 0.0.0.0/0, ::/0');
      if (!hasKeepalive) lines.push('PersistentKeepalive = 25');
    }
    lines.push('');
  }

  // SOCKS5 listener
  if (socksPort > 0) {
    lines.push('[Socks5]');
    lines.push(`BindAddress = ${bindHost}:${socksPort}`);
    if (username && password) {
      lines.push(`Username = ${username}`);
      lines.push(`Password = ${password}`);
    }
    lines.push('');
  }

  // HTTP listener (optional)
  if (httpPort > 0) {
    lines.push('[http]');
    lines.push(`BindAddress = ${bindHost}:${httpPort}`);
    if (username && password) {
      lines.push(`Username = ${username}`);
      lines.push(`Password = ${password}`);
    }
    lines.push('');
  }

  // Domain routing note: wireproxy supports [Resolve] or split routing via domain list in v2
  // Keep clean comment metadata so configtest passes cleanly across all wireproxy versions
  if (Array.isArray(tunnelDomains) && tunnelDomains.length > 0) {
    lines.push(`# tunnel_domains: ${tunnelDomains.join(', ')}`);
    lines.push('');
  }

  return lines.join('\n');
}

function guessNameFromFilename(name, fallbackIndex = 1) {
  const clean = String(name || '')
    .replace(/\.(conf|txt)$/i, '')
    .replace(/[_]+/g, ' ')
    .trim();
  return clean || `Proxy ${fallbackIndex}`;
}

module.exports = {
  splitConfigs,
  parseWireGuardConfig,
  buildWireproxyConfig,
  guessNameFromFilename,
};
