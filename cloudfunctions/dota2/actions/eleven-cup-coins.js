const { createHash } = require('crypto');
const { cloud, db, _ } = require('../db');
const { ok, fail } = require('../utils');
const { getUser } = require('../users');
const { runTransactionWithRetry } = require('../tournament-transaction');
const { INSUFFICIENT_BALANCE, coinSettings, clientIp, buildRecharge, createCoinClient } = require('../eleven-cup-coins');
const { LEAGUE_ID, COINS_COLLECTION, DEFAULT_LEAGUE, readLeagueId, findById, findLeague } = require('../eleven-cup-store');

const RANKING_PAGE_SIZE = 10;

let client;

function digest(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function contributionScope(leagueId, openid) {
  return leagueId === LEAGUE_ID ? openid : leagueId + ':' + openid;
}

async function coinSession(code, leagueId = LEAGUE_ID) {
  const settings = coinSettings();
  if (!settings) throw new Error('刀币充值暂未开放');
  const context = cloud.getWXContext();
  if (!context.OPENID || context.APPID !== settings.appId) throw new Error('无法识别当前用户');
  if (typeof code !== 'string' || !code || code.length > 256) throw new Error('请重新登录后重试');
  if (!client) client = createCoinClient(settings);
  return {
    settings,
    openid: context.OPENID,
    supporterId: 'supporter_' + digest(contributionScope(leagueId, context.OPENID)),
    ip: clientIp(context),
    sessionKey: await client.getSessionKey(code, context.OPENID),
  };
}

function isQuantity(quantity) {
  return Number.isSafeInteger(quantity) && quantity > 0;
}

async function startContribution(leagueId, supporterId, orderId, pending) {
  return runTransactionWithRetry(db, async (transaction) => {
    const league = await findLeague(transaction, leagueId);
    if (!league && leagueId !== LEAGUE_ID) return { error: '联赛不存在' };
    if (league?.deletedAt) return { error: '联赛已删除' };
    const order = await findById(transaction, COINS_COLLECTION, orderId);
    const supporter = await findById(transaction, COINS_COLLECTION, supporterId);
    if (order) {
      if (order.quantity !== pending.quantity) return { error: '投入数量与原请求不同' };
      return { status: order.status };
    }
    if (supporter?.pending) return { status: 'pending', pending: supporter.pending };

    const coins = transaction.collection(COINS_COLLECTION);
    const scope = leagueId === LEAGUE_ID ? {} : { leagueId };
    const ref = transaction.collection('config').doc(leagueId);
    if (league) await ref.update({ data: { lastCoinOrderId: orderId } });
    else await ref.set({ data: { ...DEFAULT_LEAGUE, lastCoinOrderId: orderId } });
    await coins.doc(orderId).set({ data: { ...scope, quantity: pending.quantity, status: 'pending' } });
    if (supporter) await coins.doc(supporterId).update({ data: { pending } });
    else await coins.doc(supporterId).set({ data: { ...scope, pending, contributedCoins: 0 } });
    return { status: 'started' };
  });
}

async function finishContribution(leagueId, supporterId, orderId, requestId, nickname, status) {
  return runTransactionWithRetry(db, async (transaction) => {
    const order = await findById(transaction, COINS_COLLECTION, orderId);
    const supporter = await findById(transaction, COINS_COLLECTION, supporterId);
    const league = await findLeague(transaction, leagueId);
    if (!order || !supporter) throw new Error('投入订单缺失');
    if (!league && leagueId !== LEAGUE_ID) throw new Error('联赛不存在');
    let coinPoolCount = Number.isSafeInteger(league?.coinPoolCount) ? league.coinPoolCount : 0;
    if (order.status === 'counted') return { status: 'counted', coinPoolCount };

    const pending = supporter.pending?.requestId === requestId ? null : supporter.pending;
    const coins = transaction.collection(COINS_COLLECTION);
    if (status === 'counted') {
      coinPoolCount += order.quantity;
      const ref = transaction.collection('config').doc(leagueId);
      if (league) await ref.update({ data: { coinPoolCount } });
      else await ref.set({ data: { ...DEFAULT_LEAGUE, coinPoolCount } });
      await coins.doc(supporterId).update({ data: {
        nickname, contributedCoins: supporter.contributedCoins + order.quantity, pending,
      } });
    } else if (!pending) {
      await coins.doc(supporterId).update({ data: { pending: null } });
    }
    await coins.doc(orderId).update({ data: { status } });
    return { status, coinPoolCount };
  });
}

module.exports = {
  async createElevenCupCoinRecharge(event) {
    if (!isQuantity(event.quantity)) return fail('请输入有效的充值数量');
    const { settings, sessionKey } = await coinSession(event.code);
    return ok(buildRecharge({ ...settings, sessionKey }, event.quantity));
  },

  async getElevenCupCoinBalance(event) {
    const leagueId = readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const { openid, sessionKey, ip, supporterId } = await coinSession(event.code, leagueId);
    const [balance, supporter] = await Promise.all([
      client.getBalance(openid, sessionKey, ip),
      findById(db, COINS_COLLECTION, supporterId),
    ]);
    return ok({ balance, pending: supporter?.pending || null });
  },

  async contributeElevenCupCoins(event) {
    const leagueId = readLeagueId(event);
    if (!leagueId) return fail('联赛不存在');
    const { quantity, requestId } = event;
    if (!isQuantity(quantity)) return fail('请输入有效的刀币数量');
    if (typeof requestId !== 'string' || !/^[a-z0-9]{8,36}$/.test(requestId)) return fail('投入编号无效');
    const { openid, sessionKey, supporterId } = await coinSession(event.code, leagueId);
    const user = await getUser(openid);
    const nickname = String(user?.nickname || '').trim() || '匿名用户';

    const orderId = 'EC' + digest(contributionScope(leagueId, openid) + ':' + requestId).slice(0, 30);
    const pending = { quantity, requestId };
    const order = await startContribution(leagueId, supporterId, orderId, pending);
    if (order.error) return fail(order.error);
    if (order.pending) return ok({ status: 'pending', pending: order.pending });
    if (order.status === 'declined') return fail('刀币余额不足，请发起新的投入');

    try {
      // 始终使用同一个扣减单号。微信确认重复单已成功时，继续补记本地入池流水。
      if (order.status !== 'counted') {
        const remark = leagueId === LEAGUE_ID ? '支持十一杯联赛' : '支持联赛';
        await client.spend({ openid, orderId, quantity, remark }, sessionKey);
      }
    } catch (error) {
      if (error.wechatCode === INSUFFICIENT_BALANCE) {
        const result = await finishContribution(leagueId, supporterId, orderId, requestId, nickname, 'declined');
        return result.status === 'counted' ? ok(result) : fail('刀币余额不足');
      }
      console.error('eleven cup coin payment pending', error.wechatCode || error.message);
      return ok({ status: 'pending', pending });
    }
    return ok(await finishContribution(leagueId, supporterId, orderId, requestId, nickname, 'counted'));
  },

  async getElevenCupCoinRanking(event = {}) {
    const leagueId = readLeagueId(event);
    if (event.page !== undefined && (!Number.isSafeInteger(event.page) || event.page < 1)) return fail('榜单页码无效');
    if (!leagueId) return fail('联赛不存在');
    const league = await findLeague(db, leagueId);
    if (!league && leagueId !== LEAGUE_ID) return fail('联赛不存在');
    if (league?.deletedAt) return fail('联赛已删除');
    const query = db.collection(COINS_COLLECTION)
      .where({ leagueId: leagueId === LEAGUE_ID ? _.exists(false) : leagueId, contributedCoins: _.gt(0) });
    const paged = event.page !== undefined;
    const limit = paged ? RANKING_PAGE_SIZE : (event.preview === true ? 3 : 30);
    const total = paged ? (await query.count()).total : 0;
    const totalPages = Math.ceil(total / RANKING_PAGE_SIZE);
    const page = paged ? Math.min(event.page, totalPages || 1) : 1;
    const offset = (page - 1) * limit;
    const result = await query.orderBy('contributedCoins', 'desc').orderBy('_id', 'asc')
      .skip(offset).limit(limit).field({ nickname: true, contributedCoins: true }).get();
    const items = result.data.map(({ nickname, contributedCoins }, index) => ({ position: offset + index + 1, nickname, contributedCoins }));
    return ok(paged ? { items, page, totalPages } : items);
  },
};
