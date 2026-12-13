const assert = require('assert');
const { AsyncLocalStorage } = require('async_hooks');
const Module = require('module');
const coinProvider = require('./eleven-cup-coins');
const { findPopularLeague } = require('./eleven-cup-store');

const caller = new AsyncLocalStorage();
let storedLeagues = {};
let records = {};
let rechargeOrders = {};
let version = 0;
let conflicts = 0;
let spendCalls = 0;
let onPendingOrdersQuery;
let remoteOrder = { status: 1, order_type: 0 };
const balances = { supporter: 30, other: 10 };
const spent = new Map();
let loseResponse = true;
const appId = 'wx-test-app';
const cloud = { getWXContext: () => ({ APPID: appId, OPENID: caller.getStore(), CLIENTIP: '192.0.2.1' }) };
const accounting = {
  async getSessionKey(code, openid) {
    assert.strictEqual(code, 'code-' + openid);
    return 'test-session';
  },
  async getBalance(openid, sessionKey, ip) {
    assert.strictEqual(ip, '192.0.2.1');
    assert.strictEqual(sessionKey, 'test-session');
    return balances[openid] || 0;
  },
  async spend({ openid, orderId, quantity }, sessionKey) {
    assert.strictEqual(sessionKey, 'test-session');
    spendCalls += 1;
    if (spent.has(orderId)) return;
    if ((balances[openid] || 0) < quantity) {
      const insufficient = new Error('余额不足');
      insufficient.wechatCode = coinProvider.INSUFFICIENT_BALANCE;
      throw insufficient;
    }
    balances[openid] -= quantity;
    spent.set(orderId, quantity);
    if (loseResponse) {
      loseResponse = false;
      throw new Error('network response lost');
    }
  },
  async queryOrder({ openid, outTradeNo }, sessionKey) {
    assert.strictEqual(sessionKey, 'test-session');
    return { order_id: outTradeNo, ...remoteOrder };
  },
};

const clone = (data) => JSON.parse(JSON.stringify(data));

function documentCollection(source, onWrite = () => {}) {
  return {
    where(filter) {
      const rows = Object.values(source).filter((record) => Object.entries(filter).every(([key, value]) => {
        if (value === null) return record[key] == null;
        if (typeof value !== 'object') return record[key] === value;
        if ('exists' in value) return (key in record) === value.exists;
        return record[key] > value.gt;
      }));
      const sortKeys = [];
      let offset = 0;
      let limit = rows.length;
      const query = {
        orderBy(key, direction) { sortKeys.push([key, direction]); return query; },
        skip(n) { offset = n; return query; },
        limit(n) { limit = n; return query; },
        field() { return query; },
        async count() { return { total: rows.length }; },
        async get() {
          if (filter.status === 'pending' && onPendingOrdersQuery) {
            const hook = onPendingOrdersQuery;
            onPendingOrdersQuery = null;
            await hook();
          }
          rows.sort((a, b) => {
            const order = sortKeys.find(([key]) => a[key] !== b[key]);
            if (!order) return 0;
            const [key, direction] = order;
            return (a[key] > b[key] ? 1 : -1) * (direction === 'asc' ? 1 : -1);
          });
          return { data: clone(rows.slice(offset, offset + limit)) };
        },
      };
      return query;
    },
    doc(id) {
      return {
        async get() {
          if (!source[id]) throw new Error(`document.get:fail document with _id ${id} does not exist`);
          return { data: clone(source[id]) };
        },
        async set({ data }) { source[id] = clone({ _id: id, ...data }); onWrite(); },
        async update({ data }) { source[id] = clone({ ...source[id], ...data }); onWrite(); },
      };
    },
  };
}

