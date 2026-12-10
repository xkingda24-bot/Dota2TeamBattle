// utils/bracket-format.js - 赛制定义（赛制选择交互由 components/bracket-type-sheet 承载）
const BRACKET_FORMATS = [
  {
    value: 'double',
    name: 'TI 双败赛制',
    hint: '输一场进败者组，仍可争冠',
    badge: 'TI 同款',
    rankText: '名次：冠军 · 亚军 · 季军（败者组决赛败者）',
  },
  {
    value: 'single',
    name: '单败赛制',
    hint: '输一场即淘汰，不设三四名赛',
    badge: '更快',
    rankText: '名次：冠军 · 亚军 · 第3-4名（不设三四名赛）',
  },
  {
    value: 'singleRank',
    name: '单败排位赛',
    hint: '输一场不再争冠，但继续打名次赛定名次',
    badge: '名次更细',
    rankText: '名次：冠军 · 亚军 · 季军 · 第4名 · 第5-6名 · 第9-10名（同档并列）',
  },
  {
    value: 'pick8',
    name: 'CBF交叉突围赛',
    hint: 'Cross Breakout Format · 仅限 8 队：第一轮输的队不淘汰，第二轮胜者与另一场败者交叉再打一场',
    badge: '仅 8 队',
    rankText: '名次：冠军 · 亚军 · 季军 · 第4名 · 第5-8名（第二轮淘汰的四队并列）。季军赛可记录为未打，两队并列第3-4名。',
  },
];

const BRACKET_TYPES = ['single', 'singleRank', 'pick8', 'double'];

function bracketTypeOf(tournament) {
  const type = tournament && tournament.bracketType;
  return BRACKET_TYPES.indexOf(type) >= 0 ? type : 'double';
}

function bracketFormatOf(tournament) {
  const type = bracketTypeOf(tournament);
  return BRACKET_FORMATS.find((item) => item.value === type) || BRACKET_FORMATS[0];
}

function bracketFormatName(tournament) {
  return bracketFormatOf(tournament).name;
}

module.exports = {
  BRACKET_FORMATS,
  BRACKET_TYPES,
  bracketTypeOf,
  bracketFormatOf,
  bracketFormatName,
};
