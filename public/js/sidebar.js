// Thanh bên: lọc theo trạng thái và theo tài khoản VPN.
import { groupColor, groupOf, isActive, limitFor } from './format.js';
import { el, icon } from './icons.js';
import { t } from './i18n.js';

const STATUS_ITEMS = [
  { id: 'all', label: 'side.all', icon: 'grid', tone: 'accent' },
  { id: 'running', label: 'side.running', icon: 'play', tone: 'ok' },
  { id: 'problem', label: 'side.problem', icon: 'alert', tone: 'warn' },
  { id: 'stopped', label: 'side.stopped', icon: 'off', tone: 'muted' },
];

function navItem({ label, iconName, count, active, over, limit, tone = '' }, onClick) {
  const node = el('button', `nav-item${active ? ' active' : ''}${over ? ' over' : ''}${tone ? ` tone-${tone}` : ''}`);
  node.type = 'button';
  node.setAttribute('aria-pressed', String(Boolean(active)));
  node.append(icon(over ? 'alert' : iconName), el('span', 'label', label), el('span', 'count', count));
  if (over) node.setAttribute('aria-label', t('side.overAria', { label, count, limit }));
  node.addEventListener('click', onClick);
  return node;
}

function renderStatus(profiles, filter, onChange) {
  const count = (id) => (id === 'all' ? profiles.length : profiles.filter((p) => groupOf(p) === id).length);
  document.getElementById('status-filters').replaceChildren(...STATUS_ITEMS.map((item) => navItem(
    { label: t(item.label), iconName: item.icon, tone: item.tone, count: String(count(item.id)), active: filter.status === item.id },
    () => onChange({ ...filter, status: item.id }),
  )));
}

/** Mỗi tài khoản hiện "đang bật / tổng". Bấm lần nữa vào tài khoản đang chọn để bỏ lọc. */
function renderAccounts(snapshot, filter, onChange, actions) {
  const box = document.getElementById('account-filters');
  const groups = new Map();
  for (const p of snapshot.profiles) {
    const entry = groups.get(p.account) ?? { total: 0, active: 0 };
    entry.total += 1;
    if (isActive(p)) entry.active += 1;
    groups.set(p.account, entry);
  }
  const named = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, 'vi'));
  if (named.length === 0) {
    box.replaceChildren(el('p', 'muted hint', t('side.accountHint')));
    return;
  }
  const keys = groups.has('') ? [...named, ''] : named;
  box.replaceChildren(...keys.map((key) => {
    const { total, active } = groups.get(key);
    const limit = key ? limitFor(snapshot.settings, key) : 0;
    const item = navItem(
      {
        label: key || t('side.unassigned'),
        iconName: 'folder',
        count: `${active}/${total}`,
        active: filter.account === key,
        over: limit > 0 && active > limit,
        limit,
      },
      () => onChange({ ...filter, account: filter.account === key ? null : key }),
    );
    const color = groupColor(snapshot.settings, key);
    if (color) {
      item.style.setProperty('--group', color);
      item.querySelector('.icon')?.after(el('span', 'group-dot'));
    }
    const wrap = el('div', 'nav-group');
    const more = el('button', 'nav-more');
    more.type = 'button';
    more.setAttribute('aria-label', t('group.menuAria', { name: key || t('side.unassigned') }));
    more.setAttribute('aria-haspopup', 'menu');
    more.append(icon('more'));
    more.addEventListener('click', () => actions.menu(key, more));
    if (key) item.addEventListener('dblclick', () => actions.edit(key));
    wrap.append(item, more);
    return wrap;
  }));
}

export function renderSidebar(snapshot, filter, onChange, actions) {
  renderStatus(snapshot.profiles, filter, onChange);
  renderAccounts(snapshot, filter, onChange, actions);
  document.getElementById('listen-info').textContent =
    t(snapshot.settings.listen_lan ? 'listen.lan' : 'listen.local', { host: snapshot.host });
}

export function isFiltered(filter) {
  return filter.status !== 'all' || filter.account !== null || filter.query.trim() !== '';
}

/** Lọc danh sách theo thanh bên và ô tìm kiếm. */
export function applyFilter(profiles, filter) {
  const query = filter.query.trim().toLowerCase();
  return profiles.filter((p) => {
    if (filter.status !== 'all' && groupOf(p) !== filter.status) return false;
    if (filter.account !== null && p.account !== filter.account) return false;
    if (!query) return true;
    return [p.name, p.server, p.endpoint, p.account, p.exit_ip, String(p.socks_port), String(p.http_port)]
      .some((value) => value.toLowerCase().includes(query));
  });
}
