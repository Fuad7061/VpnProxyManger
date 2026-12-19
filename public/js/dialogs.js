// Các hộp thoại: thêm proxy, sửa, thay cấu hình, gán tài khoản, đặt mật khẩu, cài đặt, xác nhận.
import { invoke } from './api.js';
import { icon } from './icons.js';
import { openProviders } from './providers.js';
import { LANGUAGES, lang, t } from './i18n.js';
import { GROUP_COLORS, groupColor } from './format.js';

const $ = (id) => document.getElementById(id);

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.tabIndex = -1;
  dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => dialog.close()));
}

// Nút "Hiện / Ẩn" cạnh ô mật khẩu.
for (const button of document.querySelectorAll('[data-reveal]')) {
  button.addEventListener('click', () => {
    const input = $(button.dataset.reveal);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? t('common.hide') : t('common.show');
  });
}

function hidePasswords(dialog) {
  dialog.querySelectorAll('[data-reveal]').forEach((button) => {
    $(button.dataset.reveal).type = 'password';
    button.textContent = t('common.show');
  });
}

function showError(id, error) {
  const box = $(id);
  box.textContent = error ? String(error?.message ?? error) : '';
  box.hidden = !error;
}

/**
 * Gắn việc "Lưu" của một hộp thoại vào sự kiện submit (bấm nút chính hoặc Enter).
 * Trong lúc chờ, nút chính bị khoá để bấm đúp không gửi hai lần.
 */
function onSubmit(dialogId, okId, action) {
  const dialog = $(dialogId);
  const ok = $(okId);
  dialog.querySelector('form').onsubmit = async (event) => {
    event.preventDefault();
    if (ok.disabled) return;
    const label = [...ok.childNodes];
    ok.disabled = true;
    ok.textContent = t('common.working');
    try {
      await action();
    } finally {
      ok.disabled = false;
      ok.replaceChildren(...label);
    }
  };
}

/**
 * Mở hộp thoại. Tiêu điểm vào phần tử có `autofocus` nếu có, nếu không thì vào chính hộp thoại:
 * trình duyệt mặc định đưa tiêu điểm vào ô đầu tiên, làm nó sáng viền như đang báo lỗi.
 */
export function showQuietly(dialog) {
  dialog.showModal();
  const preferred = dialog.querySelector('[autofocus]');
  if (preferred && !preferred.closest('[hidden]')) preferred.focus();
  else dialog.focus();
}

function open(dialogId) {
  const dialog = $(dialogId);
  hidePasswords(dialog);
  showQuietly(dialog);
}

/** Đọc số nguyên từ một ô nhập. Ô trống hoặc không phải số thì báo lỗi theo tên ô. */
function integer(id, label, max = 65535) {
  const value = $(id).value.trim();
  if (!/^\d+$/.test(value) || Number(value) > max) throw new Error(t('error.integer', { label, max }));
  return Number(value);
}

// ---- Đăng nhập proxy mặc định (tự điền) ----
let defaults = { username: '', password: '' };

let toastDefaultSaved = () => {};
export function onDefaultSaved(callback) {
  toastDefaultSaved = callback;
}

export function setDefaultLogin(username, password) {
  defaults = { username, password };
}

// ---- Thêm proxy (một hoặc hàng loạt) ----
let pickedFiles = [];
let skippedFiles = 0;

function renderFiles() {
  $('import-files').textContent = pickedFiles.length
    ? t('add.picked', { n: pickedFiles.length }) + (skippedFiles ? ` ${t('add.skipped', { n: skippedFiles })}` : '')
    : skippedFiles ? t('add.skipped', { n: skippedFiles }) : t('add.dropHint');
  const list = $('import-list');
  list.hidden = pickedFiles.length === 0;
  list.replaceChildren(...pickedFiles.map((file, index) => {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = file.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn small ghost';
    remove.textContent = t('add.remove');
    remove.setAttribute('aria-label', t('add.removeAria', { name: file.name }));
    remove.addEventListener('click', () => {
      pickedFiles.splice(index, 1);
      renderFiles();
    });
    item.append(name, remove);
    return item;
  }));
}

/** Đọc file thành base64 để gửi xuống phần lõi (dùng cho .zip). */
async function toBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Thêm file vào danh sách chọn, bỏ file trùng tên và file không phải cấu hình.
 * File .zip được mở ra ngay, mỗi .conf bên trong thành một mục riêng trong danh sách.
 * Mỗi mục có dạng { name, read } với read() trả về nội dung chữ.
 */
