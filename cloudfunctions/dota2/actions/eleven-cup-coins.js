const { createHash } = require('crypto');
const { cloud, db, _ } = require('../db');
const { ok, fail } = require('../utils');
const { getUser } = require('../users');
const { runTransactionWithRetry } = require('../tournament-transaction');
const { INSUFFICIENT_BALANCE, coinSettings, clientIp, buildRecharge, createCoinClient } = require('../eleven-cup-coins');
const { LEAGUE_ID, COINS_COLLECTION, RECHARGE_ORDERS_COLLECTION, DEFAULT_LEAGUE, readLeagueId, findById, findLeague } = require('../eleven-cup-store');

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

// 支持者记录采用「事务内读-改-整写」：doc.set 覆盖而不是 doc.update 局部更新。
// 云数据库 update 会把嵌套对象展开为 pending.quantity 等路径写入，
// 一旦历史数据 pending 为 null，写入必报 Cannot create field 'quantity' in element {pending: null}。
// 整写同时要求清除 pending 时删除字段（而非置 null），保证后续投入永远可写。
function withoutId(doc) {
  const { _id, ...rest } = doc;
  return rest;
}

// 将 query_order 返回的现金单映射为台账补丁；未支付（状态 0/1）返回 null，保持 created。
// status：2/3/4 已支付（代币由微信平台自动入账），5/8 退款完成，6 订单关闭。
// order_type 7 为苹果 iOS 支付，据此区分双端渠道。
function reconcileRecharge(remote) {
  const channel = remote.order_type === 7 ? 'apple' : 'wechat';
  if ([2, 3, 4].includes(remote.status)) {
    return { status: 'paid', channel, paidTime: remote.paid_time || null, updatedAt: Date.now() };
  }
  if ([5, 8].includes(remote.status)) return { status: 'refunded', channel, updatedAt: Date.now() };
  if (remote.status === 6) return { status: 'closed', channel, updatedAt: Date.now() };
  return null;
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
    if (supporter) await coins.doc(supporterId).set({ data: { ...withoutId(supporter), pending } });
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
      const next = { ...withoutId(supporter), nickname, contributedCoins: supporter.contributedCoins + order.quantity };
      if (pending) next.pending = pending;
      else delete next.pending;
      await coins.doc(supporterId).set({ data: next });
    } else if (!pending) {
      const next = withoutId(supporter);
      delete next.pending;
      await coins.doc(supporterId).set({ data: next });
    }
    await coins.doc(orderId).update({ data: { status } });
    return { status, coinPoolCount };
  });
}

module.exports = {
  async createElevenCupCoinRecharge(event) {
    if (!isQuantity(event.quantity)) return fail('请输入有效的充值数量');
    const { settings, openid, sessionKey } = await coinSession(event.code);
    const payData = buildRecharge({ ...settings, sessionKey }, event.quantity);
    const { outTradeNo } = JSON.parse(payData.signData);
    // 台账先于支付落库：iOS 退款问询、对账与客服查证都依赖此记录。
    // 落库失败会阻断下单（此时尚未扣款，用户可重试），避免出现无记录的真实支付。
    await db.collection(RECHARGE_ORDERS_COLLECTION).doc(outTradeNo).set({ data: {
      openid, quantity: event.quantity, status: 'created', channel: null, createdAt: Date.now(),
    } });
    return ok(payData);
  },

  // 充值结果查询：优先读台账，未确认的订单实时回查微信 query_order 并回写。
  // 仅订单所属用户可查；微信侧查询失败时降级返回本地状态，不影响前台展示。
  async getElevenCupCoinRechargeStatus(event) {
    const outTradeNo = String(event.outTradeNo || '');
    if (!/^EC[a-f0-9]{30}$/.test(outTradeNo)) return fail('充值订单号无效');
    const { openid, sessionKey } = await coinSession(event.code);
    const order = await findById(db, RECHARGE_ORDERS_COLLECTION, outTradeNo);
    if (!order || order.openid !== openid) return fail('充值订单不存在');
    if (order.status === 'created') {
      try {
        const patch = reconcileRecharge(await client.queryOrder({ openid, outTradeNo }, sessionKey));
        if (patch) {
          await db.collection(RECHARGE_ORDERS_COLLECTION).doc(outTradeNo).update({ data: patch });
          Object.assign(order, patch);
        }
      } catch (error) {
        console.error('eleven cup recharge query fallback', error.wechatCode || error.message);
      }
    }
    return ok({ outTradeNo, quantity: order.quantity, status: order.status, channel: order.channel || null });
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
