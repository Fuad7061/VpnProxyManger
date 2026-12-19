// Điều phối: tải trạng thái từ Rust, vẽ lại các phần, gắn các nút, phím tắt và kéo thả.
import { invoke, on, onChanged } from './api.js';
import { FORMATS, LINKS, STATUS_ORDER, bestLatency, formatLabel, formatOf, groupColor, groupRank, setGroupNames, isActive, limitFor, maskedProxy, proxyFor } from './format.js';
import { lang, setLang, t } from './i18n.js';
import { brandIcon, el, hydrateIcons, icon } from './icons.js';
import { openMenu } from './menu.js';
import { attachCombo } from './combo.js';
import { setTheme } from './theme.js';
import { renderBanners, renderStats, renderSummary } from './overview.js';
import { applyFilter, isFiltered, renderSidebar } from './sidebar.js';
import { flashRows, renderHead, renderTable, resetTable } from './table.js';
import {
  askClose, confirmAction, confirmDelete, openAbout, openAssignAccount, openBackup, openCredentials, openEdit,
  onDefaultSaved, openGroup, openImport, setProviderActions, openReplace, openSettings, openWarp, setDefaultLogin,
} from './dialogs.js';
import { logFollows, onLogToggle, openLog, viewingId } from './logpanel.js';
import { openProviders } from './providers.js';
import { guard, toast } from './toast.js';
import { initUpdates, relabelUpdates } from './update.js';

const $ = (id) => document.getElementById(id);
const EMPTY_FILTER = { status: 'all', account: null, query: '' };
let snapshot = null;
let lastJson = '';
let filter = { ...EMPTY_FILTER };
const rowsBox = document.getElementById('rows');
let shown = [];
const selected = new Set();
let lastPicked = null;
if (!localStorage.getItem('sortV2')) {
  localStorage.removeItem('sort');
  localStorage.setItem('sortV2', '1');
}
let sort = JSON.parse(localStorage.getItem('sort') ?? 'null') ?? { key: null, dir: 1 };

hydrateIcons();
// Dùng ngôn ngữ của lần trước ngay từ đầu để không nháy chữ, rồi khớp lại với cài đặt khi có trạng thái.
// Lần đầu mở ứng dụng là tiếng Anh, người dùng đổi trong Cài đặt thì lưu lại.
setLang(localStorage.getItem('lang') || 'en');

// ---- Liên kết của tác giả ----
$('social').replaceChildren(...LINKS.map((link) => {
  const button = el('button', `social-link ${link.id}`);
  button.type = 'button';
  button.dataset.i18nAria = link.label;
  button.setAttribute('aria-label', t(link.label));
  button.append(link.id === 'home' ? icon('home') : brandIcon(link.id));
  button.addEventListener('click', () => guard(() => invoke('open_url', { url: link.url })));
  return button;
}));

// ---- Dạng sao chép (nhớ lựa chọn giữa các lần mở) ----
const formatSelect = $('copy-format');
for (const format of FORMATS) formatSelect.add(new Option(formatLabel(format), format.id));
formatSelect.value = localStorage.getItem('copyFormat') ?? FORMATS[0].id;
formatSelect.addEventListener('change', () => localStorage.setItem('copyFormat', formatSelect.value));

/** Sao chép proxy của một dòng theo một dạng. Thông báo che mật khẩu, nhắc nếu proxy đang tắt. */
function copyOne(profile, kind, shape) {
  const text = proxyFor(profile, snapshot.host, kind, shape);
  if (!text) return toast(t('copy.httpOff'), true);
  return guard(async () => {
    await navigator.clipboard.writeText(text);
    const shownText = maskedProxy(profile, snapshot.host, kind, shape);
    toast(isActive(profile)
      ? t('copy.done', { text: shownText })
      : `${t('copy.done', { text: shownText })} ${t('copy.inactive')}`);
  });
}

/** Chuỗi proxy của các proxy đang bật trong một danh sách, mỗi dòng một proxy. */
function activeLines(list) {
  const format = formatOf(formatSelect.value);
  return list.filter(isActive).map((p) => proxyFor(p, snapshot.host, format.kind, format.shape)).filter(Boolean);
}

