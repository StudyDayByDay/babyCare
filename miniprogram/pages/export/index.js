const pageBehavior = require('../../behaviors/page.js')
const api = require('../../services/api.js')
const { durationText } = require('../../utils/date.js')
const { fetchRange } = require('../stats/range.js')
const { buildVisitText } = require('../../utils/view.js')

Page({
  behaviors: [pageBehavior],
  data: {
    loading: true,
    pageError: '',
    span: 7,
    days: [],
    totals: {},
    hasData: false,
    sleepText: '',
    saving: false
  },
  onLoad(query) {
    this.setData({ span: Number(query.span) === 30 ? 30 : 7 })
  },
  onShow() {
    this.reload()
  },
  retry() {
    this.setData({ pageError: '', loading: true })
    this.reload()
  },
  reload() {
    if (!this.loaded) this.setData({ loading: true })
    return this.prepare().then((session) => {
      if (!session.baby) {
        wx.navigateBack()
        return null
      }
      this.baby = session.baby
      return this.load()
    }).then(() => {
      this.loaded = true
      this.setData({ loading: false, pageError: '' })
    }).catch((err) => {
      this.loaded = true
      this.setData({ loading: false, pageError: err.message || '云服务没有连上' })
    })
  },
  load() {
    const span = this.data.span
    return fetchRange(this.baby, span).then(({ range, days, query, header }) => {
      if (span !== this.data.span || query.babyId !== this.baby._id) return
      this.rangeQuery = query
      this.range = range
      const totals = range.totals || {}
      const hasData = !!(
        totals.feedCount || totals.diaperCount || totals.sleepMin || totals.medTotal || days.some((d) => d.recordCount)
      )
      this.setData({
        totals,
        header,
        hasData,
        sleepText: durationText(totals.sleepMin),
        days: days.filter((day) => day.recordCount || day.medTotal || day.feedCount || day.diaperCount || day.sleepMin)
          .reverse().map((day) => Object.assign({ sleepText: durationText(day.sleepMin) }, day))
      })
    })
  },
  onSpan(e) {
    const span = Number(e.currentTarget.dataset.span)
    if (span === this.data.span || this.data.saving) return
    this.setData({ span, loading: true })
    this.reload()
  },
  copy() {
    if (!this.range) return
    wx.setClipboardData({
      data: buildVisitText(this.baby, this.range),
      success: () => this.ok('已复制')
    })
  },
  makeFile() {
    if (this.data.saving || !this.rangeQuery) return
    this.setData({ saving: true })
    api.exportFile(this.rangeQuery).then((file) => new Promise((resolve, reject) => {
      wx.cloud.downloadFile({ fileID: file.fileID, success: resolve, fail: reject })
    })).then((down) => new Promise((resolve, reject) => {
      wx.openDocument({
        filePath: down.tempFilePath,
        fileType: 'xlsx',
        showMenu: true,
        success: resolve,
        fail: reject
      })
    })).then(() => {
      this.setData({ saving: false })
      this.ok('表格已打开')
    }).catch((err) => {
      this.setData({ saving: false })
      const message = err && err.message ? err.message : '表格没有打开'
      this.toast(message)
    })
  },
  goRecord() {
    wx.switchTab({ url: '/pages/record/index' })
  }
})
