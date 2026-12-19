// Vẽ bảng proxy. Mọi chữ đều gán qua textContent, không ghép HTML từ dữ liệu.
// Chỉ dựng lại những dòng có thay đổi, nên nút đang được chọn bằng bàn phím không bị mất.
import { agoText, groupLabel, bytes, countryName, isActive, latencyLevel, statusText } from './format.js';
import { el, icon } from './icons.js';
import { t } from './i18n.js';

const COLUMNS = [
  { key: null, label: '' },
  { key: 'name', label: 'col.name' },
  { key: 'status', label: 'col.status' },
  { key: null, label: 'col.address' },
  { key: 'exit', label: 'col.exit' },
  { key: 'latency', label: 'col.latency' },
  { key: null, label: '' },
];

function cell(node) {
  node.setAttribute('role', 'cell');
  return node;
}

function pickCell(profile, view, handlers) {
  const wrap = cell(el('div', 'pick'));
  const box = el('input');
  box.type = 'checkbox';
  box.dataset.focus = 'pick';
  box.checked = view.selected;
  box.setAttribute('aria-label', t('row.select', { name: profile.name }));
  box.addEventListener('click', (event) => handlers.select(profile, box.checked, event.shiftKey));

  const active = isActive(profile);
  const toggle = el('button', `switch${active ? ' on' : ''}`);
  toggle.type = 'button';
  toggle.dataset.focus = 'switch';
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(active));
  toggle.setAttribute('aria-label', t(active ? 'row.turnOff' : 'row.turnOn', { name: profile.name }));
  toggle.addEventListener('click', () => handlers.toggle(profile));
  wrap.append(box, toggle);
  return wrap;
}

/** Tên proxy theo mã, để hiện nhãn "qua ..." (bảng tra được cập nhật mỗi lần vẽ). */
let names = new Map();
const viaName = (id) => names.get(id);

function nameCell(profile) {
  const node = cell(el('div', 'name'));
  const title = el('strong', '', profile.name);
  if (profile.via) {
    const upstream = viaName(profile.via);
    if (upstream) title.append(el('span', 'tag info', t('row.viaTag', { name: upstream })));
  }
  if (profile.tunnel_domains?.length) title.append(el('span', 'tag info', t('row.domainsTag', { n: profile.tunnel_domains.length })));
  const server = profile.server && !profile.name.toLowerCase().includes(profile.server.toLowerCase()) ? profile.server : '';
  // Nhãn nhóm đứng đầu dòng thứ hai: tên dài (vd JAPAN-FREE#13) không che mất nhãn ở cửa sổ hẹp.
  const sub = el('span', 'sub muted selectable', [server, profile.endpoint].filter(Boolean).join(' · '));
  if (profile.account) {
    const tag = el('span', 'tag group', groupLabel(profile.account));
    tag.setAttribute('aria-label', t('row.groupAria', { name: profile.account }));
    sub.prepend(tag);
  }
  node.append(title, sub);
  if (profile.message) node.append(el('span', 'problem selectable', profile.message));
  return node;
}

function statusCell(profile) {
  const wrap = cell(el('div', 'status-cell'));
  const pill = el('span', `pill ${profile.status}${profile.checking ? ' checking' : ''}`);
  pill.append(el('i'), statusText(profile.status));
  wrap.append(pill);
  if (profile.checking) wrap.append(el('span', 'sub muted', t('row.checking')));
  return wrap;
}

function chip(profile, label, kind, port, handlers) {
  const node = el('button', port ? 'chip' : 'chip none');
  node.type = 'button';
  node.dataset.focus = `chip-${kind}`;
  node.append(el('b', '', label), port ? `:${port}` : t('row.portOff'));
  if (port) {
    node.setAttribute('aria-label', t('row.copyPort', { kind: label, port, name: profile.name }));
    node.addEventListener('click', () => handlers.copyKind(profile, kind));
  } else {
    node.disabled = true;
  }
  return node;
}