export async function addFiles(files) {
  const entries = [];
  let skipped = 0;
  for (const file of files) {
    if (/\.(conf|txt)$/i.test(file.name)) {
      entries.push({ name: file.name, read: () => file.text() });
    } else if (/\.zip$/i.test(file.name)) {
      try {
        const inside = await invoke('read_zip', { data: await toBase64(file) });
        if (inside.length === 0) skipped += 1;
        for (const item of inside) entries.push({ name: item.name, read: async () => item.text });
      } catch (error) {
        showError('import-error', `${file.name}: ${error?.message ?? error}`);
      }
    } else {
      skipped += 1;
    }
  }
  skippedFiles = skipped;
  const names = new Set(pickedFiles.map((f) => f.name));
  pickedFiles = [...pickedFiles, ...entries.filter((f) => !names.has(f.name))];
  renderFiles();
}

$('import-pick').addEventListener('click', () => $('import-input').click());
$('import-input').addEventListener('change', (event) => {
  addFiles([...event.target.files]);
  event.target.value = '';
});
// Hai nút trong bảng nhà cung cấp (Tạo WARP, Chọn file) do main.js gắn vào.
let providerActions = {};
export function setProviderActions(actions) {
  providerActions = actions;
}
$('import-help').addEventListener('click', () => openProviders(providerActions));
$('import-save-default').addEventListener('click', async () => {
  try {
    await invoke('set_default_login', { username: $('import-user').value, password: $('import-pass').value });
    defaults = { username: $('import-user').value.trim(), password: $('import-pass').value };
    showError('import-error');
    toastDefaultSaved();
  } catch (error) {
    showError('import-error', error);
  }
});
$('import-text').addEventListener('input', () => { $('import-name-row').hidden = !$('import-text').value.trim(); });

const drop = $('import-drop');
for (const name of ['dragenter', 'dragover']) {
  drop.addEventListener(name, (event) => {
    event.preventDefault();
    drop.classList.add('over');
  });
}
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  event.stopPropagation();
  drop.classList.remove('over');
  addFiles([...event.dataTransfer.files]);
});

/** Tách nội dung dán thành từng cấu hình: mỗi cấu hình bắt đầu bằng một dòng [Interface]. */
function splitPasted(text, baseName) {
  const blocks = text.split(/^(?=\s*\[Interface\])/im).map((b) => b.trim()).filter(Boolean);
  const name = baseName || t('add.pastedName');
  return blocks.map((block, i) => ({ name: blocks.length > 1 ? `${name} ${i + 1}` : name, text: block }));
}

const startAfter = $('import-start');
// Mặc định không bật ngay (người dùng tự chọn proxy để bật, nhất là khi nhóm có giới hạn kết nối).
startAfter.checked = localStorage.getItem('startAfterImport') === '1';
startAfter.addEventListener('change', () => localStorage.setItem('startAfterImport', startAfter.checked ? '1' : '0'));

let importDone = () => {};

onSubmit('dlg-import', 'import-ok', async () => {
  const files = [...pickedFiles];
  const pasted = splitPasted($('import-text').value, $('import-name').value.trim());
  const items = [
    ...(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.read() })))),
    ...pasted,
  ];
  if (items.length === 0) return showError('import-error', t('add.nothing'));
  const options = { account: $('import-account').value, username: $('import-user').value, password: $('import-pass').value };
  let result;
  try {
    result = await invoke('import_confs', { items, options });
  } catch (error) {
    return showError('import-error', error);
  }
  // Mục đã thêm được bỏ khỏi hộp thoại, chỉ giữ mục lỗi để sửa rồi thêm lại mà không bị trùng.
  const failed = new Set(result.failed);
  pickedFiles = files.filter((_, i) => failed.has(i));
  $('import-text').value = pasted.filter((_, i) => failed.has(files.length + i)).map((p) => p.text).join('\n\n');
  skippedFiles = 0;
  renderFiles();
  if (result.added > 0) importDone(result, startAfter.checked);
  if (result.errors.length) {
    const head = result.added ? t('add.partial', { added: result.added, failed: result.errors.length }) : t('add.failed');
    showError('import-error', `${head}\n${result.errors.join('\n')}`);
  } else {
    $('dlg-import').close();
  }
  return undefined;
});

