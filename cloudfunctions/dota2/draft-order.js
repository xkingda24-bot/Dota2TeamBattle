/**
 * 队长选人顺序：
 * - mmr（默认）：有效天梯分从低到高；同分保持报名顺序；未填写/无效天梯分排最后。
 * - random：随机打乱队长顺序（开始/重置选人时由比赛创建者或管理员选择）。
 * - balance：初始队长列表同 mmr；每轮顺序由 orderTeamsByAverage 按队伍实时平均分生成。
 */
function validMmr(captain) {
  const value = captain && captain.mmr;
  if (value === null || value === undefined || value === '') return null;
  const mmr = Number(value);
  return Number.isFinite(mmr) && mmr > 0 ? mmr : null;
}

function sortCaptainsByMmr(captains) {
  return (Array.isArray(captains) ? captains : [])
    .map((captain, index) => ({ captain, index, mmr: validMmr(captain) }))
    .sort((a, b) => {
      if (a.mmr === null && b.mmr === null) return a.index - b.index;
      if (a.mmr === null) return 1;
      if (b.mmr === null) return -1;
      return a.mmr - b.mmr || a.index - b.index;
    })
    .map((item) => item.captain);
}

function shuffleCaptains(captains) {
  const list = (Array.isArray(captains) ? captains : []).slice();
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const temp = list[i];
    list[i] = list[j];
    list[j] = temp;
  }
  return list;
}

function orderCaptains(captains, mode) {
  return mode === 'random' ? shuffleCaptains(captains) : sortCaptainsByMmr(captains);
}

/* 队伍平均分：与选人页 / 系统分组页同口径——队长计入，无效天梯分按 0，分母为当前已有人数 */
function teamAverageMmr(members) {
  const list = Array.isArray(members) ? members : [];
  if (!list.length) return 0;
  const total = list.reduce((sum, member) => {
    const mmr = Number(member && member.mmr);
    return sum + (Number.isFinite(mmr) ? mmr : 0);
  }, 0);
  return Math.round(total / list.length);
}

/**
 * balance 模式的本轮选人顺序：按各队实时平均分从低到高返回队长索引，同分按初始队长索引。
 * picks 只存队员 openid，分数从 registrations 取；平均分取决于已发生的选人，因此每轮开始时计算一次并固化。
 */
function orderTeamsByAverage(captainOrder, picks, registrations) {
  const captains = Array.isArray(captainOrder) ? captainOrder : [];
  const regMap = {};
  (Array.isArray(registrations) ? registrations : []).forEach((r) => {
    if (r && r.openid) regMap[r.openid] = r;
  });
  return captains
    .map((captain, index) => {
      const members = [captain].concat(((Array.isArray(picks) && picks[index]) || []).map((openid) => regMap[openid] || { mmr: null }));
      return { index, avg: teamAverageMmr(members) };
    })
    .sort((a, b) => a.avg - b.avg || a.index - b.index)
    .map((item) => item.index);
}

module.exports = { sortCaptainsByMmr, orderCaptains, teamAverageMmr, orderTeamsByAverage };
