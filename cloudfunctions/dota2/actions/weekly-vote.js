const { db } = require('../db');
const { ok, fail, getOpenId } = require('../utils');
const { isAdmin } = require('../permissions');
const { getUser, getUsersByOpenids } = require('../users');
const {
  getWeeklyVoteWindow,
  weeklyVoteId,
  validateWeeklyVoteSelection,
  buildWeeklyVoteCandidates,
  buildWeeklyRankings,
} = require('../weekly-vote');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const VOTE_USER_FIELDS = {
  _id: true,
  _openid: true,
  openid: true,
  nickname: true,
  updatedAt: true,
  createdAt: true,
};

async function findOwnVote(weekId, voterOpenid) {
  const result = await db.collection('weeklyVotes')
    .where({ _id: weeklyVoteId(weekId, voterOpenid) })
    .limit(1)
    .get();
  return result.data && result.data.length ? result.data[0] : null;
}

async function findAllVotesByWeek(weekId) {
  const records = [];
  let offset = 0;
  while (true) {
    const result = await db.collection('weeklyVotes')
      .where({ weekId })
      .orderBy('_id', 'asc')
      .skip(offset)
      .limit(100)
      .get();
    const batch = result.data || [];
    records.push(...batch);
    offset += batch.length;
    if (batch.length < 100) break;
  }
  return records;
}

async function findAllCandidateRecords() {
  const records = [];
  let offset = 0;
  while (true) {
    const result = await db.collection('users')
      .field(VOTE_USER_FIELDS)
      .orderBy('_id', 'asc')
      .skip(offset)
      .limit(100)
      .get();
    const batch = result.data || [];
    records.push(...batch);
    offset += batch.length;
    if (batch.length < 100) break;
  }
  return records;
}

function buildMyVote(vote, users) {
  if (!vote) return null;
  const target = (openid) => ({
    openid,
    nickname: String(users[openid] && users[openid].nickname || '未知用户'),
  });
  return {
    like: vote.likeOpenid ? target(vote.likeOpenid) : null,
    dislike: vote.dislikeOpenid ? target(vote.dislikeOpenid) : null,
    updatedAt: Number(vote.updatedAt) || 0,
  };
}