export function openImport(onDone, files = []) {
  importDone = onDone;
  if (!$('dlg-import').open) {
    pickedFiles = [];
    skippedFiles = 0;
    for (const id of ['import-text', 'import-name', 'import-account', 'import-user', 'import-pass']) $(id).value = '';
    $('import-name-row').hidden = true;
    $('import-user').value = defaults.username;
    $('import-pass').value = defaults.password;
    showError('import-error');
    open('dlg-import');
  }
  if (files.length) addFiles(files);
  else renderFiles();
}

// ---- Sửa proxy ----
const httpOn = $('edit-http-on');
httpOn.addEventListener('change', () => {
  $('edit-http').disabled = !httpOn.checked;
  if (httpOn.checked && !$('edit-http').value) $('edit-http').value = Number($('edit-socks').value || 0) + 1 || '';
});

/** others: các proxy khác, để chọn proxy trung gian khi nối 2 VPN. */
export function openEdit(profile, onDone, others = []) {
  $('edit-via').replaceChildren(
    new Option(t('edit.viaNone'), ''),
    ...others.filter((p) => p.id !== profile.id && p.via !== profile.id).map((p) => new Option(p.name, p.id)),
  );
  $('edit-via').value = profile.via ?? '';
  $('edit-advanced').open = Boolean(profile.via || profile.tunnel_domains?.length);
  $('edit-name').value = profile.name;
  $('edit-account').value = profile.account;
  $('edit-socks').value = profile.socks_port;
  httpOn.checked = profile.http_port > 0;
  $('edit-http').value = profile.http_port || '';
  $('edit-http').disabled = !httpOn.checked;
  $('edit-user').value = profile.username;
  $('edit-pass').value = profile.password;
  $('edit-domains').value = (profile.tunnel_domains ?? []).join('\n');
  showError('edit-error');
  onSubmit('dlg-edit', 'edit-ok', async () => {
    try {
      const patch = {
        name: $('edit-name').value,
        account: $('edit-account').value,
        socks_port: integer('edit-socks', t('edit.socks')),
        http_port: httpOn.checked ? integer('edit-http', t('aria.httpPort')) : 0,
        username: $('edit-user').value,
        password: $('edit-pass').value,
        via: $('edit-via').value,
        tunnel_domains: $('edit-domains').value.split(/[\s,]+/).filter(Boolean),
      };
      await invoke('update_profile', { id: profile.id, patch });
      $('dlg-edit').close();
      onDone();
    } catch (error) {
      showError('edit-error', error);
    }
  });
  open('dlg-edit');
}

// ---- Thay cấu hình ----
$('replace-pick').addEventListener('click', () => $('replace-input').click());
$('replace-input').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  $('replace-body').value = await file.text();
  $('replace-file').textContent = file.name;
});

export function openReplace(profile, onDone) {
  $('replace-text').textContent =
    t('replace.text', { name: profile.name });
  $('replace-body').value = '';
  $('replace-file').textContent = t('replace.pasteHint');
  showError('replace-error');
  onSubmit('dlg-replace', 'replace-ok', async () => {
    const text = $('replace-body').value.trim();
    if (!text) return showError('replace-error', t('replace.nothing'));
    try {
      await invoke('replace_conf', { id: profile.id, text });
      $('dlg-replace').close();
      onDone();
    } catch (error) {
      showError('replace-error', error);
    }
    return undefined;
  });
  open('dlg-replace');
}

// ---- Gán tài khoản cho nhiều proxy ----
export function openAssignAccount(ids, onDone) {
  $('account-text').textContent = t('account.text', { n: ids.length });
  $('account-name').value = '';
  showError('account-error');
  onSubmit('dlg-account', 'account-ok', async () => {
    try {
      await invoke('set_account', { ids, account: $('account-name').value });
      $('dlg-account').close();
      onDone();
    } catch (error) {
      showError('account-error', error);
    }
  });
  open('dlg-account');
}

// ---- Đặt tên đăng nhập và mật khẩu cho nhiều proxy ----
export function openCredentials(ids, onDone) {
  $('cred-text').textContent =
    t('cred.text', { n: ids.length });
  $('cred-user').value = defaults.username;
  $('cred-pass').value = defaults.password;
  showError('cred-error');
  onSubmit('dlg-cred', 'cred-ok', async () => {
    if (!$('cred-user').value.trim() || !$('cred-pass').value) {
      return showError('cred-error', t('cred.both'));
    }
    try {
      await invoke('set_credentials', { ids, username: $('cred-user').value, password: $('cred-pass').value });
      $('dlg-cred').close();
      onDone();
    } catch (error) {
      showError('cred-error', error);
    }
    return undefined;
  });
  open('dlg-cred');
}

