const assert = require('assert');
const Module = require('module');
const { getWeeklyVoteWindow, weeklyVoteId } = require('./weekly-vote');

let caller = 'voter-a';
let adminAllowed = false;
let writeCount = 0;
let removeCount = 0;
let voteQueryCount = 0;
const votes = {};
const profiles = {
  'voter-a': { _openid: 'voter-a', openid: 'voter-a', nickname: '投票人', mmr: 9000 },
  'user-a': { _openid: 'user-a', openid: 'user-a', nickname: 'Alpha', dota2Id: '123456' },
  'user-b': { _openid: 'user-b', openid: 'user-b', nickname: 'Beta' },
  'user-c': { _openid: 'user-c', openid: 'user-c', nickname: 'Charlie' },
};

function filterRecords(records, filter) {
  return records.filter((record) => Object.keys(filter || {}).every((key) => record[key] === filter[key]));
}

function query(records) {
  let result = records.slice();
  let offset = 0;
  let limit = result.length;
  const chain = {
    field() { return chain; },
    orderBy() { return chain; },
    where(filter) { result = filterRecords(result, filter); return chain; },
    skip(value) { offset = value; return chain; },
    limit(value) { limit = value; return chain; },
    get: async () => ({ data: result.slice(offset, offset + limit) }),
  };
  return chain;
}

