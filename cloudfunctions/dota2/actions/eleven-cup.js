const { createHash } = require('crypto');
const { cloud, db, _ } = require('../db');
const { ok, fail, getOpenId } = require('../utils');
const { isAdmin } = require('../permissions');
const { checkUserText } = require('../content-security');
const { runTransactionWithRetry } = require('../tournament-transaction');
const { coinSettings } = require('../eleven-cup-coins');
const { LEAGUE_ID, LEAGUE_KEY, COINS_COLLECTION, DEFAULT_LEAGUE, readLeagueId, findLeague } = require('../eleven-cup-store');

const PAGE_SIZE = 20;

function leagueSettings({ name }) {
  const trimmedName = typeof name === 'string' ? name.trim() : '';
  if (!trimmedName || trimmedName.length > 140) return { error: '联赛名称需为 1 至 140 个字符' };
  return { settings: { name: trimmedName } };
}

function leagueSummary(id, league) {
  const count = league?.coinPoolCount;
  return {
    id,
    name: league?.name || DEFAULT_LEAGUE.name,
    coinPoolCount: Number.isSafeInteger(count) && count >= 0 ? count : 0,
  };
}

function registrationClosed() {
  return fail('联赛已关闭报名');
}

module.exports = {
  async listLeagues(event = {}) {
    const openid = getOpenId();
    if (!openid) return fail('无法识别当前用户');
    const { offset = 0 } = event;
    if (!Number.isSafeInteger(offset) || offset < 0) return fail('联赛列表分页无效');
    const [canCreate, result, originalLeague] = await Promise.all([
      isAdmin(openid),
      db.collection('config').where({ key: LEAGUE_KEY, deletedAt: null })
        .field({ _id: true, name: true, coinPoolCount: true })
        .orderBy('createdAt', 'desc').orderBy('_id', 'desc').skip(offset).limit(PAGE_SIZE + 1).get(),
      offset === 0 ? findLeague(db, LEAGUE_ID) : null,
    ]);
    const leagues = result.data.slice(0, PAGE_SIZE).map((league) => leagueSummary(league._id, league));
    if (offset === 0 && !originalLeague?.deletedAt) {
      leagues.unshift(leagueSummary(LEAGUE_ID, originalLeague));
    }
    return ok({ leagues, canCreate, nextOffset: result.data.length > PAGE_SIZE ? offset + PAGE_SIZE : null });
  },

  async createLeague(event) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员可以创建联赛');
    const { settings, error } = leagueSettings(event);
    if (error) return fail(error);
    const { requestId } = event;
    if (typeof requestId !== 'string' || !/^[a-z0-9]{8,36}$/.test(requestId)) return fail('创建请求无效');
    const nameCheck = await checkUserText(cloud, openid, 3, settings.name);
    if (!nameCheck.ok) return fail(nameCheck.message);

    const id = 'league_' + createHash('sha256').update(openid + ':' + requestId).digest('hex').slice(0, 24);
    const league = { ...DEFAULT_LEAGUE, key: LEAGUE_KEY, ...settings, createdAt: Date.now() };
    return runTransactionWithRetry(db, async (transaction) => {
      const current = await findLeague(transaction, id);
      if (current) {
        if (current.deletedAt) return fail('此创建请求对应的联赛已删除');
        if (current.name !== settings.name) {
          return fail('联赛信息已变化，请重新提交');
        }
      } else {
        await transaction.collection('config').doc(id).set({ data: league });
      }
      return ok({ id });
    });
  },

  async updateLeague(event = {}) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员可以编辑联赛');
    const leagueId = event.leagueId && readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const { settings, error } = leagueSettings(event);
    if (error) return fail(error);
    const nameCheck = await checkUserText(cloud, openid, 3, settings.name);
    if (!nameCheck.ok) return fail(nameCheck.message);

    return runTransactionWithRetry(db, async (transaction) => {
      const current = await findLeague(transaction, leagueId);
      if (leagueId !== LEAGUE_ID && current?.key !== LEAGUE_KEY) return fail('联赛不存在');
      if (current?.deletedAt) return fail('联赛已删除');

      const league = { ...DEFAULT_LEAGUE, ...current, ...settings };
      const ref = transaction.collection('config').doc(leagueId);
      if (current) await ref.update({ data: settings });
      else await ref.set({ data: league });
      return ok(leagueSummary(leagueId, league));
    });
  },

  async deleteLeague(event = {}) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员可以删除联赛');
    const leagueId = event.leagueId && readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');

    const snapshot = await findLeague(db, leagueId);
    if (leagueId !== LEAGUE_ID && snapshot?.key !== LEAGUE_KEY) return fail('联赛不存在');
    if (snapshot?.deletedAt) return ok({ id: leagueId });

    try {
      const scope = leagueId === LEAGUE_ID ? _.exists(false) : leagueId;
      const { data } = await db.collection(COINS_COLLECTION).where({ leagueId: scope, status: 'pending' }).limit(1).get();
      if (data.length) return fail('仍有待确认的刀币投入，请在投入确认后重试删除');
    } catch (error) {
      if (error.errCode !== -502005) throw error; // 尚未创建刀币集合时没有投入记录。
    }

    return runTransactionWithRetry(db, async (transaction) => {
      const league = await findLeague(transaction, leagueId);
      if (leagueId !== LEAGUE_ID && league?.key !== LEAGUE_KEY) return fail('联赛不存在');
      if (league?.deletedAt) return ok({ id: leagueId });
      // 新投入订单会在同一个事务中更新此字段，避免漏掉查询后发起的投入。
      if (league?.lastCoinOrderId !== snapshot?.lastCoinOrderId) return fail('有新的刀币投入，请重试删除');
      const deletion = { deletedAt: Date.now(), deletedBy: openid };
      const ref = transaction.collection('config').doc(leagueId);
      if (league) await ref.update({ data: deletion });
      else await ref.set({ data: { ...DEFAULT_LEAGUE, ...deletion } });
      return ok({ id: leagueId });
    });
  },

  async getElevenCup(event = {}) {
    const openid = getOpenId();
    if (!openid) return fail('无法识别当前用户');
    const leagueId = readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const league = await findLeague(db, leagueId);
    if (league?.deletedAt) return fail('联赛已删除');
    if (!league && leagueId !== LEAGUE_ID) return fail('联赛不存在');
    return ok({ ...leagueSummary(leagueId, league), coinPaymentsConfigured: !!coinSettings() });
  },

  // 给仍在使用旧版小程序的用户返回明确提示。
  registerElevenCup: registrationClosed,
  cancelElevenCupRegistration: registrationClosed,
};
