const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const indexWxml = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8');
const indexJs = fs.readFileSync(path.join(root, 'pages/index/index.js'), 'utf8');
const historyWxml = fs.readFileSync(path.join(root, 'pages/history/history.wxml'), 'utf8');
assert(!indexWxml.includes('history-section') && !indexWxml.includes('历史赛事'), '主页不应再展示历史赛事区域');
assert(!indexJs.includes('listHistory') && !indexJs.includes('loadHistory'), '主页不应再请求历史列表');
assert(historyWxml.includes('上一页') && historyWxml.includes('下一页') && historyWxml.includes('每页 10 场'));
assert(historyWxml.includes('page-number') && historyWxml.includes('bindtap="goToPage"'), '应展示可点击的数字页码');
assert(historyWxml.includes('{{pageItem.label}}') && historyWxml.includes('totalPages'), '页码应支持省略号和总页数');

let definition;
global.Page = (options) => { definition = options; };
const calls = [];
let mockTotal = 95;
global.wx = {
  cloud: {
    callFunction({ data }) {
      calls.push(data);
      const page = Number(data.page) || 1;
      const start = (page - 1) * 10 + 1;
      const end = Math.min(start + 9, mockTotal);
      const older = [];
      for (let value = start; value <= end; value += 1) {
        older.push({ id: 't' + value, name: '赛事' + value, status: 'finished', settled: true });
      }
      return Promise.resolve({ result: { success: true, data: {
        older,
        total: data.includeTotal ? mockTotal : undefined,
        totalPages: data.includeTotal ? Math.ceil(mockTotal / 10) : undefined,
        hasMore: end < mockTotal,
        seasons: [],
        currentSeasonId: '2026Q4',
      } } });
    },
  },
};
require('./history.js');
delete global.Page;

function createPage() {
  const page = {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(update) { Object.assign(this.data, update); },
  };
  return Object.assign(page, definition);
}

function labels(page) {
  return page.data.pageItems.map((item) => item.label);
}

(async () => {
  const page = createPage();
  await page.loadFirstPage();
  assert.strictEqual(page.data.items.length, 10);
  assert.strictEqual(page.data.page, 1);
  assert.strictEqual(page.data.total, 95);
  assert.strictEqual(page.data.totalPages, 10);
  assert.strictEqual(calls[0].page, 1);
  assert.strictEqual(calls[0].includeTotal, true);
  assert.strictEqual(calls[0].cursorCreatedAt, undefined, '数字分页不应再传游标');
  assert.deepStrictEqual(labels(page), ['1', '2', '3', '…', '10']);

  // 未访问中间页时也能直接跳到第 6 页；后续翻页不重复请求总数。
  await page.goToPage({ currentTarget: { dataset: { page: 6 } } });
  assert.strictEqual(page.data.page, 6);
  assert.strictEqual(page.data.items[0].id, 't51');
  assert.strictEqual(page.data.items.length, 10);
  assert.strictEqual(calls[1].page, 6);
  assert.strictEqual(calls[1].includeTotal, false);
  assert.strictEqual(page.data.total, 95);
  assert.deepStrictEqual(labels(page), ['1', '…', '5', '6', '7', '…', '10']);

  await page.goToPage({ currentTarget: { dataset: { page: 10 } } });
  assert.strictEqual(page.data.page, 10);
  assert.strictEqual(page.data.items.length, 5);
  assert.strictEqual(page.data.hasMore, false);
  assert.deepStrictEqual(labels(page), ['1', '…', '8', '9', '10']);

  await page.goToPage({ currentTarget: { dataset: { page: 3 } } });
  assert.deepStrictEqual(labels(page), ['1', '2', '3', '4', '…', '10']);
  const callCount = calls.length;
  await page.goToPage({ currentTarget: { dataset: { page: 0 } } });
  await page.goToPage({ currentTarget: { dataset: { page: 11 } } });
  assert.strictEqual(calls.length, callCount, '省略号和超出范围的页码不能发请求');

  await page.loadPreviousPage();
  assert.strictEqual(page.data.page, 2);
  await page.loadNextPage();
  assert.strictEqual(page.data.page, 3);

  // 总页数不超过 5 页时全部展示，不出现省略号。
  mockTotal = 50;
  await page.loadFirstPage();
  assert.strictEqual(page.data.totalPages, 5);
  assert.deepStrictEqual(labels(page), ['1', '2', '3', '4', '5']);

  mockTotal = 95;
  page.onSelectSeason({ currentTarget: { dataset: { id: '2026Q3' } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(page.data.page, 1, '切换赛季后应回到第一页');
  assert.strictEqual(calls[calls.length - 1].seasonId, '2026Q3');
  assert.strictEqual(calls[calls.length - 1].includeTotal, true, '筛选变化后必须重新统计总数');

  console.log('History numbered pagination tests passed for total reuse, direct jumps, ellipses, and filter resets.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
