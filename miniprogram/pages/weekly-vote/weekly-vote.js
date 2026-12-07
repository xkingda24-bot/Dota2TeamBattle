// pages/weekly-vote/weekly-vote.js - 每周投票：普通用户仅管理自己的选择，管理员额外查看榜单
const api = require('../../utils/api');

const VOTE_TYPES = ['like', 'dislike'];

function formatDate(timestamp) {
  const date = new Date(Number(timestamp) + 8 * 60 * 60 * 1000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return year + '.' + month + '.' + day;
}

function formatWeekText(week) {
  if (!week) return '';
  return formatDate(week.startAt) + ' - ' + formatDate(Number(week.endAt) - 1);
}

Page({
  data: {
    pageLoading: true,
    pageError: '',
    canVote: false,
    isAdmin: false,
    weekText: '',
    viewingHistory: false,
    rankingWeekOffset: 0,
    rankingLoadedWeekOffset: 0,
    rankingWeekId: '',
    rankingWeekText: '',
    myVote: null,
    likeChoice: null,
    dislikeChoice: null,
    likeReselecting: false,
    dislikeReselecting: false,
    likeKeyword: '',
    dislikeKeyword: '',
    likeResults: [],
    dislikeResults: [],
    likeSearching: false,
    dislikeSearching: false,
    likeSearched: false,
    dislikeSearched: false,
    likePage: 1,
    dislikePage: 1,
    likeHasMore: false,
    dislikeHasMore: false,
    likeTotal: 0,
    dislikeTotal: 0,
    submitting: false,
    saveError: '',
    failedOperation: '',
    rankTab: 'like',
    rankingsLoading: false,
    rankingsError: '',
    likeTop10: [],
    dislikeTop10: [],
  },

  onLoad() {
    this._alive = true;
    this._searchTimers = { like: null, dislike: null };
    this._searchSerial = { like: 0, dislike: 0 };
    this._bootstrapRequestId = 0;
    this._rankingRequestId = 0;
    this.bootstrap();
  },

  onUnload() {
    this._alive = false;
    VOTE_TYPES.forEach((type) => {
      if (this._searchTimers[type]) clearTimeout(this._searchTimers[type]);
      this._searchSerial[type] += 1;
    });
    this._bootstrapRequestId += 1;
    this._rankingRequestId += 1;
  },

  bootstrap() {
    const requestId = ++this._bootstrapRequestId;
    this.setData({ pageLoading: true, pageError: '' });
    return api.call('getWeeklyVote').then((result) => {
      if (!this._alive || requestId !== this._bootstrapRequestId) return null;
      const myVote = result.myVote || null;
      this.setData({
        pageLoading: false,
        canVote: !!result.canVote,
        isAdmin: !!result.isAdmin,
        weekText: formatWeekText(result.week),
        viewingHistory: false,
        rankingWeekOffset: 0,
        rankingLoadedWeekOffset: 0,
        rankingWeekId: result.week && result.week.weekId || '',
        rankingWeekText: formatWeekText(result.week),
        myVote,
        likeChoice: myVote ? myVote.like : null,
        dislikeChoice: myVote ? myVote.dislike : null,
      });
      if (result.isAdmin) return this.loadRankings();
      return null;
    }).catch((error) => {
      if (!this._alive || requestId !== this._bootstrapRequestId) return;
      this.setData({ pageLoading: false, pageError: error.message || '投票信息加载失败，请重试' });
    });
  },

  retryBootstrap() {
    this.bootstrap();
  },

  onSearchInput(event) {
    const type = String(event.currentTarget.dataset.type || '');
    if (VOTE_TYPES.indexOf(type) < 0) return;
    const keyword = String(event.detail.value || '').slice(0, 30);
    const patch = {};
    patch[type + 'Keyword'] = keyword;
    patch[type + 'SearchError'] = '';
    patch[type + 'Searched'] = false;
    this.setData(patch);
    if (this._searchTimers[type]) clearTimeout(this._searchTimers[type]);
    this._searchTimers[type] = setTimeout(() => {
      if (this._alive) this.searchCandidates(type, keyword, 1, false);
    }, 300);
  },

  onSearchFocus(event) {
    const type = String(event.currentTarget.dataset.type || '');
    if (VOTE_TYPES.indexOf(type) < 0) return;
    this.searchCandidates(type, this.data[type + 'Keyword'], 1, false);
  },

  searchCandidates(type, keyword, page, append) {
    const normalizedKeyword = String(keyword || '').slice(0, 30);
    const requestId = ++this._searchSerial[type];
    const loadingPatch = {};
    loadingPatch[type + 'Searching'] = true;
    loadingPatch[type + 'SearchError'] = '';
    this.setData(loadingPatch);
    return api.call('searchWeeklyVoteUsers', { keyword: normalizedKeyword, page, pageSize: 20 }).then((result) => {
      if (!this._alive || requestId !== this._searchSerial[type] || normalizedKeyword !== this.data[type + 'Keyword']) return;
      const previous = append ? this.data[type + 'Results'] : [];
      const patch = {};
      patch[type + 'Results'] = previous.concat(result.users || []);
      patch[type + 'Searching'] = false;
      patch[type + 'Page'] = Number(result.page) || page;
      patch[type + 'HasMore'] = !!result.hasMore;
      patch[type + 'Total'] = Number(result.total) || 0;
      patch[type + 'Searched'] = true;
      this.setData(patch);
    }).catch((error) => {
      if (!this._alive || requestId !== this._searchSerial[type] || normalizedKeyword !== this.data[type + 'Keyword']) return;
      const patch = {};
      patch[type + 'Searching'] = false;
      patch[type + 'SearchError'] = error.message || '用户搜索失败，请重试';
      this.setData(patch);
    });
  },

  onLoadMoreCandidates(event) {
    const type = String(event.currentTarget.dataset.type || '');
    if (VOTE_TYPES.indexOf(type) < 0 || this.data[type + 'Searching'] || !this.data[type + 'HasMore']) return;
    this.searchCandidates(type, this.data[type + 'Keyword'], this.data[type + 'Page'] + 1, true);
  },

  onChooseCandidate(event) {
    const type = String(event.currentTarget.dataset.type || '');
    const openid = String(event.currentTarget.dataset.openid || '');
    if (VOTE_TYPES.indexOf(type) < 0 || !openid) return null;
    if (this._submitting) {
      wx.showToast({ title: '正在自动保存，请稍候', icon: 'none' });
      return null;
    }
    const user = this.data[type + 'Results'].find((item) => item.openid === openid);
    if (!user) return null;
    const otherType = type === 'like' ? 'dislike' : 'like';
    const otherChoice = this.data[otherType + 'Choice'];
    if (otherChoice && otherChoice.openid === openid) {
      wx.showToast({ title: '最喜欢和最讨厌的队员不能是同一人', icon: 'none' });
      return null;
    }
    if (this._searchTimers[type]) clearTimeout(this._searchTimers[type]);
    this._searchSerial[type] += 1;
    const patch = { saveError: '', failedOperation: '' };
    patch[type + 'Choice'] = user;
    patch[type + 'Reselecting'] = false;
    patch[type + 'Keyword'] = '';
    patch[type + 'Results'] = [];
    patch[type + 'Searching'] = false;
    patch[type + 'HasMore'] = false;
    patch[type + 'SearchError'] = '';
    patch[type + 'Searched'] = false;
    this.setData(patch);
    return this.autoSaveVote();
  },

  onResetChoice(event) {
    const type = String(event.currentTarget.dataset.type || '');
    if (VOTE_TYPES.indexOf(type) < 0) return null;
    if (this._submitting) {
      wx.showToast({ title: '正在自动保存，请稍候', icon: 'none' });
      return null;
    }
    if (this._searchTimers[type]) clearTimeout(this._searchTimers[type]);
    const patch = { saveError: '', failedOperation: '' };
    patch[type + 'Reselecting'] = true;
    patch[type + 'Keyword'] = '';
    patch[type + 'Results'] = [];
    patch[type + 'SearchError'] = '';
    patch[type + 'Searched'] = false;
    this.setData(patch);
    return this.searchCandidates(type, '', 1, false);
  },

  onCancelReselect(event) {
    const type = String(event.currentTarget.dataset.type || '');
    if (VOTE_TYPES.indexOf(type) < 0) return;
    if (this._searchTimers[type]) clearTimeout(this._searchTimers[type]);
    this._searchSerial[type] += 1;
    const patch = {};
    patch[type + 'Reselecting'] = false;
    patch[type + 'Keyword'] = '';
    patch[type + 'Results'] = [];
    patch[type + 'Searching'] = false;
    patch[type + 'HasMore'] = false;
    patch[type + 'SearchError'] = '';
    patch[type + 'Searched'] = false;
    this.setData(patch);
  },

  onCancelVote(event) {
    const type = String(event.currentTarget.dataset.type || '');
    if (VOTE_TYPES.indexOf(type) < 0) return null;
    return this.cancelVote(type);
  },

  cancelVote(type) {
    const cancelType = String(type || this._cancelType || '');
    if (VOTE_TYPES.indexOf(cancelType) < 0) return null;
    if (this._submitting) {
      wx.showToast({ title: '正在保存，请稍候', icon: 'none' });
      return this._savePromise || null;
    }
    this._cancelType = cancelType;
    this._submitting = true;
    this.setData({ submitting: true, saveError: '', failedOperation: '' });
    this._savePromise = api.call('cancelWeeklyVote', { type: cancelType }).then((result) => {
      if (!this._alive) return null;
      this.applyCancelledSelection(cancelType, result.myVote || null);
      wx.showToast({ title: cancelType === 'like' ? '喜欢投票已取消' : '讨厌投票已取消', icon: 'success' });
      if (this.data.isAdmin) return this.loadRankings();
      return null;
    }).catch((error) => {
      if (!this._alive) return;
      const message = error.message || '取消投票失败，请重试';
      this.setData({ submitting: false, saveError: message, failedOperation: 'cancel' });
      wx.showToast({ title: message, icon: 'none' });
    }).finally(() => {
      this._submitting = false;
      this._savePromise = null;
    });
    return this._savePromise;
  },

  applyCancelledSelection(type, myVote) {
    if (this._searchTimers[type]) clearTimeout(this._searchTimers[type]);
    this._searchSerial[type] += 1;
    const patch = {
      myVote: myVote || null,
      submitting: false,
      saveError: '',
      failedOperation: '',
    };
    patch[type + 'Choice'] = null;
    patch[type + 'Reselecting'] = false;
    patch[type + 'Keyword'] = '';
    patch[type + 'Results'] = [];
    patch[type + 'Searching'] = false;
    patch[type + 'HasMore'] = false;
    patch[type + 'SearchError'] = '';
    patch[type + 'Searched'] = false;
    this.setData(patch);
  },

  autoSaveVote() {
    if (this._submitting) return this._savePromise || null;
    if (!this.data.canVote) {
      wx.showToast({ title: '请先在「我的」中设置昵称', icon: 'none' });
      return null;
    }
    const likeChoice = this.data.likeChoice;
    const dislikeChoice = this.data.dislikeChoice;
    if (!likeChoice && !dislikeChoice) return null;
    if (likeChoice && dislikeChoice && likeChoice.openid === dislikeChoice.openid) {
      wx.showToast({ title: '最喜欢和最讨厌的队员不能是同一人', icon: 'none' });
      return null;
    }
    this._submitting = true;
    this.setData({ submitting: true, saveError: '', failedOperation: '' });
    this._savePromise = api.call('submitWeeklyVote', {
      likeOpenid: likeChoice ? likeChoice.openid : '',
      dislikeOpenid: dislikeChoice ? dislikeChoice.openid : '',
    }).then((result) => {
      if (!this._alive) return null;
      this.setData({ submitting: false, myVote: result.myVote, saveError: '', failedOperation: '' });
      wx.showToast({ title: '本周投票已自动保存', icon: 'success' });
      if (this.data.isAdmin) return this.loadRankings();
      return null;
    }).catch((error) => {
      if (!this._alive) return;
      const message = error.message || '投票保存失败，请重试';
      this.setData({ submitting: false, saveError: message, failedOperation: 'save' });
      wx.showToast({ title: message, icon: 'none' });
    }).finally(() => {
      this._submitting = false;
      this._savePromise = null;
    });
    return this._savePromise;
  },

  retryPendingOperation() {
    if (this.data.failedOperation === 'cancel') return this.cancelVote();
    return this.autoSaveVote();
  },

  onRankTab(event) {
    const tab = String(event.currentTarget.dataset.tab || '');
    if (tab === 'like' || tab === 'dislike') this.setData({ rankTab: tab });
  },

  onPreviousWeek() {
    if (!this.data.isAdmin) return null;
    this.setData({ rankingWeekOffset: this.data.rankingWeekOffset - 1 });
    return this.loadRankings();
  },

  onNextWeek() {
    if (!this.data.isAdmin || this.data.rankingWeekOffset >= 0) return null;
    this.setData({ rankingWeekOffset: this.data.rankingWeekOffset + 1 });
    return this.loadRankings();
  },

  onCurrentWeek() {
    if (!this.data.isAdmin) return null;
    if (this.data.rankingWeekOffset === 0) {
      this.setData({ viewingHistory: false });
      return null;
    }
    this.setData({ rankingWeekOffset: 0 });
    return this.loadRankings();
  },

  loadRankings() {
    if (!this.data.isAdmin) return Promise.resolve();
    const weekOffset = this.data.rankingWeekOffset;
    const requestId = ++this._rankingRequestId;
    const loadingPatch = {
      rankingsLoading: true,
      rankingsError: '',
      viewingHistory: weekOffset < 0,
    };
    if (this.data.rankingLoadedWeekOffset !== weekOffset) {
      Object.assign(loadingPatch, {
        rankingWeekId: '',
        rankingWeekText: '',
        likeTop10: [],
        dislikeTop10: [],
      });
    }
    this.setData(loadingPatch);
    return api.call('getWeeklyVoteRankings', { weekOffset }).then((result) => {
      if (!this._alive || !this.data.isAdmin || requestId !== this._rankingRequestId) return;
      this.setData({
        rankingsLoading: false,
        rankingLoadedWeekOffset: weekOffset,
        rankingWeekId: result.week && result.week.weekId || '',
        rankingWeekText: formatWeekText(result.week),
        viewingHistory: weekOffset < 0,
        likeTop10: result.likeTop10 || [],
        dislikeTop10: result.dislikeTop10 || [],
      });
    }).catch((error) => {
      if (!this._alive || requestId !== this._rankingRequestId) return;
      this.setData({ rankingsLoading: false, rankingsError: error.message || '榜单加载失败，请重试' });
    });
  },
});
