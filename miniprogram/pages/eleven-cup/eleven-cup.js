const api = require('../../utils/api');
const { loginCode, readCoinQuantity } = require('../../utils/coin-payment');
const { buildPageItems } = require('../../utils/page-items');

const INSUFFICIENT_COIN_BALANCE = '刀币余额不足';
const RANKING_PAGE_SIZE = 10;
const LEGACY_RANKING_LIMIT = 30;

Page({
  data: {
    leagueId: 'elevenCup',
    league: null,
    rosterIndex: 0,
    loading: false,
    loadError: '',
    saving: '',
    registrationError: '',
    coinBalance: null,
    coinMessage: '',
    walletBusy: false,
    pendingContribution: null,
    topRanking: [],
    topRankingLoading: false,
    topRankingError: false,
    rankingOpen: false,
    rankingLoading: false,
    rankingError: '',
    ranking: [],
    rankingPage: 1,
    rankingTotalPages: 0,
    rankingPageItems: [],
    rankingLimited: false,
  },

  onLoad({ id } = {}) {
    if (id !== undefined) this.setData({ leagueId: id });
  },

  onShow() {
    this.loadLeague();
  },

  onUnload() {
    this._rankingRequestId = (this._rankingRequestId || 0) + 1;
    this._topRankingRequestId = (this._topRankingRequestId || 0) + 1;
  },

  async onPullDownRefresh() {
    try {
      const wallet = this.selectComponent('#league-coin-wallet');
      await Promise.all([this.loadLeague(), !this.data.walletBusy && wallet?.refreshBalance()]);
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async loadLeague() {
    if (this.data.loading || this.data.saving) return;
    this.setData({ loading: true, loadError: '' });
    try {
      this.setData({ league: await api.call('getElevenCup', { leagueId: this.data.leagueId }) });
    } catch (error) {
      this.setData({ loadError: error.cloud ? '联赛暂时无法加载，请重试' : error.message });
      if (error.message === '联赛已删除') this.setData({ league: null, rankingOpen: false });
    } finally {
      this.setData({ loading: false });
    }
    if (!this.data.loadError) await this.refreshRankings();
  },

  onWalletChange({ detail }) {
    this.setData({ coinBalance: detail.balance, pendingContribution: detail.pending });
  },

  onWalletBusy({ detail }) {
    this.setData({ walletBusy: detail.busy });
  },

  goProfile() {
    wx.navigateTo({ url: '/pages/profile-edit/profile-edit' });
  },

  selectRoster(event) {
    this.setData({ rosterIndex: Number(event.currentTarget.dataset.index) });
  },

  register(event) {
    return this.saveRegistration(event.currentTarget.dataset.role);
  },

  confirmCancellation() {
    wx.showModal({
      title: '取消报名',
      content: '确定要退出本次报名吗？名额将自动释放。',
      confirmText: '确认取消',
      success: ({ confirm }) => {
        if (confirm) this.saveRegistration();
      },
    });
  },

  async saveRegistration(role) {
    const { saving, loading, league, leagueId } = this.data;
    if (saving || loading || !league || !league.registrationOpen) return;
    this.setData({ saving: role || 'cancel', registrationError: '' });
    try {
      const updated = role
        ? await api.call('registerElevenCup', { role, leagueId })
        : await api.call('cancelElevenCupRegistration', { leagueId });
      const rosterIndex = role ? (updated.myRole === 'waitlist' ? 1 : 0) : this.data.rosterIndex;
      this.setData({ league: updated, rosterIndex });
      const title = !role ? '已取消' : updated.auto ? '队员已满，已加入替补' : updated.myRole === 'waitlist' ? '替补报名成功' : '报名成功';
      wx.showToast({ title, icon: 'success' });
    } catch (error) {
      this.setData({ registrationError: error.cloud ? '操作结果暂未确认，请刷新报名状态' : error.message });
    } finally {
      this.setData({ saving: '' });
    }
    if (this.data.registrationError) await this.loadLeague();
  },

  async contributeCoins() {
    const { league, leagueId, coinBalance, saving, walletBusy, pendingContribution } = this.data;
    if (!league?.coinPaymentsConfigured || saving || walletBusy) return;
    if (!pendingContribution) {
      if (coinBalance === null) return;
      if (coinBalance === 0) {
        this.showInsufficientCoinBalance();
        return;
      }
    }

    const quantity = pendingContribution ? pendingContribution.quantity : await readCoinQuantity('投入刀币支持联赛', '确认投入');
    if (quantity === null || this.data.saving || this.data.walletBusy) return;
    if (!pendingContribution) {
      const balance = this.data.coinBalance;
      if (balance === null) return;
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        this.setData({ coinMessage: '请输入大于 0 的整数刀币数量' });
        return;
      }
      if (quantity > balance) {
        this.showInsufficientCoinBalance();
        return;
      }
    }
    const pending = pendingContribution || {
      quantity, requestId: Date.now().toString(36) + Math.random().toString(36).slice(2),
    };
    this.setData({ saving: 'contribution', coinMessage: '' });
    let reloadBalance = false;
    try {
      const code = await loginCode();
      const result = await api.call('contributeElevenCupCoins', { ...pending, code, leagueId });
      if (result.status === 'counted') {
        this.setData({
          league: { ...this.data.league, coinPoolCount: result.coinPoolCount },
          pendingContribution: null,
          coinMessage: '已投入 ' + quantity + ' 刀币',
        });
        reloadBalance = true;
        this.refreshRankings();
      } else {
        this.setData({ pendingContribution: result.pending, coinMessage: '有一笔投入待确认，可以继续核对' });
      }
    } catch (error) {
      if (error.biz && error.message.startsWith(INSUFFICIENT_COIN_BALANCE)) {
        this.setData({ pendingContribution: null });
        this.showInsufficientCoinBalance(error.message);
        reloadBalance = true;
      } else {
        this.setData({ pendingContribution: pending, coinMessage: '投入结果待确认，重试会核对同一笔投入' });
      }
    } finally {
      this.setData({ saving: '' }, () => {
        if (reloadBalance) this.selectComponent('#league-coin-wallet')?.refreshBalance();
      });
    }
  },

  showInsufficientCoinBalance(message = INSUFFICIENT_COIN_BALANCE) {
    this.setData({ coinMessage: message });
    wx.showToast({ title: INSUFFICIENT_COIN_BALANCE, icon: 'none' });
  },

  refreshRankings() {
    return Promise.all([
      this.loadTopContributors(),
      this.data.rankingOpen && this.loadRanking(this.data.rankingPage),
    ]);
  },

  async loadTopContributors() {
    const requestId = (this._topRankingRequestId || 0) + 1;
    this._topRankingRequestId = requestId;
    this.setData({ topRankingLoading: true, topRankingError: false });
    try {
      const rows = await api.call('getElevenCupCoinRanking', { leagueId: this.data.leagueId, preview: true });
      if (requestId === this._topRankingRequestId) this.setData({ topRanking: rows.slice(0, 3) });
    } catch (_) {
      if (requestId === this._topRankingRequestId) this.setData({ topRankingError: true });
    } finally {
      if (requestId === this._topRankingRequestId) this.setData({ topRankingLoading: false });
    }
  },

  openRanking() {
    this.setData({
      rankingOpen: true, ranking: [], rankingPage: 1, rankingTotalPages: 0, rankingPageItems: [], rankingLimited: false,
    });
    return this.loadRanking(1);
  },

  closeRanking() {
    this._rankingRequestId = (this._rankingRequestId || 0) + 1;
    this.setData({ rankingOpen: false, rankingLoading: false });
  },

  selectRankingPage({ currentTarget }) {
    const page = Number(currentTarget.dataset.page);
    const { rankingPage, rankingTotalPages, rankingLoading } = this.data;
    if (rankingLoading || !Number.isInteger(page) || page < 1 || page > rankingTotalPages || page === rankingPage) return;
    return this.loadRanking(page);
  },

  retryRanking() {
    return this.loadRanking(this._rankingTargetPage || 1);
  },

  async loadRanking(page) {
    if (!this.data.rankingOpen) return;
    const requestId = (this._rankingRequestId || 0) + 1;
    this._rankingRequestId = requestId;
    this._rankingTargetPage = page;
    this.setData({ rankingLoading: true, rankingError: '' });
    try {
      const response = await api.call('getElevenCupCoinRanking', { leagueId: this.data.leagueId, page });
      if (requestId !== this._rankingRequestId) return;
      const legacy = Array.isArray(response);
      let result = response;
      if (legacy) {
        const totalPages = Math.ceil(response.length / RANKING_PAGE_SIZE);
        const currentPage = Math.min(page, totalPages || 1);
        const offset = (currentPage - 1) * RANKING_PAGE_SIZE;
        result = { items: response.slice(offset, offset + RANKING_PAGE_SIZE), page: currentPage, totalPages };
      }
      if (!Array.isArray(result.items)) throw new Error('榜单结果缺少分页数据');
      this.setData({
        ranking: result.items,
        rankingPage: result.page,
        rankingTotalPages: result.totalPages,
        rankingPageItems: buildPageItems(result.page, result.totalPages),
        rankingLimited: legacy && response.length === LEGACY_RANKING_LIMIT,
      });
    } catch (_) {
      if (requestId === this._rankingRequestId) this.setData({ rankingError: '榜单暂时无法加载' });
    } finally {
      if (requestId === this._rankingRequestId) this.setData({ rankingLoading: false });
    }
  },

  noop() {},
});
