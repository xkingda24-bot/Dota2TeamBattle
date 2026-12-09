const assert = require('assert');
const { buildBracket, buildSingleElimination, buildSingleRankBracket, buildPick8Bracket } = require('../dota2/bracket');
const { calculateStandings } = require('./standings');
const {
  SEASONS,
  getSeasonByTimestamp,
  unitsForRank,
  nextSettleRange,
  LEADERBOARD_MAX_PLAYERS,
  leaderboardWindow,
  buildSettlementPlan,
  applyLedgerEntry,
} = require('./core');

function resolveMatches(matches) {
  const byId = new Map(matches.map((match) => [match.id, match]));
  const winners = {};
  const losers = {};
  const resolveSource = (source) => {
    if (!source) return null;
    if (source.type === 'team') return { openid: source.openid, name: source.name };
    return (source.slot === 'winner' ? winners : losers)[source.matchId] || null;
  };
  return matches.map((match) => {
    const teamAInfo = resolveSource(match.teamA);
    const teamBInfo = resolveSource(match.teamB);
    const winner = teamAInfo;
    if (!winner || !teamBInfo) throw new Error('test fixture bracket did not resolve');
    winners[match.id] = winner;
    losers[match.id] = teamBInfo;
    const resolved = Object.assign({}, match, { teamAInfo, teamBInfo, winner: winner.openid, status: 'done' });
    byId.set(match.id, resolved);
    return resolved;
  });
}

function makeTournament(teamCount, singleElimination) {
  const source = Array.from({ length: teamCount }, (_, index) => ({ openid: 'T' + index, name: 'Team ' + index }));
  const matches = singleElimination ? buildSingleElimination(source) : buildBracket(source);
  const resolvedMatches = resolveMatches(matches);
  const teams = source.map((team, index) => ({
    captain: { openid: 'captain-' + index, nickname: team.name + ' captain', mmr: 5000 + index },
    players: [{ openid: 'player-' + index, nickname: team.name + ' player', mmr: 4000 + index }],
  }));
  const finalMatch = resolvedMatches.find((match) => match.isChampionMatch);
  const tournament = {
    _id: 'tournament-' + teamCount + (singleElimination ? '-single' : '-double'),
    name: 'Test Tournament',
    N: teamCount,
    status: 'finished',
    archivedAt: Date.parse('2026-11-08T12:00:00+08:00'),
    champion: finalMatch && finalMatch.teamAInfo,
    teams,
    matches,
    bracketType: singleElimination ? 'single' : 'double',
  };
  const standings = calculateStandings(tournament, resolvedMatches, teams);
  return { tournament, standings, resolvedMatches };
}

function makeSingleRankTournament(teamCount) {
  const source = Array.from({ length: teamCount }, (_, index) => ({ openid: 'T' + index, name: 'Team ' + index }));
  const matches = resolveMatches(buildSingleRankBracket(source));
  const teams = source.map((team, index) => ({
    captain: { openid: 'captain-' + index, nickname: team.name + ' captain', mmr: 5000 + index },
    players: [{ openid: 'player-' + index, nickname: team.name + ' player', mmr: 4000 + index }],
  }));
  const finalMatch = matches.find((match) => match.isChampionMatch);
  const tournament = {
    _id: 'tournament-single-rank-' + teamCount,
    name: 'Test Tournament',
    N: teamCount,
    status: 'finished',
    archivedAt: Date.parse('2026-11-08T12:00:00+08:00'),
    champion: finalMatch && finalMatch.teamAInfo,
    teams,
    matches,
    bracketType: 'singleRank',
  };
  const standings = calculateStandings(tournament, matches, teams);
  return { tournament, standings, resolvedMatches: matches };
}

function makePick8Tournament() {
  const source = Array.from({ length: 8 }, (_, index) => ({ openid: 'T' + index, name: 'Team ' + index }));
  const matches = resolveMatches(buildPick8Bracket(source));
  const teams = source.map((team, index) => ({
    captain: { openid: 'captain-' + index, nickname: team.name + ' captain', mmr: 5000 + index },
    players: [{ openid: 'player-' + index, nickname: team.name + ' player', mmr: 4000 + index }],
  }));
  const finalMatch = matches.find((match) => match.isChampionMatch);
  const tournament = {
    _id: 'tournament-pick8',
    name: 'Test Tournament',
    N: 8,
    status: 'finished',
    archivedAt: Date.parse('2026-11-08T12:00:00+08:00'),
    champion: finalMatch && finalMatch.teamAInfo,
    teams,
    matches: matches.map((match) => Object.assign({}, match)),
    bracketType: 'pick8',
  };
  const standings = calculateStandings(tournament, matches, teams);
  return { tournament, standings, resolvedMatches: matches };
}