// ---- Cài đặt ----
function lanWarning(snapshot) {
  const open = snapshot.profiles.filter((p) => !p.username).length;
  const box = $('set-lan-warn');
  box.hidden = !$('set-lan').checked || open === 0;
  box.textContent = t('settings.lanWarn', { n: open });
}

function limitRows(snapshot) {
  const accounts = [...new Set(snapshot.profiles.map((p) => p.account).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi'));
  $('set-limits-box').hidden = accounts.length === 0;
  $('set-limits').replaceChildren(...accounts.map((account) => {
    // Một hàng mỗi nhóm: chấm màu + tên bên trái, ô số bên phải.
    const row = document.createElement('label');
    row.className = 'limit-row';
    const dot = document.createElement('span');
    dot.className = 'group-dot';
    dot.style.setProperty('--group', groupColor(snapshot.settings, account));
    const name = document.createElement('span');
    name.className = 'limit-name';
    name.textContent = account;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.max = '999';
    input.dataset.account = account;
    input.value = snapshot.settings.account_limits?.[account] ?? '';
    input.placeholder = String(snapshot.settings.account_limit);
    row.append(dot, name, input);
    return row;
  }));
}

let settingsTab = 'general';

function showTab(name) {
  // Thẻ đang ẩn (vd API tạm ẩn) thì về thẻ Chung.
  if (document.querySelector(`#dlg-settings .tab[data-tab="${name}"]`)?.hidden) name = 'general';
  settingsTab = name;
  for (const tab of document.querySelectorAll('#dlg-settings .tab')) tab.setAttribute('aria-selected', String(tab.dataset.tab === name));
  for (const panel of document.querySelectorAll('#dlg-settings .tab-panel')) panel.hidden = panel.dataset.panel !== name;
}

for (const tab of document.querySelectorAll('#dlg-settings .tab')) {
  tab.addEventListener('click', () => showTab(tab.dataset.tab));
}

export function openSettings(snapshot, onDone) {
  showTab(settingsTab);
  const { settings } = snapshot;
  $('set-theme').value = settings.theme ?? '';
  $('set-lang').replaceChildren(...LANGUAGES.map((l) => new Option(l.name, l.code)));
  $('set-lang').value = lang();
  $('set-lan').checked = settings.listen_lan;
  $('set-login').checked = settings.launch_at_login;
  $('set-restore').checked = settings.restore_on_launch;
  $('set-restart').checked = settings.auto_restart;
  $('set-tray').checked = settings.minimize_to_tray;
  $('set-port').value = settings.first_port;
  $('set-limit').value = settings.account_limit;
  $('set-def-user').value = settings.default_username;
  $('set-def-pass').value = snapshot.default_password;
  // ---- API cục bộ ----
  $('set-api').checked = settings.api_enabled;
  $('set-api-port').value = settings.api_port;
  // Mã thật giữ ở biến này (nút Sao chép lấy đủ); ô và ví dụ chỉ hiện 4 ký tự đầu, 4 cuối, giữa là *.
  let apiToken = settings.api_token;
  const masked = (token) => (token.length > 8 ? `${token.slice(0, 4)}${'*'.repeat(token.length - 8)}${token.slice(-4)}` : token);
  // Nút Hiện/Ẩn: xem đủ mã trong ô (ví dụ bên dưới vẫn che). Mỗi lần mở Cài đặt lại che.
  // Hai nút con mắt (ô mã và khối ví dụ) dùng chung một trạng thái.
  let revealed = false;
  const showToken = () => {
    $('set-api-token').value = revealed ? apiToken : masked(apiToken);
    for (const eye of [$('api-reveal'), $('api-example-reveal')]) {
      eye.replaceChildren(icon(revealed ? 'eyeOff' : 'eye'));
      eye.setAttribute('aria-label', t(revealed ? 'common.hide' : 'common.show'));
      eye.setAttribute('aria-pressed', String(revealed));
    }
    apiExample();
  };
  const toggleReveal = () => {
    revealed = !revealed;
    showToken();
  };
  $('api-reveal').onclick = toggleReveal;
  $('api-example-reveal').onclick = toggleReveal;
  /** Các dòng ví dụ; `full` = mã thật (để sao chép), không thì theo nút con mắt. */
  const exampleText = (full) => {
    const port = $('set-api-port').value || settings.api_port;
    const token = !apiToken ? t('api.tokenAfterSave') : full || revealed ? apiToken : masked(apiToken);
    const base = `${location.origin}/api/proxies`;
    // Kết quả mẫu đúng định dạng API trả về, dựng từ proxy đầu tiên (ưu tiên cái đang chạy). Mật khẩu luôn che.
    const p = snapshot.profiles.find((x) => x.status === 'running') ?? snapshot.profiles[0];
    const host = snapshot.host;
    const auth = p?.username ? `${p.username}:***@` : '';
    const sample = p ? [{
      id: p.id,
      name: p.name,
      account: p.account,
      status: p.status,
      exit_ip: p.exit_ip,
      country: p.country,
      latency_ms: p.latency_ms ?? null,
      host,
      socks_port: p.socks_port,
      http_port: p.http_port,
      username: p.username,
      password: p.username ? '***' : '',
      socks5: `socks5://${auth}${host}:${p.socks_port}`,
      http: p.http_port ? `http://${auth}${host}:${p.http_port}` : null,
    }] : [];
    const id = p?.id ?? '<id>';
    return [
      `# ${t('api.exList')}`,
      `curl -H "Authorization: Bearer ${token}" ${base}`,
      '',
      `# ${t('api.exResult')}`,
      JSON.stringify(sample, null, 2),
      '',
      `# ${t('api.exText')}`,
      `${base}.txt?format=socks-url&token=${token}`,
      '',
      `# ${t('api.exStart')}`,
      `curl -X POST -H "Authorization: Bearer ${token}" ${base}/${id}/start`,
      `# ${t('api.exStop')}`,
      `curl -X POST -H "Authorization: Bearer ${token}" ${base}/${id}/stop`,
      '{"ok":true}',
    ].join('\n');
  };
  function apiExample() {
    $('set-api-example').textContent = exampleText(false);
  }
  showToken();
  $('api-example-copy').onclick = () => {
    const button = $('api-example-copy');
    navigator.clipboard.writeText(exampleText(true)).then(() => {
      // Hộp thoại che mất thông báo nổi, nên báo ngay trên nút: đổi thành dấu tích một lúc.
      button.replaceChildren(icon('check'));
      button.classList.add('done');
      setTimeout(() => {
        button.replaceChildren(icon('copy'));
        button.classList.remove('done');
      }, 1500);
    }).catch(() => {});
  };
  const apiToggle = () => {
    $('set-api-box').classList.toggle('disabled', !$('set-api').checked);
    $('set-api-port').disabled = !$('set-api').checked;
  };
  $('set-api').onchange = apiToggle;
  $('set-api-port').oninput = apiExample;
  $('set-api-warn').hidden = !(settings.api_enabled && !snapshot.api_running);
  $('set-api-warn').textContent = t('api.notRunning', { port: settings.api_port });
  $('api-copy').onclick = () => navigator.clipboard.writeText(apiToken).catch(() => {});
  $('api-new').onclick = async () => {
    try {
      apiToken = await invoke('new_api_token');
      showToken();
      apiExample();
    } catch (error) {
      showError('set-error', error);
    }
  };
  apiToggle();
  apiExample();
  $('set-lan').onchange = () => lanWarning(snapshot);
  lanWarning(snapshot);
  limitRows(snapshot);
  showError('set-error');
  onSubmit('dlg-settings', 'set-ok', async () => {
    try {
      const limits = {};
      for (const input of $('set-limits').querySelectorAll('input')) {
        const value = input.value.trim();
        if (value === '') continue;
        if (!/^\d+$/.test(value) || Number(value) > 999) throw new Error(t('error.integer', { label: t('settings.limitOf', { account: input.dataset.account }), max: 999 }));
        limits[input.dataset.account] = Number(value);
      }
      const next = {
        ...settings,
        listen_lan: $('set-lan').checked,
        launch_at_login: $('set-login').checked,
        restore_on_launch: $('set-restore').checked,
        auto_restart: $('set-restart').checked,
        minimize_to_tray: $('set-tray').checked,
        first_port: integer('set-port', t('settings.firstPort')),
        account_limit: integer('set-limit', t('settings.limit'), 999),
        account_limits: limits,
        api_enabled: $('set-api').checked,
        api_port: $('set-api').checked ? integer('set-api-port', t('api.port')) : settings.api_port,
        lang: $('set-lang').value,
        theme: $('set-theme').value,
      };
      const user = $('set-def-user').value;
      const pass = $('set-def-pass').value;
      if (user.trim() !== settings.default_username || pass !== snapshot.default_password) {
        await invoke('set_default_login', { username: user, password: pass }).catch((error) => {
          showTab('network');
          throw error;
        });
        // Cập nhật ngay, không chờ lần tải trạng thái kế tiếp (mở hộp Thêm liền sau đó vẫn được điền).
        defaults = { username: user.trim(), password: pass };
      }
      await invoke('save_settings', { settings: next });
      $('dlg-settings').close();
      onDone();
    } catch (error) {
      showError('set-error', error);
    }
  });
  open('dlg-settings');
}

// ---- Sao lưu và khôi phục (file có mật khẩu) ----
/** mode: 'export' ghi file sao lưu, 'import' chọn file rồi khôi phục. */
export function openBackup(mode, onDone) {
  const exporting = mode === 'export';
  $('backup-heading').textContent = t(exporting ? 'backup.export' : 'backup.import');
  $('backup-text').textContent = t(exporting ? 'backup.exportText' : 'backup.importText');
  $('backup-ok').textContent = t(exporting ? 'backup.exportOk' : 'backup.importOk');
  $('backup-pass').value = '';
  $('backup-confirm').value = '';
  $('backup-confirm-row').hidden = !exporting;
  showError('backup-error');
  onSubmit('dlg-backup', 'backup-ok', async () => {
    const password = $('backup-pass').value;
    // Gõ nhầm mật khẩu khi sao lưu thì file không bao giờ mở được, nên bắt nhập hai lần.
    if (exporting && password !== $('backup-confirm').value) return showError('backup-error', t('backup.mismatch'));
    try {
      const result = await invoke(exporting ? 'export_backup' : 'import_backup', { password });
      if (result == null) return;
      $('dlg-backup').close();
      onDone(result);
    } catch (error) {
      showError('backup-error', error);
    }
    return undefined;
  });
  open('dlg-backup');
}

// ---- Tạo proxy Cloudflare WARP ----
const WARP_TOS = 'https://www.cloudflare.com/application/terms/';
$('warp-tos-link').addEventListener('click', () => invoke('open_url', { url: WARP_TOS }).catch(() => {}));

/** onDone(result, startNow) được gọi khi có ít nhất một proxy được tạo. */
export function openWarp(onDone) {
  $('warp-count').value = '1';
  $('warp-tos').checked = false;
  $('warp-start').checked = localStorage.getItem('startAfterWarp') === '1';
  $('warp-start').onchange = () => localStorage.setItem('startAfterWarp', $('warp-start').checked ? '1' : '0');
  showError('warp-error');
  onSubmit('dlg-warp', 'warp-ok', async () => {
    if (!$('warp-tos').checked) return showError('warp-error', t('warp.needTos'));
    let count;
    try {
      count = integer('warp-count', t('warp.count'), 10);
    } catch (error) {
      return showError('warp-error', error);
    }
    if (count < 1 || count > 10) return showError('warp-error', t('warp.count'));
    showError('warp-error');
    const result = await invoke('create_warp', { count, options: { account: 'Cloudflare WARP', username: defaults.username, password: defaults.password } })
      .catch((error) => ({ added: 0, ids: [], errors: [String(error?.message ?? error)], failed: [] }));
    if (result.added > 0) onDone(result, $('warp-start').checked);
    if (result.errors.length) {
      const head = result.added ? t('warp.partial', { n: result.added }) : '';
      showError('warp-error', [head, ...result.errors].filter(Boolean).join('\n'));
    } else {
      $('dlg-warp').close();
    }
    return undefined;
  });
  open('dlg-warp');
}

// ---- Giới thiệu ----
const LICENSES = [
  { name: 'awg-wireproxy', license: 'ISC', url: 'https://github.com/bropines/awg-wireproxy' },
  { name: 'wireproxy', license: 'ISC', url: 'https://github.com/windtf/wireproxy' },
  { name: 'Tauri', license: 'MIT / Apache-2.0', url: 'https://tauri.app' },
];

export function openAbout(version, links) {
  $('about-version').textContent = t('about.version', { v: version });
  $('about-links').replaceChildren(...links.map((link) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn small';
    button.textContent = t(link.label);
    button.addEventListener('click', () => invoke('open_url', { url: link.url }).catch(() => {}));
    return button;
  }));
  $('about-licenses').replaceChildren(...LICENSES.map((item) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = '#';
    link.textContent = item.name;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      invoke('open_url', { url: item.url }).catch(() => {});
    });
    li.append(link, ` (${item.license})`);
    return li;
  }));
  open('dlg-about');
}