async function copyLines(list) {
  const lines = activeLines(list);
  if (lines.length === 0) return toast(t('copy.none'), true);
  return guard(async () => {
    await navigator.clipboard.writeText(lines.join('\n'));
    toast(t('copy.many', { n: lines.length }));
  });
}

// ---- Bật, tắt, xoá nhiều proxy ----
async function startMany(list) {
  const ids = list.filter((p) => !isActive(p)).map((p) => p.id);
  if (ids.length === 0) return toast(t('bulk.allOn'));
  if (ids.length >= 10) {
    const sure = await confirmAction({ title: t('bulk.startTitle', { n: ids.length }), text: t('bulk.startText'), ok: t('bulk.startOk', { n: ids.length }) });
    if (!sure) return undefined;
  }
  // Gửi cả proxy đang chạy: nhóm có giới hạn sẽ đi lượt qua cả chúng để so độ trễ và giữ lại cái nhanh nhất.
  const touring = await guard(() => invoke('start_many', { ids: list.map((p) => p.id) }));
  if (touring?.length) toast(t('tour.started', { groups: touring.join(', ') }));
  return refresh(true);
}

async function stopMany(list) {
  const ids = list.filter(isActive).map((p) => p.id);
  if (ids.length === 0) return toast(t('bulk.allOff'));
  await guard(() => invoke('stop_many', { ids }));
  return refresh(true);
}

async function deleteMany(list) {
  if (list.length === 0) return;
  if (!(await confirmDelete(list))) return;
  const ids = list.map((p) => p.id);
  const done = await guard(() => invoke('delete_many', { ids }).then(() => true));
  if (done) {
    ids.forEach((id) => selected.delete(id));
    toast(ids.length === 1 ? t('delete.doneOne', { name: list[0].name }) : t('delete.doneMany', { n: ids.length }));
  }
  refresh(true);
}

// ---- Nhóm (= tài khoản VPN) ----
let groupView = localStorage.getItem('groupView') === '1';
const collapsed = new Set(JSON.parse(localStorage.getItem('collapsedGroups') || '[]'));
const saveCollapsed = () => localStorage.setItem('collapsedGroups', JSON.stringify([...collapsed]));
const inGroup = (name) => shown.filter((p) => p.account === name);

function rotates(name) {
  return Boolean(snapshot.settings.groups?.[name]?.rotate) && name !== '' && limitFor(snapshot.settings, name) > 0;
}

/** Bật cả nhóm. Nhóm xoay vòng thì chỉ bật cho đủ giới hạn, khỏi bật rồi lại tự tắt. */
/** Bật cả nhóm. Nhóm có giới hạn thì phần lõi đi lượt lần lượt từng proxy và giữ lại cái nhanh nhất. */
function startGroup(name) {
  return startMany(inGroup(name));
}

function selectGroup(name, on) {
  inGroup(name).forEach((p) => (on ? selected.add(p.id) : selected.delete(p.id)));
  render();
}

function editGroup(name) {
  openGroup(snapshot, name, (newName) => {
    if (filter.account === name) filter = { ...filter, account: newName };
    if (collapsed.delete(name)) { collapsed.add(newName); saveCollapsed(); }
    refresh(true);
  });
}

function groupMenu(name, anchor) {
  const list = inGroup(name);
  const items = [
    { label: t('common.start'), icon: 'play', disabled: list.every(isActive), run: () => startGroup(name) },
    { label: t('common.stop'), icon: 'stopSq', disabled: !list.some(isActive), run: () => stopMany(list) },
    { label: t('group.selectAllShort'), icon: 'check', run: () => selectGroup(name, true) },
  ];
  if (name) items.push('sep', { label: t('group.settingsMenu'), icon: 'edit', run: () => editGroup(name) });
  openMenu(anchor, items);
}

