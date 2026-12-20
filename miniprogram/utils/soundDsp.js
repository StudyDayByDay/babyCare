// 手机上处理哄睡录音：去首尾静音、线性增益到目标响度、等功率交叉淡化做无缝循环，输出单声道 16-bit PCM / WAV。
// 纯函数，不依赖微信 API，方便本地用 Node 检查。
const DEFAULTS = {
  targetDb: -18,
  peakDb: -1.5,
  crossfadeSec: 2,
  minSec: 3,
  maxSec: 180,
  silenceThreshold: 0.00316,
  startKeepSec: 0.05,
  endKeepSec: 0.1
}

function fail(message, code) {
  const err = new Error(message)
  err.code = code || 'SOUND_FAILED'
  return err
}

// channels: Float32Array[]（单声道 1 个，立体声 2 个），sampleRate: 解码后的采样率
function processPcm(channels, sampleRate, options) {
  const opts = Object.assign({}, DEFAULTS, options || {})
  const rate = Number(sampleRate) || 0
  if (!channels || !channels.length || !rate) throw fail('没有读到录音数据', 'BAD_AUDIO')
  const first = channels[0]
  const total = first ? first.length : 0
  if (!total) throw fail('录音文件是空的', 'BAD_AUDIO')
  const duration = total / rate
  if (duration < opts.minSec) throw fail('录音太短了，至少要有 3 秒', 'TOO_SHORT')
  if (duration > opts.maxSec) throw fail('录音太长了，请控制在 3 分钟以内', 'TOO_LONG')

  // 混成单声道
  const srcCount = channels.length
  const mono = new Float32Array(total)
  if (srcCount === 1) {
    mono.set(first)
  } else {
    for (let c = 0; c < srcCount; c += 1) {
      const ch = channels[c]
      const n = Math.min(total, ch.length)
      for (let i = 0; i < n; i += 1) mono[i] += ch[i] / srcCount
    }
  }

  // 去首尾静音
  const th = opts.silenceThreshold
  let start = 0
  while (start < total && Math.abs(mono[start]) < th) start += 1
  let end = total - 1
  while (end > start && Math.abs(mono[end]) < th) end -= 1
  if (start >= total || end <= start) throw fail('录音里几乎没有声音，换一段试试', 'TOO_QUIET')
  const keepStart = Math.round(opts.startKeepSec * rate)
  const keepEnd = Math.round(opts.endKeepSec * rate)
  const from = Math.max(0, start - keepStart)
  const to = Math.min(total, end + 1 + keepEnd)
  const n = to - from
  if (n / rate < opts.minSec) throw fail('录音里有声音的部分太短了，至少要有 3 秒', 'TOO_SHORT')

  // 响度（RMS）与峰值，线性增益：尽量到目标响度，但不让峰值超过限值
  let sum = 0
  let peak = 0
  for (let i = from; i < to; i += 1) {
    const v = mono[i]
    sum += v * v
    const a = v < 0 ? -v : v
    if (a > peak) peak = a
  }
  const rms = Math.sqrt(sum / n)
  const inputDb = 20 * Math.log10(Math.max(rms, 1e-9))
  const peakInputDb = 20 * Math.log10(Math.max(peak, 1e-9))
  if (inputDb <= -70 || peakInputDb <= -70) throw fail('录音里几乎没有声音，换一段试试', 'TOO_QUIET')
  const gainRaw = Math.min(opts.targetDb - inputDb, opts.peakDb - peakInputDb)
  const gainDb = Math.round(Math.max(-24, Math.min(24, gainRaw)) * 100) / 100
  const factor = Math.pow(10, gainDb / 20)

  // 无缝循环：去掉开头 cross 秒，末尾 cross 秒与开头 cross 秒等功率混合。
  // 结尾落在原音频的 cross 秒处，正好接回片段开头，循环处没有停顿。
  const cross = Math.max(1, Math.min(Math.round(opts.crossfadeSec * rate), Math.floor(n / 4)))
  const outLen = n - cross
  const bodyEnd = outLen - cross
  const pcm = new Int16Array(outLen)
  for (let j = 0; j < outLen; j += 1) {
    let value
    if (j < bodyEnd) {
      value = mono[from + cross + j] * factor
    } else {
      const k = j - bodyEnd
      const t = k / cross
      const tail = mono[from + cross + j] * Math.cos(t * Math.PI / 2)
      const head = mono[from + k] * Math.sin(t * Math.PI / 2)
      value = (tail + head) * factor
    }
    let s = Math.round(value * 32767)
    if (s > 32767) s = 32767
    else if (s < -32768) s = -32768
    pcm[j] = s
  }

  return {
    pcm,
    sampleRate: rate,
    channels: 1,
    durationSec: Math.round((n / rate) * 100) / 100,
    loopSec: Math.round((outLen / rate) * 100) / 100,
    gainDb,
    inputDb: Math.round(inputDb * 100) / 100,
    peakDb: Math.round(peakInputDb * 100) / 100,
    crossfadeSec: Math.round((cross / rate) * 100) / 100
  }
}

// 单声道 16-bit WAV
function encodeWav(pcm, sampleRate) {
  const dataSize = pcm.length * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)
  let offset = 44
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(offset, pcm[i], true)
    offset += 2
  }
  return buffer
}

module.exports = { DEFAULTS, fail, processPcm, encodeWav }
