// Kiểm tra bản mới trên GitHub và cập nhật: thẻ thông báo ở cuối thanh bên.
import { invoke, on } from './api.js';
import { confirmAction } from './dialogs.js';
import { guard, toast } from './toast.js';
import { t } from './i18n.js';

const SIX_HOURS = 6 * 60 * 60 * 1000;
const $ = (id) => document.getElementById(id);
let busy = false;
let version = '';
let lastInfo = null;

function show(info) {
  lastInfo = info;
  $('update-card').hidden = !info.available;
  if (!info.available) return;
  $('update-title').textContent = t('update.available', { v: info.latest_version });
  $('update-text').textContent = t('update.current', { v: info.current_version });
}

/** silent: kiểm tra ngầm lúc mở ứng dụng thì không hiện thông báo "đang dùng bản mới nhất". */
async function check(silent) {
  const button = $('btn-check-update');
  if (!silent) {
    button.disabled = true;
    button.setAttribute('aria-label', t('update.checking'));
  }
  const info = await invoke('check_update').catch((error) => ({ available: false, error: String(error) }));
  button.disabled = false;
  button.setAttribute('aria-label', t('update.versionAria', { v: version }));
  if (!info) return;
  show(info);
  if (silent) return;
  if (info.error) toast(t('update.failed', { error: info.error }), true);
  else if (!info.available) toast(t('update.latest', { v: info.current_version }));
}

async function apply(runningCount) {
  if (busy) return;
  const running = runningCount();
  const sure = await confirmAction({
    title: t('update.confirmTitle'),
    text: running
      ? `${t('update.confirmText')} ${t('update.confirmRunning', { n: running })}`
      : t('update.confirmText'),
    ok: t('update.ok'),
  });
  if (!sure) return;
  busy = true;
  const button = $('update-apply');
  button.disabled = true;
  button.textContent = t('update.downloading', { p: 0 });
  // Thành công thì ứng dụng tự thoát để bộ cài chạy, nên chỉ cần xử lý khi lỗi.
  await guard(() => invoke('apply_update'));
  busy = false;
  button.disabled = false;
  button.textContent = t('update.now');
}

/** Viết lại chữ của thẻ cập nhật và nút phiên bản theo ngôn ngữ mới. */
export function relabelUpdates() {
  if (lastInfo) show(lastInfo);
  if (version) $('btn-check-update').setAttribute('aria-label', t('update.versionAria', { v: version }));
  if (!busy) $('update-apply').textContent = t('update.now');
}

/** runningCount: hàm trả về số proxy đang chạy, để báo trước khi cập nhật. */
export function initUpdates(current, runningCount) {
  version = current;
  $('version-text').textContent = `v${version}`;
  $('btn-check-update').setAttribute('aria-label', t('update.versionAria', { v: version }));
  $('btn-check-update').addEventListener('click', () => check(false));
  $('update-apply').addEventListener('click', () => apply(runningCount));
  on('update-progress', (percent) => {
    if (busy) $('update-apply').textContent = t('update.downloading', { p: percent });
  });
  check(true);
  setInterval(() => check(true), SIX_HOURS);
}
