function openAction(key, day, copyId) {
  if (key === 'daily') {
    wx.navigateTo({ url: '/pages/daily-edit/index' + (day ? '?day=' + day : '') })
    return
  }
  if (key === 'med') {
    wx.navigateTo({ url: '/pages/med-list/index' + (day ? '?day=' + day : '') })
    return
  }
  wx.navigateTo({ url: '/pages/event-edit/index?type=' + key + (day ? '&day=' + day : '') + (copyId ? '&copy=' + copyId : '') })
}

function openDay(day, showMore = false) {
  wx.setStorageSync('ledgerDay', { day, showMore })
  wx.switchTab({ url: '/pages/record/index' })
}

module.exports = { openAction, openDay }