function portsCell(profile, handlers) {
  const node = cell(el('div', 'ports'));
  node.append(
    chip(profile, 'SOCKS5', 'socks', profile.socks_port, handlers),
    chip(profile, 'HTTP', 'http', profile.http_port, handlers),
  );
  return node;
}

function exitCell(profile) {
  const node = cell(el('div', 'name exit'));
  // Proxy đang tắt: hiện IP của lần đo gần nhất, màu xám.
  const stale = !profile.exit_ip && !isActive(profile) && profile.last?.ip;
  const ip = profile.exit_ip || (stale ? profile.last.ip : '');
  const country = profile.exit_ip ? profile.country : stale ? profile.last.country : '';
  if (!ip) {
    if (isActive(profile)) node.append(el('span', 'muted', t('row.noIp')));
    return node;
  }
  if (stale) node.classList.add('stale');
  node.append(el('strong', 'mono', ip));
  if (country) {
    const place = el('span', 'sub muted');
    place.append(el('span', 'country', country), countryName(country));
    node.append(place);
  }
  return node;
}

function latencyLine(ms, stale) {
  const line = el('div', `latency${stale ? ' stale' : ''}`);
  const level = latencyLevel(ms);
  const bars = el('span', `bars ${stale ? 'grey' : level.tone}`);
  bars.setAttribute('aria-hidden', 'true');
  for (let i = 1; i <= 4; i += 1) bars.append(el('i', i <= level.bars ? 'lit' : ''));
  line.append(bars, `${ms} ms`);
  return line;
}

function latencyCell(profile, view) {
  const node = cell(el('div', 'latency-cell'));
  const last = profile.last ?? {};
  if (profile.latency_ms != null) {
    node.append(latencyLine(profile.latency_ms, false));
  } else if (!isActive(profile) && last.latency_ms != null) {
    // Đang tắt: độ trễ thực tế của lần chạy gần nhất, màu xám, kèm lúc đo.
    node.append(latencyLine(last.latency_ms, true), el('span', 'sub muted traffic', agoText(last.at, t)));
  }
  if (isActive(profile) && (profile.rx_bytes || profile.tx_bytes)) {
    const traffic = el('span', 'sub muted traffic', `↓${bytes(profile.rx_rate)}/s ↑${bytes(profile.tx_rate)}/s`);
    traffic.setAttribute('aria-label', t('traffic.rateAria', { down: bytes(profile.rx_rate), up: bytes(profile.tx_rate) }));
    node.append(traffic);
  }
  if (view.speed === 'measuring') node.append(el('span', 'sub muted traffic', t('speed.short')));
  else if (view.speed != null) node.append(el('span', 'sub traffic speed', t('speed.value', { mbps: view.speed.toFixed(1) })));
  return node;
}

function actionsCell(profile, handlers) {
  const node = cell(el('div', 'row-actions'));
  const split = el('span', 'split');
  const copy = el('button', 'btn small');
  copy.type = 'button';
  copy.dataset.focus = 'copy';
  copy.setAttribute('aria-label', t('row.copyAria', { name: profile.name }));
  copy.append(icon('copy'), t('common.copy'));
  copy.addEventListener('click', () => handlers.copy(profile));
  const formats = el('button', 'btn small caret');
  formats.type = 'button';
  formats.dataset.focus = 'formats';
  formats.setAttribute('aria-label', t('row.formatsAria', { name: profile.name }));
  formats.setAttribute('aria-haspopup', 'menu');
  formats.append(icon('caret'));
  formats.addEventListener('click', () => handlers.formats(profile, formats));
  split.append(copy, formats);

  const more = el('button', 'btn small ghost icon-only');
  more.type = 'button';
  more.dataset.focus = 'more';
  more.setAttribute('aria-label', t('row.moreAria', { name: profile.name }));
  more.setAttribute('aria-haspopup', 'menu');
  more.append(icon('more'));
  more.addEventListener('click', () => handlers.more(profile, more));
  node.append(split, more);
  return node;
}

