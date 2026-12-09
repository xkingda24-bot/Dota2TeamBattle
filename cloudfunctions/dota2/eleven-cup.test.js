const assert = require('assert');
const { AsyncLocalStorage } = require('async_hooks');
const Module = require('module');
const coinProvider = require('./eleven-cup-coins');
const { findPopularLeague } = require('./eleven-cup-store');

const caller = new AsyncLocalStorage();
let storedLeagues = {};
let records = {};
let version = 0;
let conflicts = 0;
let spendCalls = 0;
let onPendingOrdersQuery;
const balances = { supporter: 30, other: 10 };
const spent = new Map();
let loseResponse = true;
const appId = 'wx-test-app';
const cloud = { getWXContext: () => ({ APPID: appId, OPENID: caller.getStore(), CLIENTIP: '192.0.2.1' }) };
const memberProfiles = {
  first: { nickname: '新昵称', mmr: 4200, roles: [2], signature: '测试签名', cardStyle: { background: 'forest' } },
};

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
  if (parent && /actions[/\\](?:eleven-cup(?:-coins)?|bootstrap)\.js$/.test(parent.filename)) {
    if (request === '../db') return { cloud, db, _: { gt: (gt) => ({ gt }), exists: (exists) => ({ exists }) } };
    if (request === '../utils') return {
      getOpenId: () => caller.getStore(),
      ok: (data) => ({ success: true, data }),
      fail: (message) => ({ success: false, message }),
    };
    if (request === '../users') return {
      getUser: async (openid) => openid === 'no-profile' ? null : { nickname: '昵称 ' + openid, ...memberProfiles[openid] },
      getUsersByOpenids: async (openids) => Object.fromEntries(openids.map((openid) => [openid, memberProfiles[openid]])),
    };
    if (request === '../permissions') return {
      isAdmin: async (openid) => openid === 'admin',
      isSuper: async (openid) => openid === 'admin',
      getAdminsConfig: async () => ({ superAdmin: 'admin', admins: [] }),
    };
    if (request === '../content-security') return { checkUserText: async (_, openid, scene, name) => {
      assert.strictEqual(openid, 'admin');
      assert.strictEqual(scene, 3);
      return name === '违规名称' ? { ok: false, message: '内容包含违规信息' } : { ok: true };
    } };
    if (request === '../blacklist') return {
      getActiveBlacklistRecord: async (_, openid) => openid === 'banned' ? {} : null,
      banNotice: () => '正在禁赛中',
    };
    if (request === '../eleven-cup-coins') return { ...coinProvider, createCoinClient: () => accounting };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const actions = require('./actions/eleven-cup');
const coins = require('./actions/eleven-cup-coins');
const staff = require('./actions/bootstrap');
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

async function verifyRegistration() {
  const empty = (await view('reader')).data;
  assert.strictEqual(empty.coinPoolCount, 0);
  assert.strictEqual(empty.registrationOpen, true);
  assert.deepStrictEqual(empty.groups.map(({ limit, roster }) => [limit, roster.length]), [[96, 0], [20, 0]]);
  const initialList = (await caller.run('reader', () => actions.listLeagues())).data.leagues;
  assert.deepStrictEqual(initialList, [{
    id: 'elevenCup', name: '十一杯联赛', playerLimit: 96, waitlistLimit: 20, playerFilled: 0, waitlistFilled: 0,
  }]);
  assert.strictEqual((await register('', 'player')).success, false);
  assert.strictEqual((await register('reader', 'captain')).success, false);
  assert.strictEqual((await register('no-profile', 'player')).success, false);
  assert.strictEqual((await register('banned', 'player')).success, false);
  assert.strictEqual(storedLeagues.elevenCup, undefined);

  const firstSignups = await Promise.all([register('first', 'player'), register('second', 'waitlist')]);
  assert(firstSignups.every(({ success }) => success), '没有刀币仍可报名');
  assert.strictEqual(conflicts, 1);
  assert.strictEqual((await register('first', 'waitlist')).success, false);
  const publicView = (await view('first')).data;
  assert.strictEqual(publicView.myRole, 'player');
  assert.strictEqual(publicView.coinPoolCount, 0, '报名不进入代币池');
  const [rosterEntry] = publicView.groups[0].roster;
  assert.strictEqual(rosterEntry.position, 1);
  assert.strictEqual(rosterEntry.nickname, '新昵称');
  assert.strictEqual(rosterEntry.player.openid, 'first');
  assert.strictEqual(rosterEntry.player.mmr, 4200);
  assert.deepStrictEqual(rosterEntry.player.roles, [2]);
  assert.strictEqual(rosterEntry.player.signature, '测试签名');
  assert.strictEqual(rosterEntry.player.cardStyle.background, 'forest');
  assert.strictEqual(publicView.groups[1].roster[0].player.nickname, '昵称 second');

  memberProfiles.first = { ...memberProfiles.first, mmr: 4500, signature: '更新签名', cardStyle: { background: 'moon' } };
  memberProfiles.second = { nickname: '新昵称', mmr: 3600, roles: [4, 5], signature: '替补签名' };
  const refreshed = (await view('reader')).data;
  const [player, waitlist] = refreshed.groups.map(({ roster }) => roster[0].player);
  assert.deepStrictEqual([player.openid, player.mmr, player.signature, player.cardStyle.background], ['first', 4500, '更新签名', 'moon']);
  assert.deepStrictEqual([waitlist.openid, waitlist.nickname, waitlist.mmr, waitlist.roles, waitlist.signature],
    ['second', '新昵称', 3600, [4, 5], '替补签名']);
  for (const card of [player, waitlist]) {
    const mine = await caller.run(card.openid, () => staff.getStaff());
    assert.deepStrictEqual(mine.data.playerCard, card, '自己的名片与联赛报名名片完全一致');
  }

  storedLeagues.elevenCup.registrations.push(
    ...Array.from({ length: 94 }, (_, index) => ({ openid: 'p' + index, nickname: '队员', role: 'player' })),
    ...Array.from({ length: 18 }, (_, index) => ({ openid: 'w' + index, nickname: '替补', role: 'waitlist' })),
  );
  const applicants = ['playerA', 'playerB', 'playerC'];
  const attempts = await Promise.all(applicants.map((openid) => register(openid, 'player')));
  const admitted = attempts.filter(({ success }) => success);
  assert.deepStrictEqual(admitted.map(({ data }) => data.myRole).sort(), ['player', 'waitlist']);
  assert.strictEqual(attempts.find(({ success }) => !success).message, '队员名额已满，替补也已满');
  const substitute = applicants[attempts.findIndex(({ data }) => data?.auto)];
  assert.strictEqual((await register(substitute, 'player')).data.myRole, 'waitlist', '重试自动加入替补不重复占位');
  assert.strictEqual((await register('extra', 'waitlist')).message, '替补名额已满');
  assert.strictEqual((await cancel('first')).data.groups[0].roster.length, 95);
  assert.strictEqual((await register('replacement', 'player')).data.groups[0].roster.length, 96);

  storedLeagues.elevenCup = {
    _id: 'elevenCup', registrationOpen: false, ticketPoolCount: 100, prizePoolFen: 45050,
    registrations: storedLeagues.elevenCup.registrations,
  };
  const legacy = (await view('reader')).data;
  assert.strictEqual(legacy.coinPoolCount, 0, '历史票券不折算成刀币');
  assert.strictEqual(legacy.prizePoolFen, 45050);
  assert.strictEqual((await cancel('second')).message, '联赛报名已截止');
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
  const options = { name: '  春季联赛  ', playerLimit: 2, waitlistLimit: 0, requestId: 'create123' };
  assert.strictEqual((await create('reader', { ...options, isAdmin: true })).message, '只有管理员可以创建联赛');
  assert.strictEqual((await create('admin', { ...options, waitlistLimit: -1 })).success, false);
  assert.strictEqual((await create('admin', { ...options, playerLimit: 0 })).success, false);
  assert.strictEqual((await create('admin', { ...options, name: '违规名称' })).success, false);
  assert.deepStrictEqual((await list('reader')).data, {
    leagues: [{ id: 'elevenCup', name: '十一杯联赛', playerLimit: 96, waitlistLimit: 20, playerFilled: 96, waitlistFilled: 20 }],
    canCreate: false, nextOffset: null,
  });
  assert.strictEqual((await list('admin')).data.canCreate, true);

  const [first, retry] = await Promise.all([create('admin', options), create('admin', options)]);
  assert.strictEqual(first.success, true);
  assert.deepStrictEqual(retry, first, '重复提交同一创建请求只生成一个联赛');
  const id = first.data.id;
  const second = (await create('admin', { ...options, name: '夏季联赛', waitlistLimit: 1, requestId: 'create456' })).data.id;
  assert.notStrictEqual(second, id);
  const publicList = (await list('reader')).data.leagues;
  assert.strictEqual(publicList.length, 3);
  assert.deepStrictEqual(publicList.find((league) => league.id === id), {
    id, name: '春季联赛', playerLimit: 2, waitlistLimit: 0, playerFilled: 0, waitlistFilled: 0,
  });

  const firstLeague = (await view('reader', id)).data;
  assert.strictEqual(firstLeague.name, '春季联赛');
  assert.deepStrictEqual(firstLeague.groups.map(({ limit }) => limit), [2, 0]);
  assert.strictEqual((await register('supporter', 'waitlist', id)).message, '替补名额已满');
  assert.strictEqual((await register('banned', 'player', id)).message, '正在禁赛中');
  assert.strictEqual((await register('supporter', 'player', id)).success, true);
  assert.strictEqual((await register('supporter', 'waitlist', second)).success, true);
  const attempts = await Promise.all([register('reader', 'player', id), register('other', 'player', id)]);
  assert.strictEqual(attempts.filter(({ success }) => success).length, 1);
  const progress = (await list('reader')).data.leagues;
  assert.strictEqual(progress.find((league) => league.id === id).playerFilled, 2);
  assert.strictEqual(progress.find((league) => league.id === second).waitlistFilled, 1);
  assert.strictEqual((await cancel('supporter', second)).data.myRole, '');
  assert.strictEqual((await list('reader')).data.leagues.find((league) => league.id === second).waitlistFilled, 0);
  assert.strictEqual((await view('supporter', id)).data.myRole, 'player');
  assert.strictEqual((await view('supporter')).data.groups[0].roster.length, 96);

  const absent = 'league_' + 'f'.repeat(24);
  assert.strictEqual((await view('reader', absent)).success, false);
  assert.strictEqual((await register('reader', 'player', 'admins')).success, false);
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
    storedLeagues[leagueId] = { _id: leagueId, key: 'league', name: '测试联赛', playerLimit: 1, waitlistLimit: 0, coinPoolCount: 0, createdAt: index };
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
  const options = { name: '待删除联赛', playerLimit: 96, waitlistLimit: 20, requestId: 'delete123' };
  const create = () => caller.run('admin', () => actions.createLeague(options));
  const { id } = (await create()).data;
  const remove = (openid, leagueId) => caller.run(openid, () => actions.deleteLeague({ leagueId }));
  assert.strictEqual((await remove('reader', id)).message, '只有管理员可以删除联赛');
  assert.strictEqual((await remove('admin')).message, '联赛不存在');
  assert.strictEqual((await remove('admin', 'admins')).message, '联赛不存在');
  assert.strictEqual((await register('reader', 'player', id)).success, true);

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

  const registrations = clone(storedLeagues[id].registrations);
  const coinRecords = clone(records);
  const spendBefore = spendCalls;
  const [removed, retry] = await Promise.all([remove('admin', id), remove('admin', id)]);
  assert.deepStrictEqual(removed, { success: true, data: { id } });
  assert.deepStrictEqual(retry, removed);
  assert.strictEqual(storedLeagues[id].deletedBy, 'admin');
  assert.deepStrictEqual(storedLeagues[id].registrations, registrations);
  assert.deepStrictEqual(records, coinRecords);
  assert.strictEqual((await create()).message, '此创建请求对应的联赛已删除');
  assert.strictEqual((await view('reader', id)).message, '联赛已删除');
  assert.strictEqual((await register('reader', 'player', id)).message, '联赛已删除');
  assert.strictEqual((await cancel('reader', id)).message, '联赛已删除');
  assert.strictEqual((await coins.getElevenCupCoinRanking({ leagueId: id })).message, '联赛已删除');
  assert.strictEqual((await contribute('deletionTester', 1, 'deletecoin456', id)).message, '联赛已删除');
  assert.strictEqual(spendCalls, spendBefore);
  const list = (await caller.run('reader', () => actions.listLeagues())).data;
  assert(!list.leagues.some((league) => league.id === id));
  assert.strictEqual((await findPopularLeague(db)).id, 'elevenCup');
}

async function verifyLeagueEditing() {
  const options = { name: '周末联赛', playerLimit: 2, waitlistLimit: 1, requestId: 'editing123' };
  const { id } = (await caller.run('admin', () => actions.createLeague(options))).data;
  const edit = (openid, changes) => caller.run(openid, () => actions.updateLeague({ ...options, leagueId: id, ...changes }));

  assert.strictEqual((await edit('reader', { name: '未经授权' })).message, '只有管理员可以编辑联赛');
  assert.strictEqual((await edit('admin', { leagueId: undefined })).message, '联赛不存在');
  assert.strictEqual((await edit('admin', { name: '违规名称' })).message, '内容包含违规信息');
  assert.strictEqual((await edit('admin', { playerLimit: 0 })).success, false);
  assert.strictEqual((await edit('admin', { waitlistLimit: -1 })).success, false);
  assert.strictEqual((await register('first', 'player', id)).success, true);
  assert.strictEqual((await register('second', 'player', id)).success, true);
  assert.strictEqual((await register('reader', 'waitlist', id)).success, true);
  assert.strictEqual((await edit('admin', { playerLimit: 1 })).message, '队员数不能少于已报名的 2 人');
  assert.strictEqual((await edit('admin', { waitlistLimit: 0 })).message, '替补数不能少于已报名的 1 人');

  balances.editor = 6;
  assert.strictEqual((await contribute('editor', 4, 'editorcoins123', id)).data.coinPoolCount, 4);
  const registrations = clone(storedLeagues[id].registrations);
  const ledgers = clone(records);
  const edited = await edit('admin', { name: '  周末邀请赛  ', playerLimit: 3 });
  assert.deepStrictEqual(edited.data, {
    id, name: '周末邀请赛', playerLimit: 3, waitlistLimit: 1, playerFilled: 2, waitlistFilled: 1,
  });
  assert.deepStrictEqual(storedLeagues[id].registrations, registrations);
  assert.deepStrictEqual(records, ledgers);
  assert.strictEqual((await view('first', id)).data.coinPoolCount, 4);

  const concurrent = await Promise.all([edit('admin', { playerLimit: 2 }), register('newPlayer', 'player', id)]);
  assert.strictEqual(concurrent.filter(({ success }) => success).length, 1, '名额变更与报名并发时不会超额');
  assert.strictEqual((await caller.run('admin', () => actions.deleteLeague({ leagueId: id }))).success, true);
  assert.strictEqual((await edit('admin', { name: '已下架联赛' })).message, '联赛已删除');

  const original = storedLeagues.elevenCup;
  delete storedLeagues.elevenCup;
  const builtin = await edit('admin', { leagueId: 'elevenCup', name: '十一杯邀请赛', playerLimit: 64, waitlistLimit: 12 });
  assert.deepStrictEqual(builtin.data, {
    id: 'elevenCup', name: '十一杯邀请赛', playerLimit: 64, waitlistLimit: 12, playerFilled: 0, waitlistFilled: 0,
  });
  assert.strictEqual((await view('first')).data.name, '十一杯邀请赛');
  storedLeagues.elevenCup = original;
  assert.strictEqual((await edit('admin', { leagueId: 'elevenCup', name: '十一杯邀请赛', playerLimit: 100, waitlistLimit: 20 })).success, true);
  const builtinView = (await view('first')).data;
  assert.strictEqual(builtinView.registrationOpen, false);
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
  assert.strictEqual((await register('reader', 'player')).message, '联赛已删除');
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
  await verifyRegistration();
  await verifyCoins();
  await verifyCustomLeagues();
  await verifyPopularLeague();
  await verifyLeagueDeletion();
  await verifyLeagueEditing();
  await verifyBuiltinLeagueDeletion();
  console.log('联赛创建、编辑、删除、报名隔离、共享余额与独立刀币池测试通过');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
