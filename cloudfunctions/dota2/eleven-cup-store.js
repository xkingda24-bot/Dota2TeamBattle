const LEAGUE_ID = 'elevenCup';
const LEAGUE_KEY = 'league';
const LEAGUE_ID_PATTERN = /^league_[a-f0-9]{24}$/;
const COINS_COLLECTION = 'elevenCupCoins';
const DEFAULT_LEAGUE = {
  name: '十一杯联赛', playerLimit: 96, waitlistLimit: 20,
  registrationOpen: true, coinPoolCount: 0, registrations: [],
};

function readLeagueId({ leagueId }) {
  if (leagueId === undefined || leagueId === LEAGUE_ID) return LEAGUE_ID;
  return typeof leagueId === 'string' && LEAGUE_ID_PATTERN.test(leagueId) ? leagueId : null;
}

async function findById(database, collection, id) {
  try {
    const { data } = await database.collection(collection).doc(id).get();
    return data || null;
  } catch (error) {
    // wx-server-sdk 默认对不存在的文档抛错。其他数据库错误交给调用者处理。
    if (String(error.errMsg || error.message).includes(`document with _id ${id} does not exist`)) return null;
    throw error;
  }
}

function findLeague(database, leagueId) {
  return findById(database, 'config', leagueId);
}

async function findPopularLeague(database) {
  const fields = { _id: true, name: true, coinPoolCount: true };
  const leagues = database.collection('config');
  const [original, created] = await Promise.all([
    leagues.where({ _id: LEAGUE_ID }).field({ ...fields, deletedAt: true }).limit(1).get(),
    leagues.where({ key: LEAGUE_KEY, deletedAt: null }).orderBy('coinPoolCount', 'desc')
      .orderBy('createdAt', 'desc').orderBy('_id', 'desc').field(fields).limit(1).get(),
  ]);
  const originalLeague = original.data[0];
  const candidate = created.data[0];
  if (candidate && (originalLeague?.deletedAt || (candidate.coinPoolCount || 0) >= (originalLeague?.coinPoolCount || 0))) {
    return { id: candidate._id, name: candidate.name };
  }
  if (originalLeague?.deletedAt) return null;
  return { id: LEAGUE_ID, name: originalLeague?.name || DEFAULT_LEAGUE.name };
}

module.exports = { LEAGUE_ID, LEAGUE_KEY, COINS_COLLECTION, DEFAULT_LEAGUE, readLeagueId, findById, findLeague, findPopularLeague };