// ---- Xác nhận ----
/** Hỏi lại trước một việc. Trả về true nếu người dùng đồng ý. */
export function confirmAction({ title, text, ok = t('common.ok'), danger = false }) {
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  const button = $('confirm-ok');
  button.textContent = ok;
  button.className = `btn ${danger ? 'danger' : 'primary'}`;
  const dialog = $('dlg-confirm');
  return new Promise((resolve) => {
    let answer = false;
    dialog.querySelector('form').onsubmit = (event) => {
      event.preventDefault();
      answer = true;
      dialog.close();
    };
    dialog.addEventListener('close', () => resolve(answer), { once: true });
    dialog.showModal();
    (danger ? dialog.querySelector('[data-close]') : button).focus();
  });
}

export function confirmDelete(profiles) {
  const one = profiles.length === 1;
  const names = profiles.slice(0, 5).map((p) => `"${p.name}"`).join(', ');
  const more = profiles.length > 5 ? ` ${t('delete.more', { n: profiles.length - 5 })}` : '';
  return confirmAction({
    title: one ? t('delete.titleOne') : t('delete.titleMany', { n: profiles.length }),
    text: t('delete.text', { names: names + more }),
    ok: one ? t('common.delete') : t('delete.okMany', { n: profiles.length }),
    danger: true,
  });
}

