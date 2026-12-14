const assert = require('assert');
const api = require('../../utils/api');

let definition;
const originalPage = global.Page;
const originalCallFunction = api.callFunction;
global.Page = (page) => { definition = page; };
require('./season-points');
global.Page = originalPage;

const calls = [];
let totalPlayers = 50;
let failPage;
api.callFunction = async (name, action, payload) => {
  calls.push({ name, action, payload });
  if (action === 'getSeasonRecords') {
    return { records: [{ date: 1, title: '赛事', detail: '8 支队伍 · 冠军', delta: 120 }] };
  }
  if (payload.page === failPage) throw new Error('积分榜暂时无法加载');
  return {
    season: { seasonId: payload.seasonId || '2026Q4', displayName: '2026 Q4', status: 'active' },
    seasons: [],
    me: { nickname: '玩家', points: 120, rank: 2, totalPlayers, settledMatches: 1 },
    leaderboard: [],
    leaderboardPage: { page: payload.page, pageSize: 10, totalPages: Math.ceil(totalPlayers / 10), totalPlayers, shownPlayers: totalPlayers },
  };
};

function makePage() {
  return Object.assign({}, definition, {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.assign(this.data, patch); },
  });
}

async function main() {
  const page = makePage();
  await page.loadSeasonPage('2026Q4', 1);
  assert.deepStrictEqual(calls[0], {
    name: 'seasonPoints',
    action: 'getSeasonPage',
    payload: { seasonId: '2026Q4', page: 1, includeRecords: false },
  });
  assert.strictEqual(page.data.records.length, 0);
  assert.deepStrictEqual(page.data.leaderboardPage.pageItems.map(({ label }) => label), ['1', '2', '3', '4', '5']);

  page.onSelectTab({ currentTarget: { dataset: { tab: 'records' } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(calls[1].action, 'getSeasonRecords');
  assert.strictEqual(page.data.records.length, 1);
  assert.strictEqual(page.data.recordsLoading, false);

  await page.loadSeasonPage('2026Q4', 2);
  assert.strictEqual(calls[2].payload.includeRecords, false);
  assert.strictEqual(page.data.records.length, 1, 'changing leaderboard pages should preserve already loaded records');

  totalPlayers = 54;
  await page.loadSeasonPage('2026Q4', 1);
  assert.deepStrictEqual(page.data.leaderboardPage.pageItems.map(({ label }) => label), ['1', '2', '3', '…', '6']);
  const tapPage = (value) => page.onLeaderboardPageTap({ currentTarget: { dataset: { page: value } } });
  await tapPage(6);
  assert.strictEqual(calls.at(-1).payload.page, 6);
  assert.strictEqual(page.data.leaderboardPage.page, 6);
  assert.strictEqual(page.data.leaderboardPage.pageItems.find(({ active }) => active).page, 6);
  const requestCount = calls.length;
  await tapPage(0);
  await tapPage(6);
  await tapPage(7);
  assert.strictEqual(calls.length, requestCount);

  failPage = 1;
  await tapPage(1);
  assert.strictEqual(page.data.loadError, '积分榜暂时无法加载');
  failPage = undefined;
  await page.retryLoad();
  assert.strictEqual(calls.at(-1).payload.page, 1, 'retry should request the failed page');
  assert.strictEqual(page.data.leaderboardPage.page, 1);

  // 昵称搜索：trim 后携带 keyword 并回到第一页，相同搜索词不重复请求
  page.onKeywordInput({ detail: { value: ' 阿尔法 ' } });
  await page.onKeywordConfirm();
  assert.strictEqual(calls.at(-1).payload.keyword, '阿尔法');
  assert.strictEqual(calls.at(-1).payload.page, 1);
  assert.strictEqual(page.data.keyword, '阿尔法');
  assert.ok(page.data.leaderboardPage.summaryText.includes('昵称含「阿尔法」'));
  const afterSearch = calls.length;
  await page.onKeywordConfirm();
  assert.strictEqual(calls.length, afterSearch, '相同搜索词不应重复请求');

  // 搜索态翻页继续携带搜索词
  await tapPage(2);
  assert.strictEqual(calls.at(-1).payload.keyword, '阿尔法');
  assert.strictEqual(calls.at(-1).payload.page, 2);

  // 清除搜索恢复完整榜单，请求不再带 keyword
  await page.onClearKeyword();
  assert.strictEqual(calls.at(-1).payload.keyword, undefined);
  assert.strictEqual(calls.at(-1).payload.page, 1);
  assert.strictEqual(page.data.keyword, '');
  assert.strictEqual(page.data.keywordInput, '');

  // 输入停顿 400ms 自动搜索，无需点按钮
  page.onKeywordInput({ detail: { value: 'beta' } });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.strictEqual(calls.at(-1).payload.keyword, 'beta');
  await page.onClearKeyword();

  api.callFunction = originalCallFunction;
  console.log('Season points records on-demand and leaderboard pagination tests passed.');
}

main().catch((error) => {
  api.callFunction = originalCallFunction;
  console.error(error);
  process.exitCode = 1;
});
