// 白噪音播放器单例：前台播放（锁屏/切走即停），播放时保持亮屏。
// 以后再接后台音频，只需要换这里的实现，页面不用动。
const STORAGE_VOLUME = 'sound_volume'
const STORAGE_TIMER = 'sound_timer'
const TIMER_OPTIONS = [15, 30, 60, 0]
const DEFAULT_VOLUME = 70
const DEFAULT_TIMER = 30

let audio = null
let inited = false
let tickTimer = null
let listeners = []
let urlResolver = null
let errorRetried = false
let restartOnPlay = false

const state = {
  soundId: '',
  name: '',
  url: '',
  playing: false,
  loading: false,
  volume: DEFAULT_VOLUME,
  timerMin: DEFAULT_TIMER,
  hasTimer: false,
  remainingSec: 0,
  stopAt: 0,
  error: ''
}

function snapshot() {
  return Object.assign({}, state)
}

function notify() {
  const snap = snapshot()
  listeners.forEach((fn) => {
    try { fn(snap) } catch (e) {}
  })
}

function readNumber(key, fallback) {
  try {
    const raw = wx.getStorageSync(key)
    if (raw === '' || raw === null || raw === undefined) return fallback
    const value = Number(raw)
    return isFinite(value) && value >= 0 ? value : fallback
  } catch (e) {
    return fallback
  }
}

function setScreen(on) {
  if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: !!on })
}

function init() {
  if (inited) return
  inited = true
  state.volume = Math.max(0, Math.min(100, readNumber(STORAGE_VOLUME, DEFAULT_VOLUME)))
  const savedTimer = readNumber(STORAGE_TIMER, DEFAULT_TIMER)
  state.timerMin = TIMER_OPTIONS.indexOf(savedTimer) >= 0 ? savedTimer : DEFAULT_TIMER
  try {
    if (wx.setInnerAudioOption) wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: false })
  } catch (e) {}
  try {
    if (wx.onAudioInterruptionBegin) {
      wx.onAudioInterruptionBegin(() => {
        if (state.playing || state.loading) pause()
      })
    }
    if (wx.onAppHide) {
      wx.onAppHide(() => {
        if (state.playing || state.loading) pause()
      })
    }
  } catch (e) {}
}

function clearTimer() {
  if (tickTimer) clearInterval(tickTimer)
  tickTimer = null
}

function startTick() {
  clearTimer()
  tickTimer = setInterval(() => {
    if (!state.stopAt) return
    const left = Math.ceil((state.stopAt - Date.now()) / 1000)
    if (left <= 0) {
      finishTimer()
      return
    }
    state.remainingSec = left
    notify()
  }, 1000)
}

function finishTimer() {
  clearTimer()
  state.stopAt = 0
  state.hasTimer = false
  state.remainingSec = 0
  state.playing = false
  state.loading = false
  restartOnPlay = true
  setScreen(false)
  if (audio) {
    try { audio.stop() } catch (e) {}
  }
  notify()
}

function finishError() {
  clearTimer()
  state.stopAt = 0
  state.hasTimer = false
  state.remainingSec = 0
  state.playing = false
  state.loading = false
  state.error = '没播出来，点一下再试'
  setScreen(false)
  notify()
}

function ensureAudio() {
  if (audio) return audio
  audio = wx.createInnerAudioContext()
  audio.loop = true
  audio.volume = state.volume / 100

  audio.onPlay(() => {
    state.playing = true
    state.loading = false
    state.error = ''
    setScreen(true)
    if (state.timerMin > 0) {
      state.stopAt = Date.now() + state.timerMin * 60000
      state.hasTimer = true
      state.remainingSec = state.timerMin * 60
      startTick()
    } else {
      state.stopAt = 0
      state.hasTimer = false
      state.remainingSec = 0
    }
    notify()
  })

  audio.onPause(() => {
    clearTimer()
    state.stopAt = 0
    state.hasTimer = false
    state.remainingSec = 0
    state.playing = false
    state.loading = false
    setScreen(false)
    notify()
  })

  audio.onStop(() => {
    clearTimer()
    state.stopAt = 0
    state.hasTimer = false
    state.remainingSec = 0
    state.playing = false
    state.loading = false
    setScreen(false)
    notify()
  })

  // loop=true 时通常不会触发；整夜模式兜底从头再播。
  audio.onEnded(() => {
    if (state.playing && state.soundId) {
      try { audio.seek(0) } catch (e) {}
      audio.play()
    }
  })

  audio.onError((res) => {
    console.warn('白噪音播放出错', res)
    if (errorRetried || !urlResolver || !state.soundId) {
      finishError()
      return
    }
    errorRetried = true
    const id = state.soundId
    Promise.resolve()
      .then(() => urlResolver(id))
      .then((fresh) => {
        if (state.soundId !== id) return
        if (!fresh || !fresh.url) {
          finishError()
          return
        }
        state.url = fresh.url
        audio.src = fresh.url
        audio.volume = state.volume / 100
        audio.play()
      })
      .catch(() => {
        if (state.soundId === id) finishError()
      })
  })

  return audio
}

