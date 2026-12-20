const pageBehavior = require('../../behaviors/page.js')
const soundApi = require('../../services/soundApi.js')
const soundMaker = require('../../services/soundMaker.js')
const player = require('../../services/soundPlayer.js')
const theme = require('../../utils/theme.js')

const TIMERS = [
  { min: 15, label: '15 分钟' },
  { min: 30, label: '30 分钟' },
  { min: 60, label: '60 分钟' },
  { min: 0, label: '整夜' }
]
const EXTS = ['m4a', 'mp3', 'wav', 'aac']
const MAX_BYTES = 20 * 1024 * 1024
const STALE_MS = 65000
const POLL_MS = 1500
const NAME_MAX = 30

function addingHint(elapsed) {
  const sec = Math.max(0, Math.ceil(Number(elapsed) || 0))
  if (sec >= 15) return '已等 ' + sec + ' 秒，比平时久一点'
  return '已等 ' + sec + ' 秒 · 马上就好'
}

function leftText(sec) {
  const n = Math.max(0, Math.ceil(Number(sec) || 0))
  if (n >= 60) {
    const m = Math.floor(n / 60)
    const s = n % 60
    return m + ' 分' + (s ? ' ' + s + ' 秒' : '')
  }
  return n + ' 秒'
}

function playerView(raw) {
  const busy = raw.playing || raw.loading
  let timerText = ''
  if (busy && raw.hasTimer) timerText = '还有 ' + leftText(raw.remainingSec) + ' 自动停止'
  else if (busy) timerText = '整夜循环，直到手动停止'
  else if (raw.timerMin > 0) timerText = '播放 ' + raw.timerMin + ' 分钟后自动停止'
  else timerText = '整夜循环，直到手动停止'
  let actionText = '先选一段声音'
  if (raw.soundId) actionText = raw.loading ? '准备中…' : (raw.playing ? '暂停' : '继续播放')
  return Object.assign({}, raw, { timerText, actionText })
}

