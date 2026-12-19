// Khung nhật ký ở cuối cửa sổ: hiện những gì wireproxy in ra cho proxy đang chọn.
import { invoke } from './api.js';
import { bytes, isActive } from './format.js';
import { guard, toast } from './toast.js';
import { t } from './i18n.js';

const panel = document.getElementById('log-panel');
const body = document.getElementById('log-body');
const title = document.getElementById('log-title');
const checkButton = document.getElementById('log-check');
let currentId = null;
let timer = 0;
let onToggle = () => {};

/** Dòng lặp đi lặp lại của wireguard-go, ẩn đi để dòng quan trọng (lỗi, bắt tay) dễ thấy. */
const NOISE = /Routine: |keepalive packet|UAPI: |Health metric|Interface state was|UDP bind has been updated/;
let verbose = false;
const verboseButton = document.getElementById('log-verbose');
verboseButton.addEventListener('click', () => {
  verbose = !verbose;
  verboseButton.setAttribute('aria-pressed', String(verbose));
  verboseButton.querySelector('[data-i18n]').dataset.i18n = verbose ? 'log.brief' : 'log.verbose';
  verboseButton.querySelector('[data-i18n]').textContent = t(verbose ? 'log.brief' : 'log.verbose');
  refresh();
});

async function refresh() {
  if (!currentId) return;
  const all = await invoke('get_log', { id: currentId }).catch(() => []);
  const lines = verbose ? all : all.filter((line) => !NOISE.test(line));
  const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
  body.textContent = lines.length ? lines.join('\n') : t('log.empty');
  if (atBottom) body.scrollTop = body.scrollHeight;
}

/** Mã proxy đang xem nhật ký (để tô dòng tương ứng trong bảng). */
export function viewingId() {
  return currentId;
}

/** callback được gọi khi mở hoặc đóng khung, để bảng tô lại dòng đang xem. */
export function onLogToggle(callback) {
  onToggle = callback;
}

export function closeLog() {
  if (!currentId) return;
  currentId = null;
  clearInterval(timer);
  panel.hidden = true;
  document.getElementById('log-stats').textContent = '';
  onToggle();
}

export function openLog(profile) {
  if (currentId === profile.id) return closeLog();
  currentId = profile.id;
  title.textContent = t('log.titleOf', { name: profile.name });
  body.textContent = '';
  document.getElementById('log-stats').textContent = '';
  checkButton.disabled = !isActive(profile);
  panel.hidden = false;
  clearInterval(timer);
  timer = setInterval(refresh, 1500);
  refresh().then(() => { body.scrollTop = body.scrollHeight; });
  onToggle();
  return undefined;
}

/** Theo dõi proxy đang xem: bị xoá thì đóng khung, đổi tên hay bật tắt thì cập nhật nút. */
export function logFollows(profiles) {
  if (!currentId) return;
  const profile = profiles.find((p) => p.id === currentId);
  if (!profile) {
    closeLog();
    return;
  }
  title.textContent = t('log.titleOf', { name: profile.name });
  checkButton.disabled = !isActive(profile);
  const parts = [];
  if (isActive(profile)) {
    parts.push(profile.handshake
      ? t('traffic.handshake', { s: Math.max(0, Math.round(Date.now() / 1000 - profile.handshake)) })
      : t('traffic.noHandshake'));
    if (profile.rx_bytes || profile.tx_bytes) parts.push(t('traffic.total', { down: bytes(profile.rx_bytes), up: bytes(profile.tx_bytes) }));
  }
  document.getElementById('log-stats').textContent = parts.join(' · ');
}

document.getElementById('log-close').addEventListener('click', closeLog);
checkButton.addEventListener('click', () => {
  if (currentId) guard(() => invoke('check_now', { id: currentId })).then(() => toast(t('log.rechecking')));
});
document.getElementById('log-copy').addEventListener('click', () => guard(async () => {
  await navigator.clipboard.writeText(body.textContent);
  toast(t('log.copied'));
}));
