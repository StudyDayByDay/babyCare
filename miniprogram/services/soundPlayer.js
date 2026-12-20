// 白噪音播放器单例：前台播放（锁屏/切走即停），播放时保持亮屏。
// 微信 InnerAudioContext 的 loop 在 iOS 上有 100–300ms 停顿，这里用两个播放器在循环点附近
// 等功率交叉淡化衔接，实现无缝循环。以后再接后台音频，只需要换这里的实现，页面不用动。
const STORAGE_VOLUME = 'sound_volume'
const STORAGE_TIMER = 'sound_timer'
const TIMER_OPTIONS = [15, 30, 60, 0]
const DEFAULT_VOLUME = 70
const DEFAULT_TIMER = 30
const OVERLAP_MAX_SEC = 2
const TICK_MS = 100

let ctxA = null
let ctxB = null
let active = null
let standby = null
let starting = false
let switching = false
let switchStart = 0
let overlapMs = OVERLAP_MAX_SEC * 1000
let loopSec = 0
let tickTimer = null
let listeners = []
let urlResolver = null
let errorRetried = false
let inited = false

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

function baseVolume() {
  return Math.max(0, Math.min(1, state.volume / 100))
}

function setScreen(on) {
  if (wx.setKeepScreenOn) wx.setKeepScreenOn({ keepScreenOn: !!on })
}

function safeCall(fn) {
  try { fn() } catch (e) {}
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

function ensurePlayers() {
  if (ctxA) return
  ctxA = wx.createInnerAudioContext()
  ctxB = wx.createInnerAudioContext()
  ;[ctxA, ctxB].forEach((ctx) => {
    ctx.loop = false
    ctx.onPlay(() => onPlayerPlay(ctx))
    ctx.onEnded(() => onPlayerEnded(ctx))
    ctx.onError((res) => onPlayerError(ctx, res))
  })
  active = ctxA
  standby = ctxB
}

function onPlayerPlay(ctx) {
  if (starting && ctx === active) {
    starting = false
    state.playing = true
    state.loading = false
    state.error = ''
    setScreen(true)
    if (state.timerMin > 0) {
      state.stopAt = Date.now() + state.timerMin * 60000
      state.hasTimer = true
      state.remainingSec = state.timerMin * 60
    } else {
      state.stopAt = 0
      state.hasTimer = false
      state.remainingSec = 0
    }
    startTick()
    notify()
  }
}

// 兜底：定时器没赶上切换（或设备限制多个播放器）时，到结尾立刻从头接上。
function onPlayerEnded(ctx) {
  if (!state.playing || ctx !== active) return
  if (switching) {
    completeSwitch()
    return
  }
  beginSwitch()
  switchStart = Date.now() - overlapMs
  completeSwitch()
}

function onPlayerError(ctx, res) {
  if (!state.playing && !state.loading) return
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
      if (Number(fresh.loopSec) > 0) loopSec = Number(fresh.loopSec)
      state.url = fresh.url
      haltPlayers()
      startPlayback()
    })
    .catch(() => {
      if (state.soundId === id) finishError()
    })
}

function startPlayback() {
  ensurePlayers()
  active = ctxA
  standby = ctxB
  switching = false
  starting = true
  overlapMs = Math.max(400, Math.min(OVERLAP_MAX_SEC, loopSec > 0 ? loopSec * 0.1 : OVERLAP_MAX_SEC) * 1000)
  active.src = state.url
  standby.src = state.url
  active.volume = baseVolume()
  standby.volume = 0
  state.loading = true
  state.playing = false
  state.error = ''
  safeCall(() => active.play())
  notify()
}

function startTick() {
  if (tickTimer) return
  tickTimer = setInterval(tick, TICK_MS)
}

function stopTick() {
  if (tickTimer) clearInterval(tickTimer)
  tickTimer = null
}

function tick() {
  if (!state.playing) return
  if (state.stopAt) {
    const left = Math.ceil((state.stopAt - Date.now()) / 1000)
    if (left <= 0) {
      finishTimer()
      return
    }
    if (left !== state.remainingSec) {
      state.remainingSec = left
      notify()
    }
  }
  if (switching) {
    const t = Math.min(1, (Date.now() - switchStart) / overlapMs)
    const base = baseVolume()
    if (active) safeCall(() => { active.volume = base * Math.cos((t * Math.PI) / 2) })
    if (standby) safeCall(() => { standby.volume = base * Math.sin((t * Math.PI) / 2) })
    if (t >= 1) completeSwitch()
    return
  }
  if (loopSec > 0 && active) {
    let cur = 0
    try { cur = Number(active.currentTime) || 0 } catch (e) {}
    if (cur >= loopSec - overlapMs / 1000) beginSwitch()
  }
}

function beginSwitch() {
  if (switching || !standby || !active) return
  switching = true
  switchStart = Date.now()
  safeCall(() => { standby.volume = 0 })
  safeCall(() => standby.play())
}

function completeSwitch() {
  if (!active || !standby) {
    switching = false
    return
  }
  switching = false
  const old = active
  active = standby
  standby = old
  const base = baseVolume()
  safeCall(() => { active.volume = base })
  safeCall(() => standby.pause())
  safeCall(() => standby.seek(0))
  safeCall(() => { standby.volume = 0 })
}

function haltPlayers() {
  ;[ctxA, ctxB].forEach((ctx) => {
    if (!ctx) return
    safeCall(() => ctx.pause())
    safeCall(() => ctx.seek(0))
    safeCall(() => { ctx.volume = 0 })
  })
}

function stopTickAndTimer() {
  stopTick()
  switching = false
  starting = false
  state.stopAt = 0
  state.hasTimer = false
  state.remainingSec = 0
}

function finishTimer() {
  stopTickAndTimer()
  haltPlayers()
  state.playing = false
  state.loading = false
  setScreen(false)
  notify()
}

function finishError() {
  stopTickAndTimer()
  haltPlayers()
  state.playing = false
  state.loading = false
  state.error = '没播出来，点一下再试'
  setScreen(false)
  notify()
}

function play(sound) {
  if (!sound || !sound._id) return
  init()
  if (!sound.url) {
    state.error = '这段声音还没有准备好'
    notify()
    return
  }
  stopTick()
  haltPlayers()
  switching = false
  starting = false
  errorRetried = false
  state.soundId = sound._id
  state.name = sound.name || ''
  state.url = sound.url
  loopSec = Number(sound.loopSec) || Number(sound.loopTotalSec) || 0
  startPlayback()
}

function pause() {
  stopTickAndTimer()
  haltPlayers()
  state.playing = false
  state.loading = false
  setScreen(false)
  notify()
}

function stop() {
  stopTickAndTimer()
  haltPlayers()
  state.playing = false
  state.loading = false
  state.soundId = ''
  state.name = ''
  state.url = ''
  state.error = ''
  loopSec = 0
  setScreen(false)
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
  if (!switching && active && (state.playing || state.loading)) {
    safeCall(() => { active.volume = baseVolume() })
  }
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
    } else {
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
