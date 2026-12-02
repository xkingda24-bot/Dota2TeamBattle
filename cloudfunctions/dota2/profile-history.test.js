const assert = require('assert');
const {
  PROFILE_HISTORY_LIMIT,
  normalizeNicknameHistory,
  normalizeMmrHistory,
  appendNicknameHistory,
  appendMmrHistory,
} = require('./profile-history');

const now = 1733123456789;

/* ---------- 曾用名：追加规则 ---------- */
assert.deepStrictEqual(appendNicknameHistory(undefined, '旧昵称', '新昵称', now), [
  { nickname: '旧昵称', changedAt: now },
], '首次改名时旧昵称进入历史');

assert.deepStrictEqual(appendNicknameHistory([], '', '新昵称', now), [], '旧昵称为空（首次设置）不记录');
assert.deepStrictEqual(appendNicknameHistory([], null, '新昵称', now), [], '旧昵称 null 不记录');
assert.deepStrictEqual(appendNicknameHistory([], '同名', '同名', now), [], '昵称未变化不记录');

const chained = appendNicknameHistory(
  [{ nickname: 'A', changedAt: 100 }],
  'B',
  'C',
  now
);
assert.deepStrictEqual(chained.map((entry) => entry.nickname), ['B', 'A'], '连续改名时最近弃用的排最前');
assert.strictEqual(chained[0].changedAt, now, '新条目记录弃用时间');

const deduped = appendNicknameHistory(
  [{ nickname: 'B', changedAt: 200 }, { nickname: 'A', changedAt: 100 }],
  'A',
  'B',
  now
);
assert.deepStrictEqual(deduped.map((entry) => entry.nickname), ['A', 'B'], '历史中已存在的昵称不重复记录，仅更新时间并移到最前');
assert.strictEqual(deduped.length, 2, '去重后条目不膨胀');
assert.strictEqual(deduped[0].changedAt, now);

let longHistory = [];
for (let i = 0; i < 15; i += 1) {
  longHistory = appendNicknameHistory(longHistory, '昵称' + i, '昵称' + (i + 1), now + i);
}
assert.strictEqual(longHistory.length, PROFILE_HISTORY_LIMIT, '历史最多保留 10 条');
assert.strictEqual(longHistory[0].nickname, '昵称14', '超出上限时保留最近的记录');
assert.strictEqual(longHistory[longHistory.length - 1].nickname, '昵称5', '最老的记录被截断');

/* ---------- 曾用名：读取规范化 ---------- */
assert.deepStrictEqual(normalizeNicknameHistory(undefined), [], '字段缺失返回空数组');
assert.deepStrictEqual(normalizeNicknameHistory('bad'), [], '非数组脏数据返回空数组');
assert.deepStrictEqual(normalizeNicknameHistory([null, { nickname: '' }, { nickname: '  ' }]), [], '无效条目被过滤');
assert.deepStrictEqual(
  normalizeNicknameHistory([{ nickname: ' A ', changedAt: '100' }, { nickname: 'B' }]),
  [{ nickname: 'A', changedAt: 100 }, { nickname: 'B', changedAt: 0 }],
  '昵称去空格，时间兜底为 0'
);

/* ---------- 曾用天梯分：追加规则 ---------- */
assert.deepStrictEqual(appendMmrHistory(undefined, 5500, 6000, now), [
  { mmr: 5500, changedAt: now },
], '改分时旧分数进入历史');

assert.deepStrictEqual(appendMmrHistory([], null, 5000, now), [], '旧分数 null（首次填写）不记录');
assert.deepStrictEqual(appendMmrHistory([], '', 5000, now), [], '旧分数空串不记录');
assert.deepStrictEqual(appendMmrHistory([], 5000, 5000, now), [], '分数未变化不记录');
assert.deepStrictEqual(appendMmrHistory([], '5500', 6000, now), [{ mmr: 5500, changedAt: now }], '旧分数为数字字符串时按数值记录');

const mmrChained = appendMmrHistory([{ mmr: 4000, changedAt: 100 }], 5000, 6000, now);
assert.deepStrictEqual(mmrChained.map((entry) => entry.mmr), [5000, 4000], '最近弃用的分数排最前');

const mmrDeduped = appendMmrHistory(
  [{ mmr: 6000, changedAt: 200 }, { mmr: 5000, changedAt: 100 }],
  5000,
  6000,
  now
);
assert.deepStrictEqual(mmrDeduped.map((entry) => entry.mmr), [5000, 6000], '重复分数不重复记录');
assert.strictEqual(mmrDeduped.length, 2);

let longMmr = [];
for (let i = 0; i < 15; i += 1) {
  longMmr = appendMmrHistory(longMmr, 1000 + i, 2000 + i, now + i);
}
assert.strictEqual(longMmr.length, PROFILE_HISTORY_LIMIT, '天梯分历史同样最多 10 条');
assert.strictEqual(longMmr[0].mmr, 1014);

/* ---------- 曾用天梯分：读取规范化 ---------- */
assert.deepStrictEqual(normalizeMmrHistory(undefined), [], '字段缺失返回空数组');
assert.deepStrictEqual(normalizeMmrHistory([null, { mmr: null }, { mmr: 0 }, { mmr: 'bad' }]), [], '无效分数条目被过滤');
assert.deepStrictEqual(
  normalizeMmrHistory([{ mmr: '5500', changedAt: '100' }]),
  [{ mmr: 5500, changedAt: 100 }],
  '分数字符串规范化为数值'
);

console.log('Verified profile history (nickname & mmr) tests passed.');
