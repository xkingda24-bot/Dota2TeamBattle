const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { teamAverageMmr, orderTeamsByAverage } = require('./draft-order');

/* 平均分口径：与选人页 / 系统分组页一致——队长计入、无效分按 0、分母为当前已有人数 */
assert.strictEqual(teamAverageMmr([]), 0);
assert.strictEqual(teamAverageMmr([{ mmr: 3000 }, { mmr: 5000 }]), 4000);
assert.strictEqual(teamAverageMmr([{ mmr: 3000 }, { mmr: null }, { mmr: 'bad' }]), 1000, '无效分按 0 且计入分母');
assert.strictEqual(teamAverageMmr([{ mmr: 3001 }, { mmr: 3000 }]), 3001, '四舍五入');

/* N=3 模拟两轮 balance 流程：第 2 轮顺序必须由实时平均分决定，而非蛇形 */
const captainOrder = [
  { openid: 'cap-a', mmr: 3000 },
  { openid: 'cap-b', mmr: 4000 },
  { openid: 'cap-c', mmr: 5000 },
];
const registrations = [
  { openid: 'p-high', role: 'player', mmr: 9000 },
  { openid: 'p-low', role: 'player', mmr: 1000 },
  { openid: 'p-mid', role: 'player', mmr: 2000 },
];
// 首轮顺序 = 队长分升序（索引序）
const firstRound = captainOrder.map((_, index) => index);
assert.deepStrictEqual(firstRound, [0, 1, 2]);
// 第 1 轮：A 选 9000（队均 6000），B 选 1000（队均 2500），C 选 2000（队均 3500）
const picksAfterRound1 = [['p-high'], ['p-low'], ['p-mid']];
const secondRound = orderTeamsByAverage(captainOrder, picksAfterRound1, registrations);
assert.deepStrictEqual(secondRound, [1, 2, 0], '第 2 轮应按队伍平均分升序：B(2500) → C(3500) → A(6000)');
assert.notDeepStrictEqual(secondRound, [2, 1, 0], 'balance 第 2 轮不能退化为蛇形');

/* 同分按初始队长索引，保证确定性与 CAS 重试可重放 */
const tiedCaptains = [{ openid: 'x', mmr: 3000 }, { openid: 'y', mmr: 3000 }, { openid: 'z', mmr: 5000 }];
assert.deepStrictEqual(orderTeamsByAverage(tiedCaptains, [[], [], []], []), [0, 1, 2], '同分按初始索引');
const tiedPicks = [['a'], ['b'], []];
const tiedRegs = [{ openid: 'a', mmr: 5000 }, { openid: 'b', mmr: 5000 }];
assert.deepStrictEqual(orderTeamsByAverage(tiedCaptains, tiedPicks, tiedRegs), [0, 1, 2], '选人后同分仍按初始索引');
assert.deepStrictEqual(orderTeamsByAverage(tiedCaptains, tiedPicks, tiedRegs), secondRoundCall(), '重复计算结果一致');
function secondRoundCall() {
  return orderTeamsByAverage(tiedCaptains, tiedPicks, tiedRegs);
}

/* 未填分队长按 0：第一轮过后仍最弱先选；picks 中查不到的 openid 也按 0 */
const missingMmrCaptains = [{ openid: 'm', mmr: null }, { openid: 'n', mmr: 4000 }];
assert.deepStrictEqual(orderTeamsByAverage(missingMmrCaptains, [[], []], []), [0, 1], '未填分按 0 最先选');
assert.deepStrictEqual(
  orderTeamsByAverage(missingMmrCaptains, [['ghost'], []], []),
  [0, 1],
  '查不到报名记录的队员按 0 计入'
);

/* 不修改输入数组 */
const frozenPicks = [['p-high'], ['p-low'], ['p-mid']];
const frozenSnapshot = JSON.stringify(frozenPicks);
orderTeamsByAverage(captainOrder, frozenPicks, registrations);
assert.strictEqual(JSON.stringify(frozenPicks), frozenSnapshot);

/* 写入侧结构断言：balance 走固化顺序 + 跨轮重算，CAS 并发保护不变 */
const actionSource = fs.readFileSync(path.join(__dirname, 'actions/draft.js'), 'utf8');
assert(actionSource.includes("'balance'"), 'startDraft/resetDraft 应接受 balance 模式');
assert(actionSource.includes("t.draft.mode === 'balance' ? 'balance' : 'snake'"), '无 mode 存量比赛必须默认蛇形');
assert(actionSource.includes('capIdx = roundOrder[inRoundIdx]'), 'balance 当前队长应取固化的本轮顺序');
assert(actionSource.includes('roundOrder.every'), 'balance 应校验 roundOrder 合法性');
assert(actionSource.includes('选人顺序数据异常，请重置选人'), '顺序异常应报错而不是降级蛇形');
assert(actionSource.includes('orderTeamsByAverage(t.captainOrder, nextPicks, t.registrations)'), '跨轮应按最新 picks 重算顺序');
assert(actionSource.includes("(turn + 1) % t.N === 0 && turn + 1 < totalPicks"), '仅跨轮且未完成时重算');
assert(actionSource.includes("where({ _id: t._id, 'draft.turn': turn })"), 'CAS 乐观锁必须保留');
assert(actionSource.indexOf("updateData['draft.roundOrder']") > actionSource.indexOf('const updateData'), 'roundOrder 应与 turn 同一条件更新写入');

/* 读取侧结构断言：draftInfo 暴露模式与本轮顺序 */
const querySource = fs.readFileSync(path.join(__dirname, 'tournaments.js'), 'utf8');
assert(querySource.includes('mode: draftMode'), 'draftInfo 应返回 mode');
assert(querySource.includes('roundOrder,'), 'draftInfo 应返回 roundOrder');
assert(querySource.includes("t.draft.mode === 'balance' ? 'balance' : 'snake'"), '读取侧同样默认蛇形兼容老数据');

console.log('draft balance tests passed: average order per round, stable ties, missing MMR as 0, CAS kept, legacy snake compatible');
