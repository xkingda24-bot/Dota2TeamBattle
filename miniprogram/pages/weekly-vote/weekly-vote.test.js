const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const app = JSON.parse(fs.readFileSync(path.join(__dirname, '../../app.json'), 'utf8'));
assert(app.pages.includes('pages/weekly-vote/weekly-vote'));
const homeWxml = fs.readFileSync(path.join(__dirname, '../index/index.wxml'), 'utf8');
const homeJs = fs.readFileSync(path.join(__dirname, '../index/index.js'), 'utf8');
assert(homeWxml.includes('weekly-vote-entry'));
assert(homeWxml.indexOf('season-points-banner') < homeWxml.indexOf('weekly-vote-entry'), '每周投票入口位于积分榜右侧同一行');
assert(homeJs.includes("wx.navigateTo({ url: '/pages/weekly-vote/weekly-vote' })"));
const wxml = fs.readFileSync(path.join(__dirname, 'weekly-vote.wxml'), 'utf8');
['最喜欢的队员', '最讨厌的队员', '喜欢榜', '讨厌榜', '重新选择', '取消重新选择', '取消投票'].forEach((text) => assert(wxml.includes(text)));
assert(!wxml.includes('取消选择'), '取消选择已改为取消云端投票');
assert(wxml.includes('class="vote-selected"') && wxml.includes('class="vote-selected vote-selected-dislike"'), '选中后保留用户名片');
assert(wxml.includes('wx:if="{{!likeChoice || likeReselecting}}" class="vote-search-input"') && wxml.includes('wx:if="{{!dislikeChoice || dislikeReselecting}}" class="vote-search-input"'), '重新选择时保留名片并展开搜索');
assert(!wxml.includes('更新本周投票') && !wxml.includes('提交本周投票') && !wxml.includes('vote-submit'), '不再显示手动提交按钮');
assert(wxml.includes('bindtap="retryPendingOperation"'), '保存或取消失败后提供对应的重试入口');
assert(wxml.includes('wx:if="{{isAdmin}}" class="vote-rankings-card"'), '榜单仅管理员渲染');
['onPreviousWeek', 'onNextWeek', 'onCurrentWeek', '上一周', '下一周', '返回本周'].forEach((text) => assert(wxml.includes(text)), '管理员榜单提供历史周切换和返回本周');
assert(wxml.includes('wx:if="{{!viewingHistory}}"'), '历史榜单模式隐藏本周投票区域');

let apiHandler = async () => ({});
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (parent && /pages[\/\\]weekly-vote[\/\\]weekly-vote\.js$/.test(parent.filename) && request === '../../utils/api') {
    return { call: (action, data) => apiHandler(action, data) };
  }
  return originalLoad.call(this, request, parent, isMain);
};
let definition = null;
global.Page = (value) => { definition = value; };
global.wx = { showToast() {} };
require('./weekly-vote.js');
Module._load = originalLoad;
delete global.Page;

function createPage(data) {
  return {
    data: Object.assign(JSON.parse(JSON.stringify(definition.data)), data || {}),
    setData(patch) { Object.keys(patch).forEach((key) => { this.data[key] = patch[key]; }); },
    _alive: true,
    _searchTimers: { like: null, dislike: null },
    _searchSerial: { like: 0, dislike: 0 },
    _bootstrapRequestId: 0,
    _rankingRequestId: 0,
    _submitting: false,
    autoSaveVote: definition.autoSaveVote,
    cancelVote: definition.cancelVote,
    applyCancelledSelection: definition.applyCancelledSelection,
    searchCandidates: definition.searchCandidates,
    loadRankings: definition.loadRankings,
  };
}