const db = {
  collection(name) {
    const source = name === 'weeklyVotes' ? Object.values(votes) : Object.values(profiles);
    return {
      where(filter) {
        if (name === 'weeklyVotes') voteQueryCount += 1;
        return query(filterRecords(source, filter));
      },
      field() { return query(source); },
      doc(id) {
        assert.strictEqual(name, 'weeklyVotes');
        return {
          set: async (options) => {
            assert(options && typeof options === 'object', 'doc.set 需要参数对象');
            assert(options.data && typeof options.data === 'object', 'doc.set 必须使用 { data } 包装写入内容');
            writeCount += 1;
            votes[id] = Object.assign({ _id: id }, options.data);
          },
          remove: async () => {
            removeCount += 1;
            delete votes[id];
          },
        };
      },
    };
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && /actions[\/\\]weekly-vote\.js$/.test(parent.filename)) {
    if (request === '../db') return { db };
    if (request === '../utils') return {
      ok: (data) => ({ success: true, data }),
      fail: (message) => ({ success: false, message }),
      getOpenId: () => caller,
    };
    if (request === '../permissions') return { isAdmin: async () => adminAllowed };
    if (request === '../users') return {
      getUser: async (openid) => profiles[openid] || null,
      getUsersByOpenids: async (openids) => openids.reduce((map, openid) => {
        if (profiles[openid]) map[openid] = profiles[openid];
        return map;
      }, {}),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const actions = require('./actions/weekly-vote');
Module._load = originalLoad;

async function main() {
  let result = await actions.getWeeklyVoteRankings();
  assert.strictEqual(result.success, false, '普通用户不能读取榜单');
  assert.strictEqual(voteQueryCount, 0, '权限拒绝后不能读取投票集合');

  result = await actions.getWeeklyVoteRankings({ weekOffset: -1 });
  assert.strictEqual(result.success, false, '普通用户不能读取历史榜单');
  assert.strictEqual(voteQueryCount, 0, '历史榜单权限拒绝后也不能读取投票集合');

  result = await actions.searchWeeklyVoteUsers({ keyword: '', pageSize: 20 });
  assert.strictEqual(result.success, true);
  assert.deepStrictEqual(result.data.users.map((user) => user.openid), ['user-a', 'user-b', 'user-c']);
  assert(!result.data.users.some((user) => user.openid === caller), '搜索候选排除自己');
  assert(!('mmr' in result.data.users[0]) && !('dota2Id' in result.data.users[0]), '公共搜索不泄露资料字段');

  result = await actions.submitWeeklyVote({ likeOpenid: caller, dislikeOpenid: 'user-b' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(writeCount, 0, '投自己不能写入');
  result = await actions.submitWeeklyVote({ likeOpenid: 'user-a', dislikeOpenid: 'user-a' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(writeCount, 0, '两票选择同一人不能写入');
  result = await actions.submitWeeklyVote({ likeOpenid: 'user-a', dislikeOpenid: 'missing' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(writeCount, 0, '不存在的目标不能写入');
  result = await actions.submitWeeklyVote({ likeOpenid: '', dislikeOpenid: '' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(writeCount, 0, '两项都为空不能写入');

  result = await actions.submitWeeklyVote({ likeOpenid: 'user-a', dislikeOpenid: '' });
  assert.strictEqual(result.success, true, '允许只保存喜欢');
  assert.strictEqual(result.data.myVote.like.nickname, 'Alpha');
  assert.strictEqual(result.data.myVote.dislike, null);
  const currentWeek = getWeeklyVoteWindow(Date.now()).weekId;
  const voteId = weeklyVoteId(currentWeek, caller);
  const createdAt = votes[voteId].createdAt;
  assert.strictEqual(Object.keys(votes).length, 1);
  assert.strictEqual(votes[voteId].likeOpenid, 'user-a');
  assert.strictEqual(votes[voteId].dislikeOpenid, '');

  result = await actions.submitWeeklyVote({ likeOpenid: '', dislikeOpenid: 'user-b' });
  assert.strictEqual(result.success, true, '允许只保存讨厌');
  assert.strictEqual(result.data.myVote.like, null);
  assert.strictEqual(result.data.myVote.dislike.nickname, 'Beta');
  assert.strictEqual(votes[voteId].likeOpenid, '');
  assert.strictEqual(votes[voteId].dislikeOpenid, 'user-b');
  assert.strictEqual(votes[voteId].createdAt, createdAt, '单项改票保留首次投票时间');
  assert.strictEqual(writeCount, 2);

  result = await actions.submitWeeklyVote({ likeOpenid: 'user-c', dislikeOpenid: 'user-a' });
  assert.strictEqual(result.success, true);
  assert.strictEqual(Object.keys(votes).length, 1, '补选和改票仍只有一条本周记录');
  assert.strictEqual(votes[voteId].likeOpenid, 'user-c');
  assert.strictEqual(votes[voteId].dislikeOpenid, 'user-a');
  assert.strictEqual(votes[voteId].createdAt, createdAt, '补选保留首次投票时间');
  assert.strictEqual(writeCount, 3);

  result = await actions.getWeeklyVote();
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.data.myVote.like.nickname, 'Charlie');
  assert.strictEqual(result.data.myVote.dislike.nickname, 'Alpha');
  assert(!('likeTop10' in result.data) && !('dislikeTop10' in result.data), '自己的投票响应不包含榜单');

  votes['2000-W01_old-voter'] = {
    _id: '2000-W01_old-voter', weekId: '2000-W01', voterOpenid: 'old-voter', likeOpenid: 'user-a', dislikeOpenid: 'user-b',
  };
  adminAllowed = true;
  result = await actions.getWeeklyVoteRankings();
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.data.likeTop10.length, 1, '榜单只统计当前周');
  assert.strictEqual(result.data.likeTop10[0].openid, 'user-c');
  assert.strictEqual(result.data.likeTop10[0].votes, 1);
  assert.strictEqual(result.data.dislikeTop10[0].openid, 'user-a');

  const previousWeek = getWeeklyVoteWindow(Date.now() - 7 * 24 * 60 * 60 * 1000).weekId;
  votes[previousWeek + '_old-1'] = {
    _id: previousWeek + '_old-1', weekId: previousWeek, voterOpenid: 'old-1', likeOpenid: 'user-b', dislikeOpenid: 'user-c',
  };
  votes[previousWeek + '_old-2'] = {
    _id: previousWeek + '_old-2', weekId: previousWeek, voterOpenid: 'old-2', likeOpenid: 'user-b', dislikeOpenid: '',
  };
  result = await actions.getWeeklyVoteRankings({ weekOffset: -1 });
  assert.strictEqual(result.success, true, '管理员可以查询上一周榜单');
  assert.strictEqual(result.data.week.weekId, previousWeek);
  assert.strictEqual(result.data.weekOffset, -1);
  assert.strictEqual(result.data.likeTop10.length, 1, '历史榜单不能混入本周投票');
  assert.strictEqual(result.data.likeTop10[0].openid, 'user-b');
  assert.strictEqual(result.data.likeTop10[0].votes, 2);
  assert.strictEqual(result.data.dislikeTop10[0].openid, 'user-c');
  assert.strictEqual(result.data.dislikeTop10[0].votes, 1);
  result = await actions.getWeeklyVoteRankings({ weekOffset: 0 });
  assert.strictEqual(result.data.week.weekId, currentWeek, '偏移为 0 时仍查询本周');
  assert.strictEqual(result.data.likeTop10[0].openid, 'user-c');
  const queriesBeforeInvalidWeek = voteQueryCount;
  result = await actions.getWeeklyVoteRankings({ weekOffset: 1 });
  assert.strictEqual(result.success, false, '不能查询未来周榜单');
  result = await actions.getWeeklyVoteRankings({ weekOffset: -1.5 });
  assert.strictEqual(result.success, false, '周偏移必须是整数');
  assert.strictEqual(voteQueryCount, queriesBeforeInvalidWeek, '无效周参数不能触发投票查询');

  result = await actions.cancelWeeklyVote({ type: 'invalid' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(writeCount, 3);
  assert.strictEqual(removeCount, 0);

  result = await actions.cancelWeeklyVote({ type: 'like' });
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.data.cancelled, true);
  assert.strictEqual(result.data.myVote.like, null);
  assert.strictEqual(result.data.myVote.dislike.nickname, 'Alpha');
  assert.strictEqual(votes[voteId].likeOpenid, '', '取消喜欢只清空喜欢字段');
  assert.strictEqual(votes[voteId].dislikeOpenid, 'user-a', '取消喜欢保留讨厌');
  assert.strictEqual(votes[voteId].createdAt, createdAt, '单项取消保留首次投票时间');
  assert.strictEqual(writeCount, 4);
  assert.strictEqual(removeCount, 0, '仍有一项投票时不删除记录');
  result = await actions.getWeeklyVote();
  assert.strictEqual(result.data.myVote.like, null);
  assert.strictEqual(result.data.myVote.dislike.nickname, 'Alpha');
  result = await actions.getWeeklyVoteRankings();
  assert.strictEqual(result.data.likeTop10.length, 0, '已取消的喜欢不再参与榜单');
  assert.strictEqual(result.data.dislikeTop10.length, 1, '保留的讨厌继续参与榜单');
  assert.strictEqual(result.data.dislikeTop10[0].openid, 'user-a');

  result = await actions.cancelWeeklyVote({ type: 'like' });
  assert.strictEqual(result.success, true, '重复取消同一项保持幂等成功');
  assert.strictEqual(writeCount, 4, '重复取消已空字段不重复写入');
  result = await actions.cancelWeeklyVote({ type: 'dislike' });
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.data.myVote, null);
  assert.strictEqual(votes[voteId], undefined, '取消最后一项时删除整条记录');
  assert.strictEqual(removeCount, 1);
  assert.strictEqual(writeCount, 4);
  result = await actions.getWeeklyVote();
  assert.strictEqual(result.data.myVote, null);
  result = await actions.cancelWeeklyVote({ type: 'dislike' });
  assert.strictEqual(result.success, true, '没有记录时重复取消仍成功');
  assert.strictEqual(removeCount, 1);

  caller = '';
  result = await actions.cancelWeeklyVote({ type: 'like' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(removeCount, 1, '无效身份不能删除投票');
  assert.strictEqual(writeCount, 4, '无效身份不能修改投票');

  caller = 'new-user';
  profiles['new-user'] = { _openid: 'new-user', nickname: '' };
  result = await actions.submitWeeklyVote({ likeOpenid: 'user-a', dislikeOpenid: 'user-b' });
  assert.strictEqual(result.success, false);
  assert.strictEqual(result.message, '请先设置昵称再投票');

  console.log('Weekly vote action permissions, public search, idempotent submit, revote and current-week ranking tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