function buildRow(profile, view, handlers) {
  const node = el('div', 'row');
  node.setAttribute('role', 'row');
  node.dataset.id = profile.id;
  node.classList.toggle('off', !isActive(profile));
  node.classList.toggle('live', profile.status === 'running');
  node.classList.toggle('selected', view.selected);
  node.classList.toggle('viewing', view.viewing);
  if (view.color) node.style.setProperty('--group', view.color);
  node.append(
    pickCell(profile, view, handlers),
    nameCell(profile),
    statusCell(profile),
    portsCell(profile, handlers),
    exitCell(profile),
    latencyCell(profile, view),
    actionsCell(profile, handlers),
  );
  return node;
}

// ---- Đầu bảng: ô chọn tất cả và các cột bấm để sắp xếp ----
export function renderHead(sort, selection, onSort, onSelectAll) {
  const head = document.getElementById('table-head');
  const nodes = COLUMNS.map((column, index) => {
    const node = el('div');
    node.setAttribute('role', 'columnheader');
    if (index === 0) {
      const box = el('input');
      box.type = 'checkbox';
      box.id = 'pick-all';
      box.checked = selection.all;
      box.indeterminate = selection.some && !selection.all;
      box.setAttribute('aria-label', t('row.selectAll'));
      box.addEventListener('click', () => onSelectAll(box.checked));
      node.append(box);
    } else if (column.key) {
      const button = el('button', 'sort');
      button.type = 'button';
      button.append(t(column.label));
      const active = sort.key === column.key;
      node.setAttribute('aria-sort', active ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none');
      if (active) button.append(el('span', 'arrow', sort.dir > 0 ? '↑' : '↓'));
      button.addEventListener('click', () => onSort(column.key));
      node.append(button);
    } else {
      node.textContent = column.label ? t(column.label) : '';
    }
    return node;
  });
  const focused = document.activeElement?.id === 'pick-all';
  head.replaceChildren(...nodes);
  if (focused) document.getElementById('pick-all').focus();
}

// ---- Thân bảng ----
const cache = new Map();

/** Bỏ các dòng đã dựng sẵn (khi đổi ngôn ngữ) để lần vẽ sau dựng lại hết. */
export function resetTable() {
  for (const entry of cache.values()) entry.node.remove();
  cache.clear();
}

/** Ghi nhớ ô đang có tiêu điểm bàn phím trong bảng để đặt lại sau khi dựng dòng mới. */
function focusedTarget() {
  const active = document.activeElement;
  const row = active?.closest?.('#rows .row, #rows .group-row');
  if (!row || !active.dataset.focus) return null;
  return row.dataset.group !== undefined ? { group: row.dataset.group, key: active.dataset.focus } : { id: row.dataset.id, key: active.dataset.focus };
}

/** Dòng tiêu đề của một nhóm khi xem theo nhóm. */
function buildGroupHeader(group, handlers) {
  const node = el('div', `group-row${group.collapsed ? ' collapsed' : ''}`);
  node.setAttribute('role', 'row');
  node.dataset.group = group.name;
  if (group.color) node.style.setProperty('--group', group.color);
  const left = el('div', 'group-left');
  const fold = el('button', 'btn small ghost icon-only fold');
  fold.type = 'button';
  fold.dataset.focus = 'fold';
  fold.setAttribute('aria-expanded', String(!group.collapsed));
  fold.setAttribute('aria-label', t(group.collapsed ? 'group.expand' : 'group.collapse', { name: group.label }));
  fold.append(icon('caret'));
  fold.addEventListener('click', () => handlers.groupFold(group.name));
  const box = el('input');
  box.type = 'checkbox';
  box.dataset.focus = 'pick';
  box.checked = group.allSelected;
  box.indeterminate = group.someSelected && !group.allSelected;
  box.setAttribute('aria-label', t('group.selectAll', { name: group.label }));
  box.addEventListener('click', () => handlers.groupSelect(group.name, box.checked));
  const dot = el('span', 'group-dot');
  const title = el('strong', '', group.label);
  const meta = el('span', 'muted', t('group.count', { active: group.active, total: group.total }));
  left.append(fold, box, dot, title, meta);
  if (group.limit > 0) left.append(el('span', `tag${group.over ? ' warn' : ''}`, t('group.limitTag', { n: group.limit })));
  if (group.rotate) left.append(el('span', 'tag info', t('group.rotateTag')));
  const right = el('div', 'group-actions');
  const start = el('button', 'btn small');
  start.type = 'button';
  start.dataset.focus = 'gstart';
  start.append(icon('play'), t('common.start'));
  start.disabled = group.active === group.total;
  start.addEventListener('click', () => handlers.groupStart(group.name));
  const stop = el('button', 'btn small');
  stop.type = 'button';
  stop.dataset.focus = 'gstop';
  stop.append(icon('stopSq'), t('common.stop'));
  stop.disabled = group.active === 0;
  stop.addEventListener('click', () => handlers.groupStop(group.name));
  const more = el('button', 'btn small ghost icon-only');
  more.type = 'button';
  more.dataset.focus = 'gmore';
  more.setAttribute('aria-label', t('group.menuAria', { name: group.label }));
  more.setAttribute('aria-haspopup', 'menu');
  more.append(icon('more'));
  more.addEventListener('click', () => handlers.groupMenu(group.name, more));
  right.append(start, stop, more);
  node.append(left, right);
  return node;
}

/**
 * total: tổng số proxy trước khi lọc, để phân biệt "chưa có gì" với "không có gì khớp".
 * items: danh sách proxy, hoặc khi xem theo nhóm thì xen kẽ { group } (tiêu đề nhóm) và proxy.
 */
export function renderTable(items, total, views, handlers, all = items) {
  names = new Map(all.filter((p) => p.id).map((p) => [p.id, p.name]));
  const count = items.filter((item) => !item.group).length;
  const hasGroups = items.some((item) => item.group);
  document.getElementById('table').hidden = count === 0 && !hasGroups;
  document.getElementById('empty').hidden = total > 0;
  document.getElementById('no-match').hidden = total === 0 || count > 0 || hasGroups;

  const target = focusedTarget();
  const container = document.getElementById('rows');
  const wanted = new Set();
  let cursor = container.firstChild;
  for (const item of items) {
    const key = item.group ? `group:${item.group.name}` : item.id;
    const view = item.group ? null : views(item);
    const signature = JSON.stringify(item.group ? item.group : [item, view]);
    let entry = cache.get(key);
    if (!entry || entry.signature !== signature) {
      const node = item.group ? buildGroupHeader(item.group, handlers) : buildRow(item, view, handlers);
      if (entry) {
        if (cursor === entry.node) cursor = node;
        entry.node.replaceWith(node);
      }
      entry = { node, signature };
      cache.set(key, entry);
    }
    wanted.add(key);
    if (entry.node !== cursor) container.insertBefore(entry.node, cursor);
    else cursor = cursor.nextSibling;
  }
  for (const [id, entry] of cache) {
    if (!wanted.has(id)) {
      entry.node.remove();
      cache.delete(id);
    }
  }
  if (target && !document.activeElement?.closest?.('#rows')) {
    const selector = target.group !== undefined ? `.group-row[data-group="${CSS.escape(target.group)}"]` : `.row[data-id="${CSS.escape(target.id)}"]`;
    container.querySelector(`${selector} [data-focus="${target.key}"]`)?.focus({ preventScroll: true });
  }
}

/** Cuộn tới và nháy sáng các dòng vừa thêm. */
export function flashRows(ids) {
  const rows = ids.map((id) => cache.get(id)?.node).filter(Boolean);
  rows[0]?.scrollIntoView({ block: 'nearest' });
  for (const row of rows) {
    row.classList.remove('flash');
    void row.offsetWidth;
    row.classList.add('flash');
  }
}
