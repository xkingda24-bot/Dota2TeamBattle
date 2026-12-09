function buildPageItems(page, totalPages) {
  const total = Math.max(0, Number(totalPages) || 0);
  if (!total) return [];
  const numberItem = (value) => ({
    key: 'page-' + value,
    label: String(value),
    page: value,
    active: value === page,
    ellipsis: false,
  });
  if (total <= 5) {
    const items = [];
    for (let value = 1; value <= total; value += 1) items.push(numberItem(value));
    return items;
  }

  // 首页、末页和当前页前后各一页。靠近两端时补足到第 3 / 倒数第 3 页。
  const pages = new Set([1, total]);
  for (let value = page - 1; value <= page + 1; value += 1) {
    if (value > 0 && value <= total) pages.add(value);
  }
  if (page <= 2) pages.add(3);
  if (page >= total - 1) pages.add(total - 2);

  const sorted = Array.from(pages).sort((a, b) => a - b);
  const items = [];
  let previous = 0;
  sorted.forEach((value) => {
    if (previous && value - previous > 1) {
      items.push({ key: 'gap-' + previous + '-' + value, label: '…', page: 0, active: false, ellipsis: true });
    }
    items.push(numberItem(value));
    previous = value;
  });
  return items;
}

module.exports = { buildPageItems };
