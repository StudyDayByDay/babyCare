const pageBehavior = require('../../behaviors/page.js')
const dayBehavior = require('../../behaviors/day.js')
const { dayKey, addDays } = require('../../utils/date.js')

Page({
  behaviors: [pageBehavior, dayBehavior],
  data: { showMore: false },
  onShow() {
    const stored = wx.getStorageSync('ledgerDay')
    if (stored) {
      wx.removeStorageSync('ledgerDay')
      this.setData({ showMore: !!stored.showMore })
      return this.selectDay(typeof stored === 'string' ? stored : stored.day)
    }
    this.selectDay(this.data.isToday ? dayKey() : this.data.day)
  },
  selectDay(day, resetSession) {
    if (!day || day > dayKey()) day = dayKey()
    this.selectedDay = day
    return this.loadDay(day, false, resetSession)
  },
  onPullDownRefresh() {
    this.selectDay(this.data.isToday ? dayKey() : this.data.day, this.data.needBaby)
      .finally(() => wx.stopPullDownRefresh())
  },
  retry() {
    this.selectDay(this.selectedDay || dayKey(), true)
  },
  shift(e) {
    const day = addDays(this.selectedDay, Number(e.currentTarget.dataset.dir))
    if (day <= dayKey()) this.selectDay(day)
  },
  onDate(e) {
    this.selectDay(e.detail.value)
  },
  goToday() {
    this.selectDay(dayKey())
  },
  toggleMore() {
    this.setData({ showMore: !this.data.showMore })
  }
})