/** Danh sách để vẽ khi xem theo nhóm: tiêu đề nhóm rồi tới các proxy của nhóm (trừ khi thu gọn). */
function groupedItems() {
  const names = [...new Set(shown.map((p) => p.account))];
  names.sort((a, b) => (a === '') - (b === '') || a.localeCompare(b, 'vi'));
  const items = [];
  for (const name of names) {
    const members = inGroup(name);
    const active = members.filter(isActive).length;
    const limit = name ? limitFor(snapshot.settings, name) : 0;
    const picked = members.filter((p) => selected.has(p.id)).length;
    items.push({ group: {
      name,
      label: name || t('side.unassigned'),
      color: groupColor(snapshot.settings, name),
      total: members.length,
      active,
      limit,
      over: limit > 0 && active > limit,
      rotate: rotates(name),
      collapsed: collapsed.has(name),
      allSelected: picked > 0 && picked === members.length,
      someSelected: picked > 0,
      lang: lang(),
    } });
    if (!collapsed.has(name)) items.push(...members);
  }
  return items;
}

function setGroupView(on) {
  groupView = on;
  localStorage.setItem('groupView', on ? '1' : '0');
  $('btn-group-view').setAttribute('aria-pressed', String(on));
  $('btn-group-view').classList.toggle('active', on);
  render();
}
$('btn-group-view').addEventListener('click', () => setGroupView(!groupView));
$('btn-group-view').setAttribute('aria-pressed', String(groupView));
$('btn-group-view').classList.toggle('active', groupView);

// Ô "Nhóm" ở các hộp thoại: gợi ý các nhóm đang có, kèm màu.
const groupChoices = () => [...new Set((snapshot?.profiles ?? []).map((p) => p.account).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'vi'))
  .map((value) => ({ value, color: groupColor(snapshot.settings, value) }));
['import-account', 'edit-account', 'account-name'].forEach((id) => attachCombo($(id), groupChoices));

/** Proxy đang thấy trên màn hình: khi gom theo nhóm thì bỏ các nhóm đang thu gọn. */
function visibleShown() {
  return groupView ? shown.filter((p) => !collapsed.has(p.account)) : shown;
}

function selectedProfiles() {
  return shown.filter((p) => selected.has(p.id));
}

// ---- Các thao tác trên từng dòng ----
const rowHandlers = {
  toggle: (p) => guard(() => invoke(isActive(p) ? 'stop' : 'start', { id: p.id })).then(() => refresh(true)),
  copy: (p) => {
    const format = formatOf(formatSelect.value);
    return copyOne(p, format.kind, format.shape);
  },
  copyKind: (p, kind) => copyOne(p, kind, formatOf(formatSelect.value).shape),
  formats: (p, anchor) => openMenu(anchor, FORMATS.map((format) => ({
    label: formatLabel(format),
    hint: maskedProxy(p, snapshot.host, format.kind, format.shape) ?? '',
    disabled: format.kind === 'http' && !p.http_port,
    run: () => copyOne(p, format.kind, format.shape),
  }))),
  groupFold: (name) => {
    if (!collapsed.delete(name)) collapsed.add(name);
    saveCollapsed();
    render();
  },
  groupSelect: selectGroup,
  groupStart: startGroup,
  groupStop: (name) => stopMany(inGroup(name)),
  groupMenu,
  more: (p, anchor) => openMenu(anchor, [
    { label: viewingId() === p.id ? t('menu.closeLog') : t('menu.log'), icon: 'log', run: () => openLog(p) },
    ...(isActive(p) ? [{ label: t('common.checkNow'), icon: 'refresh', run: () => checkNow(p) }] : []),
    ...(p.status === 'running' ? [{ label: t('speed.menu'), icon: 'pulse', run: () => speedTest(p) }] : []),
    { label: t('menu.edit'), icon: 'edit', run: () => openEdit(p, () => refresh(true), snapshot.profiles) },
    ...(isWarp(p) ? [{ label: t('menu.renewWarp'), icon: 'refresh', run: () => renewWarp(p) }] : []),
    { label: t('replace.title'), icon: 'file', run: () => openReplace(p, () => { toast(t('replace.done', { name: p.name })); refresh(true); }) },
    'sep',
    { label: t('common.delete'), icon: 'trash', danger: true, run: () => deleteMany([p]) },
  ]),
  select: (p, on, range) => {
    if (range && lastPicked) {
      const ids = [...rowsBox.querySelectorAll('.row')].map((row) => row.dataset.id);
      const [a, b] = [ids.indexOf(lastPicked), ids.indexOf(p.id)].sort((x, y) => x - y);
      if (a >= 0) ids.slice(a, b + 1).forEach((id) => (on ? selected.add(id) : selected.delete(id)));
      else if (on) selected.add(p.id);
      else selected.delete(p.id);
    } else if (on) {
      selected.add(p.id);
      // Lần đầu tích lẻ tới ô thứ ba thì chỉ cho cách kéo chọn (một lần duy nhất).
      if (selected.size === 3 && !localStorage.getItem('dragHintShown')) {
        localStorage.setItem('dragHintShown', '1');
        toast(t('row.dragHint'));
      }
    } else {
      selected.delete(p.id);
    }
    lastPicked = p.id;
    render();
  },
};

