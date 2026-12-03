const { buildUserMap } = require('./user-records');

const DAY_MS = 24 * 60 * 60 * 1000;
const CHINA_OFFSET_MS = 8 * 60 * 60 * 1000;

function mondayIndex(date) {
  return (date.getUTCDay() + 6) % 7;
}

/* ISO 周 + 北京时间自然周边界：周一 00:00（含）至下周一 00:00（不含）。 */
function getWeeklyVoteWindow(now) {
  const timestamp = Number(now);
  if (!Number.isFinite(timestamp)) throw new Error('无效的投票时间');
  const chinaNow = new Date(timestamp + CHINA_OFFSET_MS);
  const chinaToday = Date.UTC(chinaNow.getUTCFullYear(), chinaNow.getUTCMonth(), chinaNow.getUTCDate());
  const chinaMonday = chinaToday - mondayIndex(chinaNow) * DAY_MS;
  const thursday = new Date(chinaMonday + 3 * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const firstMonday = Date.UTC(isoYear, 0, 4) - mondayIndex(jan4) * DAY_MS;
  const week = Math.round((chinaMonday - firstMonday) / (7 * DAY_MS)) + 1;
  return {
    weekId: isoYear + '-W' + String(week).padStart(2, '0'),
    startAt: chinaMonday - CHINA_OFFSET_MS,
    endAt: chinaMonday + 7 * DAY_MS - CHINA_OFFSET_MS,
  };
}

function weeklyVoteId(weekId, voterOpenid) {
  return String(weekId) + '_' + String(voterOpenid);
}

function validateWeeklyVoteSelection(voterOpenid, likeOpenid, dislikeOpenid, users) {
  if (!likeOpenid && !dislikeOpenid) return '请至少选择一名队员';
  if ((likeOpenid && likeOpenid === voterOpenid) || (dislikeOpenid && dislikeOpenid === voterOpenid)) return '不能给自己投票';
  if (likeOpenid && dislikeOpenid && likeOpenid === dislikeOpenid) return '最喜欢和最讨厌的队员不能是同一人';
  if (!users || (likeOpenid && !users[likeOpenid]) || (dislikeOpenid && !users[dislikeOpenid])) return '所选队员不存在，请重新搜索选择';
  return '';
}

function buildWeeklyVoteCandidates(records, voterOpenid, keyword) {
  const source = (records || []).filter(Boolean);
  const ids = Array.from(new Set(source.reduce((result, record) => {
    const openid = typeof record._openid === 'string' && record._openid
      ? record._openid
      : record.openid;
    if (typeof openid === 'string' && openid) result.push(openid);
    return result;
  }, [])));
  const ownerRecords = source.filter((record) => typeof record._openid === 'string');
  const explicitRecords = source.filter((record) => typeof record.openid === 'string');
  const users = buildUserMap(ids, ownerRecords, explicitRecords);
  const normalizedKeyword = String(keyword || '').trim().slice(0, 30).toLowerCase();
  return Object.keys(users).map((openid) => ({
    openid,
    nickname: String(users[openid].nickname || '').trim(),
  })).filter((user) => {
    if (!user.nickname || user.openid === voterOpenid) return false;
    return !normalizedKeyword || user.nickname.toLowerCase().indexOf(normalizedKeyword) >= 0;
  }).sort((a, b) => a.nickname.localeCompare(b.nickname, 'zh-CN') || a.openid.localeCompare(b.openid));
}

function buildTop10(votes, field, users) {
  const counts = {};
  (votes || []).forEach((vote) => {
    const targetOpenid = String(vote && vote[field] || '');
    if (!targetOpenid) return;
    counts[targetOpenid] = (counts[targetOpenid] || 0) + 1;
  });
  return Object.keys(counts).map((openid) => ({
    openid,
    nickname: String(users && users[openid] && users[openid].nickname || '未知用户'),
    votes: counts[openid],
  })).sort((a, b) => b.votes - a.votes ||
    a.nickname.localeCompare(b.nickname, 'zh-CN') || a.openid.localeCompare(b.openid)
  ).slice(0, 10).map((item, index) => Object.assign({ rank: index + 1 }, item));
}

function buildWeeklyRankings(votes, users) {
  return {
    likeTop10: buildTop10(votes, 'likeOpenid', users),
    dislikeTop10: buildTop10(votes, 'dislikeOpenid', users),
  };
}

module.exports = {
  getWeeklyVoteWindow,
  weeklyVoteId,
  validateWeeklyVoteSelection,
  buildWeeklyVoteCandidates,
  buildWeeklyRankings,
};
