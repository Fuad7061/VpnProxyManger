// Bảng "nhà cung cấp VPN dùng được" mở từ nút ? trong hộp Thêm proxy.
import { invoke } from './api.js';
import { el } from './icons.js';
import { guard } from './toast.js';
import { t } from './i18n.js';

// Mỗi thẻ: tên, nhãn gói, một câu mô tả (dài tương đương nhau) và đúng một nút hành động ở đáy.
const SUPPORTED = [
  { name: 'Proton VPN', how: 'prov.proton', badge: 'prov.badgeFree', site: 'https://account.protonvpn.com/downloads' },
  { name: 'Mullvad', how: 'prov.mullvad', badge: 'prov.badgePaid', site: 'https://mullvad.net/account' },
  { name: 'Surfshark', how: 'prov.surfshark', badge: 'prov.badgePaid', site: 'https://my.surfshark.com' },
  { name: 'Windscribe', how: 'prov.windscribe', badge: 'prov.badgePaid', site: 'https://windscribe.com/myaccount' },
  { name: 'IVPN', how: 'prov.ivpn', badge: 'prov.badgePaid', site: 'https://www.ivpn.net/account/' },
  { name: 'AirVPN', how: 'prov.airvpn', badge: 'prov.badgePaid', site: 'https://airvpn.org/generator/' },
  { name: 'Cloudflare WARP', how: 'prov.warp', badge: 'prov.badgeFreeAll', action: 'warp' },
  { name: 'AmneziaWG', how: 'prov.amnezia', badge: 'prov.badgeFree', site: 'https://amnezia.org' },
  { name: 'prov.selfName', how: 'prov.self', badge: 'prov.badgeSelf', action: 'file' },
];

function card(provider, actions) {
  const node = el('div', 'provider');
  const head = el('div', 'provider-head');
  head.append(
    el('strong', '', provider.name.startsWith('prov.') ? t(provider.name) : provider.name),
    el('span', `provider-badge ${provider.badge === 'prov.badgePaid' ? '' : 'free'}`, t(provider.badge)),
  );
  const button = el('button', 'btn small', t(provider.action === 'warp' ? 'prov.warpNow' : provider.action === 'file' ? 'prov.pickFile' : 'prov.open'));
  button.type = 'button';
  button.addEventListener('click', () => {
    if (provider.site) return guard(() => invoke('open_url', { url: provider.site }));
    document.getElementById('dlg-providers').close();
    return actions[provider.action]?.();
  });
  node.append(head, el('p', 'muted', t(provider.how)), button);
  return node;
}

/** actions: { warp, file } - mở hộp tạo WARP / chọn file .conf (do hộp Thêm proxy truyền vào). */
export function openProviders(actions = {}) {
  document.getElementById('provider-list').replaceChildren(...SUPPORTED.map((p) => card(p, actions)));
  const dialog = document.getElementById('dlg-providers');
  dialog.showModal();
  dialog.focus();
}
