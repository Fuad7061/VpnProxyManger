// Menu nhỏ bật ra cạnh một nút. Dùng được bằng bàn phím: mũi tên lên xuống, Enter, Esc.
import { el, icon } from './icons.js';

const box = document.getElementById('menu');
let anchor = null;

function items() {
  return [...box.querySelectorAll('button:not(:disabled)')];
}

export function closeMenu(returnFocus = false) {
  if (box.hidden) return;
  box.hidden = true;
  box.replaceChildren();
  anchor?.setAttribute('aria-expanded', 'false');
  if (returnFocus) anchor?.focus();
  anchor = null;
}

/** list: danh sách { label, icon, danger, disabled, run } hoặc chuỗi 'sep' để kẻ vạch ngăn. */
export function openMenu(button, list) {
  if (anchor === button) return closeMenu(true);
  closeMenu();
  anchor = button;
  button.setAttribute('aria-expanded', 'true');
  // Menu có mục mang biểu tượng thì mục không có cũng chừa chỗ, để chữ thẳng hàng.
  const withIcons = list.some((item) => item !== 'sep' && item.icon);
  box.replaceChildren(...list.map((item) => {
    if (item === 'sep') return el('hr');
    const node = el('button', item.danger ? 'danger' : '');
    node.type = 'button';
    node.setAttribute('role', 'menuitem');
    node.disabled = Boolean(item.disabled);
    if (item.icon) node.append(icon(item.icon));
    else if (withIcons) node.append(el('span', 'icon-space'));
    node.append(item.label);
    if (item.hint) node.append(el('span', 'hint', item.hint));
    node.addEventListener('click', () => {
      closeMenu(true);
      item.run();
    });
    return node;
  }));
  box.hidden = false;
  const at = button.getBoundingClientRect();
  const left = Math.min(at.right - box.offsetWidth, window.innerWidth - box.offsetWidth - 8);
  const below = at.bottom + 6;
  const top = below + box.offsetHeight > window.innerHeight - 8 ? at.top - box.offsetHeight - 6 : below;
  box.style.left = `${Math.max(8, left)}px`;
  box.style.top = `${Math.max(8, top)}px`;
  items()[0]?.focus();
}

box.addEventListener('keydown', (event) => {
  const list = items();
  const at = list.indexOf(document.activeElement);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    list[(at + step + list.length) % list.length]?.focus();
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    list[event.key === 'Home' ? 0 : list.length - 1]?.focus();
  } else if (event.key === 'Tab') {
    closeMenu(true);
  }
});

document.addEventListener('pointerdown', (event) => {
  if (!box.hidden && !box.contains(event.target) && event.target !== anchor && !anchor?.contains(event.target)) closeMenu();
}, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !box.hidden) {
    event.stopPropagation();
    closeMenu(true);
  }
}, true);
window.addEventListener('resize', () => closeMenu());
