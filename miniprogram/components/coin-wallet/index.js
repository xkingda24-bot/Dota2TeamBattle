const api = require('../../utils/api');
const { loginCode, readCoinQuantity } = require('../../utils/coin-payment');

function supportsIOSPayment() {
  const system = wx.getSystemInfoSync();
  if (system.platform !== 'ios') return true;
  const [major, minor, patch] = String(system.version || '').split('.').map(Number);
  return major > 8 || (major === 8 && (minor > 0 || (minor === 0 && patch >= 68)));
}

Component({
  options: { multipleSlots: true, styleIsolation: 'apply-shared' },

  properties: {
    enabled: {
      type: Boolean,
      value: false,
      observer(enabled) {
        if (!this._attached) return;
        if (enabled && !this.data.recharging) this.refreshBalance();
        if (!enabled) {
          this.setData({ balance: null, message: '', balanceError: '' });
          this.triggerEvent('walletchange', { balance: null, pending: null });
        }
      },
    },
    busy: { type: Boolean, value: false },
    leagueId: { type: String, value: 'elevenCup' },
    profileLayout: { type: Boolean, value: false },
  },

  data: {
    balance: null,
    loading: false,
    recharging: false,
    balanceError: '',
    message: '',
  },

  lifetimes: {
    attached() {
      this._attached = true;
      this.refreshBalance();
    },
    detached() {
      this._attached = false;
    },
  },

  pageLifetimes: {
    show() {
      if (!this.data.recharging) this.refreshBalance();
    },
  },

  methods: {
    setActivity(patch) {
      if (!this._attached) return;
      this.setData(patch);
      this.triggerEvent('busychange', { busy: this.data.loading || this.data.recharging });
    },

    refreshBalance() {
      if (this._balanceRequest) return this._balanceRequest;
      if (!this._attached || !this.data.enabled || this.data.busy) return Promise.resolve(undefined);

      this.setActivity({ loading: true, balanceError: '' });
      this._balanceRequest = loginCode().then((code) => api.call('getElevenCupCoinBalance', { code, leagueId: this.data.leagueId }))
        .then((wallet) => {
          if (this._attached && this.data.enabled) {
            this.setData({ balance: wallet.balance });
            this.triggerEvent('walletchange', { balance: wallet.balance, pending: wallet.pending });
          }
          return wallet.balance;
        })
        .catch(() => {
          if (this._attached && this.data.enabled) this.setData({ balanceError: '暂时无法查询微信刀币余额，请刷新重试' });
        })
        .finally(() => {
          this._balanceRequest = null;
          this.setActivity({ loading: false });
        });
      return this._balanceRequest;
    },

    canRecharge() {
      const { enabled, balance, loading, recharging, busy } = this.data;
      return this._attached && enabled && balance !== null && !loading && !recharging && !busy;
    },

    async recharge() {
      if (!this.canRecharge()) return;
      if (typeof wx.requestVirtualPayment !== 'function' || !supportsIOSPayment()) {
        this.setData({ message: '请更新微信后再充值，iOS 需要微信 8.0.68 或以上版本' });
        return;
      }

      const quantity = await readCoinQuantity('充值刀币（1刀币=1人民币）', '去支付');
      if (quantity === null || !this.canRecharge()) return;
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        this.setData({ message: '请输入大于 0 的整数刀币数量' });
        return;
      }

      const before = this.data.balance;
      this.setActivity({ recharging: true, message: '' });
      try {
        const code = await loginCode();
        const payData = await api.call('createElevenCupCoinRecharge', { quantity, code });
        await new Promise((resolve, reject) => wx.requestVirtualPayment({ ...payData, success: resolve, fail: reject }));
        if (!this._attached) return;
        this.setData({ message: '正在查询刀币到账…' });
        // success 回调后微信入账可能有延迟（Apple 支付链路更明显），按递增间隔轮询余额。
        let balance = before;
        for (const wait of [0, 900, 2000, 4000]) {
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          balance = await this.refreshBalance();
          if (balance > before || !this._attached) break;
        }
        if (this._attached) {
          this.setData({ message: balance > before ? '充值完成，余额已更新' : '充值已提交，请稍后查看微信刀币余额' });
        }
      } catch (error) {
        if (this._attached) {
          const cancelled = Number(error.errCode) === -2;
          let message = cancelled ? '已取消充值' : error.message || '微信充值未完成';
          // Apple 支付仅支持中国大陆 App Store 账户，iOS 失败时给出针对性提示。
          if (!cancelled && wx.getSystemInfoSync().platform === 'ios') {
            message += '；iOS 充值需使用中国大陆 App Store 账户，且系统不低于 iOS 15';
          }
          this.setData({ message });
        }
      } finally {
        this.setActivity({ recharging: false });
      }
    },
  },
});