module.exports = {
  async getWeeklyVote() {
    const openid = getOpenId();
    if (!openid) return fail('用户身份无效，请重新进入小程序');
    const week = getWeeklyVoteWindow(Date.now());
    const [user, admin, vote] = await Promise.all([
      getUser(openid),
      isAdmin(openid),
      findOwnVote(week.weekId, openid),
    ]);
    const targetOpenids = vote ? [vote.likeOpenid, vote.dislikeOpenid].filter(Boolean) : [];
    const users = await getUsersByOpenids(targetOpenids, VOTE_USER_FIELDS);
    return ok({
      week,
      canVote: !!(user && String(user.nickname || '').trim()),
      isAdmin: admin,
      myVote: buildMyVote(vote, users),
    });
  },

  async searchWeeklyVoteUsers(event) {
    const openid = getOpenId();
    if (!openid) return fail('用户身份无效，请重新进入小程序');
    const keyword = String(event && event.keyword || '').trim().slice(0, 30);
    const page = Math.max(1, Math.floor(Number(event && event.page) || 1));
    const pageSize = Math.min(50, Math.max(1, Math.floor(Number(event && event.pageSize) || 20)));
    const records = await findAllCandidateRecords();
    const candidates = buildWeeklyVoteCandidates(records, openid, keyword);
    const start = (page - 1) * pageSize;
    return ok({
      users: candidates.slice(start, start + pageSize),
      page,
      pageSize,
      total: candidates.length,
      hasMore: start + pageSize < candidates.length,
      keyword,
    });
  },

  async submitWeeklyVote(event) {
    const openid = getOpenId();
    if (!openid) return fail('用户身份无效，请重新进入小程序');
    const voter = await getUser(openid);
    if (!voter || !String(voter.nickname || '').trim()) return fail('请先设置昵称再投票');
    const likeOpenid = String(event && event.likeOpenid || '').trim();
    const dislikeOpenid = String(event && event.dislikeOpenid || '').trim();
    const users = await getUsersByOpenids([likeOpenid, dislikeOpenid], VOTE_USER_FIELDS);
    const validationError = validateWeeklyVoteSelection(openid, likeOpenid, dislikeOpenid, users);
    if (validationError) return fail(validationError);
    const week = getWeeklyVoteWindow(Date.now());
    const id = weeklyVoteId(week.weekId, openid);
    const previous = await findOwnVote(week.weekId, openid);
    const now = Date.now();
    await db.collection('weeklyVotes').doc(id).set({
      data: {
        weekId: week.weekId,
        voterOpenid: openid,
        likeOpenid,
        dislikeOpenid,
        createdAt: previous && Number(previous.createdAt) || now,
        updatedAt: now,
      },
    });
    return ok({
      saved: true,
      weekId: week.weekId,
      myVote: buildMyVote({ likeOpenid, dislikeOpenid, updatedAt: now }, users),
    });
  },

  async cancelWeeklyVote(event) {
    const openid = getOpenId();
    if (!openid) return fail('用户身份无效，请重新进入小程序');
    const type = String(event && event.type || '').trim();
    if (['like', 'dislike'].indexOf(type) < 0) return fail('取消类型无效');
    const week = getWeeklyVoteWindow(Date.now());
    const id = weeklyVoteId(week.weekId, openid);
    const previous = await findOwnVote(week.weekId, openid);
    if (!previous) return ok({ cancelled: true, weekId: week.weekId, myVote: null });
    if (!previous[type + 'Openid']) {
      const currentUsers = await getUsersByOpenids([previous.likeOpenid, previous.dislikeOpenid].filter(Boolean), VOTE_USER_FIELDS);
      return ok({ cancelled: true, weekId: week.weekId, myVote: buildMyVote(previous, currentUsers) });
    }
    const next = {
      likeOpenid: type === 'like' ? '' : String(previous.likeOpenid || ''),
      dislikeOpenid: type === 'dislike' ? '' : String(previous.dislikeOpenid || ''),
    };
    const now = Date.now();
    if (!next.likeOpenid && !next.dislikeOpenid) {
      await db.collection('weeklyVotes').doc(id).remove();
    } else {
      await db.collection('weeklyVotes').doc(id).set({
        data: {
          weekId: week.weekId,
          voterOpenid: openid,
          likeOpenid: next.likeOpenid,
          dislikeOpenid: next.dislikeOpenid,
          createdAt: Number(previous.createdAt) || now,
          updatedAt: now,
        },
      });
    }
    const users = await getUsersByOpenids([next.likeOpenid, next.dislikeOpenid].filter(Boolean), VOTE_USER_FIELDS);
    return ok({
      cancelled: true,
      weekId: week.weekId,
      myVote: !next.likeOpenid && !next.dislikeOpenid
        ? null
        : buildMyVote(Object.assign({ updatedAt: now }, next), users),
    });
  },

  async getWeeklyVoteRankings(event) {
    const openid = getOpenId();
    if (!(await isAdmin(openid))) return fail('只有管理员和超级管理员可以查看投票榜单');
    const weekOffset = Number(event && event.weekOffset !== undefined ? event.weekOffset : 0);
    if (!Number.isInteger(weekOffset) || weekOffset > 0) return fail('历史周参数无效');
    let week;
    try {
      week = getWeeklyVoteWindow(Date.now() + weekOffset * WEEK_MS);
    } catch (error) {
      return fail('历史周参数无效');
    }
    const votes = await findAllVotesByWeek(week.weekId);
    const targetOpenids = Array.from(new Set(votes.reduce((ids, vote) => {
      if (vote.likeOpenid) ids.push(vote.likeOpenid);
      if (vote.dislikeOpenid) ids.push(vote.dislikeOpenid);
      return ids;
    }, [])));
    const users = await getUsersByOpenids(targetOpenids, VOTE_USER_FIELDS);
    return ok(Object.assign({ week, weekOffset }, buildWeeklyRankings(votes, users)));
  },
};
