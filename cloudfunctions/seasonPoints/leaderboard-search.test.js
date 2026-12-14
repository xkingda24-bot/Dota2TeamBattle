/**
 * 积分榜昵称模糊搜索回归测试：
 *   1. keyword 过滤（忽略大小写、trim、正则转义、20 字限长）
 *   2. 搜索态名次仍按全榜计算，「我的名片」总人数不受筛选影响
 *   3. 名片显示昵称优先使用 users 集合里的最新资料
 *   4. 搜索态分页沿用同一筛选条件
 */
const assert = require('assert');
const Module = require('module');
const { sha256 } = require('./core');

const accountId = (openid) => sha256('2026Q4:' + openid);
const makeAccount = (openid, nickname, balanceUnits) => ({
  _id: accountId(openid), seasonId: '2026Q4', openid, nickname, balanceUnits,
  settledMatches: 1, honorsVersion: 1,
});

const state = {
  seasonConfigs: [{ seasonId: '2026Q4', enabled: true, displayName: '2026 Q4', ruleVersion: 'points-v2' }],
  seasonAccounts: new Map(),
  users: [
    // a1 结算时的昵称是 Alpha，后来改成了 AlphaNew：名片必须显示最新昵称
    { _id: 'user-a1', _openid: 'a1', openid: 'a1', nickname: 'AlphaNew', mmr: 3500 },
  ],
};
[
  makeAccount('current', 'Viewer', 400),
  makeAccount('a1', 'Alpha', 300),
  makeAccount('b1', 'beta', 200),
  makeAccount('c1', 'ALPS', 100),
  makeAccount('d1', 'gamma', 50),
].forEach((account) => state.seasonAccounts.set(account._id, account));

const command = {
  in(values) { return { operator: 'in', values }; },
  gt(value) { return { operator: 'gt', value }; },
};

function matches(row, filter) {
  return Object.entries(filter || {}).every(([key, expected]) => {
    if (expected instanceof RegExp) return expected.test(String(row[key] == null ? '' : row[key]));
    if (expected && expected.operator === 'in') return expected.values.includes(row[key]);
    if (expected && expected.operator === 'gt') return row[key] > expected.value;
    return row[key] === expected;
  });
}

const db = {
  command,
  RegExp: ({ regexp, options }) => new RegExp(regexp, options),
  collection(name) {
    let filter = {};
    let offset = 0;
    let limit = Infinity;
    const order = [];
    const rows = () => (
      name === 'seasonAccounts' ? Array.from(state.seasonAccounts.values())
        : name === 'seasonConfigs' ? state.seasonConfigs
          : name === 'users' ? state.users
            : []
    );
    return {
      where(value) { filter = value || {}; return this; },
      field() { return this; },
      orderBy(key, direction) { order.push([key, direction]); return this; },
      skip(value) { offset = Number(value) || 0; return this; },
      limit(value) { limit = Number(value); return this; },
      async get() {
        const selected = rows().filter((row) => matches(row, filter));
        if (order.length) {
          selected.sort((a, b) => {
            for (const [key, direction] of order) {
              const left = a[key] == null ? '' : a[key];
              const right = b[key] == null ? '' : b[key];
              if (left === right) continue;
              return (left < right ? -1 : 1) * (direction === 'desc' ? -1 : 1);
            }
            return 0;
          });
        }
        return { data: selected.slice(offset, offset + limit) };
      },
      async count() {
        return { total: rows().filter((row) => matches(row, filter)).length };
      },
      doc(id) {
        return {
          async get() {
            const row = state.seasonAccounts.get(id);
            if (!row) throw new Error('document not found');
            return { data: row };
          },
        };
      },
    };
  },
};

const cloud = {
  DYNAMIC_CURRENT_ENV: 'test',
  init() {},
  database: () => db,
  getWXContext: () => ({ OPENID: 'current' }),
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'wx-server-sdk') return cloud;
  return originalLoad.call(this, request, parent, isMain);
};
const { _internals } = require('./index');
Module._load = originalLoad;

