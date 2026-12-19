// Phần tổng quan phía trên bảng: dòng tóm tắt, bốn thẻ số liệu và các cảnh báo.
import { groupOf, isActive, limitFor } from './format.js';
import { el, icon } from './icons.js';
import { t } from './i18n.js';

// Lịch sử ngắn trong phiên để vẽ biểu đồ nhỏ (không lưu xuống đĩa): lấy mẫu tối đa mỗi 5 giây.
const HISTORY = 40;
const history = { running: [], latency: [] };
let sampledAt = 0;

function sample(running, latency) {
  const now = Date.now();
  if (now - sampledAt < 5000) return;
  sampledAt = now;
  history.running.push(running);
  if (latency != null) history.latency.push(latency);
  for (const list of Object.values(history)) if (list.length > HISTORY) list.splice(0, list.length - HISTORY);
}

/** Biểu đồ đường nhỏ (SVG) từ một dãy số; cần ít nhất 2 điểm. */
function sparkline(values) {
  if (values.length < 2) return null;
  const NS = 'http://www.w3.org/2000/svg';
  const [w, h, pad] = [72, 28, 3];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values.map((v, i) => [
    (i / (values.length - 1)) * w,
    max === min ? h / 2 : pad + (1 - (v - min) / span) * (h - pad * 2),
  ]);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'spark');
  svg.setAttribute('aria-hidden', 'true');
  const line = points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', line);
  path.setAttribute('class', 'spark-line');
  // Số không đổi: chỉ vẽ đường, không tô vùng dưới (tô vào trông như một khối đặc).
  if (max !== min) {
    const area = document.createElementNS(NS, 'path');
    area.setAttribute('d', `${line} L${w} ${h} L0 ${h} Z`);
    area.setAttribute('class', 'spark-area');
    svg.append(area);
  }
  svg.append(path);
  return svg;
}

function stat(tone, iconName, value, unit, label, extra = null) {
  const card = el('div', `stat ${tone}`);
  const badge = el('span', 'badge');
  badge.append(icon(iconName));
  const number = el('div', 'value', value);
  if (unit) number.append(el('small', '', ` ${unit}`));
  const text = el('div', 'stat-text');
  text.append(number, el('div', 'stat-label', label));
  card.append(badge, text);
  if (extra) card.append(extra);
  return card;
}

/** Nhãn mã quốc gia (tối đa 3) cho thẻ IP đi ra. */
function countryChips(codes) {
  if (codes.length === 0) return null;
  const box = el('span', 'stat-chips');
  codes.slice(0, 3).forEach((code) => box.append(el('span', 'country', code)));
  if (codes.length > 3) box.append(el('span', 'muted', `+${codes.length - 3}`));
  return box;
}

export function renderStats(snapshot) {
  const { profiles } = snapshot;
  const running = profiles.filter((p) => p.status === 'running');
  const problems = profiles.filter((p) => groupOf(p) === 'problem').length;
  const ips = new Set(running.map((p) => p.exit_ip).filter(Boolean));
  const countries = [...new Set(running.map((p) => p.country).filter(Boolean))].sort();
  const timed = running.filter((p) => p.latency_ms != null);
  const average = timed.length ? Math.round(timed.reduce((sum, p) => sum + p.latency_ms, 0) / timed.length) : null;
  sample(running.length, average);

  document.getElementById('stats').replaceChildren(
    stat('ok', 'play', String(running.length), `/ ${profiles.length}`, t('stats.running'), sparkline(history.running)),
    stat('accent', 'globe', String(ips.size), `${t('stats.ipWord', { n: ips.size })} · ${t('stats.countries', { n: countries.length })}`, t('stats.ips'), countryChips(countries)),
    stat('violet', 'pulse', average == null ? '–' : String(average), average == null ? '' : 'ms', t('stats.latency'), sparkline(history.latency)),
    stat(problems ? 'warn' : 'calm', 'shield', String(problems), '', t('stats.problems')),
  );
}

export function renderSummary(snapshot, shown, filtered) {
  const total = snapshot.profiles.length;
  const text = total === 0
    ? t('summary.empty')
    : filtered ? t('summary.filtered', { shown, total }) : t('summary.total', { total });
  document.getElementById('summary').textContent = text;
  document.getElementById('btn-clear-filter').hidden = !filtered;
}

function banner(text, tone = '', action = null) {
  const node = el('div', `banner ${tone}`);
  node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  node.append(icon('alert'), el('span', 'selectable', text));
  if (action) {
    const button = el('button', 'btn small', action.label);
    button.type = 'button';
    button.addEventListener('click', action.run);
    node.append(button);
  }
  return node;
}

/** Proxy đang mở cho mạng LAN mà không có mật khẩu. */
export function openToLan(snapshot) {
  return snapshot.settings.listen_lan ? snapshot.profiles.filter((p) => !p.username) : [];
}

/**
 * Cảnh báo: thiếu wireproxy, proxy mở cho mạng LAN không mật khẩu,
 * hoặc một tài khoản VPN đang chạy quá số kết nối cho phép.
 */
export function renderBanners(snapshot, actions) {
  const banners = [];
  if (!snapshot.wireproxy_found) {
    banners.push(banner(t('banner.noWireproxy'), 'error'));
  }
  const open = openToLan(snapshot);
  if (open.length) {
    banners.push(banner(
      t('banner.lanOpen', { n: open.length }),
      'error',
      { label: t('banner.lanFix'), run: () => actions.protect(open) },
    ));
  }
  const counts = new Map();
  for (const p of snapshot.profiles) {
    if (p.account && isActive(p)) counts.set(p.account, (counts.get(p.account) ?? 0) + 1);
  }
  for (const [account, count] of counts) {
    const limit = limitFor(snapshot.settings, account);
    if (limit > 0 && count > limit) {
      banners.push(banner(
        t('banner.overLimit', { account, count, limit }),
        '',
        { label: t('banner.showAccount'), run: () => actions.showAccount(account) },
      ));
    }
  }
  document.getElementById('banners').replaceChildren(...banners);
}