// ---- Hỏi lần đầu bấm đóng cửa sổ ----
export function askClose(running) {
  $('close-text').textContent = running
    ? t('close.textRunning', { n: running })
    : t('close.text');
  const dialog = $('dlg-close');
  dialog.querySelector('form').onsubmit = (event) => {
    event.preventDefault();
    dialog.close();
    invoke('close_choice', { toTray: true }).catch(() => {});
  };
  $('close-quit').onclick = () => {
    dialog.close();
    invoke('close_choice', { toTray: false }).catch(() => {});
  };
  if (!dialog.open) showQuietly(dialog);
}

// ---- Cài đặt một nhóm: tên, màu, giới hạn, xoay vòng ----
export function openGroup(snapshot, groupName, onDone) {
  let name = groupName;
  const settings = snapshot.settings;
  const meta = settings.groups?.[name] ?? {};
  let color = groupColor(settings, name);
  const autoColor = !meta.color;
  const shownColor = color;
  $('group-name').value = name;
  const own = settings.account_limits?.[name];
  $('group-limit').value = own ?? '';
  $('group-limit').placeholder = t('group.limitPh', { n: settings.account_limit });
  $('group-rotate').checked = Boolean(meta.rotate);
  const box = $('group-colors');
  const paint = () => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.color === color)));
  box.replaceChildren(...GROUP_COLORS.map((value, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.color = value;
    b.style.setProperty('--swatch', value);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', t('group.colorN', { n: i + 1 }));
    b.addEventListener('click', () => { color = value; paint(); });
    return b;
  }));
  paint();
  showError('group-error');
  onSubmit('dlg-group', 'group-ok', async () => {
    const newName = $('group-name').value.trim();
    try {
      const limit = $('group-limit').value.trim() === '' ? null : integer('group-limit', t('group.limit'), 999);
      if (newName !== name) {
        await invoke('rename_group', { old: name, new: newName });
        name = newName;
      }
      // Màu tự động mà người dùng không đổi: lưu trống để vẫn theo thứ tự nhóm.
      const keep = autoColor && color === shownColor ? '' : color;
      await invoke('set_group', { name: newName, color: keep, limit, rotate: $('group-rotate').checked });
      $('dlg-group').close();
      onDone(newName);
    } catch (error) {
      showError('group-error', error);
    }
  });
  open('dlg-group');
}
