# syntax=docker/dockerfile:1

# Stage 1: Fetch official wireproxy binary matching target VPS architecture (amd64 / arm64)
FROM alpine:3.21 AS wireproxy-fetch
ARG TARGETARCH
RUN apk add --no-cache curl tar \
    && ARCH="${TARGETARCH:-amd64}" \
    && case "$ARCH" in \
         amd64|arm64) ;; \
         *) echo "Unsupported architecture: $ARCH" && exit 1 ;; \
       esac \
    && curl -fsSL -o /tmp/wireproxy.tar.gz \
       "https://github.com/windtf/wireproxy/releases/latest/download/wireproxy_linux_${ARCH}.tar.gz" \
    && tar -xzf /tmp/wireproxy.tar.gz -C /usr/local/bin wireproxy \
    && chmod +x /usr/local/bin/wireproxy \
    && rm -f /tmp/wireproxy.tar.gz

# Stage 2: Build tiny microsocks binary (~20 KB) for OpenVPN -> SOCKS5 bridging
FROM alpine:3.21 AS microsocks-build
RUN apk add --no-cache build-base curl tar \
    && curl -fsSL -o /tmp/microsocks.tar.gz \
       "https://github.com/rofl0r/microsocks/archive/refs/tags/v1.0.4.tar.gz" \
    && tar -xzf /tmp/microsocks.tar.gz -C /tmp \
    && make -C /tmp/microsocks-1.0.4 \
    && install -m 0755 /tmp/microsocks-1.0.4/microsocks /usr/local/bin/microsocks \
    && rm -rf /tmp/microsocks*

# Stage 3: Minimal, fast, low-CPU production image
FROM node:22-alpine

RUN apk add --no-cache curl ca-certificates tini openvpn iproute2

COPY --from=wireproxy-fetch /usr/local/bin/wireproxy /usr/local/bin/wireproxy
COPY --from=microsocks-build /usr/local/bin/microsocks /usr/local/bin/microsocks

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npm cache clean --force

COPY server ./server
COPY public ./public

# Persistent data directory (mount as a Docker volume in Coolify so data survives redeploys)
RUN mkdir -p /data/configs /data/wireproxy /data/logs

VOLUME ["/data"]

ENV NODE_ENV=production \
    PORT=3000 \
    BIND_HOST=0.0.0.0 \
    DATA_DIR=/data \
    FIRST_PORT=21080 \
    LISTEN_LAN=true \
    PERSIST_LOGS=true \
    MAX_LOG_BYTES=262144 \
    MAX_CONCURRENT_CHECKS=3 \
    METRICS_INTERVAL_MS=4000

EXPOSE 3000
EXPOSE 21080-21120

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT:-3000}/healthz || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server/index.js"]
