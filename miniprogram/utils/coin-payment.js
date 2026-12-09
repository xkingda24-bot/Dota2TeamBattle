function loginCode() {
  return new Promise((resolve, reject) => wx.login({
    success: ({ code }) => code ? resolve(code) : reject(new Error('微信登录失败，请重试')),
    fail: () => reject(new Error('微信登录失败，请重试')),
  }));
}

function readCoinQuantity(title, confirmText) {
  return new Promise((resolve) => wx.showModal({
    title,
    editable: true,
    placeholderText: '输入刀币数量',
    confirmText,
    success: ({ confirm, content }) => resolve(confirm ? Number(String(content || '').trim()) : null),
    fail: () => resolve(null),
  }));
}

module.exports = { loginCode, readCoinQuantity };