function createFakeDb() {
  const state = { seasonPointLedger: new Map(), seasonAccounts: new Map() };
  return {
    state,
    async runTransaction(callback) {
      const transaction = {
        collection(name) {
          return {
            doc(id) {
              return {
                async get() {
                  const value = state[name].get(id);
                  if (!value) {
                    const error = new Error('document not found');
                    error.errCode = 'DATABASE_DOCUMENT_NOT_EXIST';
                    throw error;
                  }
                  return { data: Object.assign({}, value) };
                },
                async set({ data }) { state[name].set(id, Object.assign({}, data)); },
                async update({ data }) { state[name].set(id, Object.assign({}, state[name].get(id), data)); },
              };
            },
          };
        },
      };
      return callback(transaction);
    },
  };
}

async function main() {
  assert.strictEqual(SEASONS.length, 4);
  assert.strictEqual(getSeasonByTimestamp(SEASONS[0].startAt).seasonId, '2026Q1');
  assert.strictEqual(getSeasonByTimestamp(SEASONS[0].endAt).seasonId, '2026Q2');
  assert.strictEqual(getSeasonByTimestamp(SEASONS[3].endAt), null);

  // points-v2：表值即分数，全员正分，单场合计按队伍数固定
  // （2 队 50 / 4 队 125 / 6 队 230 / 8 队 340 / 16 队 710；这里每队 2 条流水，所以净额 ×2）
  const doubleNetUnits = { 2: 100, 4: 250, 6: 460, 8: 680, 16: 1420 };
  for (const teamCount of [2, 4, 6, 8, 16]) {
    const planData = makeTournament(teamCount, false);
    const plan = buildSettlementPlan(planData.tournament, planData.standings, { now: 100 });
    assert.strictEqual(plan.seasonId, '2026Q4');
    assert.strictEqual(plan.teamCount, teamCount);
    assert.strictEqual(plan.participantCount, teamCount * 2);
    assert.strictEqual(plan.expectedNetUnits, doubleNetUnits[teamCount], teamCount + ' 队单场合计应为固定正数');
    assert.strictEqual(plan.entries.reduce((sum, entry) => sum + entry.deltaUnits, 0), doubleNetUnits[teamCount]);
    assert(plan.entries.every((entry) => entry.deltaUnits > 0), teamCount + ' 队每条流水都必须是正分');
  }

  const fourTeamSingle = makeTournament(4, true);
  const singlePlan = buildSettlementPlan(fourTeamSingle.tournament, fourTeamSingle.standings);
  assert.strictEqual(singlePlan.entries.filter((entry) => entry.rank === 3 || entry.rank === 4).length, 4);
  assert(singlePlan.entries.filter((entry) => entry.rank === 3 || entry.rank === 4).every((entry) => entry.deltaUnits === 15));
  assert.strictEqual(unitsForRank(2, 1), 30);
  assert.strictEqual(unitsForRank(2, 2), 20);
  assert.strictEqual(unitsForRank(2, 3), null);
  assert.strictEqual(unitsForRank(6, 1), 90);
  assert.strictEqual(unitsForRank(6, 2), 50);
  assert.strictEqual(unitsForRank(6, 3), 30);
  assert.strictEqual(unitsForRank(6, 4), 30);
  assert.strictEqual(unitsForRank(6, 5), 15);
  assert.strictEqual(unitsForRank(6, 6), 15);
  assert.strictEqual(unitsForRank(8, 4), 45);
  assert.strictEqual(unitsForRank(16, 3), 75);
  assert.strictEqual(unitsForRank(16, 5), 20);

  const invalidRankData = makeTournament(4, false);
  const duplicateChampionRank = Object.assign({}, invalidRankData.standings, {
    items: invalidRankData.standings.items.map((item, index) => Object.assign({}, item, { rank: index < 2 ? 1 : item.rank })),
  });
  assert.throws(() => buildSettlementPlan(invalidRankData.tournament, duplicateChampionRank), (error) => {
    assert.strictEqual(error.code, 'INVALID_STANDINGS');
    return true;
  });
  const mismatchedChampion = Object.assign({}, invalidRankData.tournament, { champion: { openid: 'not-the-winner' } });
  assert.throws(() => buildSettlementPlan(mismatchedChampion, invalidRankData.standings), (error) => {
    assert.strictEqual(error.code, 'INVALID_STANDINGS');
    return true;
  });
  const nullableMmrStandings = Object.assign({}, invalidRankData.standings, {
    items: invalidRankData.standings.items.map((item, itemIndex) => itemIndex === 0
      ? Object.assign({}, item, { members: item.members.map((member, memberIndex) => memberIndex === 0 ? Object.assign({}, member, { mmr: null }) : member) })
      : item),
  });
  const nullableMmrPlan = buildSettlementPlan(invalidRankData.tournament, nullableMmrStandings);
  assert.strictEqual(nullableMmrPlan.entries.find((entry) => entry.openid === 'captain-0').mmr, null);

  const unsupported = makeTournament(5, false);
  assert.throws(() => buildSettlementPlan(unsupported.tournament, unsupported.standings), (error) => {
    assert.match(error.message, /仅支持 2、4、6、8、16/);
    assert.strictEqual(error.code, 'UNSUPPORTED_TEAM_COUNT');
    return true;
  });

  const unevenData = makeTournament(4, false);
  unevenData.tournament.teams[0].players = [];
  const unevenStandings = calculateStandings(unevenData.tournament, unevenData.resolvedMatches, unevenData.tournament.teams);
  assert.throws(() => buildSettlementPlan(unevenData.tournament, unevenStandings), (error) => {
    assert.match(error.message, /参赛人数不一致/);
    assert.strictEqual(error.code, 'ROSTER_MISMATCH');
    return true;
  });

  // 单败排位赛分表：3/4/5/6 名各自独立，全员正分，单场合计固定
  assert.strictEqual(unitsForRank(8, 3, 'singleRank'), 55);
  assert.strictEqual(unitsForRank(8, 4, 'singleRank'), 40);
  assert.strictEqual(unitsForRank(8, 5, 'singleRank'), 25);
  assert.strictEqual(unitsForRank(8, 6, 'singleRank'), 15);
  assert.strictEqual(unitsForRank(16, 9, 'singleRank'), 20);
  assert.strictEqual(unitsForRank(16, 10, 'singleRank'), 10);
  // 双败 / 单败仍走原来的四档表，不受新赛制影响
  assert.strictEqual(unitsForRank(8, 3, 'double'), 45);
  assert.strictEqual(unitsForRank(8, 4, 'single'), 45);

  const singleRankExpectedUnits = {
    2: { 1: 30, 2: 20 },
    4: { 1: 60, 2: 35, 3: 25, 4: 15 },
    6: { 1: 90, 2: 55, 3: 40, 4: 30, 5: 20, 6: 15 },
    8: { 1: 120, 2: 75, 3: 55, 4: 40, 5: 25, 6: 15 },
    16: { 1: 200, 2: 125, 3: 90, 4: 65, 5: 45, 6: 30, 9: 20, 10: 10 },
  };
  const singleRankNetUnits = { 2: 100, 4: 270, 6: 500, 8: 740, 16: 1500 };
  Object.keys(singleRankExpectedUnits).forEach((key) => {
    const teamCount = Number(key);
    const data = makeSingleRankTournament(teamCount);
    if (teamCount !== 6) assert(data.standings.complete, teamCount + ' 队单败排位赛应能算完整名次');
    // 6 队既有排位赛程含轮空，不能自动产生完整名次；这里构造完整名次，单独验证新增积分映射。
    const standings = teamCount === 6 ? {
      complete: true,
      items: data.standings.items.slice().sort((a, b) => a.teamId.localeCompare(b.teamId)).map((item, index) => Object.assign({}, item, {
        rank: index + 1,
        label: index === 0 ? '冠军' : index === 1 ? '亚军' : '第' + (index + 1) + '名',
      })),
    } : data.standings;
    const plan = buildSettlementPlan(data.tournament, standings, { now: 100 });
    assert.strictEqual(plan.expectedNetUnits, singleRankNetUnits[teamCount], teamCount + ' 队单败排位赛合计应为固定正数');
    assert(plan.entries.every((entry) => entry.deltaUnits > 0), teamCount + ' 队单败排位赛每条流水都必须是正分');
    // 每队 1 名队长 + 1 名队员 → 每条名次各 2 条流水，且同一名次的分值必须一致
    const unitsByRank = {};
    plan.entries.forEach((entry) => {
      assert.strictEqual(
        unitsByRank[entry.rank] === undefined ? entry.deltaUnits : unitsByRank[entry.rank],
        entry.deltaUnits,
        teamCount + ' 队第' + entry.rank + '名分值不一致'
      );
      unitsByRank[entry.rank] = entry.deltaUnits;
    });
    assert.deepStrictEqual(unitsByRank, singleRankExpectedUnits[teamCount], teamCount + ' 队单败排位赛分值不符合约定表');
    assert.strictEqual(plan.entries.length, teamCount * 2);
  });

  // 8 队挑选赛：固定交叉的第二轮把 8 队收成 4 队，四队并列第 5-8 名，单场合计 400
  assert.strictEqual(unitsForRank(8, 1, 'pick8'), 130);
  assert.strictEqual(unitsForRank(8, 2, 'pick8'), 85);
  assert.strictEqual(unitsForRank(8, 3, 'pick8'), 60);
  assert.strictEqual(unitsForRank(8, 4, 'pick8'), 45);
  assert.strictEqual(unitsForRank(8, 5, 'pick8'), 20);
  assert.strictEqual(unitsForRank(8, 6, 'pick8'), null, '第 5-8 名四位并列，统一按第 5 名计分');
  const pick8Data = makePick8Tournament();
  assert(pick8Data.standings.complete, '8 队挑选赛应能算完整名次');
  const pick8Ranks = pick8Data.standings.items.map((item) => item.rank).sort((a, b) => a - b);
  assert.deepStrictEqual(pick8Ranks, [1, 2, 3, 4, 5, 5, 5, 5]);
  const pick8Plan = buildSettlementPlan(pick8Data.tournament, pick8Data.standings, { now: 100 });
  assert.strictEqual(pick8Plan.expectedNetUnits, 800, '8 队挑选赛单场合计应按每队 2 条流水 × 400');
  assert(pick8Plan.entries.every((item) => item.deltaUnits > 0), '8 队挑选赛每条流水都必须是正分');
  const pick8ByRank = {};
  pick8Plan.entries.forEach((item) => { pick8ByRank[item.rank] = item.deltaUnits; });
  assert.deepStrictEqual(pick8ByRank, { 1: 130, 2: 85, 3: 60, 4: 45, 5: 20 });

  const db = createFakeDb();
  const entry = {    entryId: 'ledger-1', seasonId: '2026Q4', openid: 'player-1', deltaUnits: 90, rank: 1,
    nickname: 'Player', mmr: 4000,
  };
  assert.deepStrictEqual(await applyLedgerEntry(db, entry, 'account-1'), { applied: true, duplicate: false });
  assert.deepStrictEqual(await applyLedgerEntry(db, entry, 'account-1'), { applied: false, duplicate: true });
  assert.strictEqual(db.state.seasonAccounts.get('account-1').balanceUnits, 90);
  assert.strictEqual(db.state.seasonAccounts.get('account-1').settledMatches, 1);
  assert.strictEqual(db.state.seasonAccounts.get('account-1').honorsVersion, 1);
  assert.strictEqual(db.state.seasonAccounts.get('account-1').honorsChampions, 1);
  assert.strictEqual(db.state.seasonAccounts.get('account-1').honorsRunnersUp, 0);
  assert.strictEqual(db.state.seasonPointLedger.size, 1);

  await applyLedgerEntry(db, Object.assign({}, entry, { entryId: 'ledger-2', rank: 2 }), 'account-1');
  assert.strictEqual(db.state.seasonAccounts.get('account-1').honorsChampions, 1);
  assert.strictEqual(db.state.seasonAccounts.get('account-1').honorsRunnersUp, 1);
  assert.strictEqual(db.state.seasonAccounts.get('account-1').settledMatches, 2);

  db.state.seasonAccounts.set('legacy-account', {
    seasonId: '2026Q4',
    openid: 'legacy-player',
    balanceUnits: 120,
    settledMatches: 2,
  });
  await applyLedgerEntry(db, Object.assign({}, entry, {
    entryId: 'ledger-legacy',
    openid: 'legacy-player',
    rank: 3,
  }), 'legacy-account');
  assert.strictEqual(db.state.seasonAccounts.get('legacy-account').honorsVersion, 0,
    'old accounts must keep using their ledger totals until they are backfilled');
  assert.strictEqual(db.state.seasonAccounts.get('legacy-account').honorsThirds, 0,
    'a new result must not replace a legacy total with a partial honors count');

  // 分批结算区间：32 人、每批 6 条 → 6 次写完，最后一批越界自动收敛
  assert.deepStrictEqual(nextSettleRange(32, 0, 6), { start: 0, end: 6, done: false });
  assert.deepStrictEqual(nextSettleRange(32, 6, 6), { start: 6, end: 12, done: false });
  assert.deepStrictEqual(nextSettleRange(32, 30, 6), { start: 30, end: 32, done: false });
  assert.deepStrictEqual(nextSettleRange(32, 32, 6), { start: 32, end: 32, done: true });
  assert.deepStrictEqual(nextSettleRange(0, 0, 6), { start: 0, end: 0, done: true });
  assert.deepStrictEqual(nextSettleRange(32, 40, 6), { start: 32, end: 32, done: true });
  assert.deepStrictEqual(nextSettleRange(32, 5, 0), { start: 5, end: 6, done: false });
  assert.deepStrictEqual(nextSettleRange(32, 33, 6), { start: 32, end: 32, done: true });

  // 积分榜分页窗口：本赛季 80 人只公布前 30 名（3 页），更靠后的页一律收敛到最后一页
  assert.strictEqual(LEADERBOARD_MAX_PLAYERS, 30);
  assert.deepStrictEqual(leaderboardWindow(80, 1, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 80, shownPlayers: 30, totalPages: 3, page: 1, skip: 0, limit: 10 });
  assert.deepStrictEqual(leaderboardWindow(80, 3, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 80, shownPlayers: 30, totalPages: 3, page: 3, skip: 20, limit: 10 });
  assert.deepStrictEqual(leaderboardWindow(80, 9, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 80, shownPlayers: 30, totalPages: 3, page: 3, skip: 20, limit: 10 });
  // 不足 30 人时页数按真实人数收敛，最后一页只取剩下的名次
  assert.deepStrictEqual(leaderboardWindow(25, 3, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 25, shownPlayers: 25, totalPages: 3, page: 3, skip: 20, limit: 5 });
  assert.deepStrictEqual(leaderboardWindow(21, 3, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 21, shownPlayers: 21, totalPages: 3, page: 3, skip: 20, limit: 1 });
  assert.deepStrictEqual(leaderboardWindow(30, 1, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 30, shownPlayers: 30, totalPages: 3, page: 1, skip: 0, limit: 10 });
  assert.deepStrictEqual(leaderboardWindow(31, 4, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 31, shownPlayers: 30, totalPages: 3, page: 3, skip: 20, limit: 10 });
  // 空赛季不查库（limit=0），页码仍是第 1 页
  assert.deepStrictEqual(leaderboardWindow(0, 3, 10, LEADERBOARD_MAX_PLAYERS),
    { totalPlayers: 0, shownPlayers: 0, totalPages: 1, page: 1, skip: 0, limit: 0 });
  // 非法入参：page 非数字、pageSize 缺失、上限缺失时回落到默认
  assert.deepStrictEqual(leaderboardWindow(80, 'x', 0, 0),
    { totalPlayers: 80, shownPlayers: 30, totalPages: 30, page: 1, skip: 0, limit: 1 });
  console.log('Season points core tests passed for quarter boundaries, 2/4/6/8/16-team all-positive scoring, roster validation, idempotent ledger writes, resumable settle ranges, and the 30-player leaderboard window.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