// ---- Kéo chọn nhiều dòng ở cột ô đánh dấu (giống chọn ô trong bảng tính) ----
// Nhấn ở cột chọn rồi kéo: cả đoạn từ dòng đầu tới dòng đang trỏ được chọn (hoặc bỏ chọn nếu dòng đầu
// đang được chọn). Kéo ngược lại thì đoạn thu lại. Bấm không kéo vào khoảng trống quanh ô cũng chọn được.
let drag = null;
let swallowClick = false;
const rowIdAt = (x, y) => document.elementFromPoint(x, y)?.closest?.('#rows .row')?.dataset.id;

function applyDrag(toId) {
  const ids = [...rowsBox.querySelectorAll('.row')].map((row) => row.dataset.id);
  const [a, b] = [ids.indexOf(drag.start), ids.indexOf(toId)].sort((x, y) => x - y);
  if (a < 0) return;
  selected.clear();
  drag.base.forEach((id) => selected.add(id));
  ids.slice(a, b + 1).forEach((id) => (drag.on ? selected.add(id) : selected.delete(id)));
  render();
}

rowsBox.addEventListener('pointerdown', (event) => {
  const pick = event.target.closest('.pick');
  if (!pick || event.button !== 0 || event.target.closest('.switch')) return;
  const id = event.target.closest('.row')?.dataset.id;
  if (!id) return;
  drag = { start: id, last: id, on: !selected.has(id), base: new Set(selected), moved: false, onBox: event.target.matches('input') };
  event.preventDefault(); // không bôi đen chữ khi kéo
});
document.addEventListener('pointermove', (event) => {
  if (!drag) return;
  const main = document.querySelector('main');
  const area = main.getBoundingClientRect();
  if (event.clientY > area.bottom - 28) main.scrollTop += 14;
  else if (event.clientY < area.top + 28) main.scrollTop -= 14;
  const id = rowIdAt(area.left + 30, Math.min(Math.max(event.clientY, area.top + 1), area.bottom - 1));
  if (!id || id === drag.last) return;
  drag.moved = true;
  drag.last = id;
  applyDrag(id);
});
document.addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.moved) {
    swallowClick = true; // lần bấm sinh ra khi thả chuột không được đảo lại ô đầu
    setTimeout(() => { swallowClick = false; }); // thả ngoài bảng thì không có lần bấm nào để nuốt
    lastPicked = drag.last;
  } else if (!drag.onBox) {
    rowHandlers.select({ id: drag.start }, drag.on, false);
  }
  drag = null;
});
rowsBox.addEventListener('click', (event) => {
  if (swallowClick && event.target.closest('.pick')) {
    event.preventDefault();
    event.stopPropagation();
  }
  swallowClick = false;
}, true);

/** Proxy Cloudflare WARP (do ứng dụng tạo, hoặc file wgcf). */
const isWarp = (p) => p.endpoint.includes('cloudflareclient.com') || p.server === 'Cloudflare WARP';

