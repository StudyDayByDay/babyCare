const session = require('../services/session.js')

const SHARE_TITLE = '宝宝帮记，一起记宝宝的一天'
const SHARE_PATH = '/pages/today/index'
const SHARE_IMAGE = '/images/share-cover.png'

function enableShare() {
  if (!wx.showShareMenu) return
  wx.showShareMenu({ menus: ['shareAppMessage', 'shareTimeline'] })
}

module.exports = Behavior({
  data: {
    elder: false,
    ready: false,
    pageError: '',
    settled: false
  },
  pageLifetimes: {
    show() {
      enableShare()
      if (this._leftPage && !this.data.settled) this.setData({ settled: true })
    },
    hide() {
      this._leftPage = true
    }
  },
  methods: {
    prepare() {
      return session.ensure().then((data) => {
        const elder = !!(data.member && data.member.elderMode)
        this.setData({ elder, ready: true, pageError: '' })
        return data
      })
    },
    syncTab(index, elder) {
      if (typeof this.getTabBar === 'function' && this.getTabBar()) {
        this.getTabBar().setData({
          selected: index,
          elder: elder != null ? elder : this.data.elder
        })
      }
    },
    toast(message) {
      wx.showToast({ title: message || '没有完成', icon: 'none' })
    },
    ok(message) {
      const title = message || '已记下'
      wx.showToast({ title, icon: title.length > 7 ? 'none' : 'success' })
    },
    backAfter(ms) {
      setTimeout(() => wx.navigateBack(), ms || 450)
    },
    fail(err) {
      this.toast(err && err.message ? err.message : '没有完成')
    },
    onShareAppMessage() {
      return { title: SHARE_TITLE, path: SHARE_PATH, imageUrl: SHARE_IMAGE }
    },
    onShareTimeline() {
      return { title: SHARE_TITLE, imageUrl: SHARE_IMAGE }
    }
  }
})
