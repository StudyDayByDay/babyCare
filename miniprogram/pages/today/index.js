const pageBehavior = require('../../behaviors/page.js')
const dayBehavior = require('../../behaviors/day.js')
const { dayKey } = require('../../utils/date.js')
const { sinceList } = require('../../utils/view.js')
const { openDay } = require('../../utils/nav.js')

Page({
  behaviors: [pageBehavior, dayBehavior],
  data: { since: [] },
  onShow() {
    this.loadDay(dayKey(), true)
    clearInterval(this.clock)
    this.clock = setInterval(() => {
      if (!this.data.baby || this.data.refreshing || this.data.pageError) return
      this.syncTheme()
      if (this.data.day !== dayKey()) return this.loadDay(dayKey(), true)
      this.setData({ since: sinceList(this.latest, Date.now(), this.stage) })
    }, 30000)
  },
  onHide() {
    clearInterval(this.clock)
  },
  onUnload() {
    clearInterval(this.clock)
  },
  onPullDownRefresh() {
    this.loadDay(dayKey(), true, this.data.needBaby).finally(() => wx.stopPullDownRefresh())
  },
  refresh() {
    if (!this.data.refreshing) return this.loadDay(dayKey(), true)
  },
  retry() {
    this.loadDay(dayKey(), true, true)
  },
  goRecord() {
    openDay(dayKey())
  },
  goMore() {
    openDay(dayKey(), true)
  },
  joinFamily() {
    wx.navigateTo({ url: '/pages/family/index' })
  }
})
