function call(action, data) {
  return new Promise((resolve, reject) => {
    wx.cloud.callFunction({
      name: 'soundApi',
      data: { action, data: data || {} },
      success(res) {
        const result = res.result
        if (!result || result.ok !== true) {
          const err = new Error((result && result.message) || '没有完成')
          err.code = result && result.code
          reject(err)
          return
        }
        resolve(result.data)
      },
      fail(err) {
        const msg = (err && err.errMsg) || ''
        console.warn('soundApi 调用失败', action, msg || err)
        if (msg.indexOf('FUNCTION_NOT_FOUND') >= 0 || msg.indexOf('-501000') >= 0) {
          reject(new Error('云函数 soundApi 还没上传'))
        } else if (msg.indexOf('Environment not found') >= 0 || msg.indexOf('-601034') >= 0) {
          reject(new Error('云环境还没准备好。请在开发者工具开通云开发，并上传云函数'))
        } else if (msg.indexOf('timeout') >= 0 || msg.indexOf('TIME_LIMIT') >= 0 || msg.indexOf('-504003') >= 0) {
          reject(new Error('连接超时'))
        } else {
          reject(new Error('云服务没有连上'))
        }
      }
    })
  })
}

module.exports = {
  start: (data) => call('start', data),
  reupload: (data) => call('reupload', data),
  complete: (data) => call('complete', data),
  list: () => call('list'),
  get: (data) => call('get', data),
  rename: (data) => call('rename', data),
  remove: (data) => call('delete', data)
}