const getPage = (event) => _internals.getSeasonPage('current', Object.assign({
  seasonId: '2026Q4', page: 1, includeRecords: false,
}, event));

async function main() {
  // 搜索词规范化：trim、20 字截断、非字符串容错
  assert.strictEqual(_internals.normalizeSearchKeyword('  Alpha  '), 'Alpha');
  assert.strictEqual(_internals.normalizeSearchKeyword('a'.repeat(30)), 'a'.repeat(20));
  assert.strictEqual(_internals.normalizeSearchKeyword(undefined), '');
  assert.strictEqual(_internals.normalizeSearchKeyword(null), '');

  // 不搜索：完整榜单，页内定位我的名次
  const full = await getPage();
  assert.strictEqual(full.leaderboardPage.totalPlayers, 5);
  assert.strictEqual(full.me.totalPlayers, 5);
  assert.strictEqual(full.me.rank, 1);
  assert.strictEqual(full.leaderboard[0].rank, 1);

  // 忽略大小写模糊匹配：alp 命中 Alpha 与 ALPS
  const searched = await getPage({ keyword: 'alp' });
  assert.strictEqual(searched.leaderboardPage.totalPlayers, 2, 'matched count drives search pagination');
  assert.strictEqual(searched.leaderboardPage.totalPages, 1);
  assert.strictEqual(searched.me.totalPlayers, 5, 'my card keeps the full-season player total');
  assert.strictEqual(searched.me.rank, 1, 'my rank is computed against the full board while searching');
  assert.deepStrictEqual(searched.leaderboard.map((item) => item.player.openid), ['a1', 'c1']);
  assert.deepStrictEqual(searched.leaderboard.map((item) => item.rank), [2, 4],
    'search results keep their real full-board ranks');
  assert.strictEqual(searched.leaderboard[0].player.nickname, 'AlphaNew',
    'card nickname must come from the latest user profile, not the settlement snapshot');

  // trim 后匹配单个玩家，名次仍是全榜第 3
  const trimmed = await getPage({ keyword: '  BETA  ' });
  assert.strictEqual(trimmed.leaderboardPage.totalPlayers, 1);
  assert.strictEqual(trimmed.leaderboard[0].rank, 3);

  // 正则特殊字符按字面量处理，不报错、无意外匹配
  const special = await getPage({ keyword: 'a(' });
  assert.strictEqual(special.leaderboardPage.totalPlayers, 0);
  assert.strictEqual(special.leaderboard.length, 0);
  assert.strictEqual(special.leaderboardPage.totalPages, 1);

  // 搜索态分页：新增 11 位昵称含 alp 的玩家后共 13 个匹配，第二页 3 人
  for (let i = 1; i <= 11; i += 1) {
    const openid = 'alpine-' + i;
    const account = makeAccount(openid, 'alpine-' + String(i).padStart(2, '0'), 90 - i);
    state.seasonAccounts.set(account._id, account);
  }
  const paged = await getPage({ keyword: 'alp', page: 2 });
  assert.strictEqual(paged.leaderboardPage.totalPlayers, 13);
  assert.strictEqual(paged.leaderboardPage.totalPages, 2);
  assert.strictEqual(paged.leaderboardPage.page, 2);
  assert.strictEqual(paged.leaderboard.length, 3);
  assert.deepStrictEqual(paged.leaderboard.map((item) => item.player.openid), ['alpine-9', 'alpine-10', 'alpine-11']);
  // 全榜名次：current 400 / Alpha 300 / beta 200 / ALPS 100 / alpine-i 89..79 / gamma 50
  assert.deepStrictEqual(paged.leaderboard.map((item) => item.rank), [13, 14, 15]);

  console.log('Season leaderboard nickname search, full-board ranks and latest-profile nickname tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
