/**
 * 回归：历史投入成功后（supporter.pending 曾被旧版逻辑置为 null）再次投入必须成功。
 *
 * 云数据库 doc.update 会把嵌套对象展开为 pending.quantity 等路径写入，
 * 当文档 pending 为 null 时报 Cannot create field 'quantity' in element {pending: null}，
 * 导致再次投入永远「服务异常」。支持者记录改为事务内读-改-整写（doc.set）后，
 * 存量 pending:null 文档也能直接投入，无需清洗历史数据。
 *
 * 运行：node eleven-cup-repeat-contribution.test.js
 */
const assert = require('assert');
const { AsyncLocalStorage } = require('async_hooks');
const Module = require('module');
const coinProvider = require('./eleven-cup-coins');

const caller = new AsyncLocalStorage();
const appId = 'wx-test-app';
const cloud = { getWXContext: () => ({ APPID: appId, OPENID: caller.getStore(), CLIENTIP: '192.0.2.1' }) };
const balances = { repeat: 20 };
const accounting = {
  async getSessionKey(code, openid) {
    assert.strictEqual(code, 'code-' + openid);
    return 'test-session';
  },
  async getBalance(openid) { return balances[openid] || 0; },
  async spend({ openid, quantity }) { balances[openid] -= quantity; },
};

const clone = (data) => JSON.parse(JSON.stringify(data));
const records = {};
const leagues = {};

function documentCollection(source) {
  return {
    doc(id) {
      return {
        async get() {
          if (!source[id]) throw new Error(`document.get:fail document with _id ${id} does not exist`);
          return { data: clone(source[id]) };
        },
        async set({ data }) { source[id] = clone({ _id: id, ...data }); },
        async update({ data }) { source[id] = clone({ ...source[id], ...data }); },
      };
    },
  };
}

function commit(target, snapshot) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, snapshot);
}

const db = {
  collection(name) {
    if (name === 'elevenCupCoins') return documentCollection(records);
    assert.strictEqual(name, 'config');
    return documentCollection(leagues);
  },
  async runTransaction(run) {
    const txRecords = clone(records);
    const txLeagues = clone(leagues);
    const result = await run({
      collection(name) {
        if (name === 'elevenCupCoins') return documentCollection(txRecords);
        assert.strictEqual(name, 'config');
        return documentCollection(txLeagues);
      },
    });
    commit(records, txRecords);
    commit(leagues, txLeagues);
    return result;
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && /actions[/\\]eleven-cup-coins\.js$/.test(parent.filename)) {
    if (request === '../db') return { cloud, db, _: { gt: (gt) => ({ gt }), exists: (exists) => ({ exists }) } };
    if (request === '../utils') return {
      ok: (data) => ({ success: true, data }),
      fail: (message) => ({ success: false, message }),
    };
    if (request === '../users') return { getUser: async (openid) => ({ nickname: '昵称 ' + openid }) };
    if (request === '../eleven-cup-coins') return { ...coinProvider, createCoinClient: () => accounting };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const coins = require('./actions/eleven-cup-coins');
Module._load = originalLoad;

const contribute = (quantity, requestId) => caller.run('repeat', () =>
  coins.contributeElevenCupCoins({ quantity, requestId, code: 'code-repeat' }));

(async () => {
  Object.assign(process.env, {
    ELEVEN_CUP_APP_ID: appId, ELEVEN_CUP_APP_SECRET: 'test-secret',
    ELEVEN_CUP_OFFER_ID: 'test-offer', ELEVEN_CUP_APP_KEY: 'test-app-key',
  });

  const first = await contribute(4, 'repeat001');
  assert.strictEqual(first.data.status, 'counted');
  assert.strictEqual(first.data.coinPoolCount, 4);

  // 模拟旧版逻辑留下的历史数据：pending 被置为 null。
  const supporterId = Object.keys(records).find((key) => key.startsWith('supporter_'));
  assert(supporterId, '首次投入应创建支持者记录');
  records[supporterId].pending = null;

  // 再次投入：整写路径不受存量 pending:null 影响，必须成功入池。
  const second = await contribute(3, 'repeat002');
  assert.strictEqual(second.data.status, 'counted');
  assert.strictEqual(second.data.coinPoolCount, 7);
  assert.strictEqual(records[supporterId].contributedCoins, 7);
  assert(!records[supporterId].pending, '投入确认后 pending 字段被移除而非置 null');
  assert.strictEqual(balances.repeat, 13);

  // 第三次投入：pending 字段已不存在，同样正常。
  const third = await contribute(2, 'repeat003');
  assert.strictEqual(third.data.status, 'counted');
  assert.strictEqual(third.data.coinPoolCount, 9);

  console.log('repeat contribution with legacy pending:null tests passed');
})().catch((error) => { console.error(error); process.exitCode = 1; });
