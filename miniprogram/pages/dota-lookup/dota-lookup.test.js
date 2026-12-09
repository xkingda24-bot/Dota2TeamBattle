const assert = require('assert');
const fs = require('fs');
const path = require('path');

// mock 云函数 API，避免加载真实 utils/api 带来的环境依赖
const apiCalls = [];
let lookupResult = null;
const apiPath = require.resolve(path.join(__dirname, '../../utils/api.js'));
require.cache[apiPath] = {
  id: apiPath,
  filename: apiPath,
  loaded: true,
  exports: {
    call(name, params) {
      apiCalls.push({ name, params: params || {} });
      if (name !== 'lookupDota') return Promise.reject(new Error('未 mock 的接口: ' + name));
      return Promise.resolve(lookupResult);
    },
  },
};

const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../../app.json'), 'utf8'));
assert(app.pages.includes('pages/dota-lookup/dota-lookup'), 'app.json 应注册战绩查询页');
assert(!app.tabBar.list.some((item) => item.pagePath === 'pages/dota-lookup/dota-lookup'));
const other = fs.readFileSync(path.join(__dirname, '../other/other.wxml'), 'utf8');
assert(other.includes('url="/pages/dota-lookup/dota-lookup"'), '其他页进入原有战绩查询');

const wxml = fs.readFileSync(path.join(__dirname, 'dota-lookup.wxml'), 'utf8');
assert(wxml.includes('<nav-bar title="战绩查询"'), '查询页应使用 nav-bar');
assert(wxml.includes('class="dota-result-card"'), '结果卡应与编辑资料段位校验一致');
['rankDisplayText', 'estimatedMmrText', 'recentRecordText', 'recentKdaText', 'commonHeroesText', 'verifiedAtText', 'validUntilText', 'showPublicDataTip'].forEach((field) => {
  assert(wxml.includes('lookup.' + field), '结果卡缺少 ' + field);
});
assert(!wxml.includes('saveProfile'), '纯查询页不应保存资料');

let definition = null;
global.Page = (value) => { definition = value; };
require('./dota-lookup.js');
delete global.Page;

const toasts = [];
global.wx = { showToast(options) { toasts.push(options.title); } };

const createPage = () => {
  const page = {
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(patch) { Object.keys(patch).forEach((key) => { this.data[key] = patch[key]; }); },
  };
  Object.keys(definition).forEach((key) => {
    if (typeof definition[key] === 'function') page[key] = definition[key];
  });
  return page;
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

(async () => {
  // 1. 非法 ID：直接提示，不发起请求
  let page = createPage();
  page.data.accountId = 'abc';
  definition.onLookup.call(page);
  assert.strictEqual(apiCalls.length, 0, '非法 ID 不应发起查询');
  assert(toasts[0].includes('5-12 位'), '应提示合法 ID 格式');

  // 2. 合法查询：autoSave 必须为 false（纯查询），成功后生成结果卡
  toasts.length = 0;
  lookupResult = {
    accountId: '12345',
    rankTier: 43,
    verifiedAt: Date.UTC(2026, 10, 27, 8, 0, 0),
    nickname: '测试玩家',
    avatarUrl: 'https://cdn.example/avatar.jpg',
    recentStats: { total: 2, wins: 1, losses: 1, kda: 4.67 },
    commonHeroes: [{ heroId: 2, name: 'Axe', games: 10 }],
  };
  definition.onIdInput.call(page, { detail: { value: '12345' } });
  definition.onLookup.call(page);
  assert.strictEqual(page.data.lookingUp, true, '查询中应有加载态');
  await flush();
  assert.strictEqual(apiCalls.length, 1);
  assert.deepStrictEqual(apiCalls[0].params, { accountId: '12345', autoSave: false }, '纯查询不应自动保存');
  assert.strictEqual(page.data.lookingUp, false);
  assert.strictEqual(page.data.lookup.nickname, '测试玩家');
  assert.strictEqual(page.data.lookup.rankDisplayText.includes('统帅'), true, '结果卡应展示段位');
  assert.strictEqual(page.data.lookup.estimatedMmr, 2618);

  // 3. 未查到段位：提示且不展示结果卡
  toasts.length = 0;
  lookupResult = { accountId: '12345', rankTier: 0 };
  page.data.lookup = null;
  definition.onLookup.call(page);
  await flush();
  assert.strictEqual(page.data.lookup, null);
  assert(toasts.some((t) => t.includes('未查到段位')), '未查到段位应提示');

  // 4. 查询中修改 ID：旧响应被丢弃，不写回结果
  lookupResult = { accountId: '12345', rankTier: 43, nickname: '旧结果', recentStats: { total: 0 }, commonHeroes: [] };
  definition.onIdInput.call(page, { detail: { value: '12345' } });
  definition.onLookup.call(page);
  definition.onIdInput.call(page, { detail: { value: '67890' } });
  await flush();
  assert.strictEqual(page.data.lookup, null, 'ID 变化后旧查询结果不应写回');

  console.log('Dota lookup page validation, read-only query and race tests passed.');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
