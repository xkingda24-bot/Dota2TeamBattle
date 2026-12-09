const assert = require('assert');
const api = require('../../utils/api');

let definition;
const originalPage = global.Page;
const originalCallFunction = api.callFunction;
global.Page = (page) => { definition = page; };
require('./season-points');
global.Page = originalPage;

const calls = [];
api.callFunction = async (name, action, payload) => {
  calls.push({ name, action, payload });
  if (action === 'getSeasonRecords') {
    return { records: [{ date: 1, title: '赛事', detail: '8 支队伍 · 冠军', delta: 120 }] };
  }
  return {
    season: { seasonId: payload.seasonId || '2026Q4', displayName: '2026 Q4', status: 'active' },
    seasons: [],
    me: { nickname: '玩家', points: 120, rank: 2, totalPlayers: 2, settledMatches: 1 },
    leaderboard: [],
    leaderboardPage: { page: payload.page, pageSize: 10, totalPages: 2, totalPlayers: 2, shownPlayers: 2 },
  };
};

function makePage() {
  const page = Object.assign({
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.assign(this.data, patch); },
  }, definition);
  return page;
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

  page.onSelectTab({ currentTarget: { dataset: { tab: 'records' } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(calls[1].action, 'getSeasonRecords');
  assert.strictEqual(page.data.records.length, 1);
  assert.strictEqual(page.data.recordsLoading, false);

  await page.loadSeasonPage('2026Q4', 2);
  assert.strictEqual(calls[2].payload.includeRecords, false);
  assert.strictEqual(page.data.records.length, 1, 'changing leaderboard pages should preserve already loaded records');

  api.callFunction = originalCallFunction;
  console.log('Season points records on-demand and leaderboard pagination tests passed.');
}

main().catch((error) => {
  api.callFunction = originalCallFunction;
  console.error(error);
  process.exitCode = 1;
});
