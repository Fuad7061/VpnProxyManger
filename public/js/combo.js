// Ô nhập có danh sách gợi ý (thay <datalist> của trình duyệt để cùng kiểu menu với cả ứng dụng).
// Gợi ý hiện ngay dưới ô khi bấm vào hoặc gõ; mũi tên lên xuống để chọn, Enter để lấy, Esc để đóng.
import { el } from './icons.js';

/**
 * input: ô nhập. source(): danh sách { value, color } để gợi ý (lọc theo chữ đang gõ).
 * Danh sách đặt trong cùng hộp thoại với ô (hộp thoại nằm ở lớp trên cùng) và dùng position: fixed
 * để không bị phần cuộn của hộp thoại cắt mất.
 */
export function attachCombo(input, source) {
  const list = el('div', 'menu combo-list');
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  (input.closest('dialog') ?? document.body).append(list);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  let active = -1;

  const options = () => [...list.querySelectorAll('button')];
  const close = () => {
    list.hidden = true;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
  };
  const pick = (value) => {
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  };
  const highlight = (index) => {
    const all = options();
    active = (index + all.length) % all.length;
    all.forEach((b, i) => b.classList.toggle('active', i === active));
    all[active]?.scrollIntoView({ block: 'nearest' });
  };
  const open = () => {
    const query = input.value.trim().toLowerCase();
    const items = source().filter((item) => item.value && item.value.toLowerCase().includes(query) && item.value !== input.value);
    if (items.length === 0) return close();
    list.replaceChildren(...items.map((item) => {
      const b = el('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.setAttribute('role', 'option');
      const dot = el('span', 'group-dot');
      if (item.color) dot.style.setProperty('--group', item.color);
      b.append(dot, el('span', 'combo-text', item.value));
      // mousedown thay cho click: chọn trước khi ô mất tiêu điểm (blur sẽ đóng danh sách).
      b.addEventListener('mousedown', (event) => {
        event.preventDefault();
        pick(item.value);
      });
      return b;
    }));
    list.hidden = false;
    active = -1;
    input.setAttribute('aria-expanded', 'true');
    const at = input.getBoundingClientRect();
    list.style.minWidth = `${at.width}px`;
    list.style.left = `${at.left}px`;
    const below = at.bottom + 4;
    list.style.top = `${below + list.offsetHeight > window.innerHeight - 8 ? at.top - list.offsetHeight - 4 : below}px`;
  };

  input.addEventListener('focus', open);
  input.addEventListener('click', open);
  input.addEventListener('input', () => { if (document.activeElement === input) open(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) open();
      if (!list.hidden) highlight(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && !list.hidden && active >= 0) {
      event.preventDefault();
      pick(options()[active].querySelector('.combo-text').textContent);
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault(); // đóng danh sách, chưa đóng hộp thoại
      event.stopPropagation();
      close();
    }
  });
  input.closest('dialog')?.addEventListener('close', close);
}
