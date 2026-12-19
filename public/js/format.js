import { bcp47, t } from './i18n.js';

// Chữ hiển thị, cách phân nhóm trạng thái và các dạng chuỗi proxy để sao chép.

export function statusText(status) {
  return t(`status.${status}`);
}

export const FORMATS = [
  { id: 'socks-url', label: 'socks5://host:{port}', kind: 'socks', shape: 'url' },
  { id: 'http-url', label: 'http://host:{port}', kind: 'http', shape: 'url' },
  { id: 'socks-plain', label: 'host:{port} (SOCKS5)', kind: 'socks', shape: 'plain' },
  { id: 'http-plain', label: 'host:{port} (HTTP)', kind: 'http', shape: 'plain' },
  { id: 'socks-colon', label: 'host:{port}:user:pass (SOCKS5)', kind: 'socks', shape: 'colon' },
  { id: 'http-colon', label: 'host:{port}:user:pass (HTTP)', kind: 'http', shape: 'colon' },
];

/** Tên hiển thị của một dạng sao chép, chữ "cổng" theo ngôn ngữ đang dùng. */
export function formatLabel(format) {
  return format.label.replace('{port}', t('format.port'));
}

export function formatOf(formatId) {
  return FORMATS.find((f) => f.id === formatId) ?? FORMATS[0];
}

/** Chuỗi proxy cho một loại cổng (socks / http) theo một kiểu viết. Null nếu cổng đó đang tắt. */
export function proxyFor(profile, host, kind, shape) {
  const port = kind === 'socks' ? profile.socks_port : profile.http_port;
  if (!port) return null;
  const { username, password } = profile;
  if (shape === 'plain') return `${host}:${port}`;
  if (shape === 'colon') return username ? `${host}:${port}:${username}:${password}` : `${host}:${port}`;
  const scheme = kind === 'socks' ? 'socks5' : 'http';
  const auth = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : '';
  return `${scheme}://${auth}${host}:${port}`;
}


const regionNames = new Map();

export function countryName(code) {
  try {
    const tag = bcp47();
    if (!regionNames.has(tag)) regionNames.set(tag, new Intl.DisplayNames([tag], { type: 'region' }));
    return regionNames.get(tag).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Người dùng đang muốn proxy này chạy (kể cả lúc đang kết nối hay chập chờn). */
export function isActive(profile) {
  return profile.status !== 'stopped' && profile.status !== 'error';
}

/** Nhóm dùng cho bộ lọc ở thanh bên. */
export function groupOf(profile) {
  if (profile.status === 'running' || profile.status === 'starting') return 'running';
  if (profile.status === 'stopped') return 'stopped';
  return 'problem';
}

/** Mức độ trễ: số vạch sáng và màu. Phép đo gồm cả bắt tay TLS nên ngưỡng rộng hơn ping thường. */
/** Thang màu cho độ trễ một yêu cầu HTTPS trên kết nối mới qua proxy (~4 lượt đi về). */
export function latencyLevel(ms) {
  if (ms < 350) return { bars: 4, tone: 'good' };
  if (ms < 700) return { bars: 3, tone: 'good' };
  if (ms < 1200) return { bars: 2, tone: 'fair' };
  return { bars: 1, tone: 'poor' };
}

/** Giới hạn kết nối của một tài khoản: số riêng nếu có, không thì số chung. 0 là không giới hạn. */
export function limitFor(settings, account) {
  return settings.account_limits?.[account] ?? settings.account_limit;
}

/** Chuỗi proxy để hiện trong thông báo: che mật khẩu. */
export function maskedProxy(profile, host, kind, shape) {
  const hidden = profile.password ? '****' : '';
  return proxyFor({ ...profile, password: hidden }, host, kind, shape);
}

/** Số byte dạng ngắn gọn: 512 B, 1.2 KB, 3.4 MB, 1.1 GB. */
export function bytes(value) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Thứ tự khi sắp theo trạng thái: cái cần xem lại lên đầu. */
export const STATUS_ORDER = { error: 0, unstable: 1, starting: 2, running: 3, stopped: 4 };

export const LINKS = [
  { id: 'home', label: 'link.home', url: 'https://duckspace.net' },
  { id: 'youtube', label: 'link.youtube', url: 'https://www.youtube.com/@duckmartians' },
  { id: 'telegram', label: 'link.telegram', url: 'https://t.me/+eXFkN4vi1Tg3Zjg9' },
];

/** Bảng màu cho nhóm: 10 tông khác hẳn nhau, xếp xen kẽ nóng / lạnh để hai nhóm liền nhau không giống màu. */
export const GROUP_COLORS = ['#4f7cff', '#f97316', '#22c55e', '#a855f7', '#ef4444', '#06b6d4', '#eab308', '#ec4899', '#84cc16', '#14b8a6'];

// Thứ tự các nhóm (theo tên) để gán màu tự động: nhóm thứ i lấy màu thứ i, không trùng nhau tới 10 nhóm.
let groupOrder = [];
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Cập nhật danh sách nhóm (gọi mỗi lần tải trạng thái). */
export function setGroupNames(names) {
  groupOrder = [...new Set(names.filter(Boolean))].sort(collator.compare);
}

/** Vị trí của nhóm trong danh sách (để xếp dòng theo nhóm). Không có nhóm thì xếp cuối. */
export function groupRank(name) {
  const index = groupOrder.indexOf(name);
  return index < 0 ? groupOrder.length : index;
}

/** Màu của nhóm: màu người dùng chọn, không có thì theo thứ tự nhóm. */
export function groupColor(settings, name) {
  if (!name) return '';
  const chosen = settings.groups?.[name]?.color;
  if (chosen) return chosen;
  const index = groupOrder.indexOf(name);
  if (index >= 0) return GROUP_COLORS[index % GROUP_COLORS.length];
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return GROUP_COLORS[hash % GROUP_COLORS.length];
}

/** Tên ngắn của nhóm để hiện trên nhãn: email thì lấy phần trước @. */
export function groupLabel(name) {
  return name.includes('@') ? name.split('@')[0] : name;
}

/** Độ trễ để so sánh/sắp xếp: số đang đo nếu proxy chạy, không thì lần đo gần nhất. */
export function bestLatency(profile) {
  return profile.latency_ms ?? profile.last?.latency_ms ?? null;
}

/** "vừa xong", "5 phút trước"… từ giờ Unix (giây). */
export function agoText(at, t) {
  const secs = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (secs < 60) return t('time.justNow');
  if (secs < 3600) return t('time.minutes', { n: Math.floor(secs / 60) });
  if (secs < 86400) return t('time.hours', { n: Math.floor(secs / 3600) });
  return t('time.days', { n: Math.floor(secs / 86400) });
}
