const assert = require('assert');
const Module = require('module');
const { sha256 } = require('./core');

const currentAccountId = sha256('2026Q4:current');

const state = {
  seasonConfigs: [{ seasonId: '2026Q4', enabled: true, displayName: '2026 Q4', ruleVersion: 'points-v2' }],
  seasonPointLedger: [
    { _id: 'l1', seasonId: '2026Q4', openid: 'legacy', rank: 1, eventAt: 1 },
    { _id: 'l2', seasonId: '2026Q4', openid: 'legacy', rank: 2, eventAt: 2 },
    { _id: 'l3', seasonId: '2026Q4', openid: 'legacy', rank: 3, eventAt: 3 },
    { _id: 'l4', seasonId: '2026Q4', openid: 'legacy', rank: 5, eventAt: 4 },
  ],
  seasonAccounts: new Map([
    ['legacy-id', {
      _id: 'legacy-id', seasonId: '2026Q4', openid: 'legacy', balanceUnits: 100,
      settledMatches: 4, updatedAt: 10,
    }],
    [currentAccountId, {
      _id: currentAccountId, seasonId: '2026Q4', openid: 'current', balanceUnits: 200,
      settledMatches: 7, updatedAt: 20, honorsVersion: 1, honorsChampions: 2,
      honorsRunnersUp: 1, honorsThirds: 3,
    }],
  ]),
};
const queries = { ledger: 0, accountUpdates: 0, seasonConfigs: 0, accountCounts: 0, tieReads: 0, boardReads: [] };

const command = {
  in(values) { return { operator: 'in', values }; },
  gt(value) { return { operator: 'gt', value }; },
};

function matches(row, filter) {
  return Object.entries(filter || {}).every(([key, expected]) => {
    if (expected && expected.operator === 'in') return expected.values.includes(row[key]);
    if (expected && expected.operator === 'gt') return row[key] > expected.value;
    return row[key] === expected;
  });
}

const db = {
  command,
  collection(name) {
    let filter = {};
    let offset = 0;
    let limit = Infinity;
    const order = [];
    return {
      where(value) { filter = value || {}; return this; },
      field() { return this; },
      orderBy(key, direction) { order.push([key, direction]); return this; },
      skip(value) { offset = Number(value) || 0; return this; },
      limit(value) { limit = Number(value); return this; },
      async get() {
        if (name === 'seasonPointLedger') queries.ledger += 1;
        if (name === 'seasonConfigs') queries.seasonConfigs += 1;
        if (name === 'seasonAccounts' && typeof filter.balanceUnits === 'number' && order.some(([key]) => key === 'nickname')) {
          queries.tieReads += 1;
        }
        if (name === 'seasonAccounts' && order.some(([key]) => key === 'balanceUnits')) {
          queries.boardReads.push({ offset, limit });
        }
        const rows = name === 'seasonPointLedger'
          ? state.seasonPointLedger
          : name === 'seasonAccounts'
            ? Array.from(state.seasonAccounts.values())
            : name === 'seasonConfigs'
              ? state.seasonConfigs
            : name === 'users'
              ? [{ _id: 'current-user', _openid: 'current', openid: 'current', nickname: 'Current Player', mmr: 4000 }]
            : [];
        const selected = rows.filter((row) => matches(row, filter));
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
        if (name === 'seasonAccounts') queries.accountCounts += 1;
        return { total: Array.from(state.seasonAccounts.values()).filter((row) => matches(row, filter)).length };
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
      async update({ data }) {
        queries.accountUpdates += 1;
        for (const [id, account] of state.seasonAccounts) {
          if (matches(account, filter)) state.seasonAccounts.set(id, Object.assign({}, account, data));
        }
        return { stats: { updated: 1 } };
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

async function main() {
  const accounts = [state.seasonAccounts.get('legacy-id'), state.seasonAccounts.get(currentAccountId)];
  let honors = await _internals.getSeasonHonors('2026Q4', ['legacy', 'current'], accounts);
  assert.deepStrictEqual(honors.get('legacy'), { champions: 1, runnersUp: 1, thirds: 1 });
  assert.deepStrictEqual(honors.get('current'), { champions: 2, runnersUp: 1, thirds: 3 });
  assert.strictEqual(queries.ledger, 1, 'only legacy accounts should read the old ledger');
  assert.strictEqual(queries.accountUpdates, 1, 'legacy counts should be backfilled once');
  assert.strictEqual(state.seasonAccounts.get('legacy-id').honorsVersion, 1);
  assert.strictEqual(state.seasonAccounts.get('legacy-id').honorsChampions, 1);

  honors = await _internals.getSeasonHonors('2026Q4', ['legacy', 'current'], [
    state.seasonAccounts.get('legacy-id'), state.seasonAccounts.get(currentAccountId),
  ]);
  assert.deepStrictEqual(honors.get('legacy'), { champions: 1, runnersUp: 1, thirds: 1 });
  assert.strictEqual(queries.ledger, 1, 'backfilled accounts should use their cached honor totals');
  assert.strictEqual(queries.accountUpdates, 1);

  const rankBefore = queries.accountCounts;
  const page = await _internals.getSeasonPage('current', {
    seasonId: '2026Q4',
    page: 1,
    includeRecords: false,
  });
  assert.strictEqual(page.me.rank, 1, 'the current leaderboard page should supply the viewer rank');
  assert.strictEqual(queries.accountCounts - rankBefore, 1,
    'a viewer on the current leaderboard page should only require the player total count');
  assert.strictEqual(queries.tieReads, 0,
    'a viewer on the current leaderboard page should skip tie-block queries');

  for (let rank = 3; rank <= 64; rank += 1) {
    const openid = 'player-' + rank;
    state.seasonAccounts.set(openid, {
      _id: openid, seasonId: '2026Q4', openid, balanceUnits: 100 - rank, honorsVersion: 1,
    });
  }
  const fourthPage = await _internals.getSeasonPage('current', { seasonId: '2026Q4', page: 4, includeRecords: false });
  assert.strictEqual(fourthPage.leaderboardPage.totalPages, 7);
  assert.strictEqual(fourthPage.leaderboardPage.totalPlayers, 64);
  assert.strictEqual(fourthPage.leaderboardPage.shownPlayers, 64);
  assert.strictEqual(fourthPage.leaderboard.length, 10);
  assert.strictEqual(fourthPage.leaderboard[0].rank, 31);
  assert.strictEqual(fourthPage.leaderboard[0].player.openid, 'player-31');
  assert.strictEqual(fourthPage.me.rank, 1);

  const lastPage = await _internals.getSeasonPage('current', { seasonId: '2026Q4', page: 7, includeRecords: false });
  assert.deepStrictEqual(lastPage.leaderboard.map(({ rank }) => rank), [61, 62, 63, 64]);
  assert.deepStrictEqual(queries.boardReads.slice(-2), [{ offset: 30, limit: 10 }, { offset: 60, limit: 4 }]);

  await _internals.getSeasonConfigMap();
  await _internals.getSeasonConfigMap();
  assert.strictEqual(queries.seasonConfigs, 1, 'season configurations should be fetched in one cached query');
  console.log('Season points honors backfill, cached reads, batched config and paginated leaderboard tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
