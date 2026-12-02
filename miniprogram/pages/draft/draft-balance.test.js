const assert = require('assert');
const fs = require('fs');
const path = require('path');

const wxml = fs.readFileSync(path.join(__dirname, 'draft.wxml'), 'utf8');
assert(wxml.includes('每轮队伍平均分低的先选，同分按初始队长顺序'), 'balance 模式应有专属规则提示');
assert(wxml.includes('class="chip-avg"'), '顺序条队长旁应显示当前队伍平均分');
assert(wxml.includes('<view class="chip-title">{{item.idx + 1}}队'), '顺序条队伍序号应为「X队」格式');
assert(!wxml.includes('队长{{item.idx + 1}}'), '顺序条不再使用「队长X」格式');
assert(wxml.includes('均分 {{item.avgMmr}}'), '顺序条均分应绑定各队实时平均分');
assert.strictEqual(
  (wxml.match(/t\.draftInfo\.done \|\| t\.draftInfo\.mode === 'balance'/g) || []).length,
  2,
  'balance 模式选人过程中应显示实时平均分（汇总行 + 每队卡片）'
);

const registerSource = fs.readFileSync(path.join(__dirname, '../register/register.js'), 'utf8');
const draftSource = fs.readFileSync(path.join(__dirname, 'draft.js'), 'utf8');
[registerSource, draftSource].forEach((source, i) => {
  const entry = i === 0 ? '开始选人' : '重置选人';
  const itemList = source.match(/itemList:\s*\[([^\]]+)\]/);
  assert(itemList, entry + '应提供顺序模式选项');
  assert.deepStrictEqual(
    itemList[1].split(',').map((item) => item.trim().replace(/^'|'$/g, '')),
    ['天梯分低的队长先选（蛇形选人）', '随机队长顺序（蛇形选人）', '每轮队伍平均分低的先选（动态顺序选人）'],
    entry + '三个模式名称与顺序应符合约定'
  );
  assert(source.includes("res.tapIndex === 2 ? 'balance'"), entry + '第三项应映射为 balance');
});

let pageDefinition = null;
global.Page = (definition) => { pageDefinition = definition; };
require('./draft.js');
delete global.Page;

function runComputeDraft(t) {
  const page = {
    data: { t, readonly: false, orderChips: [], canPick: false, pickStateText: '' },
    setData(patch) { Object.keys(patch).forEach((key) => { this.data[key] = patch[key]; }); },
  };
  pageDefinition.computeDraft.call(page);
  return page.data;
}

// 1. balance：顺序条按服务端固化的 roundOrder 渲染，轮到当前队长时可选
const balanceView = runComputeDraft({
  N: 3,
  K: 2,
  myOpenid: 'me',
  draftInfo: {
    mode: 'balance',
    done: false,
    round: 2,
    turn: 3,
    totalPicks: 6,
    capIdx: 1,
    roundOrder: [1, 2, 0],
    captainOrder: [{ nickname: 'A' }, { nickname: 'B' }, { nickname: 'C' }],
    picks: [{ avgMmr: 6000 }, { avgMmr: 2500 }, { avgMmr: 3500 }],
    currentCaptain: { openid: 'me', nickname: 'B' },
  },
});
assert.deepStrictEqual(balanceView.orderChips.map((chip) => chip.idx), [1, 2, 0], 'balance 顺序条必须用 roundOrder');
assert.deepStrictEqual(balanceView.orderChips.map((chip) => chip.avgMmr), [2500, 3500, 6000], '每个队长旁应显示其队伍当前平均分');
assert.deepStrictEqual(balanceView.orderChips.map((chip) => chip.active), [true, false, false]);
assert.strictEqual(balanceView.canPick, true);
assert.strictEqual(balanceView.pickStateText, '第 2/2 轮 · 第 4/6 次选择');

// 2. 蛇形回归：无 mode 的存量数据仍按旧公式（偶数轮倒序）
const snakeView = runComputeDraft({
  N: 3,
  K: 2,
  myOpenid: 'me',
  draftInfo: {
    done: false,
    round: 2,
    turn: 3,
    totalPicks: 6,
    capIdx: 2,
    captainOrder: [{ nickname: 'A' }, { nickname: 'B' }, { nickname: 'C' }],
    currentCaptain: { openid: 'other', nickname: 'C' },
  },
});
assert.deepStrictEqual(snakeView.orderChips.map((chip) => chip.idx), [2, 1, 0], '蛇形偶数轮应倒序');
assert.deepStrictEqual(snakeView.orderChips.map((chip) => chip.avgMmr), [null, null, null], '无 picks 数据时均分为空不显示');
assert.deepStrictEqual(snakeView.orderChips.map((chip) => chip.active), [true, false, false]);
assert.strictEqual(snakeView.canPick, false, '非当前队长不可选');

// 3. balance 顺序数据异常：跳过非法索引，不渲染错误顺序
const brokenView = runComputeDraft({
  N: 3,
  K: 2,
  myOpenid: 'me',
  draftInfo: {
    mode: 'balance',
    done: false,
    round: 1,
    turn: 0,
    totalPicks: 6,
    capIdx: -1,
    roundOrder: [1],
    captainOrder: [{ nickname: 'A' }, { nickname: 'B' }, { nickname: 'C' }],
    currentCaptain: null,
  },
});
assert.deepStrictEqual(brokenView.orderChips.map((chip) => chip.idx), [1], '非法顺序项应被跳过');
assert.strictEqual(brokenView.canPick, false);

console.log('Draft balance view tests passed: roundOrder chips, snake regression, broken order guard, live averages');