/** Kết quả đo tốc độ gần nhất (Mbit/s) theo mã proxy. Chỉ giữ trong phiên làm việc. */
const speeds = new Map();
const measuring = new Set();

function speedTest(p) {
  if (measuring.has(p.id)) return;
  measuring.add(p.id);
  toast(t('speed.running', { name: p.name }));
  render();
  guard(() => invoke('speed_test', { id: p.id })).then((mbps) => {
    measuring.delete(p.id);
    if (mbps !== undefined) {
      speeds.set(p.id, mbps);
      toast(t('speed.done', { name: p.name, mbps: mbps.toFixed(1) }));
    }
    render();
  });
}

/** Proxy đang được đăng ký lại, để bấm hai lần không tạo hai thiết bị. */
const renewing = new Set();

function renewWarp(p) {
  if (renewing.has(p.id)) return;
  renewing.add(p.id);
  toast(t('warp.renewing', { name: p.name }));
  guard(() => invoke('renew_warp', { id: p.id })).then((result) => {
    renewing.delete(p.id);
    if (result !== undefined) toast(t('warp.renewed', { name: p.name }));
    refresh(true);
  });
}

function checkNow(p) {
  guard(() => invoke('check_now', { id: p.id })).then(() => refresh(true));
}

// ---- Sắp xếp ----
const byName = (a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true });
const SORTERS = {
  name: byName,
  status: (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || byName(a, b),
  exit: (a, b) => (a.country || '~').localeCompare(b.country || '~') || (a.exit_ip || '~').localeCompare(b.exit_ip || '~'),
  latency: (a, b) => (bestLatency(a) ?? Infinity) - (bestLatency(b) ?? Infinity),
};

// Thứ tự mặc định: theo nhóm, rồi theo tên (số theo thứ tự tự nhiên: #9 trước #10).
const byGroup = (a, b) => groupRank(a.account) - groupRank(b.account) || byName(a, b);

// Thứ tự dòng chỉ tính lại khi đổi cách sắp xếp hoặc khi có proxy thêm / bớt, không tính lại mỗi lần số đo
// cập nhật (trước đây sắp theo độ trễ làm các dòng nhảy chỗ liên tục).
let order = { key: '', ids: [] };

function sorted(list) {
  const members = list.map((p) => p.id).sort().join(',');
  const key = `${sort.key}|${sort.dir}|${members}`;
  if (order.key !== key) {
    const compare = sort.key ? SORTERS[sort.key] : null;
    const ranked = [...list].sort((a, b) => {
      const result = compare ? compare(a, b) * sort.dir : 0;
      return (Number.isNaN(result) ? 0 : result) || byGroup(a, b);
    });
    order = { key, ids: ranked.map((p) => p.id) };
  }
  const position = new Map(order.ids.map((id, index) => [id, index]));
  return [...list].sort((a, b) => position.get(a.id) - position.get(b.id));
}

function cycleSort(key) {
  if (sort.key !== key) sort = { key, dir: 1 };
  else if (sort.dir === 1) sort = { key, dir: -1 };
  else sort = { key: null, dir: 1 };
  localStorage.setItem('sort', JSON.stringify(sort));
  render();
}

// ---- Vẽ ----
function setFilter(next) {
  filter = next;
  render();
}

function setLabel(id, text) {
  $(id).querySelector('.text').textContent = text;
}

function renderToolbar(filtered) {
  const all = !filtered;
  const toStart = shown.filter((p) => !isActive(p)).length;
  const toStop = shown.filter(isActive).length;
  setLabel('btn-start-shown', all ? t('toolbar.startAll') : t('toolbar.startShown', { n: toStart }));
  setLabel('btn-stop-shown', all ? t('toolbar.stopAll') : t('toolbar.stopShown', { n: toStop }));
  $('btn-start-shown').disabled = toStart === 0;
  $('btn-stop-shown').disabled = toStop === 0;
  const lines = activeLines(shown).length;
  setLabel('btn-copy-all', lines ? t('toolbar.copyN', { n: lines }) : t('common.copy'));
  setLabel('btn-export', lines ? t('toolbar.exportN', { n: lines }) : t('toolbar.export'));
  $('btn-copy-all').disabled = lines === 0;
  $('btn-export').disabled = lines === 0;

  const picked = selectedProfiles();
  $('bulk-bar').hidden = picked.length === 0;
  $('toolbar').hidden = picked.length > 0;
  $('bulk-count').textContent = t('bulk.count', { n: picked.length });
  $('bulk-start').disabled = !picked.some((p) => !isActive(p));
  $('bulk-stop').disabled = !picked.some(isActive);
}

function render() {
  if (!snapshot) return;
  const filtered = isFiltered(filter);
  shown = sorted(applyFilter(snapshot.profiles, filter));
  // Proxy bị lọc khỏi danh sách (hay nằm trong nhóm đang thu gọn) thì không còn được chọn, để thao tác
  // hàng loạt chỉ đụng tới thứ đang thấy.
  const onScreen = visibleShown();
  const onScreenIds = new Set(onScreen.map((p) => p.id));
  for (const id of [...selected]) if (!onScreenIds.has(id)) selected.delete(id);

  renderSidebar(snapshot, filter, setFilter, { menu: groupMenu, edit: editGroup });
  renderStats(snapshot);
  renderSummary(snapshot, shown.length, filtered);
  renderBanners(snapshot, {
    protect: (list) => openCredentials(list.map((p) => p.id), () => refresh(true)),
    showAccount: (account) => {
      $('search').value = '';
      setFilter({ ...EMPTY_FILTER, account });
    },
  });
  renderHead(sort, { all: onScreen.length > 0 && onScreen.every((p) => selected.has(p.id)), some: selected.size > 0 }, cycleSort, (on) => {
    onScreen.forEach((p) => (on ? selected.add(p.id) : selected.delete(p.id)));
    render();
  });
  const viewing = viewingId();
  rowsBox.classList.toggle('grouped', groupView);
  renderTable(groupView ? groupedItems() : shown, snapshot.profiles.length, (p) => ({
    selected: selected.has(p.id),
    color: groupColor(snapshot.settings, p.account),
    viewing: p.id === viewing,
    speed: measuring.has(p.id) ? 'measuring' : speeds.get(p.id) ?? null,
    upstream: p.via ? snapshot.profiles.find((x) => x.id === p.via)?.name ?? '' : '',
  }), rowHandlers, snapshot.profiles);
  renderToolbar(filtered);
  logFollows(snapshot.profiles);
}

/** Tải lại trạng thái. Dữ liệu không đổi thì không vẽ lại, trừ khi force. */
/** Đổi ngôn ngữ cả giao diện: chữ viết sẵn, danh sách dạng sao chép và mọi dòng trong bảng. */
function applyLang(code) {
  setLang(code);
  localStorage.setItem('lang', lang());
  [...formatSelect.options].forEach((option, i) => { option.text = formatLabel(FORMATS[i]); });
  relabelUpdates();
  resetTable();
  render();
}

async function refresh(force = false) {
  const next = await guard(() => invoke('get_state'));
  if (!next) return;
  const json = JSON.stringify(next);
  if (!force && json === lastJson) return;
  lastJson = json;
  const firstLoad = snapshot === null;
  snapshot = next;
  setDefaultLogin(snapshot.settings.default_username, snapshot.default_password);
  setGroupNames(snapshot.profiles.map((p) => p.account));
  if ((snapshot.settings.theme ?? '') !== (localStorage.getItem('theme') ?? '')) setTheme(snapshot.settings.theme);
  // Lần đầu chưa chọn ngôn ngữ: dùng tiếng Anh và lưu xuống phần lõi (menu khay, thông báo lỗi dùng cùng ngôn ngữ).
  if (!snapshot.settings.lang) {
    snapshot.settings.lang = 'en';
    invoke('set_language', { lang: 'en' }).catch(() => {});
  }
  if (firstLoad || snapshot.settings.lang !== lang()) {
    applyLang(snapshot.settings.lang);
    return;
  }
  // Tài khoản đang lọc không còn proxy nào thì bỏ lọc.
  if (filter.account !== null && !snapshot.profiles.some((p) => p.account === filter.account)) filter.account = null;
  render();
}

// ---- Thêm proxy ----
function addProxy(files = []) {
  openImport(async (result, startNow) => {
    toast(t(startNow ? 'add.doneStarting' : 'add.done', { n: result.added }));
    if (startNow) await guard(() => invoke('start_many', { ids: result.ids }));
    filter = { ...EMPTY_FILTER };
    $('search').value = '';
    await refresh(true);
    flashRows(result.ids);
  }, files);
}

$('btn-add').addEventListener('click', () => addProxy());
$('btn-add-empty').addEventListener('click', () => addProxy());
const providerActions = {
  warp: () => {
    $('dlg-import').close();
    addWarp();
  },
  file: () => {
    if (!$('dlg-import').open) addProxy();
    $('import-input').click();
  },
};
setProviderActions(providerActions);
$('btn-where').addEventListener('click', () => openProviders(providerActions));

// ---- Proxy Cloudflare WARP miễn phí ----
async function afterAdded(result, startNow) {
  if (startNow) await guard(() => invoke('start_many', { ids: result.ids }));
  filter = { ...EMPTY_FILTER };
  $('search').value = '';
  await refresh(true);
  flashRows(result.ids);
}
const addWarp = () => openWarp((result, startNow) => {
  toast(t(startNow ? 'add.doneStarting' : 'add.done', { n: result.added }));
  return afterAdded(result, startNow);
});
$('btn-warp-empty').addEventListener('click', addWarp);
// Mũi tên cạnh nút Thêm: các cách thêm khác.
$('btn-add-more').addEventListener('click', () => openMenu($('btn-add-more'), [
  { label: t('add.fromFile'), icon: 'file', run: () => addProxy() },
  { label: t('warp.button'), icon: 'globe', run: addWarp },
  { label: t('backup.import'), icon: 'download', run: () => $('btn-restore').click() },
]));

// ---- Sao lưu, khôi phục, giới thiệu (trong Cài đặt) ----
$('btn-backup').addEventListener('click', () => openBackup('export', (path) => toast(t('backup.exported', { path }))));
$('btn-restore').addEventListener('click', () => openBackup('import', (result) => {
  const message = t('backup.restored', { n: result.added });
  toast(result.errors.length ? `${message}\n${result.errors.join('\n')}` : message, result.errors.length > 0);
  return afterAdded(result, false);
}));
$('btn-about').addEventListener('click', () => openAbout(snapshot?.version ?? '', LINKS));
$('btn-settings').addEventListener('click', () => openSettings(snapshot, () => refresh(true)));
for (const id of ['btn-clear-filter', 'btn-clear-filter-2']) {
  $(id).addEventListener('click', () => {
    $('search').value = '';
    setFilter({ ...EMPTY_FILTER });
  });
}
$('search').addEventListener('input', (event) => setFilter({ ...filter, query: event.target.value }));

// Thanh công cụ: luôn áp cho đúng những proxy đang hiện trong bảng.
$('btn-start-shown').addEventListener('click', () => startMany(shown));
$('btn-stop-shown').addEventListener('click', () => stopMany(shown));
$('btn-copy-all').addEventListener('click', () => copyLines(shown));
$('btn-export').addEventListener('click', async () => {
  const lines = activeLines(shown);
  if (lines.length === 0) return toast(t('export.none'), true);
  const path = await guard(() => invoke('save_text', { text: `${lines.join('\n')}\n`, name: 'proxies.txt' }));
  if (path) toast(t('export.done', { n: lines.length, path }));
  return undefined;
});

// Thanh chọn nhiều.
$('bulk-start').addEventListener('click', () => startMany(selectedProfiles()));
$('bulk-stop').addEventListener('click', () => stopMany(selectedProfiles()));
$('bulk-copy').addEventListener('click', () => copyLines(selectedProfiles()));
$('bulk-check').addEventListener('click', () => {
  const ids = selectedProfiles().filter(isActive).map((p) => p.id);
  if (ids.length === 0) return toast(t('bulk.allOff'));
  return guard(() => invoke('check_many', { ids })).then(() => {
    toast(t('bulk.checking', { n: ids.length }));
    refresh(true);
  });
});
$('bulk-delete').addEventListener('click', () => deleteMany(selectedProfiles()));
$('bulk-account').addEventListener('click', () => openAssignAccount(selectedProfiles().map((p) => p.id), () => refresh(true)));
$('bulk-cred').addEventListener('click', () => openCredentials(selectedProfiles().map((p) => p.id), () => refresh(true)));
$('bulk-clear').addEventListener('click', () => {
  selected.clear();
  render();
});

onLogToggle(render);
onDefaultSaved(() => toast(t('login.saved')));

// ---- Chặn menu chuột phải và phím tắt của trình duyệt nhúng (WebView2) ----
// Menu mặc định có Quay lại, Tải lại, Lưu thành, In: vô nghĩa trong ứng dụng và tải lại thì mất trạng thái.
// Chặn ở mọi chỗ, kể cả ô nhập (user chốt 09/12/2026); sao chép, dán vẫn dùng Ctrl+C, Ctrl+V.
document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  const ctrl = event.ctrlKey || event.metaKey;
  const reload = key === 'f5' || (ctrl && key === 'r');
  const browserOnly = (ctrl && (key === 'p' || key === 's' || key === 'u' || key === 'g' || key === 'j'))
    || (event.altKey && (key === 'arrowleft' || key === 'arrowright'))
    || key === 'browserback' || key === 'browserforward' || key === 'f3' || key === 'f7';
  if (reload || browserOnly) event.preventDefault();
}, true);

