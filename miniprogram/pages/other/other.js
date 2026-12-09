const { selectTabBar } = require('../../utils/tab-bar');

Page({
  onShow() {
    selectTabBar(this, 3);
  },
});
