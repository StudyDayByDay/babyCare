const session = require('../services/session.js')
const theme = require('../utils/theme.js')
const { parts } = require('../utils/date.js')

function isNight() {
  const hour = parts(Date.now()).hh
  return hour >= 21 || hour < 6
}

// 每个人可以关掉夜间自动深色；没登录或旧数据默认自动切换。
function autoNightEnabled() {
  const app = typeof getApp === 'function' ? getApp() : null
  if (app && app.globalData && typeof app.globalData.autoNight === 'boolean') return app.globalData.autoNight
  const member = app && app.globalData && app.globalData.session && app.globalData.session.member
  return !member || member.autoNight !== false
}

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
    night: isNight()
  },
  pageLifetimes: {
    show() {
      enableShare()
      this.syncTheme()
    }
  },
  methods: {
    syncTheme() {
      const night = autoNightEnabled() && isNight()
      if (this.appliedNight === night) return
      this.appliedNight = night
      const bg = night ? theme.night.bg : theme.bg
      this.setData({ night })
      if (wx.setNavigationBarColor) wx.setNavigationBarColor({ backgroundColor: bg, frontColor: night ? '#ffffff' : '#000000' })
      if (wx.setBackgroundColor) wx.setBackgroundColor({ backgroundColor: bg })
      const tab = this.getTabBar && this.getTabBar()
      if (tab) tab.setData({ night })
    },
    prepare() {
      this.syncTheme()
      return session.ensure().then((data) => {
        const elder = !!(data.member && data.member.elderMode)
        this.syncTheme()
        this.setData({ elder, ready: true, pageError: '' })
        return data
      })
    },
    syncTab(index, elder) {
      if (typeof this.getTabBar === 'function' && this.getTabBar()) {
        this.getTabBar().setData({
          selected: index,
          night: this.data.night,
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
