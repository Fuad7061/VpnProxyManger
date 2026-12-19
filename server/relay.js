'use strict';

const net = require('net');

/**
 * Ultra-lightweight pure-Node TCP relay for managed free country proxies.
 * - Zero child processes, near-zero RAM/CPU overhead.
 * - Supports hot-swapping the upstream proxy (for seamless same-country auto-fallback)
 *   without restarting the listening socket or breaking client configurations.
 */
class UpstreamRelayManager {
  constructor() {
    this.relays = new Map(); // id -> { server, upstream, bindHost, socksPort, rxBytes, txBytes, connections, startedAt }
  }

  isRunning(id) {
    return this.relays.has(id);
  }

  getStartedAt(id) {
    return this.relays.get(id)?.startedAt || 0;
  }

  getStats(id) {
    const entry = this.relays.get(id);
    if (!entry) return { rx_bytes: 0, tx_bytes: 0, connections: 0 };
    return {
      rx_bytes: entry.rxBytes,
      tx_bytes: entry.txBytes,
      connections: entry.connections,
    };
  }

  async start({ id, bindHost, port, upstreamHost, upstreamPort, upstreamProtocol }) {
    if (this.relays.has(id)) {
      this.updateUpstream(id, { upstreamHost, upstreamPort, upstreamProtocol });
      return;
    }

    const state = {
      server: null,
      upstream: { host: upstreamHost, port: upstreamPort, protocol: upstreamProtocol || 'socks5' },
      bindHost,
      port,
      rxBytes: 0,
      txBytes: 0,
      connections: 0,
      startedAt: Date.now(),
    };

    const server = net.createServer((clientSocket) => {
      state.connections += 1;
      clientSocket.setNoDelay(true);
      const upstream = state.upstream;

      const remoteSocket = net.connect({
        host: upstream.host,
        port: upstream.port,
      });
      remoteSocket.setNoDelay(true);
      remoteSocket.setTimeout(15000);

      clientSocket.on('data', (chunk) => { state.txBytes += chunk.length; });
      remoteSocket.on('data', (chunk) => { state.rxBytes += chunk.length; });

      clientSocket.pipe(remoteSocket);
      remoteSocket.pipe(clientSocket);

      const cleanup = () => {
        state.connections = Math.max(0, state.connections - 1);
        if (!clientSocket.destroyed) clientSocket.destroy();
        if (!remoteSocket.destroyed) remoteSocket.destroy();
      };

      remoteSocket.on('timeout', cleanup);
      remoteSocket.on('error', cleanup);
      clientSocket.on('error', cleanup);
      clientSocket.on('close', cleanup);
      remoteSocket.on('close', cleanup);
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, bindHost, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    state.server = server;
    this.relays.set(id, state);
  }

  updateUpstream(id, { upstreamHost, upstreamPort, upstreamProtocol }) {
    const state = this.relays.get(id);
    if (!state) return;
    state.upstream = {
      host: upstreamHost,
      port: upstreamPort,
      protocol: upstreamProtocol || state.upstream.protocol,
    };
  }

  async stop(id) {
    const state = this.relays.get(id);
    if (!state) return;
    this.relays.delete(id);
    await new Promise((resolve) => {
      state.server.close(() => resolve());
      setTimeout(resolve, 1000).unref();
    });
  }

  async stopAll() {
    const ids = Array.from(this.relays.keys());
    await Promise.allSettled(ids.map((id) => this.stop(id)));
  }
}

module.exports = { UpstreamRelayManager };