function play(sound) {
  if (!sound || !sound._id) return
  init()
  if (!sound.url) {
    state.error = '这段声音还没有准备好'
    notify()
    return
  }
  const a = ensureAudio()
  const same = state.soundId === sound._id
  state.soundId = sound._id
  state.name = sound.name || ''
  state.error = ''
  errorRetried = false
  if (!same) {
    restartOnPlay = false
    state.url = sound.url
    state.loading = true
    state.playing = false
    a.src = sound.url
    a.volume = state.volume / 100
    a.loop = true
    clearTimer()
    state.stopAt = 0
    state.hasTimer = false
    state.remainingSec = 0
  } else if (sound.url !== state.url) {
    state.url = sound.url
    a.src = sound.url
    a.volume = state.volume / 100
  }
  if (same && restartOnPlay) {
    restartOnPlay = false
    try { a.seek(0) } catch (e) {}
  }
  state.loading = true
  a.play()
  notify()
}

function pause() {
  if (!audio) return
  clearTimer()
  state.stopAt = 0
  state.hasTimer = false
  state.remainingSec = 0
  state.playing = false
  state.loading = false
  setScreen(false)
  try { audio.pause() } catch (e) {}
  notify()
}

function stop() {
  clearTimer()
  restartOnPlay = false
  state.stopAt = 0
  state.hasTimer = false
  state.remainingSec = 0
  state.playing = false
  state.loading = false
  state.soundId = ''
  state.name = ''
  state.url = ''
  state.error = ''
  setScreen(false)
  if (audio) {
    try { audio.stop() } catch (e) {}
  }
  notify()
}

function toggle(sound) {
  if (!sound) return
  if (state.soundId === sound._id) {
    if (state.playing || state.loading) pause()
    else play(sound)
  } else {
    play(sound)
  }
}

function setVolume(value, persist) {
  init()
  const volume = Math.max(0, Math.min(100, Math.round(Number(value) || 0)))
  state.volume = volume
  if (audio) audio.volume = volume / 100
  if (persist !== false) {
    try { wx.setStorageSync(STORAGE_VOLUME, volume) } catch (e) {}
  }
  notify()
}

function setTimer(minutes) {
  init()
  const min = TIMER_OPTIONS.indexOf(Number(minutes)) >= 0 ? Number(minutes) : DEFAULT_TIMER
  state.timerMin = min
  try { wx.setStorageSync(STORAGE_TIMER, min) } catch (e) {}
  if (state.playing || state.loading) {
    if (min > 0) {
      state.stopAt = Date.now() + min * 60000
      state.hasTimer = true
      state.remainingSec = min * 60
      startTick()
    } else {
      clearTimer()
      state.stopAt = 0
      state.hasTimer = false
      state.remainingSec = 0
    }
  }
  notify()
}

function updateName(soundId, name) {
  if (state.soundId === soundId) {
    state.name = name || ''
    notify()
  }
}

function setUrlResolver(fn) {
  urlResolver = fn
}

function subscribe(fn) {
  init()
  listeners.push(fn)
  if (typeof fn === 'function') fn(snapshot())
  return () => {
    listeners = listeners.filter((item) => item !== fn)
  }
}

module.exports = {
  TIMER_OPTIONS,
  subscribe,
  getState: snapshot,
  play,
  pause,
  stop,
  toggle,
  setVolume,
  setTimer,
  updateName,
  setUrlResolver
}
