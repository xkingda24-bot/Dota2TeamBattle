const assert = require('assert');
const Module = require('module');
const { buildPick8Bracket } = require('./bracket');
const { resolveBracket } = require('./bracket-resolve');
const { calculateStandings } = require('./standings');
const { buildPlayerStats } = require('./player-stats');

let tournament;
let version = 0;
let conflicts = 0;
const clone = (value) => JSON.parse(JSON.stringify(value));

const db = {
  async runTransaction(run) {
    const previousVersion = version;
    const snapshot = clone(tournament);
    let patch;
    const result = await run({
      collection: () => ({ doc: () => ({
        get: async () => ({ data: snapshot }),
        update: async ({ data }) => { patch = data; },
      }) }),
    });
    if (patch) {
      if (version !== previousVersion) {
        conflicts += 1;
        throw new Error('transaction write conflict');
      }
      tournament = { ...tournament, ...patch };
      version += 1;
    }
    return result;
  },
};

const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (/actions[/\\](?:bracket|tournament)\.js$/.test(parent?.filename || '')) {
    if (request === '../db') return { db, _: { set: (value) => value } };
    if (request === '../utils') return {
      ok: (data) => ({ success: true, data }),
      fail: (message) => ({ success: false, message }),
      getOpenId: () => 'manager',
    };
    if (request === '../tournaments') return {
      requireTournamentManager: async (event) => event.allowed === false ? { error: '无管理权限' } : { tournament },
      getTournamentById: async () => tournament,
      normalizeBracketType: (type) => type,
      resolveBracket,
    };
    if (request === '../permissions') return { canDeleteTournament: async () => true };
    if (request === '../users') return {};
  }
  return load.call(this, request, parent, isMain);
};
const { setMatchResult, resetMatchResult, setMatchBo } = require('./actions/bracket');
const { finishTournament } = require('./actions/tournament');
Module._load = load;

function fixture(completeSemis = true) {
  const source = Array.from({ length: 8 }, (_, index) => ({ openid: 'T' + index, name: '队伍' + index }));
  tournament = {
    _id: 'cbf-test', N: 8, bracketType: 'pick8', status: 'battle', champion: null,
    teams: source.map((team, index) => ({ captain: { openid: 'captain-' + index, nickname: team.name }, players: [] })),
    matches: buildPick8Bracket(source),
  };
  if (completeSemis) {
    for (const match of tournament.matches) {
      if (match.isChampionMatch || match.isPlacementMatch) continue;
      const resolved = resolveBracket(tournament).find((m) => m.id === match.id);
      Object.assign(match, { status: 'done', winner: resolved.teamAInfo.openid, scoreA: 1, scoreB: 0 });
    }
  }
}

const matchFor = (stage) => tournament.matches.find((m) => m.stage === stage);
const eventFor = (stage, data = {}) => ({ id: tournament._id, matchId: matchFor(stage).id, ...data });
const markUnplayed = (stage = 'P34', data = {}) => setMatchResult(eventFor(stage, { ...data, resultType: 'unplayed' }));
const playMatch = (stage, data = {}) => {
  const resolved = resolveBracket(tournament).find((m) => m.stage === stage);
  return setMatchResult(eventFor(stage, { winner: resolved.teamAInfo.openid, ...data }));
};
const reset = (stage) => resetMatchResult(eventFor(stage));
const archive = () => finishTournament({ id: tournament._id });

async function main() {
  fixture(false);
  assert.strictEqual((await markUnplayed('P34', { allowed: false })).message, '无管理权限');
  assert.match((await markUnplayed()).message, /对阵尚未完整/);
  fixture();
  assert.match((await markUnplayed('GF')).message, /只有 CBF/);
  tournament.bracketType = 'singleRank';
  assert.match((await markUnplayed()).message, /只有 CBF/);
  tournament.bracketType = 'pick8';

  assert.strictEqual((await markUnplayed()).data.finished, false);
  assert.match((await setMatchBo(eventFor('P34', { bo: 'BO3' }))).message, /不能修改赛制/);
  assert.match((await markUnplayed()).message, /已有结果/);
  const third = matchFor('P34');
  assert.deepStrictEqual([third.status, third.resultType, third.winner, third.scoreA, third.scoreB],
    ['done', 'unplayed', null, null, null]);
  assert.strictEqual((await playMatch('GF')).data.finished, true);
  const resolved = resolveBracket(tournament);
  const standings = calculateStandings(tournament, resolved, tournament.teams);
  assert(standings.complete);
  assert.deepStrictEqual(standings.items.map((entry) => entry.rank), [1, 2, 3, 3, 5, 5, 5, 5]);
  const tiedTeam = standings.items.find((entry) => entry.rank === 3);
  assert.strictEqual(tiedTeam.label, '第3-4名（并列）');
  const stats = buildPlayerStats([tournament], tiedTeam.captainOpenid);
  assert.strictEqual(stats.matches, 3, '未打的季军赛不会计入对局数');
  assert.strictEqual(stats.thirds, 1);

  const champion = tournament.champion;
  assert((await reset('P34')).success);
  assert.strictEqual(tournament.status, 'battle');
  assert.deepStrictEqual(tournament.champion, champion);
  assert.strictEqual(matchFor('P34').resultType, undefined);
  assert.match((await archive()).message, /名次赛未处理/);
  assert((await setMatchBo(eventFor('P34', { bo: 'BO3' }))).success);
  assert.strictEqual((await playMatch('P34', { scoreA: 2, scoreB: 1 })).data.finished, true);
  assert.strictEqual(matchFor('P34').scoreB, 1);
  assert.strictEqual(matchFor('P34').resultType, undefined);

  fixture();
  assert.strictEqual((await playMatch('GF')).data.finished, false);
  assert.strictEqual((await markUnplayed()).data.finished, true);
  assert((await reset('UB3')).success);
  assert.strictEqual(matchFor('P34').status, 'pending');
  assert.strictEqual(matchFor('P34').resultType, undefined);
  assert.strictEqual(matchFor('GF').status, 'pending');
  assert.strictEqual(tournament.champion, null);

  fixture();
  const results = await Promise.all([playMatch('GF'), markUnplayed()]);
  assert(results.every(({ success }) => success));
  assert(conflicts > 0, '决赛和未打结果并发时应重试冲突');
  assert.strictEqual(tournament.status, 'finished');
  assert((await archive()).success);
  assert(tournament.archivedAt);
  assert.match((await reset('P34')).message, /已归档/);
  console.log('CBF result actions passed for permissions, reporting order, correction, conflict retry and archiving.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
