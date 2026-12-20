// 手机上把录音做成无缝循环 WAV：WebAudio 解码 → soundDsp 处理 → 写本地文件 → 上传云存储。
const { processPcm, encodeWav } = require('../utils/soundDsp.js')

function decodeFile(filePath) {
  return new Promise((resolve, reject) => {
    if (!wx.createWebAudioContext) {
      reject(new Error('当前微信版本不支持处理录音，请升级微信'))
      return
    }
    wx.getFileSystemManager().readFile({
      filePath,
      success(res) {
        let settled = false
        const ok = (buffer) => {
          if (settled) return
          settled = true
          try {
            const channels = []
            const count = Math.min(2, Math.max(1, Number(buffer.numberOfChannels) || 1))
            for (let c = 0; c < count; c += 1) channels.push(buffer.getChannelData(c))
            resolve({ channels, sampleRate: buffer.sampleRate })
          } catch (e) {
            reject(new Error('这段录音解不开，换个 m4a、mp3 或 wav 试试'))
          }
        }
        const bad = () => {
          if (settled) return
          settled = true
          reject(new Error('这段录音解不开，换个 m4a、mp3 或 wav 试试'))
        }
        try {
          const ctx = wx.createWebAudioContext()
          const ret = ctx.decodeAudioData(res.data, ok, bad)
          if (ret && typeof ret.then === 'function') ret.then(ok).catch(bad)
        } catch (e) {
          bad()
        }
      },
      fail() {
        reject(new Error('没有读到这个文件'))
      }
    })
  })
}

// 同步做 DSP 并生成 WAV，写到小程序用户目录，返回临时路径和统计信息。
function writeWav(decoded) {
  return new Promise((resolve, reject) => {
    let result
    try {
      result = processPcm(decoded.channels, decoded.sampleRate)
    } catch (err) {
      reject(err)
      return
    }
    const wav = encodeWav(result.pcm, result.sampleRate)
    const wavPath = wx.env.USER_DATA_PATH + '/sound-' + Date.now() + '.wav'
    wx.getFileSystemManager().writeFile({
      filePath: wavPath,
      data: wav,
      success() {
        resolve({ wavPath, size: wav.byteLength, result })
      },
      fail() {
        reject(new Error('没有保存处理好的声音，请检查手机空间'))
      }
    })
  })
}

function removeLocalFile(filePath) {
  if (!filePath) return
  try {
    wx.getFileSystemManager().unlink({ filePath, fail() {} })
  } catch (e) {}
}

function uploadWav(cloudPath, filePath, onProgress) {
  return new Promise((resolve, reject) => {
    const task = wx.cloud.uploadFile({
      cloudPath,
      filePath,
      success: resolve,
      fail(err) {
        const msg = (err && err.errMsg) || ''
        reject(new Error(msg.indexOf('exceed') >= 0 ? '文件太大了，传不上去' : '上传没有完成，请检查网络'))
      }
    })
    if (task && task.onProgressUpdate && typeof onProgress === 'function') {
      task.onProgressUpdate((res) => onProgress(Math.min(100, Number(res.progress) || 0)))
    }
  })
}

function downloadToTemp(fileID) {
  return new Promise((resolve, reject) => {
    wx.cloud.downloadFile({
      fileID,
      success(res) {
        if (res && res.tempFilePath) resolve(res.tempFilePath)
        else reject(new Error('没有下载到原始录音'))
      },
      fail() {
        reject(new Error('原始录音下载不下来，删掉重新添加吧'))
      }
    })
  })
}

module.exports = { decodeFile, writeWav, removeLocalFile, uploadWav, downloadToTemp }
