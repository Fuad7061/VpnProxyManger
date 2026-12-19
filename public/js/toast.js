// Thông báo ngắn ở cuối cửa sổ. Lỗi ở lại tới khi bấm vào hoặc có thông báo khác.

const box = document.getElementById('toast');
let timer = 0;

export function toast(text, isError = false) {
  box.textContent = text;
  box.classList.toggle('error', isError);
  box.setAttribute('role', isError ? 'alert' : 'status');
  box.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => { box.hidden = true; }, isError ? 10000 : 4000);
}

box.addEventListener('click', () => { box.hidden = true; });

/** Chạy một lệnh, lỗi thì hiện thông báo thay vì im lặng. */
export async function guard(action) {
  try {
    return await action();
  } catch (error) {
    toast(String(error?.message ?? error), true);
    return undefined;
  }
}
