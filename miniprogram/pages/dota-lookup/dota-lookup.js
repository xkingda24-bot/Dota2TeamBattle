// pages/dota-lookup/dota-lookup.js - 战绩查询：与编辑资料段位校验同一数据源，仅查询不保存
const api = require('../../utils/api');
const { normalizeRankTier } = require('../../utils/dota-rank');
const { buildDotaLookupView } = require('../../utils/dota-lookup-view');
const { selectTabBar } = require('../../utils/tab-bar');

Page({
  data: {
    accountId: '',
    lookingUp: false,
    lookup: null,
  },

  onShow() {
    selectTabBar(this, 3);
  },

  onUnload() {
    // 页面销毁后未完成的查询响应不再写回
    this._requestId = (this._requestId || 0) + 1;
  },

  onIdInput(e) {
    this.setData({ accountId: String(e.detail.value || '').trim() });
  },

  onLookup() {
    if (this.data.lookingUp) return;
    const accountId = String(this.data.accountId || '').trim();
    if (!/^\d{5,12}$/.test(accountId)) {
      wx.showToast({ title: '请输入 5-12 位 Dota2 数字 ID', icon: 'none' });
      return;
    }
    const requestId = (this._requestId || 0) + 1;
    this._requestId = requestId;
    this.setData({ lookingUp: true, lookup: null });
    api
      .call('lookupDota', { accountId, autoSave: false })
      .then((result) => {
        if (requestId !== this._requestId || accountId !== String(this.data.accountId || '').trim()) return;
        this.setData({ lookingUp: false });
        const rankTier = normalizeRankTier(result && result.rankTier);
        if (rankTier === null || rankTier <= 0) {
          wx.showToast({ title: '未查到段位，请先打完一场排位', icon: 'none' });
          return;
        }
        this.setData({ lookup: buildDotaLookupView(result) });
      })
      .catch((err) => {
        if (requestId !== this._requestId) return;
        this.setData({ lookingUp: false });
        wx.showToast({ title: err.message || 'Dota2 ID 查询失败', icon: 'none' });
      });
  },
});