Page({
  behaviors: [pageBehavior],
  data: {
    loading: true,
    sounds: [],
    hasReady: false,
    player: playerView(player.getState()),
    timers: TIMERS,
    theme,
    slider: { active: theme.brandStrong, background: theme.line, block: theme.brandStrong },
    sheet: { show: false, title: '', items: [] },
    sheetSoundId: '',
    adding: null
  },
  onLoad() {
    this.rawSounds = []
    this.unsubscribe = player.subscribe((state) => this.applyPlayer(state))
    player.setUrlResolver((soundId) => this.refreshSoundUrl(soundId))
  },
  onShow() {
    this.reload()
  },
  onHide() {
    this.stopPolling()
  },
  onUnload() {
    this.stopPolling()
    this.stopAddingClock()
    if (this.processTimer) clearTimeout(this.processTimer)
    this.processTimer = null
    if (this.unsubscribe) this.unsubscribe()
    this.unsubscribe = null
    player.setUrlResolver(null)
  },
  retry() {
    this.setData({ pageError: '', loading: true })
    this.reload()
  },
  reload() {
    if (!this.loaded) this.setData({ loading: true })
    return this.prepare().then(() => {
      this.applyTheme()
      return this.loadList()
    }).then(() => {
      this.loaded = true
      this.setData({ loading: false, pageError: '' })
    }).catch((err) => {
      this.loaded = true
      this.setData({ loading: false, pageError: err.message || '云服务没有连上' })
    })
  },
  applyTheme() {
    const night = this.data.night
    this.setData({
      slider: {
        active: night ? theme.night.brandStrong : theme.brandStrong,
        background: night ? theme.night.line : theme.line,
        block: night ? theme.night.brandStrong : theme.brandStrong
      }
    })
  },
  applyPlayer(state) {
    const patch = { player: playerView(state) }
    if (this.rawSounds) {
      const sounds = this.decorate(this.rawSounds, state)
      patch.sounds = sounds
      patch.hasReady = sounds.some((item) => item.isReady)
    }
    this.setData(patch)
  },
  decorate(list, state) {
    const p = state || player.getState()
    const now = Date.now()
    return (list || []).map((item) => {
      const stale = item.status === 'processing' && item.startedAt && now - item.startedAt > STALE_MS
      const busy = item.status === 'processing' && !stale
      const problem = item.status === 'failed' || item.status === 'uploading' || stale
      let statusText = ''
      if (item.status === 'ready') {
        const sec = Math.round(Number(item.loopSec) || Number(item.loopTotalSec) || 0)
        statusText = sec ? (sec < 90 ? '约 ' + Math.max(1, sec) + ' 秒循环' : Math.round(sec / 60) + ' 分钟循环') : '已处理好'
      } else if (busy) {
        const pct = Number(item.progress) || 0
        statusText = pct > 0 ? '正在处理 ' + pct + '%' : '正在处理…'
      } else if (stale) {
        statusText = '处理超时了'
      } else if (item.status === 'failed') {
        statusText = item.error || '没有处理成功'
      } else {
        statusText = '上传没有完成'
      }
      return Object.assign({}, item, {
        isReady: item.status === 'ready',
        isBusy: busy,
        isProblem: problem,
        canRetry: problem && !!item.rawFileID,
        statusText,
        playing: p.soundId === item._id && (p.playing || p.loading),
        active: p.soundId === item._id
      })
    })
  },
  loadList(silent) {
    return soundApi.list().then((list) => {
      this.rawSounds = list || []
      const sounds = this.decorate(this.rawSounds)
      this.setData({ sounds, hasReady: sounds.some((item) => item.isReady) })
      this.syncPolling()
      return sounds
    }).catch((err) => {
      if (!silent) throw err
      return null
    })
  },
  syncPolling() {
    if (!this.data.sounds.some((item) => item.isBusy)) {
      this.stopPolling()
      return
    }
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => {
      if (this.polling) return
      this.polling = true
      this.loadList(true).then(() => { this.polling = false })
    }, POLL_MS)
  },
  stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  },
  refreshSoundUrl(soundId) {
    return soundApi.get({ soundId }).then((doc) => {
      if (doc && doc.status === 'ready' && doc.url && this.rawSounds) {
        const idx = this.rawSounds.findIndex((item) => item._id === soundId)
        if (idx >= 0) {
          this.rawSounds[idx] = Object.assign({}, this.rawSounds[idx], { url: doc.url })
          this.setData({ sounds: this.decorate(this.rawSounds) })
        }
      }
      return doc
    })
  },
  findSound(soundId) {
    return (this.rawSounds || []).find((item) => item._id === soundId) || null
  },
  onTogglePlay() {
    const p = player.getState()
    if (!p.soundId) return
    if (p.playing || p.loading) {
      player.pause()
      return
    }
    const sound = this.findSound(p.soundId)
    if (!sound || sound.status !== 'ready') {
      player.stop()
      this.toast('这段声音已经不在了')
      return
    }
    player.play(sound)
  },
  onStopPlay() {
    player.stop()
  },
  onRowTap(e) {
    const id = e.currentTarget.dataset.id
    const sound = this.findSound(id)
    if (!sound) return
    if (sound.status !== 'ready') {
      const view = (this.data.sounds || []).find((item) => item._id === id)
      this.toast((view && view.statusText) || '这段声音还没有准备好')
      return
    }
    player.toggle(sound)
  },
  onTimer(e) {
    player.setTimer(Number(e.currentTarget.dataset.min))
  },
  onVolumeChanging(e) {
    player.setVolume(e.detail.value, false)
  },
  onVolume(e) {
    player.setVolume(e.detail.value, true)
  },
  closeSheet() {
    this.setData({ 'sheet.show': false })
  },
  onAdd() {
    this.setData({
      sheet: {
        show: true,
        title: '添加录音',
        items: [{ key: 'pick', label: '从微信聊天选文件', hint: '先把录音发到微信「文件传输助手」，再回来选' }]
      },
      sheetSoundId: ''
    })
  },
  onMore(e) {
    const id = e.currentTarget.dataset.id
    this.setData({
      sheet: {
        show: true,
        title: '这段声音',
        items: [
          { key: 'rename', label: '改名' },
          { key: 'delete', label: '删除', hint: '录音和处理好的文件都会删掉', tone: 'danger' }
        ]
      },
      sheetSoundId: id
    })
  },
  onSheetSelect(e) {
    const item = e.detail.item || {}
    const id = this.data.sheetSoundId
    this.setData({ 'sheet.show': false })
    if (item.key === 'pick') this.pickFile()
    else if (item.key === 'rename') this.renameSound(id)
    else if (item.key === 'delete') this.confirmDelete(id)
  },
  pickFile() {
    if (this.data.adding) {
      this.toast('上一段还在处理，等一等')
      return
    }
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: EXTS,
      success: (res) => {
        const file = res.tempFiles && res.tempFiles[0]
        if (file) this.onPicked(file)
      },
      fail: (err) => {
        const msg = (err && err.errMsg) || ''
        if (msg.indexOf('cancel') >= 0) return
        this.toast('没有选到文件')
      }
    })
  },
  onPicked(file) {
    const fileName = String(file.name || '')
    const dot = fileName.lastIndexOf('.')
    const ext = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : ''
    if (EXTS.indexOf(ext) < 0) {
      this.toast('只支持 m4a、mp3、wav、aac 录音')
      return
    }
    if (!file.size) {
      this.toast('这个文件是空的')
      return
    }
    if (file.size > MAX_BYTES) {
      this.toast('录音文件太大了，请控制在 20MB 以内')
      return
    }
    const fallbackName = ((dot > 0 ? fileName.slice(0, dot) : fileName).trim() || '哄睡声音').slice(0, 20)
    wx.showModal({
      title: '给这段声音起个名字',
      editable: true,
      content: fallbackName,
      placeholderText: '声音名字',
      confirmText: '上传',
      success: (res) => {
        if (!res.confirm) return
        const name = (String(res.content || '').trim() || fallbackName).slice(0, NAME_MAX)
        this.uploadAndProcess(file, ext, name)
      }
    })
  },
  localAdding(name) {
    return {
      name,
      stage: 'process',
      percent: 0,
      progress: 0,
      elapsed: 0,
      hint: addingHint(0),
      soundId: '',
      text: '正在解析录音…'
    }
  },
  startAddingClock() {
    this.stopAddingClock()
    this.addingTimer = setInterval(() => {
      const adding = this.data.adding
      if (!adding || adding.stage !== 'process') {
        this.stopAddingClock()
        return
      }
      const elapsed = (Number(adding.elapsed) || 0) + 1
      this.setData({
        'adding.elapsed': elapsed,
        'adding.hint': addingHint(elapsed)
      })
    }, 1000)
  },
  stopAddingClock() {
    if (this.addingTimer) clearInterval(this.addingTimer)
    this.addingTimer = null
  },
  uploadAndProcess(file, ext, name) {
    let soundId = ''
    let created = false
    let wavPath = ''
    const yieldTick = () => new Promise((resolve) => setTimeout(resolve, 30))
    this.setData({ adding: this.localAdding(name) })
    this.startAddingClock()
    return yieldTick()
      .then(() => soundMaker.decodeFile(file.path))
      .then((decoded) => {
        this.setData({ 'adding.text': '正在统一音量和无缝循环…' })
        return yieldTick().then(() => soundMaker.writeWav(decoded))
      })
      .then((made) => {
        wavPath = made.wavPath
        return soundApi.start({ name, ext, size: file.size }).then((info) => ({ info, made }))
      })
      .then(({ info, made }) => {
        created = true
        soundId = info.soundId
        this.setData({
          adding: { name, stage: 'upload', percent: 0, text: '正在上传 0%', elapsed: 0, hint: '', soundId }
        })
        return soundMaker.uploadWav(info.uploadPath, wavPath, (percent) => {
          if (!this.data.adding) return
          this.setData({
            'adding.percent': percent,
            'adding.text': percent >= 100 ? '上传完成，马上就好' : '正在上传 ' + percent + '%'
          })
        }).then((uploaded) => ({ info, made, uploaded }))
      })
      .then(({ info, made, uploaded }) => soundApi.complete({
        soundId: info.soundId,
        fileID: uploaded.fileID,
        durationSec: made.result.durationSec,
        loopSec: made.result.loopSec,
        gainDb: made.result.gainDb,
        sampleRate: made.result.sampleRate,
        size: made.size
      }))
      .then(() => {
        soundMaker.removeLocalFile(wavPath)
        this.stopAddingClock()
        this.setData({ adding: null })
        return this.loadList(true)
      })
      .then(() => this.ok('已添加'))
      .catch((err) => {
        soundMaker.removeLocalFile(wavPath)
        this.stopAddingClock()
        this.setData({ adding: null })
        if (created && soundId) soundApi.remove({ soundId }).catch(() => {})
        this.toast((err && err.message) || '上传没有完成')
        this.loadList(true)
      })
  },
  onRetry(e) {
    const id = e.currentTarget.dataset.id
    const sound = this.findSound(id)
    if (!sound) return
    if (!sound.rawFileID) {
      this.toast('原始录音已经不在了，删掉重新添加')
      return
    }
    if (this.data.adding) {
      this.toast('上一段还在处理，等一等')
      return
    }
    let wavPath = ''
    const yieldTick = () => new Promise((resolve) => setTimeout(resolve, 30))
    this.setData({ adding: this.localAdding(sound.name) })
    this.startAddingClock()
    return yieldTick()
      .then(() => soundMaker.downloadToTemp(sound.rawFileID))
      .then((tempPath) => soundMaker.decodeFile(tempPath))
      .then((decoded) => {
        this.setData({ 'adding.text': '正在统一音量和无缝循环…' })
        return yieldTick().then(() => soundMaker.writeWav(decoded))
      })
      .then((made) => {
        wavPath = made.wavPath
        return soundApi.reupload({ soundId: id }).then((info) => ({ info, made }))
      })
      .then(({ info, made }) => {
        this.setData({
          adding: { name: sound.name, stage: 'upload', percent: 0, text: '正在上传 0%', elapsed: 0, hint: '', soundId: id }
        })
        return soundMaker.uploadWav(info.uploadPath, wavPath, (percent) => {
          if (!this.data.adding) return
          this.setData({
            'adding.percent': percent,
            'adding.text': percent >= 100 ? '上传完成，马上就好' : '正在上传 ' + percent + '%'
          })
        }).then((uploaded) => ({ made, uploaded }))
      })
      .then(({ made, uploaded }) => soundApi.complete({
        soundId: id,
        fileID: uploaded.fileID,
        durationSec: made.result.durationSec,
        loopSec: made.result.loopSec,
        gainDb: made.result.gainDb,
        sampleRate: made.result.sampleRate,
        size: made.size
      }))
      .then(() => {
        soundMaker.removeLocalFile(wavPath)
        this.stopAddingClock()
        this.setData({ adding: null })
        return this.loadList(true)
      })
      .then(() => this.ok('已重新处理'))
      .catch((err) => {
        soundMaker.removeLocalFile(wavPath)
        this.stopAddingClock()
        this.setData({ adding: null })
        this.toast((err && err.message) || '没有处理成功')
        this.loadList(true)
      })
  },
  renameSound(id) {
    const sound = this.findSound(id)
    if (!sound) return
    wx.showModal({
      title: '改个名字',
      editable: true,
      content: sound.name,
      placeholderText: sound.name,
      confirmText: '保存',
      success: (res) => {
        if (!res.confirm) return
        const nextName = (String(res.content || '').trim() || sound.name).slice(0, NAME_MAX)
        if (nextName === sound.name) return
        soundApi.rename({ soundId: id, name: nextName }).then((doc) => {
          const idx = (this.rawSounds || []).findIndex((item) => item._id === id)
          if (idx >= 0) this.rawSounds[idx] = Object.assign({}, this.rawSounds[idx], { name: doc.name })
          player.updateName(id, doc.name)
          this.setData({ sounds: this.decorate(this.rawSounds) })
          this.ok('已改名')
        }).catch((err) => this.fail(err))
      }
    })
  },
  confirmDelete(id) {
    const sound = this.findSound(id)
    if (!sound) return
    wx.showModal({
      title: '删除「' + sound.name + '」？',
      content: '录音和处理好的文件都会删掉，要再听只能重新添加。',
      confirmText: '删除',
      confirmColor: theme.danger,
      success: (res) => {
        if (!res.confirm) return
        soundApi.remove({ soundId: id }).then(() => {
          if (player.getState().soundId === id) player.stop()
          this.rawSounds = (this.rawSounds || []).filter((item) => item._id !== id)
          const next = this.decorate(this.rawSounds)
          this.setData({ sounds: next, hasReady: next.some((item) => item.isReady) })
          this.syncPolling()
          this.ok('已删除')
        }).catch((err) => this.fail(err))
      }
    })
  }
})
