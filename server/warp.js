'use strict';

const crypto = require('crypto');

const CF_API = 'https://api.cloudflareclient.com/v0a2158/reg';

function generateWireGuardKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  // Raw 32-byte keys are the tail of SPKI/PKCS8 DER encodings for X25519
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  return {
    publicKey: pubDer.subarray(pubDer.length - 32).toString('base64'),
    privateKey: privDer.subarray(privDer.length - 32).toString('base64'),
  };
}

async function registerWarpDevice() {
  const keys = generateWireGuardKeypair();
  const payload = {
    key: keys.publicKey,
    install_id: '',
    fcm_token: '',
    tos: new Date().toISOString(),
    model: 'PC',
    serial_number: crypto.randomUUID(),
    locale: 'en_US',
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let res;
  try {
    res = await fetch(CF_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'User-Agent': 'okhttp/3.12.1',
        'CF-Client-Version': 'a-6.11-2223',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Cloudflare WARP registration failed (${res.status}): ${body.slice(0, 140)}`);
  }

  const data = await res.json();
  const cfg = data.config;
  const peer = cfg?.peers?.[0];
  if (!cfg || !peer) {
    throw new Error('Unexpected response from Cloudflare WARP API');
  }

  const v4 = cfg.interface?.addresses?.v4 || '172.16.0.2';
  const v6 = cfg.interface?.addresses?.v6;
  const addresses = v6 ? `${v4}/32, ${v6}/128` : `${v4}/32`;
  const endpointHost = peer.endpoint?.host || 'engage.cloudflareclient.com:2408';
  const peerPubKey = peer.public_key;

  const wgConf = [
    '# Cloudflare WARP',
    '[Interface]',
    `PrivateKey = ${keys.privateKey}`,
    `Address = ${addresses}`,
    'DNS = 1.1.1.1, 1.0.0.1',
    'MTU = 1280',
    '',
    '[Peer]',
    `PublicKey = ${peerPubKey}`,
    `Endpoint = ${endpointHost}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25',
    '',
  ].join('\n');

  return {
    text: wgConf,
    endpoint: endpointHost,
    publicKey: peerPubKey,
    server: 'Cloudflare WARP',
  };
}

module.exports = {
  generateWireGuardKeypair,
  registerWarpDevice,
};
