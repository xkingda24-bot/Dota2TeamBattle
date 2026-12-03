const assert = require('assert');
const {
  getWeeklyVoteWindow,
  weeklyVoteId,
  validateWeeklyVoteSelection,
  buildWeeklyVoteCandidates,
  buildWeeklyRankings,
} = require('./weekly-vote');

const beforeMonday = getWeeklyVoteWindow(Date.UTC(2026, 10, 29, 15, 59, 59));
assert.strictEqual(beforeMonday.weekId, '2026-W48');
const monday = getWeeklyVoteWindow(Date.UTC(2026, 10, 29, 16, 0, 0));
assert.strictEqual(monday.weekId, '2026-W49');
assert.strictEqual(monday.startAt, Date.UTC(2026, 10, 29, 16, 0, 0));
assert.strictEqual(monday.endAt - monday.startAt, 7 * 24 * 60 * 60 * 1000);
assert.strictEqual(getWeeklyVoteWindow(Date.UTC(2027, 0, 1, 4)).weekId, '2026-W53');
assert.strictEqual(getWeeklyVoteWindow(Date.UTC(2027, 0, 3, 16)).weekId, '2027-W01');
assert.strictEqual(weeklyVoteId('2026-W49', 'voter-a'), '2026-W49_voter-a');

const candidateRecords = [
  { _openid: 'self', nickname: '我自己' },
  { _openid: 'u1', nickname: 'Alpha' },
  { _openid: 'u2', nickname: 'Beta' },
  { openid: 'legacy', nickname: '旧用户' },
  { _openid: 'empty', nickname: '' },
];
assert.deepStrictEqual(buildWeeklyVoteCandidates(candidateRecords, 'self', '').map((u) => u.openid), ['legacy', 'u1', 'u2']);
assert.deepStrictEqual(buildWeeklyVoteCandidates(candidateRecords, 'self', 'alp').map((u) => u.openid), ['u1']);
assert.deepStrictEqual(Object.keys(buildWeeklyVoteCandidates(candidateRecords, 'self', '')[0]).sort(), ['nickname', 'openid']);

const targets = { u1: { nickname: 'A' }, u2: { nickname: 'B' } };
assert.strictEqual(validateWeeklyVoteSelection('self', 'u1', 'u2', targets), '');
assert.strictEqual(validateWeeklyVoteSelection('self', 'u1', '', targets), '', '允许只投喜欢');
assert.strictEqual(validateWeeklyVoteSelection('self', '', 'u2', targets), '', '允许只投讨厌');
assert.strictEqual(validateWeeklyVoteSelection('self', '', '', targets), '请至少选择一名队员');
assert.strictEqual(validateWeeklyVoteSelection('self', 'self', '', targets), '不能给自己投票');
assert.strictEqual(validateWeeklyVoteSelection('self', '', 'self', targets), '不能给自己投票');
assert.strictEqual(validateWeeklyVoteSelection('self', 'u1', 'u1', targets), '最喜欢和最讨厌的队员不能是同一人');
assert.strictEqual(validateWeeklyVoteSelection('self', 'u1', 'missing', targets), '所选队员不存在，请重新搜索选择');
assert.strictEqual(validateWeeklyVoteSelection('self', '', 'missing', targets), '所选队员不存在，请重新搜索选择');

const votes = [
  { likeOpenid: 'a', dislikeOpenid: 'd1' },
  { likeOpenid: 'a', dislikeOpenid: 'd2' },
  { likeOpenid: 'a', dislikeOpenid: 'd3' },
  { likeOpenid: 'b', dislikeOpenid: 'd4' },
  { likeOpenid: 'b', dislikeOpenid: 'd5' },
];
for (let index = 1; index <= 12; index += 1) {
  votes.push({ likeOpenid: 'rest' + String(index).padStart(2, '0'), dislikeOpenid: 'rest' + String(index).padStart(2, '0') });
}
const users = { a: { nickname: '最受欢迎' }, b: { nickname: '第二受欢迎' } };
for (let index = 1; index <= 12; index += 1) {
  users['rest' + String(index).padStart(2, '0')] = { nickname: '队员' + String(index).padStart(2, '0') };
  users['d' + index] = { nickname: '被讨厌' + index };
}
const rankings = buildWeeklyRankings(votes, users);
assert.strictEqual(rankings.likeTop10.length, 10, '喜欢榜最多10人');
assert.strictEqual(rankings.dislikeTop10.length, 10, '讨厌榜最多10人');
assert.strictEqual(rankings.likeTop10[0].openid, 'a');
assert.strictEqual(rankings.likeTop10[0].votes, 3);
assert.strictEqual(rankings.likeTop10[1].openid, 'b');
assert.strictEqual(rankings.likeTop10[1].votes, 2);
assert.strictEqual(rankings.likeTop10[0].rank, 1);
assert(!rankings.likeTop10.some((item) => item.votes === 0), '0票用户不上榜');
assert.deepStrictEqual(rankings.dislikeTop10.slice(0, 3).map((item) => item.votes), [1, 1, 1]);

console.log('Weekly vote week boundaries, validation, candidates and top-10 ranking tests passed.');