// ---- Phím tắt ----
const typing = (target) => target.closest('input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable]');
document.addEventListener('keydown', (event) => {
  if (document.querySelector('dialog[open]')) return;
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    $('search').focus();
    $('search').select();
  } else if (ctrl && event.key.toLowerCase() === 'n') {
    event.preventDefault();
    addProxy();
  } else if (ctrl && event.key.toLowerCase() === 'a' && !typing(event.target) && visibleShown().length) {
    event.preventDefault();
    visibleShown().forEach((p) => selected.add(p.id));
    render();
  } else if (event.key === 'Delete' && !typing(event.target) && selected.size) {
    deleteMany(selectedProfiles());
  } else if (event.key === 'Escape' && selected.size) {
    selected.clear();
    render();
  }
});

// ---- Kéo thả file .conf vào bất kỳ chỗ nào trong cửa sổ ----
const overlay = $('drop-overlay');
let dragDepth = 0;
const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (event) => {
  if (!hasFiles(event) || $('dlg-import').open) return;
  dragDepth += 1;
  overlay.hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) overlay.hidden = true;
});
window.addEventListener('dragover', (event) => {
  if (hasFiles(event)) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  overlay.hidden = true;
  addProxy([...event.dataTransfer.files]);
});

// ---- Đóng cửa sổ lần đầu: hỏi thu xuống khay hay thoát ----
on('close-asked', () => askClose(snapshot?.profiles.filter(isActive).length ?? 0));

// Rust báo "changed" mỗi khi có gì đổi (số liệu lưu lượng báo mỗi 3 giây cho từng proxy).
// Vẽ lại nhiều nhất mỗi 300 ms: với nhiều proxy, kiểu chờ-yên-rồi-vẽ sẽ bị dời mãi không vẽ được.
let pending = 0;
let lastRefresh = 0;
onChanged(() => {
  if (pending) return;
  const wait = Math.max(0, 300 - (Date.now() - lastRefresh));
  pending = setTimeout(() => {
    pending = 0;
    lastRefresh = Date.now();
    refresh();
  }, wait);
});
setInterval(() => refresh(), 5000);
refresh(true).then(() => initUpdates(snapshot?.version ?? '', () => snapshot?.profiles.filter(isActive).length ?? 0));
