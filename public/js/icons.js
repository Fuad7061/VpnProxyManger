// Bộ biểu tượng vẽ sẵn (nét mảnh, 16px). Nội dung là hằng số trong file, không lấy từ dữ liệu.

const PATHS = {
  plus: '<path d="M8 3v10M3 8h10"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>',
  settings: '<path d="M2 4h7M13 4h1M2 12h1M7 12h7M2 8h3M9 8h5"/><circle cx="11" cy="4" r="1.6"/><circle cx="5" cy="12" r="1.6"/><circle cx="7" cy="8" r="1.6"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M3 10.5V4a1.5 1.5 0 0 1 1.5-1.500H10.500"/>',
  layers: '<path d="M8 2.500 14 5.500 8 8.500 2 5.500z"/><path d="m2 8.500 6 3 6-3"/><path d="m2 11 6 3 6-3" opacity="0.6"/>',
  eye: '<path d="M1.500 8s2.400-4.500 6.500-4.500S14.500 8 14.500 8 12.100 12.500 8 12.500 1.500 8 1.500 8z"/><circle cx="8" cy="8" r="2"/>',
  eyeOff: '<path d="M2 2l12 12"/><path d="M6.300 4a6.900 6.900 0 0 1 1.700-.2c4.100 0 6.500 4.500 6.500 4.500a11 11 0 0 1-1.900 2.400M10.600 12a6.300 6.300 0 0 1-2.600.5C3.900 12.500 1.500 8 1.500 8a11.300 11.300 0 0 1 2.600-3"/><path d="M6.600 6.600a2 2 0 0 0 2.800 2.800"/>',
  plug: '<path d="M6 2v3M10 2v3M4.500 5h7v2.500a3.500 3.500 0 0 1-7 0zM8 11v3"/>',
  shield: '<path d="M8 1.800 13 3.800v4c0 3-2.100 5.200-5 6.400C5.100 13 3 10.800 3 7.800v-4z"/><path d="m5.800 8.100 1.500 1.500 2.900-3"/>',
  play: '<path d="M5 3.300v9.400L12.500 8z"/>',
  stopSq: '<rect x="4" y="4" width="8" height="8" rx="1.500"/>',
  folder: '<path d="M2 4.500a1 1 0 0 1 1-1h3l1.500 1.500H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
  more: '<circle cx="3.500" cy="8" r="0.9" fill="currentColor"/><circle cx="8" cy="8" r="0.9" fill="currentColor"/><circle cx="12.500" cy="8" r="0.9" fill="currentColor"/>',
  download: '<path d="M8 2v8M4.500 7 8 10.500 11.500 7M3 13.500h10"/>',
  log: '<path d="M3 4h10M3 8h10M3 12h6"/>',
  edit: '<path d="m3 13 .8-3.200 7-7 2.400 2.400-7 7z"/>',
  trash: '<path d="M3 4.500h10M6 4.500V3h4v1.500M4.500 4.500l.5 8.500h6l.5-8.500"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.600-3.700M13 2.500v2.800h-2.800"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2.200 2 2.200 10 0 12M8 2c-2.200 2-2.200 10 0 12"/>',
  pulse: '<path d="M1.500 8.500h3l2-5 3 9 2-4h3"/>',
  alert: '<path d="M8 2.500 14 13H2zM8 6.500v3M8 11.200v.2"/>',
  check: '<circle cx="8" cy="8" r="6"/><path d="m5.500 8.200 1.800 1.800 3.400-3.800"/>',
  grid: '<rect x="2.500" y="2.500" width="4.500" height="4.500" rx="1"/><rect x="9" y="2.500" width="4.500" height="4.500" rx="1"/><rect x="2.500" y="9" width="4.500" height="4.500" rx="1"/><rect x="9" y="9" width="4.500" height="4.500" rx="1"/>',
  off: '<circle cx="8" cy="8" r="6"/><path d="M5.500 8h5"/>',
  key: '<circle cx="5" cy="10.500" r="2.500"/><path d="m6.800 8.700 6.200-6.200M11 4.500l1.500 1.500M9.500 6l1.200 1.200"/>',
  caret: '<path d="m4.500 6.500 3.500 3.500 3.500-3.500"/>',
  home: '<path d="M2.500 7.500 8 3l5.500 4.500M4 6.500V13h8V6.500M6.500 13V9.500h3V13"/>',
  file: '<path d="M4 2h5l3 3v9H4zM9 2v3h3"/>',
  user: '<circle cx="8" cy="5.500" r="2.500"/><path d="M3 13.500c.6-2.600 2.600-4 5-4s4.400 1.400 5 4"/>',
};

// Biểu tượng thương hiệu: vẽ đặc, khung 24px.
const BRANDS = {
  youtube: 'M23.500 6.200a3 3 0 0 0-2.100-2.120C19.500 3.550 12 3.550 12 3.550s-7.500 0-9.400.530A3 3 0 0 0 .500 6.200 31 31 0 0 0 0 12a31 31 0 0 0 .500 5.800 3 3 0 0 0 2.100 2.120c1.900.530 9.400.530 9.400.530s7.500 0 9.400-.530a3 3 0 0 0 2.100-2.120A31 31 0 0 0 24 12a31 31 0 0 0-.500-5.800zM9.500 15.500v-7l6.500 3.500-6.500 3.500z',
  telegram: 'M21.900 4.300l-3.300 15.600c-.250 1.130-.900 1.400-1.820.870l-5.030-3.700-2.430 2.340c-.270.270-.500.500-1 .500l.360-5.150L18 6.400c.400-.350-.080-.550-.620-.200L7.150 12.630l-4.980-1.560c-1.080-.340-1.100-1.080.230-1.600L20.500 2.720c.900-.330 1.680.200 1.400 1.580z',
};

const NS = 'http://www.w3.org/2000/svg';

export function brandIcon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', BRANDS[name] ?? '');
  svg.append(path);
  return svg;
}

export function icon(name) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = PATHS[name] ?? '';
  return svg;
}

/** Thay mọi thẻ <span data-icon="..."> viết sẵn trong HTML bằng biểu tượng thật. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((node) => node.replaceWith(icon(node.dataset.icon)));
}

/** Tạo nhanh một phần tử có lớp và chữ. Chữ luôn gán qua textContent. */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
