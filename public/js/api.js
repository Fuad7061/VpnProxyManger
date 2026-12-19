// Web/VPS bridge replacing Tauri IPC with REST + Server-Sent Events (SSE).
import { ensureAuthenticated } from './auth.js';

const listeners = new Map();
let eventSource = null;

function downloadBlob(content, filename, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept || '';
    input.style.display = 'none';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return resolve(null);
      const text = await file.text();
      resolve({ name: file.name, text });
    });
    input.addEventListener('cancel', () => {
      input.remove();
      resolve(null);
    });
    document.body.appendChild(input);
    input.click();
  });
}

function connectEvents() {
  if (eventSource) return;
  eventSource = new EventSource('/api/events');
  eventSource.addEventListener('changed', () => {
    const cbs = listeners.get('changed');
    if (cbs) cbs.forEach((cb) => cb());
  });
  eventSource.onerror = () => {
    // EventSource auto-reconnects; no busy loop
  };
}

export async function invoke(command, args = {}) {
  if (command === 'open_url') {
    if (args?.url) window.open(args.url, '_blank', 'noopener,noreferrer');
    return null;
  }
  if (command === 'save_text') {
    const filename = args?.name || 'proxies.txt';
    downloadBlob(args?.text || '', filename);
    return filename;
  }
  if (command === 'close_choice') {
    return null;
  }

  await ensureAuthenticated();

  if (command === 'export_backup') {
    const res = await rawIpc('export_backup', args);
    downloadBlob(res.content, res.filename || 'vpn-proxy-manager.vpmbackup', 'application/json');
    return res.filename || 'vpn-proxy-manager.vpmbackup';
  }

  if (command === 'import_backup') {
    const file = await pickFile('.vpmbackup,.json');
    if (!file) return { added: 0, ids: [], errors: [], failed: [] };
    return await rawIpc('import_backup', { password: args.password, content: file.text });
  }

  return await rawIpc(command, args);
}

async function rawIpc(command, args) {
  const res = await fetch(`/api/ipc/${encodeURIComponent(command)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(args || {}),
  });

  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('vpm-unauthorized'));
    throw new Error('Authentication required');
  }

  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data.result;
}

export function on(event, callback) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(callback);
  if (event === 'changed') {
    ensureAuthenticated().then(() => connectEvents()).catch(() => {});
  }
}

export function onChanged(callback) {
  on('changed', callback);
}
