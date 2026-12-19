// Giao diện sáng/tối: theo lựa chọn trong Cài đặt, trống là theo Windows (đổi theo khi Windows đổi).
const media = window.matchMedia('(prefers-color-scheme: light)');
let choice = localStorage.getItem('theme') || '';

function apply() {
  const dark = choice ? choice === 'dark' : !media.matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // Thanh tiêu đề cửa sổ của Windows đổi theo (null là theo hệ thống).
  window.__TAURI__?.window?.getCurrentWindow?.().setTheme?.(choice || null).catch?.(() => {});
}

media.addEventListener('change', () => { if (!choice) apply(); });
// Thanh tiêu đề cửa sổ không tự nhớ lựa chọn: đặt lại mỗi lần mở.
apply();

/** Đặt lựa chọn giao diện ("", "dark", "light"). Nhớ trong máy để lần mở sau không nháy màu. */
export function setTheme(value) {
  choice = value || '';
  localStorage.setItem('theme', choice);
  apply();
}
