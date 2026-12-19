# VPN Proxy Manager Web (Docker & Coolify)

Self-hosted web dashboard for managing multiple WireGuard / AmneziaWG / Cloudflare WARP configs as independent SOCKS5 & HTTP proxies side-by-side via `wireproxy`.

Built to be **fast, lightweight, low-CPU, and ready to deploy on any VPS using Coolify (Dockerfile build pack)** with persistent storage and built-in cleanup controls.

---

## Features

- **Same sleek dashboard UI** (Dark / Light / System themes, 10 languages, sidebar status & group filters, KPI overview cards, drag-select, search `Ctrl+F`)
- **Multiple isolated proxies**: Each `.conf` gets its own SOCKS5 + optional HTTP port via `wireproxy` (userspace WireGuard — no root or TUN device required)
- **Cloudflare WARP generator**: One-click creation of 1–10 free WARP proxies + re-register/renew action
- **Groups & limits**: Color-coded groups, concurrent connection limits, over-limit warnings, **auto-rotate** (stops oldest proxy when limit is reached)
- **Live monitoring**: Exit IP, country, latency (ms), rx/tx throughput, WireGuard handshake age, periodic health checks (staggered & concurrency-capped for low CPU)
- **Speed test**: 10 MB download speed test through any running proxy
- **Per-proxy logs**: Real-time viewer with brief/verbose toggle, RAM ring buffer, capped disk logs
- **Encrypted Backup & Restore**: Password-protected `.vpmbackup` export/import (AES-256-GCM + scrypt) via browser download/upload
- **Persistent Storage & Cleanup Panel** (`Settings → Backup`):
  - Real-time disk usage breakdown (`Configs`, `Logs`, `Database`, `Total`)
  - Toggle **Save proxy logs to disk** (disable to keep logs in RAM only and save VPS storage)
  - Configurable **Max log lines per proxy**
  - One-click **Clear all logs**, **Clean unused files**, **Delete stopped proxies**, and **Delete all data**
- **Automation REST API & Prometheus metrics** (`Settings → API`):
  - `GET /api/proxies` (JSON)
  - `GET /api/proxies.txt?format=socks-url&token=...` (plain text)
  - `POST /api/proxies/:id/start|stop|restart|check`
  - `GET /api/metrics` (Prometheus)
  - `GET /healthz` (Docker / Coolify health check)
- **Security**: Optional session login gate (`ADMIN_PASSWORD`), encrypted stored proxy passwords (`AES-256-GCM`), Bearer token API auth

---

## Deploy to VPS with Coolify (Dockerfile)

1. **Upload this folder to a GitHub repository** (make sure `Dockerfile`, `package.json`, `server/`, and `public/` are at the repo root).
2. In **Coolify UI**:
   - Click **+ New Resource → Application → Public/Private Repository** and select your GitHub repo.
   - Set **Build Pack** to **Dockerfile**.
   - Set **Port Exposes** to `3000`.
   - Add your domain (e.g., `https://proxy.yourdomain.com`) for HTTPS access to the dashboard.
3. **Add Persistent Storage** (so data survives every redeploy!):
   - Go to **Storages** tab in Coolify → **+ Add Volume**.
   - Destination Path: `/data`
4. **Set Environment Variables** in Coolify → **Environment Variables**:
   ```env
   ADMIN_USERNAME=admin
   ADMIN_PASSWORD=your-strong-password
   PUBLIC_HOST=your.vps.ip.or.domain
   FIRST_PORT=21080
   LISTEN_LAN=true
   PERSIST_LOGS=true
   MAX_LOG_BYTES=262144
   MAX_CONCURRENT_CHECKS=3
   ```
5. **Expose Proxy Ports** (if you connect to SOCKS5/HTTP proxies from outside the VPS):
   - In Coolify → **General → Port Mappings**, add: `21080-21120:21080-21120` (and open those TCP ports in your VPS firewall / UFW).
   - **Important**: Always set a proxy username/password inside the dashboard when exposing proxy ports publicly.
6. Click **Deploy**!

---

## Local Development

```bash
npm install
npm start
# Open http://localhost:3000
```

(If `wireproxy` is not installed locally, the dashboard still works for testing UI, imports, backups, and storage management. Inside Docker, `wireproxy` is installed automatically for both `amd64` and `arm64`.)

---

## Performance & Optimization Notes

- **Tiny runtime footprint**: Native Node.js HTTP server + gzip static in-memory caching + single small dependency (`adm-zip`).
- **Low CPU usage**:
  - Metrics polling pauses automatically when no browser tab is open.
  - Health checks are staggered and concurrency-capped (`MAX_CONCURRENT_CHECKS=3`).
  - Auto-restart uses exponential backoff (max 5 retries) so broken configs never spin-loop.
  - SSE events are coalesced (`150ms` debounce).
- **Bounded storage**: Disk logs are capped per proxy (`MAX_LOG_BYTES=262144` / 256 KB) and can be disabled completely in **Settings → Backup**.
