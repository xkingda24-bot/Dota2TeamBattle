/**
 * pages/history/history.js - 完整历史赛事
 *
 * 数据来自 listHistory 的数字页码分页：每页固定 10 场，首次/筛选变化时统计总数，
 * 后续翻页复用总数并只读取目标页。支持上一页、下一页和任意数字页跳转。
 */
const api = require('../../utils/api');
const tournamentEntry = require('../../utils/tournament-entry');
const { getTodayBoundary } = require('../../utils/date-time');
const { itemId } = require('../../utils/history-merge');
const { settleUntilDone } = require('../../utils/season-settle');
const { selectTabBar } = require('../../utils/tab-bar');

const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE = 450;

function phaseText(status) {
  if (status === 'registration') return '报名中';
  if (status === 'draft') return '选人中';
  if (status === 'battle') return '对战中';
  return '已结束';
}

function decorate(item) {
  return Object.assign({}, item, {
    phaseText: phaseText(item.status),
    phaseClass:
      item.status === 'registration'
        ? 'phase-registration'
        : item.status === 'draft'
        ? 'phase-draft'
        : item.status === 'battle'
        ? 'phase-battle'
        : 'phase-finished',
  });
}

function buildPageItems(page, totalPages) {
  const total = Math.max(0, Number(totalPages) || 0);
  if (!total) return [];
  const numberItem = (value) => ({
    key: 'page-' + value,
    label: String(value),
    page: value,
    active: value === page,
    ellipsis: false,
  });
  if (total <= 5) {
    const items = [];
    for (let value = 1; value <= total; value += 1) items.push(numberItem(value));
    return items;
  }

  // 首页、末页和当前页前后各一页；靠近两端时补足到第 3 / 倒数第 3 页。
  const pages = new Set([1, total]);
  for (let value = page - 1; value <= page + 1; value += 1) {
    if (value > 0 && value <= total) pages.add(value);
  }
  if (page <= 2 && total >= 3) pages.add(3);
  if (page >= total - 1 && total >= 3) pages.add(total - 2);

  const sorted = Array.from(pages).sort((a, b) => a - b);
  const items = [];
  let previous = 0;
  sorted.forEach((value) => {
    if (previous && value - previous > 1) {
      items.push({ key: 'gap-' + previous + '-' + value, label: '…', page: 0, active: false, ellipsis: true });
    }
    items.push(numberItem(value));
    previous = value;
  });
  return items;
}

