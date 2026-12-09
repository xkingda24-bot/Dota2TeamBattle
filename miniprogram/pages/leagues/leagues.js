const api = require('../../utils/api');
const { selectTabBar } = require('../../utils/tab-bar');

const SWIPE_DIRECTION_THRESHOLD = 8;
const SWIPE_DISTANCE = 36;

async function withRegistrationCounts(league) {
  const { id, playerFilled, waitlistFilled, waitlistLimit } = league;
  if (playerFilled != null && (waitlistFilled != null || waitlistLimit === 0)) return league;

  // 兼容只返回名额的旧版联赛列表接口。
  try {
    const { groups } = await api.call('getElevenCup', { leagueId: id });
    const player = groups.find((group) => group.role === 'player');
    const waitlist = groups.find((group) => group.role === 'waitlist');
    return {
      ...league,
      playerFilled: playerFilled ?? player?.roster?.length ?? null,
      waitlistFilled: waitlistFilled ?? waitlist?.roster?.length ?? null,
    };
  } catch (_) {
    return league;
  }
}

Page({
  data: {
    leagues: [],
    nextOffset: null,
    canCreate: false,
    loading: false,
    loadError: '',
    showForm: false,
    editingLeague: null,
    saving: false,
    formError: '',
    deletingId: '',
    revealedLeagueId: '',
    revealedSide: 'right',
  },

  onShow() {
    selectTabBar(this, 1);
    this.loadLeagues();
  },

  onHide() {
    this.cancelCardTouch();
    if (this.data.revealedLeagueId) this.setData({ revealedLeagueId: '' });
  },

  onPullDownRefresh() {
    this.loadLeagues().finally(() => wx.stopPullDownRefresh());
  },

  reload() {
    return this.loadLeagues();
  },

  loadMore() {
    return this.loadLeagues(this.data.nextOffset);
  },

  async loadLeagues(offset = 0) {
    if (this.data.loading || this.data.deletingId || this.data.showForm || offset === null) return;
    this.setData({ loading: true, loadError: '', revealedLeagueId: '' });
    try {
      const { leagues, canCreate, nextOffset } = await api.call('listLeagues', { offset });
      const previous = offset ? this.data.leagues : [];
      const existingIds = new Set(previous.map((league) => league.id));
      const newLeagues = await Promise.all(leagues.filter((league) => !existingIds.has(league.id)).map(withRegistrationCounts));
      this.setData({
        leagues: previous.concat(newLeagues),
        nextOffset,
        canCreate,
      });
      if (!canCreate && this.data.showForm) this.setFormVisible(false);
    } catch (error) {
      this.setData({ loadError: error.cloud ? '暂时无法加载联赛' : error.message });
    } finally {
      this.setData({ loading: false });
    }
  },

  openForm() {
    if (this.data.canCreate && !this.data.deletingId) this.setFormVisible(true);
  },

  openEditForm({ currentTarget: { dataset: { id } } }) {
    if (!this.canManageLeague(id) || this.data.revealedLeagueId !== id) return;
    const league = this.data.leagues.find((item) => item.id === id);
    if (league) this.setFormVisible(true, league);
  },

  closeForm() {
    if (!this.data.saving) this.setFormVisible(false);
  },

  setFormVisible(showForm, editingLeague = null) {
    this.setData({ showForm, editingLeague, formError: '', revealedLeagueId: '' });
    this.getTabBar?.()?.setData({ hidden: showForm });
  },

  noop() {},

  openLeague({ currentTarget: { dataset: { id } } }) {
    const { deletingId, revealedLeagueId } = this.data;
    if (deletingId || Date.now() < (this._blockCardTapUntil || 0)) return;
    if (revealedLeagueId) {
      this.setData({ revealedLeagueId: '' });
      if (revealedLeagueId === id) return;
    }
    wx.navigateTo({ url: '/pages/eleven-cup/eleven-cup?id=' + encodeURIComponent(id) });
  },

  canManageLeague(id) {
    const { canCreate, loading, deletingId } = this.data;
    return canCreate && !loading && !deletingId && !!id;
  },

  startCardTouch({ currentTarget: { dataset: { id } }, touches }) {
    this.cancelCardTouch();
    if (!this.canManageLeague(id) || touches.length !== 1) return;
    const { clientX, clientY, identifier } = touches[0];
    this._cardTouch = { id, clientX, clientY, identifier, axis: '' };
  },

  moveCardTouch({ touches }) {
    const touch = this._cardTouch;
    if (!touch) return;
    if (touches.length !== 1) {
      this.cancelCardTouch();
      return;
    }
    if (touch.axis) return;
    const dx = Math.abs(touches[0].clientX - touch.clientX);
    const dy = Math.abs(touches[0].clientY - touch.clientY);
    if (Math.max(dx, dy) > SWIPE_DIRECTION_THRESHOLD) touch.axis = dx > dy ? 'horizontal' : 'vertical';
  },

  endCardTouch({ changedTouches }) {
    const touch = this._cardTouch;
    this.cancelCardTouch();
    if (!touch || touch.axis === 'vertical' || !this.canManageLeague(touch.id)) return;
    const end = changedTouches.find(({ identifier }) => identifier === touch.identifier);
    if (!end) return;
    const dx = end.clientX - touch.clientX;
    const dy = end.clientY - touch.clientY;
    if (Math.abs(dx) < SWIPE_DISTANCE || Math.abs(dx) <= Math.abs(dy)) return;

    this._blockCardTapUntil = Date.now() + 300;
    const side = dx < 0 ? 'right' : 'left';
    if (this.data.revealedLeagueId === touch.id && this.data.revealedSide !== side) {
      this.setData({ revealedLeagueId: '' });
    } else {
      this.setData({ revealedLeagueId: touch.id, revealedSide: side });
    }
  },

  cancelCardTouch() {
    this._cardTouch = null;
  },

  onCardLongPress({ currentTarget: { dataset: { id } } }) {
    if (!this.canManageLeague(id)) return;
    this._blockCardTapUntil = Date.now() + 300;
    this.setData({ revealedLeagueId: id, revealedSide: 'right' });
  },

  confirmDelete({ currentTarget: { dataset: { id } } }) {
    if (!this.canManageLeague(id) || this.data.revealedLeagueId !== id) return;
    const league = this.data.leagues.find((item) => item.id === id);
    if (!league) return;
    this.setData({ deletingId: id, revealedLeagueId: '' });
    wx.showModal({
      title: '删除联赛',
      content: `确定删除「${league.name}」？删除后将关闭报名和刀币投入，已投入的刀币仍计入历史记录。`,
      confirmText: '确认删除',
      confirmColor: '#c9352d',
      success: ({ confirm }) => {
        if (confirm) this.deleteLeague(id);
        else this.setData({ deletingId: '' });
      },
      fail: () => this.setData({ deletingId: '' }),
    });
  },

  async deleteLeague(id) {
    try {
      await api.call('deleteLeague', { leagueId: id });
      const { leagues, nextOffset } = this.data;
      this.setData({
        leagues: leagues.filter((league) => league.id !== id),
        nextOffset: nextOffset === null || id === 'elevenCup' ? nextOffset : nextOffset - 1,
      });
      wx.showToast({ title: '已删除联赛', icon: 'success' });
    } catch (error) {
      wx.showModal({
        title: '删除联赛',
        content: error.cloud ? '删除结果暂未确认，请刷新联赛列表' : error.message,
        showCancel: false,
      });
    } finally {
      this.setData({ deletingId: '' });
    }
  },

  async submitLeague({ detail: { value } }) {
    const { canCreate, showForm, saving, editingLeague } = this.data;
    if (!canCreate || !showForm || saving) return;
    const name = String(value.name || '').trim();
    const playerLimit = Number(value.playerLimit);
    const waitlistLimit = Number(value.waitlistLimit);
    if (!name) {
      this.setData({ formError: '请填写联赛名称' });
      return;
    }
    if (!/^[0-9]+$/.test(value.playerLimit) || !Number.isSafeInteger(playerLimit) || playerLimit < 1) {
      this.setData({ formError: '队员数须为正整数' });
      return;
    }
    if (!/^[0-9]+$/.test(value.waitlistLimit) || !Number.isSafeInteger(waitlistLimit)) {
      this.setData({ formError: '请填写替补数，可填 0' });
      return;
    }

    const settings = { name, playerLimit, waitlistLimit };
    this.setData({ saving: true, formError: '' });
    try {
      if (editingLeague) {
        const updated = await api.call('updateLeague', { leagueId: editingLeague.id, ...settings });
        this.setData({ leagues: this.data.leagues.map((league) => league.id === updated.id ? updated : league) });
        this.setFormVisible(false);
        wx.showToast({ title: '已保存联赛', icon: 'success' });
      } else {
        const { id } = await this.createLeague(settings);
        this.setFormVisible(false);
        wx.navigateTo({
          url: '/pages/eleven-cup/eleven-cup?id=' + encodeURIComponent(id),
          fail: () => this.loadLeagues(),
        });
      }
    } catch (error) {
      if (error.message === '此创建请求对应的联赛已删除') this._creationRequest = null;
      const retryMessage = editingLeague ? '保存结果暂未确认，请重试' : '创建结果暂未确认，请重试';
      this.setData({ formError: error.cloud ? retryMessage : error.message });
    } finally {
      this.setData({ saving: false });
    }
  },

  async createLeague(settings) {
    const { name, playerLimit, waitlistLimit } = settings;
    const previous = this._creationRequest;
    if (!previous || previous.name !== name || previous.playerLimit !== playerLimit || previous.waitlistLimit !== waitlistLimit) {
      const requestId = Date.now().toString(36) + Math.random().toString(36).slice(2);
      this._creationRequest = { ...settings, requestId };
    }
    const result = await api.call('createLeague', this._creationRequest);
    this._creationRequest = null;
    return result;
  },
});