async function main() {
  const calls = [];
  apiHandler = async (action) => {
    calls.push(action);
    if (action === 'getWeeklyVote') return {
      week: { startAt: 0, endAt: 7 * 86400000 },
      canVote: true,
      isAdmin: false,
      myVote: { like: { openid: 'a', nickname: 'A' }, dislike: { openid: 'b', nickname: 'B' } },
    };
    throw new Error('普通用户不应请求 ' + action);
  };
  const ordinary = createPage();
  await definition.bootstrap.call(ordinary);
  assert.strictEqual(ordinary.data.likeChoice.nickname, 'A');
  assert.strictEqual(ordinary.data.dislikeChoice.nickname, 'B');
  assert.deepStrictEqual(calls, ['getWeeklyVote'], '普通用户只读取自己的投票');

  apiHandler = async (action) => {
    if (action === 'getWeeklyVote') return { week: {}, canVote: true, isAdmin: true, myVote: null };
    if (action === 'getWeeklyVoteRankings') return {
      likeTop10: [{ openid: 'a', nickname: 'A', votes: 3 }],
      dislikeTop10: [{ openid: 'b', nickname: 'B', votes: 2 }],
    };
    throw new Error('未知动作');
  };
  const admin = createPage();
  admin.loadRankings = definition.loadRankings;
  await definition.bootstrap.call(admin);
  assert.strictEqual(admin.data.likeTop10.length, 1);
  assert.strictEqual(admin.data.dislikeTop10.length, 1);

  const rankingCalls = [];
  const rankingResolvers = [];
  apiHandler = (action, data) => {
    assert.strictEqual(action, 'getWeeklyVoteRankings');
    rankingCalls.push(data);
    return new Promise((resolve) => { rankingResolvers.push(resolve); });
  };
  const history = createPage({ isAdmin: true, weekText: '本周日期', rankingWeekId: '2026-W50' });
  const initialRanking = history.loadRankings();
  assert.deepStrictEqual(rankingCalls[0], { weekOffset: 0 }, '默认仍加载本周榜单');
  rankingResolvers[0]({ week: { weekId: '2026-W50', startAt: 0, endAt: 7 * 86400000 }, weekOffset: 0, likeTop10: [{ openid: 'current', nickname: '本周', votes: 1 }], dislikeTop10: [] });
  await initialRanking;
  const oldHistoryRequest = definition.onPreviousWeek.call(history);
  const latestHistoryRequest = definition.onPreviousWeek.call(history);
  assert.deepStrictEqual(rankingCalls.map((call) => call.weekOffset), [0, -1, -2]);
  assert.strictEqual(history.data.viewingHistory, true, '进入历史周时隐藏本周投票区');
  rankingResolvers[2]({ week: { weekId: '2026-W48', startAt: 0, endAt: 7 * 86400000 }, weekOffset: -2, likeTop10: [{ openid: 'latest', nickname: '目标周', votes: 2 }], dislikeTop10: [] });
  await latestHistoryRequest;
  rankingResolvers[1]({ week: { weekId: '2026-W49', startAt: 0, endAt: 7 * 86400000 }, weekOffset: -1, likeTop10: [{ openid: 'stale', nickname: '旧响应', votes: 1 }], dislikeTop10: [] });
  await oldHistoryRequest;
  assert.strictEqual(history.data.rankingWeekId, '2026-W48', '旧周响应不能覆盖后选的历史周');
  assert.strictEqual(history.data.likeTop10[0].openid, 'latest');
  assert.strictEqual(history.data.rankingLoadedWeekOffset, -2);
  const nextWeekRequest = definition.onNextWeek.call(history);
  assert.strictEqual(rankingCalls[3].weekOffset, -1);
  rankingResolvers[3]({ week: { weekId: '2026-W49', startAt: 0, endAt: 7 * 86400000 }, weekOffset: -1, likeTop10: [], dislikeTop10: [] });
  await nextWeekRequest;
  assert.strictEqual(history.data.rankingWeekId, '2026-W49');
  const currentWeekRequest = definition.onCurrentWeek.call(history);
  assert.strictEqual(rankingCalls[4].weekOffset, 0, '返回本周重新加载当前周榜单');
  rankingResolvers[4]({ week: { weekId: '2026-W50', startAt: 0, endAt: 7 * 86400000 }, weekOffset: 0, likeTop10: [{ openid: 'current', nickname: '本周', votes: 1 }], dislikeTop10: [] });
  await currentWeekRequest;
  assert.strictEqual(history.data.viewingHistory, false);
  assert.strictEqual(history.data.rankingWeekId, '2026-W50');
  const rankingCallCount = rankingCalls.length;
  assert.strictEqual(definition.onNextWeek.call(history), null, '当前周不能继续查看未来周');
  assert.strictEqual(rankingCalls.length, rankingCallCount);

  let resolveOld;
  let resolveLatest;
  apiHandler = (action, data) => {
    assert.strictEqual(action, 'searchWeeklyVoteUsers');
    if (data.keyword === 'a') return new Promise((resolve) => { resolveOld = resolve; });
    return new Promise((resolve) => { resolveLatest = resolve; });
  };
  const search = createPage({ likeKeyword: 'a' });
  const oldRequest = definition.searchCandidates.call(search, 'like', 'a', 1, false);
  search.data.likeKeyword = 'ab';
  const latestRequest = definition.searchCandidates.call(search, 'like', 'ab', 1, false);
  resolveLatest({ users: [{ openid: 'new', nickname: '新结果' }], page: 1, hasMore: false, total: 1 });
  await latestRequest;
  resolveOld({ users: [{ openid: 'old', nickname: '旧结果' }], page: 1, hasMore: false, total: 1 });
  await oldRequest;
  assert.strictEqual(search.data.likeResults[0].openid, 'new', '旧搜索响应不能覆盖新关键词');

  let submitCount = 0;
  const submitCalls = [];
  const submitResolvers = [];
  apiHandler = (action, data) => {
    assert.strictEqual(action, 'submitWeeklyVote');
    submitCount += 1;
    submitCalls.push(data);
    return new Promise((resolve) => { submitResolvers.push(resolve); });
  };
  const submitter = createPage({
    canVote: true,
    likeResults: [{ openid: 'a', nickname: 'A' }],
    dislikeResults: [{ openid: 'a', nickname: 'A' }, { openid: 'b', nickname: 'B' }],
  });
  const likeOnlySubmit = definition.onChooseCandidate.call(submitter, { currentTarget: { dataset: { type: 'like', openid: 'a' } } });
  assert.strictEqual(submitCount, 1, '只选喜欢也立即自动提交');
  assert.deepStrictEqual(submitCalls[0], { likeOpenid: 'a', dislikeOpenid: '' });
  assert.strictEqual(submitter.data.likeKeyword, '', '选中昵称只在用户名片显示，不留在搜索框');
  submitResolvers[0]({ myVote: { like: { openid: 'a', nickname: 'A' }, dislike: null } });
  await likeOnlySubmit;
  assert.strictEqual(submitter.data.myVote.like.openid, 'a');
  assert.strictEqual(submitter.data.myVote.dislike, null);
  definition.onChooseCandidate.call(submitter, { currentTarget: { dataset: { type: 'dislike', openid: 'a' } } });
  assert.strictEqual(submitter.data.dislikeChoice, null, '同一人不能写成讨厌选择');
  assert.strictEqual(submitCount, 1, '同一人选择在前端拦截，不调用保存接口');
  assert.strictEqual(submitter.data.dislikeResults.length, 2, '无效选择后仍可继续选择其他用户');
  const fullSubmit = definition.onChooseCandidate.call(submitter, { currentTarget: { dataset: { type: 'dislike', openid: 'b' } } });
  assert.strictEqual(submitCount, 2, '补选讨厌后立即自动提交');
  assert.deepStrictEqual(submitCalls[1], { likeOpenid: 'a', dislikeOpenid: 'b' });
  definition.autoSaveVote.call(submitter);
  assert.strictEqual(submitCount, 2, '重复触发只提交一次');
  definition.onCancelVote.call(submitter, { currentTarget: { dataset: { type: 'like' } } });
  assert(submitter.data.likeChoice, '保存过程中不能取消导致新旧选择不一致');
  submitResolvers[1]({ myVote: { like: { openid: 'a' }, dislike: { openid: 'b' } } });
  await fullSubmit;
  assert.strictEqual(submitter.data.submitting, false);
  assert.strictEqual(submitter._submitting, false);

  const dislikeOnlyPage = createPage({
    canVote: true,
    dislikeResults: [{ openid: 'b', nickname: 'B' }],
  });
  const dislikeOnlySubmit = definition.onChooseCandidate.call(dislikeOnlyPage, { currentTarget: { dataset: { type: 'dislike', openid: 'b' } } });
  assert.strictEqual(submitCount, 3, '只选讨厌也立即自动提交');
  assert.deepStrictEqual(submitCalls[2], { likeOpenid: '', dislikeOpenid: 'b' });
  submitResolvers[2]({ myVote: { like: null, dislike: { openid: 'b', nickname: 'B' } } });
  await dislikeOnlySubmit;
  assert.strictEqual(dislikeOnlyPage.data.myVote.like, null);
  assert.strictEqual(dislikeOnlyPage.data.myVote.dislike.openid, 'b');
  apiHandler = async (action) => {
    assert.strictEqual(action, 'searchWeeklyVoteUsers');
    return { users: [{ openid: 'c', nickname: 'C' }, { openid: 'b', nickname: 'B' }], page: 1, hasMore: false, total: 2 };
  };
  await definition.onResetChoice.call(submitter, { currentTarget: { dataset: { type: 'like' } } });
  assert.strictEqual(submitter.data.likeChoice.openid, 'a', '重新选择期间保留原用户名片');
  assert.strictEqual(submitter.data.likeReselecting, true);
  assert.strictEqual(submitter.data.likeResults.length, 2);
  definition.onChooseCandidate.call(submitter, { currentTarget: { dataset: { type: 'like', openid: 'b' } } });
  assert.strictEqual(submitter.data.likeChoice.openid, 'a', '重新选择同一人时不覆盖原名片');
  assert.strictEqual(submitter.data.likeReselecting, true, '无效改选后保持重新选择状态');
  assert.strictEqual(submitCount, 3, '无效改选不调用保存接口');
  definition.onCancelReselect.call(submitter, { currentTarget: { dataset: { type: 'like' } } });
  assert.strictEqual(submitter.data.likeChoice.openid, 'a', '未选新用户时取消重新选择保留原选择');
  assert.strictEqual(submitter.data.likeReselecting, false);
  assert.deepStrictEqual(submitter.data.likeResults, []);
  let cancelCount = 0;
  apiHandler = async (action, data) => {
    assert.strictEqual(action, 'cancelWeeklyVote');
    cancelCount += 1;
    if (data.type === 'like') return { cancelled: true, myVote: { like: null, dislike: { openid: 'b', nickname: 'B' } } };
    return { cancelled: true, myVote: null };
  };
  await definition.onCancelVote.call(submitter, { currentTarget: { dataset: { type: 'like' } } });
  assert.strictEqual(cancelCount, 1, '取消投票调用云端单项取消接口');
  assert.strictEqual(submitter.data.likeChoice, null);
  assert.strictEqual(submitter.data.dislikeChoice.openid, 'b', '取消喜欢保留讨厌选择');
  assert.strictEqual(submitter.data.myVote.like, null);
  assert.strictEqual(submitter.data.myVote.dislike.openid, 'b');
  assert.strictEqual(submitter.data.likeKeyword, '');
  assert.deepStrictEqual(submitter.data.likeResults, []);
  assert.strictEqual(submitCount, 3, '取消投票不触发重新保存');
  await definition.onCancelVote.call(submitter, { currentTarget: { dataset: { type: 'dislike' } } });
  assert.strictEqual(cancelCount, 2);
  assert.strictEqual(submitter.data.dislikeChoice, null, '取消最后一项后清空该选择');
  assert.strictEqual(submitter.data.myVote, null, '两项都取消后本周投票为空');

  let retryCount = 0;
  apiHandler = async () => {
    retryCount += 1;
    if (retryCount === 1) throw new Error('网络失败');
    return { myVote: { like: { openid: 'a' }, dislike: { openid: 'b' } } };
  };
  const retryPage = createPage({
    canVote: true,
    likeChoice: { openid: 'a', nickname: 'A' },
    dislikeChoice: { openid: 'b', nickname: 'B' },
  });
  await definition.autoSaveVote.call(retryPage);
  assert.strictEqual(retryPage.data.saveError, '网络失败');
  assert(retryPage.data.likeChoice && retryPage.data.dislikeChoice, '保存失败保留选择');
  await definition.retryPendingOperation.call(retryPage);
  assert.strictEqual(retryCount, 2);
  assert.strictEqual(retryPage.data.saveError, '');

  let cancelAttempts = 0;
  apiHandler = async (action, data) => {
    assert.strictEqual(action, 'cancelWeeklyVote');
    assert.strictEqual(data.type, 'like');
    cancelAttempts += 1;
    if (cancelAttempts === 1) throw new Error('取消失败');
    return { cancelled: true, myVote: { like: null, dislike: { openid: 'b', nickname: 'B' } } };
  };
  const cancelPage = createPage({
    canVote: true,
    likeChoice: { openid: 'a', nickname: 'A' },
    dislikeChoice: { openid: 'b', nickname: 'B' },
    myVote: { like: { openid: 'a' }, dislike: { openid: 'b' } },
  });
  await definition.onCancelVote.call(cancelPage, { currentTarget: { dataset: { type: 'like' } } });
  assert.strictEqual(cancelPage.data.failedOperation, 'cancel');
  assert(cancelPage.data.likeChoice && cancelPage.data.dislikeChoice, '云端取消失败保留两个选择');
  await definition.retryPendingOperation.call(cancelPage);
  assert.strictEqual(cancelAttempts, 2, '取消失败重试仍调用取消接口');
  assert.strictEqual(cancelPage.data.likeChoice, null);
  assert.strictEqual(cancelPage.data.dislikeChoice.openid, 'b', '取消喜欢重试成功后仍保留讨厌');

  apiHandler = async () => ({ users: [{ openid: 'u2', nickname: '第二页' }], page: 2, hasMore: false, total: 21 });
  const pager = createPage({ likeKeyword: '', likeResults: [{ openid: 'u1', nickname: '第一页' }] });
  await definition.searchCandidates.call(pager, 'like', '', 2, true);
  assert.deepStrictEqual(pager.data.likeResults.map((item) => item.openid), ['u1', 'u2'], '加载更多保留第一页并追加第二页');

  console.log('Weekly vote page permissions, async search, single submit and pagination tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  delete global.wx;
});