Page({
  data: {
    items: [],
    loading: false,
    loadingMore: false,
    error: '',
    hasMore: false,
    total: 0,
    totalPages: 0,
    page: 1,
    pageItems: [],
    pageScrollTarget: 'page-number-page-1',
    keywordInput: '',
    keyword: '',
    seasonId: '',
    seasons: [],
    currentSeasonId: '',
    deleteBusyId: '',
    settleBusyId: '',
    // 报名阶段进赛事的暗号弹窗
    secretModal: false,
    secretTargetId: '',
    secretTargetName: '',
    secretInput: '',
    secretChecking: false,
  },

  onShow() {
    selectTabBar(this, 2);
    this.loadFirstPage();
  },

  onPullDownRefresh() {
    this.loadFirstPage().finally(() => wx.stopPullDownRefresh());
  },

  onUnload() {
    if (this._searchTimer) clearTimeout(this._searchTimer);
  },

  /* ---------- 数据加载 ---------- */

  loadFirstPage() {
    this._requestId = (this._requestId || 0) + 1;
    const requestId = this._requestId;
    this.setData({
      loading: true,
      loadingMore: false,
      error: '',
      items: [],
      hasMore: false,
      total: 0,
      totalPages: 0,
      page: 1,
      pageItems: [],
      pageScrollTarget: 'page-number-page-1',
    });
    return this.fetchPage(requestId, 1, true);
  },

  loadNextPage() {
    return this.loadPage(this.data.page + 1);
  },

  loadPreviousPage() {
    return this.loadPage(this.data.page - 1);
  },

  goToPage(e) {
    return this.loadPage(Number(e.currentTarget.dataset && e.currentTarget.dataset.page));
  },

  loadPage(targetPage) {
    const target = Number(targetPage);
    if (!Number.isInteger(target) || target < 1 || target > this.data.totalPages ||
      target === this.data.page || this.data.loading || this.data.loadingMore) return Promise.resolve();
    this._requestId = (this._requestId || 0) + 1;
    const requestId = this._requestId;
    this.setData({ loadingMore: true, error: '' });
    return this.fetchPage(requestId, target, false);
  },

  fetchPage(requestId, targetPage, includeTotal) {
    const todayStart = getTodayBoundary(new Date());
    return api
      .call('listHistory', {
        todayStart,
        limit: PAGE_SIZE,
        page: targetPage,
        includeTotal: includeTotal === true,
        seasonId: this.data.seasonId,
        keyword: this.data.keyword,
      })
      .then((d) => {
        if (requestId !== this._requestId) return;
        const total = includeTotal ? Math.max(0, Number(d.total) || 0) : this.data.total;
        const totalPages = includeTotal
          ? Math.max(0, Number(d.totalPages) || Math.ceil(total / PAGE_SIZE))
          : this.data.totalPages;
        this.setData({
          items: (d.older || []).map(decorate),
          hasMore: targetPage < totalPages,
          total,
          totalPages,
          page: targetPage,
          pageItems: buildPageItems(targetPage, totalPages),
          pageScrollTarget: 'page-number-page-' + targetPage,
          seasons: (d.seasons && d.seasons.length ? d.seasons : this.data.seasons),
          currentSeasonId: d.currentSeasonId || this.data.currentSeasonId,
          loading: false,
          loadingMore: false,
          error: '',
        });
      })
      .catch((err) => {
        if (requestId !== this._requestId) return;
        this.setData({
          loading: false,
          loadingMore: false,
          error: err.message || '历史赛事加载失败，请重试',
        });
      });
  },

  retry() {
    const targetPage = this.data.page || 1;
    this._requestId = (this._requestId || 0) + 1;
    const requestId = this._requestId;
    this.setData({ loadingMore: !!this.data.items.length, loading: !this.data.items.length, error: '' });
    return this.fetchPage(requestId, targetPage, this.data.totalPages <= 0);
  },

  /* ---------- 搜索 ---------- */

  onKeywordInput(e) {
    const value = (e.detail && e.detail.value) || '';
    this.setData({ keywordInput: value });
    if (this._searchTimer) clearTimeout(this._searchTimer);
    this._searchTimer = setTimeout(() => {
      const keyword = value.trim();
      if (keyword === this.data.keyword) return;
      this.setData({ keyword });
      this.loadFirstPage();
    }, SEARCH_DEBOUNCE);
  },

  onKeywordConfirm(e) {
    if (this._searchTimer) clearTimeout(this._searchTimer);
    const keyword = ((e.detail && e.detail.value) || '').trim();
    if (keyword === this.data.keyword) return;
    this.setData({ keyword });
    this.loadFirstPage();
  },

  onClearKeyword() {
    if (this._searchTimer) clearTimeout(this._searchTimer);
    if (!this.data.keyword && !this.data.keywordInput) return;
    this.setData({ keywordInput: '', keyword: '' });
    this.loadFirstPage();
  },

  onSelectSeason(e) {
    const seasonId = String((e.currentTarget.dataset && e.currentTarget.dataset.id) || '');
    if (seasonId === this.data.seasonId) return;
    this.setData({ seasonId });
    this.loadFirstPage();
  },

  /* ---------- 进赛事 ---------- */

  openItem(e) {
    const item = this.data.items[Number(e.currentTarget.dataset.index)];
    if (!item) return;
    const id = tournamentEntry.resolveId(item);
    const url = tournamentEntry.buildUrl(item);
    if (!id || !url) {
      wx.showToast({ title: '赛事编号缺失，请刷新后重试', icon: 'none' });
      return;
    }
    if (!tournamentEntry.requiresSecret(item, !!wx.getStorageSync('dota2_secret_' + id))) {
      wx.navigateTo({ url });
      return;
    }
    this.setData({
      secretModal: true,
      secretTargetId: id,
      secretTargetName: item.name,
      secretInput: '',
      secretChecking: false,
    });
  },

  onSecretInput(e) {
    this.setData({ secretInput: (e.detail && e.detail.value) || '' });
  },

  onConfirmSecret() {
    const id = this.data.secretTargetId;
    if (!id || this.data.secretChecking) return;
    const secret = this.data.secretInput.trim();
    if (!secret) {
      wx.showToast({ title: '请输入报名暗号', icon: 'none' });
      return;
    }
    this.setData({ secretChecking: true });
    api
      .call('checkSecret', { id, secret })
      .then((d) => {
        if (!d.correct) {
          this.setData({ secretChecking: false });
          wx.showToast({ title: '暗号错误', icon: 'none' });
          return;
        }
        wx.setStorageSync('dota2_secret_' + id, secret);
        this.setData({
          secretModal: false,
          secretChecking: false,
          secretInput: '',
          secretTargetId: '',
          secretTargetName: '',
        });
        wx.navigateTo({ url: '/pages/register/register?id=' + id });
      })
      .catch((err) => {
        this.setData({ secretChecking: false });
        wx.showToast({ title: err.message || '暗号校验失败', icon: 'none' });
      });
  },

  onCloseSecret() {
    if (this.data.secretChecking) return;
    this.setData({ secretModal: false, secretInput: '', secretTargetId: '', secretTargetName: '' });
  },

  /* ---------- 未结算比赛：创建者 / 超管手动续跑积分结算 ---------- */

  resumeSettlement(e) {
    if (this.data.settleBusyId) return;
    const item = this.data.items[Number(e.currentTarget.dataset.index)];
    if (!item || !item.canDelete || item.settled) return;
    const id = itemId(item);
    if (!id) {
      wx.showToast({ title: '赛事编号缺失，请刷新后重试', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '继续结算积分',
      content: '将为「' + item.name + '」补算剩余赛季积分，已算过的不会重复加分，确定？',
      confirmText: '继续结算',
      success: (res) => {
        if (!res.confirm) return;
        this.setData({ settleBusyId: id });
        settleUntilDone(id, {
          onProgress: (progress) => wx.showToast({
            title: '积分结算中 ' + (Number(progress.appliedEntries) || 0) + '/' + (Number(progress.participantCount) || 0),
            icon: 'none',
            duration: 2000,
          }),
        })
          .then(() => {
            wx.showToast({ title: '积分已结算', icon: 'success' });
            // 只更新这一场的结算标识，不打断当前分页位置
            const items = this.data.items.map((entry) => (
              itemId(entry) === id ? Object.assign({}, entry, { settled: true, settlementStatus: 'settled' }) : entry
            ));
            this.setData({ items });
          })
          .catch((err) => {
            wx.showToast({ title: err.message || '补算失败，请稍后重试', icon: 'none', duration: 2500 });
          })
          .finally(() => this.setData({ settleBusyId: '' }));
      },
    });
  },

  /* ---------- 管理员删除 ---------- */

  deleteItem(e) {
    if (this.data.deleteBusyId) return;
    const item = this.data.items[Number(e.currentTarget.dataset.index)];
    if (!item || !item.canDelete) return;
    const id = itemId(item);
    if (!id) {
      wx.showToast({ title: '赛事编号缺失，请刷新后重试', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '删除确认',
      content: '「' + item.name + '」及其比赛数据将被删除，确定继续？',
      confirmText: '确认删除',
      confirmColor: '#e5484d',
      success: (res) => {
        if (!res.confirm) return;
        this.setData({ deleteBusyId: id });
        api
          .call('deleteTournament', { id })
          .then(() => {
            wx.showToast({ title: '已删除', icon: 'success' });
            return this.loadFirstPage();
          })
          .catch((err) => wx.showToast({ title: err.message || '删除失败，请重试', icon: 'none' }))
          .finally(() => this.setData({ deleteBusyId: '' }));
      },
    });
  },

  noop() {},
});