const db = {
  collection(name) {
    if (name === 'elevenCupCoins') return documentCollection(records);
    if (name === 'coinRechargeOrders') return documentCollection(rechargeOrders);
    assert.strictEqual(name, 'config');
    return documentCollection(storedLeagues);
  },
  async runTransaction(run) {
    const startVersion = version;
    const snapshot = clone(records);
    const leagueSnapshot = clone(storedLeagues);
    let changed = false;
    const onWrite = () => { changed = true; };
    const result = await run({
      collection(name) {
        if (name === 'elevenCupCoins') return documentCollection(snapshot, onWrite);
        assert.strictEqual(name, 'config');
        return documentCollection(leagueSnapshot, onWrite);
      },
    });
    if (changed) {
      if (startVersion !== version) {
        conflicts += 1;
        throw new Error('transaction write conflict');
      }
      storedLeagues = leagueSnapshot;
      records = snapshot;
      version += 1;
    }
    return result;
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && /actions[/\\]eleven-cup(?:-coins)?\.js$/.test(parent.filename)) {
    if (request === '../db') return { cloud, db, _: { gt: (gt) => ({ gt }), exists: (exists) => ({ exists }) } };
    if (request === '../utils') return {
      getOpenId: () => caller.getStore(),
      ok: (data) => ({ success: true, data }),
      fail: (message) => ({ success: false, message }),
    };
    if (request === '../users') return { getUser: async (openid) => ({ nickname: '昵称 ' + openid }) };
    if (request === '../permissions') return { isAdmin: async (openid) => openid === 'admin' };
    if (request === '../content-security') return { checkUserText: async (_, openid, scene, name) => {
      assert.strictEqual(openid, 'admin');
      assert.strictEqual(scene, 3);
      return name === '违规名称' ? { ok: false, message: '内容包含违规信息' } : { ok: true };
    } };
    if (request === '../eleven-cup-coins') return { ...coinProvider, createCoinClient: () => accounting };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const actions = require('./actions/eleven-cup');
const coins = require('./actions/eleven-cup-coins');
Module._load = originalLoad;

const view = (openid, leagueId) => caller.run(openid, () => actions.getElevenCup({ leagueId }));
const register = (openid, role, leagueId) => caller.run(openid, () => actions.registerElevenCup({ role, openid: 'forged', leagueId }));
const cancel = (openid, leagueId) => caller.run(openid, () => actions.cancelElevenCupRegistration({ leagueId }));
const wallet = (openid, leagueId) => caller.run(openid, () => coins.getElevenCupCoinBalance({ code: 'code-' + openid, leagueId }));
const contribute = (openid, quantity, requestId, leagueId) => caller.run(openid,
  () => coins.contributeElevenCupCoins({ quantity, requestId, code: 'code-' + openid, leagueId }));

async function verifySignatures() {
  const example = '{"openid": "xxx", "user_ip": "127.0.0.1", "env": 0}';
  assert.strictEqual(coinProvider.paySignature('12345', '/xpay/query_user_balance', example),
    'c37809f27c6d7fd1837ad2500a04512b66b34fd793a39a385fade56dca89a4b5');
  const client = coinProvider.createCoinClient({ appId, appSecret: 'test-secret', appKey: 'fake-app-key' },
    async (path, query, body) => {
      if (path === '/cgi-bin/stable_token') return { access_token: 'test-token', expires_in: 7200 };
      assert.strictEqual(query.access_token, 'test-token');
      assert.strictEqual(query.pay_sig, coinProvider.paySignature('fake-app-key', path, body));
      assert.match(query.signature, /^[a-f0-9]{64}$/);
      if (path === '/xpay/currency_pay') {
        assert.deepStrictEqual(JSON.parse(body), {
          openid: 'supporter', env: 0, amount: 12, order_id: 'test-order', remark: '支持十一杯联赛',
        });
        return { errcode: 268490004 };
      }
      assert.strictEqual(path, '/xpay/query_user_balance');
      assert.deepStrictEqual(JSON.parse(body), { openid: 'supporter', env: 0, user_ip: '192.0.2.1' });
      return { errcode: 0, balance: 30 };
    });
  assert.strictEqual(await client.getBalance('supporter', 'test-session', '192.0.2.1'), 30);
  await client.spend({ openid: 'supporter', orderId: 'test-order', quantity: 12 }, 'test-session');
}

async function verifyLeaguePool() {
  const defaultLeague = { id: 'elevenCup', name: '十一杯联赛', coinPoolCount: 0 };
  const expected = { ...defaultLeague, coinPaymentsConfigured: !!coinProvider.coinSettings() };
  assert.deepStrictEqual((await view('reader')).data, expected);
  const initialList = (await caller.run('reader', () => actions.listLeagues())).data.leagues;
  assert.deepStrictEqual(initialList, [defaultLeague]);
  assert.strictEqual(storedLeagues.elevenCup, undefined);

  const legacy = {
    _id: 'elevenCup', name: defaultLeague.name, playerLimit: 96, waitlistLimit: 20, registrationOpen: true,
    ticketPoolCount: 100, prizePoolFen: 45050,
    registrations: [{ openid: 'first', nickname: '旧报名', role: 'player' }],
  };
  storedLeagues.elevenCup = clone(legacy);
  assert.deepStrictEqual((await view('reader')).data, expected);
  assert.strictEqual((await register('reader', 'player')).message, '联赛已关闭报名');
  assert.strictEqual((await cancel('first')).message, '联赛已关闭报名');
  assert.deepStrictEqual(storedLeagues.elevenCup, legacy);
}

async function verifyCoins() {
  Object.assign(process.env, {
    ELEVEN_CUP_APP_ID: appId, ELEVEN_CUP_APP_SECRET: 'test-secret',
    ELEVEN_CUP_OFFER_ID: 'test-offer', ELEVEN_CUP_APP_KEY: 'test-app-key',
  });
  const recharge = await caller.run('supporter', () =>
    coins.createElevenCupCoinRecharge({ quantity: 5, code: 'code-supporter' }));
  assert.strictEqual(recharge.success, true);
  assert.strictEqual(recharge.data.mode, 'short_series_coin');
  const payload = JSON.parse(recharge.data.signData);
  assert.strictEqual(payload.buyQuantity, 5);
  assert.match(payload.outTradeNo, /^EC[a-f0-9]{30}$/);
  assert.strictEqual(payload.productId, undefined);
  assert.strictEqual(payload.goodsPrice, undefined);

  // 充值台账：下单即落库，_id 为 outTradeNo。
  const ledger = rechargeOrders[payload.outTradeNo];
  assert.strictEqual(ledger.status, 'created');
  assert.strictEqual(ledger.openid, 'supporter');
  assert.strictEqual(ledger.quantity, 5);

  // 充值结果查询：单号格式校验与越权拦截。
  assert.strictEqual((await caller.run('supporter', () =>
    coins.getElevenCupCoinRechargeStatus({ outTradeNo: 'bad', code: 'code-supporter' }))).message, '充值订单号无效');
  assert.strictEqual((await caller.run('other', () =>
    coins.getElevenCupCoinRechargeStatus({ outTradeNo: payload.outTradeNo, code: 'code-other' }))).message, '充值订单不存在');

  // 微信侧未支付：保持 created，不回写。
  remoteOrder = { status: 1, order_type: 0 };
  const created = await caller.run('supporter', () =>
    coins.getElevenCupCoinRechargeStatus({ outTradeNo: payload.outTradeNo, code: 'code-supporter' }));
  assert.strictEqual(created.data.status, 'created');

  // Apple 支付已发货（order_type 7）：回写 paid/apple，含支付时间。
  remoteOrder = { status: 4, order_type: 7, paid_time: 1700000001 };
  const paid = await caller.run('supporter', () =>
    coins.getElevenCupCoinRechargeStatus({ outTradeNo: payload.outTradeNo, code: 'code-supporter' }));
  assert.deepStrictEqual(paid.data, { outTradeNo: payload.outTradeNo, quantity: 5, status: 'paid', channel: 'apple' });
  assert.strictEqual(rechargeOrders[payload.outTradeNo].status, 'paid');
  assert.strictEqual(rechargeOrders[payload.outTradeNo].paidTime, 1700000001);

  assert.deepStrictEqual((await wallet('supporter')).data, { balance: 30, pending: null });

  const first = await contribute('supporter', 12, 'support123');
  assert.strictEqual(first.data.status, 'pending', '微信已扣减但结果丢失');
  assert.strictEqual(balances.supporter, 18);
  assert.strictEqual((await view('supporter')).data.coinPoolCount, 0, '未确认的扣减暂不入池');
  assert.deepStrictEqual((await wallet('supporter')).data.pending, { quantity: 12, requestId: 'support123' });
  assert.deepStrictEqual((await contribute('supporter', 9, 'other1234')).data.pending, first.data.pending);
  assert.strictEqual(spendCalls, 1, '待确认时不发起第二笔扣减');
  assert.strictEqual((await contribute('supporter', 11, 'support123')).success, false);

  const retried = await Promise.all([contribute('supporter', 12, 'support123'), contribute('supporter', 12, 'support123')]);
  assert(retried.every(({ data }) => data.status === 'counted' && data.coinPoolCount === 12));
  assert.deepStrictEqual((await wallet('supporter')).data, { balance: 18, pending: null });
  assert.strictEqual(spent.size, 1);
  assert.strictEqual((await contribute('other', 30, 'balance123')).message, '刀币余额不足');
  assert.strictEqual((await wallet('other')).data.pending, null);
  assert.strictEqual((await contribute('other', 7, 'small1234')).data.coinPoolCount, 19);
  assert.deepStrictEqual((await coins.getElevenCupCoinRanking()).data, [
    { position: 1, nickname: '昵称 supporter', contributedCoins: 12 },
    { position: 2, nickname: '昵称 other', contributedCoins: 7 },
  ]);
}

async function verifyCustomLeagues() {
  const create = (openid, params) => caller.run(openid, () => actions.createLeague(params));
  const list = (openid, offset = 0) => caller.run(openid, () => actions.listLeagues({ offset }));
  const options = { name: '  春季联赛  ', requestId: 'create123' };
  assert.strictEqual((await create('reader', { ...options, isAdmin: true })).message, '只有管理员可以创建联赛');
  assert.strictEqual((await create('admin', { ...options, name: ' ' })).success, false);
  assert.strictEqual((await create('admin', { ...options, name: '联'.repeat(141) })).success, false);
  assert.strictEqual((await create('admin', { ...options, name: '违规名称' })).success, false);
  assert.deepStrictEqual((await list('reader')).data, {
    leagues: [{ id: 'elevenCup', name: '十一杯联赛', coinPoolCount: 19 }],
    canCreate: false, nextOffset: null,
  });
  assert.strictEqual((await list('admin')).data.canCreate, true);

  const conflictsBeforeCreate = conflicts;
  const [first, retry] = await Promise.all([create('admin', options), create('admin', options)]);
  assert.strictEqual(first.success, true);
  assert.deepStrictEqual(retry, first, '重复提交同一创建请求只生成一个联赛');
  const id = first.data.id;
  assert(conflicts > conflictsBeforeCreate, '并发创建会重试事务冲突');
  assert.deepStrictEqual(await create('admin', { ...options, playerLimit: 96, waitlistLimit: 20 }), first);
  const second = (await create('admin', { name: '夏季联赛', playerLimit: 96, waitlistLimit: 20, requestId: 'create456' })).data.id;
  assert.notStrictEqual(second, id);
  assert.deepStrictEqual(storedLeagues[second], {
    _id: second, name: '夏季联赛', key: 'league', coinPoolCount: 0, createdAt: storedLeagues[second].createdAt,
  });
  const publicList = (await list('reader')).data.leagues;
  assert.strictEqual(publicList.length, 3);
  assert.deepStrictEqual(publicList.find((league) => league.id === id), { id, name: '春季联赛', coinPoolCount: 0 });

  const firstLeague = (await view('reader', id)).data;
  assert.deepStrictEqual(firstLeague, { id, name: '春季联赛', coinPoolCount: 0, coinPaymentsConfigured: true });
  assert.strictEqual((await register('supporter', 'waitlist', id)).message, '联赛已关闭报名');
  assert.strictEqual((await cancel('supporter', id)).message, '联赛已关闭报名');

  const absent = 'league_' + 'f'.repeat(24);
  assert.strictEqual((await view('reader', absent)).success, false);
  const spendBefore = spendCalls;
  assert.strictEqual((await contribute('supporter', 3, 'unused123', absent)).message, '联赛不存在');
  assert.strictEqual(spendCalls, spendBefore, '联赛不存在时不能扣币');

  loseResponse = true;
  assert.strictEqual((await contribute('supporter', 5, 'support123', id)).data.status, 'pending');
  assert.deepStrictEqual((await wallet('supporter', id)).data, {
    balance: 13, pending: { quantity: 5, requestId: 'support123' },
  });
  assert.deepStrictEqual((await wallet('supporter', second)).data, { balance: 13, pending: null });
  assert.strictEqual((await contribute('supporter', 5, 'support123', id)).data.coinPoolCount, 5);
  assert.strictEqual((await contribute('supporter', 2, 'support123', second)).data.coinPoolCount, 2);
  assert.deepStrictEqual((await wallet('supporter')).data, { balance: 11, pending: null });
  assert.strictEqual((await view('supporter')).data.coinPoolCount, 19);
  assert.strictEqual((await view('supporter', id)).data.coinPoolCount, 5);
  assert.strictEqual((await view('supporter', second)).data.coinPoolCount, 2);
  const updatedList = (await list('reader')).data.leagues;
  assert.strictEqual(updatedList.find((league) => league.id === id).coinPoolCount, 5);
  assert.strictEqual(updatedList.find((league) => league.id === second).coinPoolCount, 2);
  for (const [leagueId, expected] of [[undefined, [12, 7]], [id, [5]], [second, [2]]]) {
    const ranking = await coins.getElevenCupCoinRanking({ leagueId });
    assert.deepStrictEqual(ranking.data.map(({ contributedCoins }) => contributedCoins), expected);
  }

  for (let index = 59; index >= 0; index -= 1) {
    const _id = 'ranked-' + String(index).padStart(2, '0');
    records[_id] = { _id, leagueId: id, nickname: '贡献者' + index, contributedCoins: 100 - Math.floor(index / 2) };
  }
  const preview = (await coins.getElevenCupCoinRanking({ leagueId: id, preview: true })).data;
  assert.deepStrictEqual(preview.map(({ nickname, contributedCoins }) => [nickname, contributedCoins]), [
    ['贡献者0', 100], ['贡献者1', 100], ['贡献者2', 99],
  ]);
  const firstRankPage = (await coins.getElevenCupCoinRanking({ leagueId: id, page: 1 })).data;
  assert.strictEqual(firstRankPage.totalPages, 7);
  assert.strictEqual(firstRankPage.items.length, 10);
  assert.deepStrictEqual(firstRankPage.items.slice(0, 3), preview);
  const sixthRankPage = (await coins.getElevenCupCoinRanking({ leagueId: id, page: 6 })).data;
  assert.strictEqual(sixthRankPage.page, 6);
  assert.deepStrictEqual(sixthRankPage.items.map(({ position }) => position), Array.from({ length: 10 }, (_, index) => 51 + index));
  const lastRankPage = (await coins.getElevenCupCoinRanking({ leagueId: id, page: 8 })).data;
  assert.strictEqual(lastRankPage.page, 7);
  assert.deepStrictEqual(lastRankPage.items.map(({ position, contributedCoins }) => [position, contributedCoins]), [[61, 5]]);
  assert.strictEqual((await coins.getElevenCupCoinRanking({ leagueId: id })).data.length, 30, '兼容旧版榜单调用');
  assert.strictEqual((await coins.getElevenCupCoinRanking({ leagueId: id, page: 0 })).success, false);
  assert.strictEqual((await coins.getElevenCupCoinRanking({ leagueId: second, page: 1 })).data.totalPages, 1);

  for (let index = 0; index < 20; index++) {
    const leagueId = 'league_' + index.toString(16).padStart(24, '0');
    storedLeagues[leagueId] = { _id: leagueId, key: 'league', name: '测试联赛', coinPoolCount: 0, createdAt: index };
  }
  const page1 = (await list('reader')).data;
  const page2 = (await list('reader', page1.nextOffset)).data;
  assert.strictEqual(page1.nextOffset, 20);
  assert.strictEqual(page2.nextOffset, null);
  assert.strictEqual(new Set([...page1.leagues, ...page2.leagues].map((league) => league.id)).size, 23);
}

async function verifyPopularLeague() {
  const leagues = {};
  const database = { collection: () => documentCollection(leagues) };
  assert.deepStrictEqual(await findPopularLeague(database), { id: 'elevenCup', name: '十一杯联赛' });

  leagues.elevenCup = { _id: 'elevenCup', coinPoolCount: 7 };
  leagues.older = { _id: 'older', key: 'league', name: '春季联赛', coinPoolCount: 6, createdAt: 1 };
  leagues.newer = { _id: 'newer', key: 'league', name: '周末联赛', coinPoolCount: 1, createdAt: 2 };
  leagues.unrelated = { _id: 'unrelated', coinPoolCount: 1000 };
  assert.deepStrictEqual(await findPopularLeague(database), { id: 'elevenCup', name: '十一杯联赛' });

  leagues.older.coinPoolCount = 10;
  assert.deepStrictEqual(await findPopularLeague(database), { id: 'older', name: '春季联赛' });
  leagues.newer.coinPoolCount = 10;
  assert.deepStrictEqual(await findPopularLeague(database), { id: 'newer', name: '周末联赛' });

  Object.assign(leagues.elevenCup, { coinPoolCount: 100, deletedAt: 1 });
  assert.deepStrictEqual(await findPopularLeague(database), { id: 'newer', name: '周末联赛' });
  leagues.older.deletedAt = 1;
  leagues.newer.deletedAt = 1;
  assert.strictEqual(await findPopularLeague(database), null);
}

async function verifyLeagueDeletion() {
  const options = { name: '待删除联赛', requestId: 'delete123' };
  const create = () => caller.run('admin', () => actions.createLeague(options));
  const { id } = (await create()).data;
  const remove = (openid, leagueId) => caller.run(openid, () => actions.deleteLeague({ leagueId }));
  assert.strictEqual((await remove('reader', id)).message, '只有管理员可以删除联赛');
  assert.strictEqual((await remove('admin')).message, '联赛不存在');
  assert.strictEqual((await remove('admin', 'admins')).message, '联赛不存在');

  balances.deletionTester = 25;
  loseResponse = true;
  onPendingOrdersQuery = async () => {
    const result = await contribute('deletionTester', 21, 'deletecoin123', id);
    assert.strictEqual(result.data.status, 'pending');
  };
  assert.strictEqual((await remove('admin', id)).message, '有新的刀币投入，请重试删除');
  assert.strictEqual((await view('reader', id)).success, true);
  assert.match((await remove('admin', id)).message, /仍有待确认的刀币投入/);
  assert.strictEqual((await contribute('deletionTester', 21, 'deletecoin123', id)).data.coinPoolCount, 21);
  assert.strictEqual((await findPopularLeague(db)).id, id);

  const coinRecords = clone(records);
  const spendBefore = spendCalls;
  const [removed, retry] = await Promise.all([remove('admin', id), remove('admin', id)]);
  assert.deepStrictEqual(removed, { success: true, data: { id } });
  assert.deepStrictEqual(retry, removed);
  assert.strictEqual(storedLeagues[id].deletedBy, 'admin');
  assert.deepStrictEqual(records, coinRecords);
  assert.strictEqual((await create()).message, '此创建请求对应的联赛已删除');
  assert.strictEqual((await view('reader', id)).message, '联赛已删除');
  assert.strictEqual((await coins.getElevenCupCoinRanking({ leagueId: id })).message, '联赛已删除');
  assert.strictEqual((await contribute('deletionTester', 1, 'deletecoin456', id)).message, '联赛已删除');
  assert.strictEqual(spendCalls, spendBefore);
  const list = (await caller.run('reader', () => actions.listLeagues())).data;
  assert(!list.leagues.some((league) => league.id === id));
  assert.strictEqual((await findPopularLeague(db)).id, 'elevenCup');
}

async function verifyLeagueEditing() {
  const options = { name: '周末联赛', requestId: 'editing123' };
  const { id } = (await caller.run('admin', () => actions.createLeague(options))).data;
  const edit = (openid, changes) => caller.run(openid, () => actions.updateLeague({ leagueId: id, ...changes }));

  assert.strictEqual((await edit('reader', { name: '未经授权' })).message, '只有管理员可以编辑联赛');
  assert.strictEqual((await edit('admin', { leagueId: undefined })).message, '联赛不存在');
  assert.strictEqual((await edit('admin', { name: '违规名称' })).message, '内容包含违规信息');
  assert.strictEqual((await edit('admin', { name: ' ' })).success, false);

  const registrations = [{ openid: 'first', nickname: '旧名单', role: 'player' }];
  Object.assign(storedLeagues[id], { playerLimit: 1, waitlistLimit: 0, registrationOpen: true, registrations });

  balances.editor = 6;
  assert.strictEqual((await contribute('editor', 4, 'editorcoins123', id)).data.coinPoolCount, 4);
  const ledgers = clone(records);
  const edited = await edit('admin', { name: '  周末邀请赛  ', playerLimit: 0 });
  assert.deepStrictEqual(edited.data, { id, name: '周末邀请赛', coinPoolCount: 4 });
  assert.strictEqual(storedLeagues[id].playerLimit, 1);
  assert.deepStrictEqual(storedLeagues[id].registrations, registrations);
  assert.deepStrictEqual(records, ledgers);
  assert.deepStrictEqual((await view('first', id)).data, { ...edited.data, coinPaymentsConfigured: true });

  const concurrent = await Promise.all([
    edit('admin', { name: '周末邀请赛改名' }),
    contribute('editor', 2, 'editorcoins456', id),
  ]);
  assert(concurrent.every(({ success }) => success));
  assert.strictEqual(storedLeagues[id].name, '周末邀请赛改名');
  assert.strictEqual(storedLeagues[id].coinPoolCount, 6);
  assert.strictEqual((await caller.run('admin', () => actions.deleteLeague({ leagueId: id }))).success, true);
  assert.strictEqual((await edit('admin', { name: '已下架联赛' })).message, '联赛已删除');

  const original = storedLeagues.elevenCup;
  delete storedLeagues.elevenCup;
  const builtin = await edit('admin', { leagueId: 'elevenCup', name: '十一杯邀请赛' });
  assert.deepStrictEqual(builtin.data, { id: 'elevenCup', name: '十一杯邀请赛', coinPoolCount: 0 });
  assert.strictEqual((await view('first')).data.name, '十一杯邀请赛');
  storedLeagues.elevenCup = original;
  assert.strictEqual((await edit('admin', { leagueId: 'elevenCup', name: '十一杯邀请赛' })).success, true);
  const builtinView = (await view('first')).data;
  assert.strictEqual(builtinView.coinPoolCount, 19);
  assert.strictEqual((await findPopularLeague(db)).name, '十一杯邀请赛');
}

async function verifyBuiltinLeagueDeletion() {
  const remove = (openid) => caller.run(openid, () => actions.deleteLeague({ leagueId: 'elevenCup' }));
  assert.strictEqual((await remove('reader')).message, '只有管理员可以删除联赛');

  balances.builtinSupporter = 5;
  loseResponse = true;
  onPendingOrdersQuery = async () => {
    const result = await contribute('builtinSupporter', 2, 'builtincoin123');
    assert.strictEqual(result.data.status, 'pending');
  };
  assert.strictEqual((await remove('admin')).message, '有新的刀币投入，请重试删除');
  assert.match((await remove('admin')).message, /仍有待确认的刀币投入/);
  assert.strictEqual((await contribute('builtinSupporter', 2, 'builtincoin123')).data.coinPoolCount, 21);

  const archivedRoster = clone(storedLeagues.elevenCup.registrations);
  const ledgers = clone(records);
  const callsBefore = spendCalls;
  const removed = await remove('admin');
  assert.deepStrictEqual(removed, { success: true, data: { id: 'elevenCup' } });
  assert.deepStrictEqual(await remove('admin'), removed);
  assert.deepStrictEqual(storedLeagues.elevenCup.registrations, archivedRoster);
  assert.deepStrictEqual(records, ledgers);
  assert.strictEqual(storedLeagues.elevenCup.coinPoolCount, 21);
  assert.strictEqual((await view('reader')).message, '联赛已删除');
  assert.strictEqual((await coins.getElevenCupCoinRanking()).message, '联赛已删除');
  assert.strictEqual((await contribute('builtinSupporter', 1, 'builtincoin456')).message, '联赛已删除');
  assert.strictEqual(spendCalls, callsBefore);
  assert.deepStrictEqual((await wallet('builtinSupporter')).data, { balance: 3, pending: null });

  const list = (await caller.run('reader', () => actions.listLeagues())).data.leagues;
  assert(!list.some(({ id }) => id === 'elevenCup'));
  assert.strictEqual((await findPopularLeague(db)).name, '春季联赛');

  delete storedLeagues.elevenCup;
  records.otherLeaguePending = { _id: 'otherLeaguePending', leagueId: list[0].id, status: 'pending' };
  assert.strictEqual((await remove('admin')).success, true);
  assert(storedLeagues.elevenCup.deletedAt, '默认联赛没有文档时也要记录删除状态');
  assert.strictEqual((await view('reader')).message, '联赛已删除');
}

(async () => {
  await verifySignatures();
  await verifyLeaguePool();
  await verifyCoins();
  await verifyCustomLeagues();
  await verifyPopularLeague();
  await verifyLeagueDeletion();
  await verifyLeagueEditing();
  await verifyBuiltinLeagueDeletion();
  console.log('联赛创建、改名、删除、旧报名关闭、共享余额与独立刀币池测试通过');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
