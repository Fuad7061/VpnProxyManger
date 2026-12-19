// Chạy trước khi vẽ: đặt giao diện sáng/tối ngay (theo lựa chọn lần trước), khỏi nháy màu lúc mở.
(function () {
  var choice = localStorage.getItem('theme') || '';
  var dark = choice ? choice === 'dark' : !window.matchMedia('(prefers-color-scheme: light)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
