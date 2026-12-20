// 本地验证手机端处理逻辑：node scripts/check-sound.js [录音路径]
// 用本机 ffmpeg 把录音解成 float PCM，喂给 miniprogram/utils/soundDsp.js，检查音量、峰值、无缝接缝和 WAV 输出。
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { processPcm, encodeWav, DEFAULTS } = require('../miniprogram/utils/soundDsp')

const ROOT = path.join(__dirname, '..')
const SRC = process.argv[2] || path.join(ROOT, '新录音 19.m4a')
const FFMPEG = process.env.FFMPEG || 'ffmpeg'

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

function rmsDb(samples) {
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i]
  return 10 * Math.log10(Math.max(1e-12, sum / samples.length))
}

function decodeFloat(file, sampleRate) {
  const raw = execFileSync(FFMPEG, [
    '-v', 'error', '-i', file, '-vn', '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), '-'
  ], { maxBuffer: 1024 * 1024 * 200 })
  const out = new Float32Array(Math.floor(raw.length / 4))
  for (let i = 0; i < out.length; i += 1) out[i] = raw.readFloatLE(i * 4)
  return out
}

function checkSyntheticErrors() {
  const sr = 16000
  let err = null
  try { processPcm([new Float32Array(sr * 2).fill(0.1)], sr) } catch (e) { err = e }
  assert(err && err.code === 'TOO_SHORT', '太短应报 TOO_SHORT')
  err = null
  try { processPcm([new Float32Array(sr * 200).fill(0.1)], sr) } catch (e) { err = e }
  assert(err && err.code === 'TOO_LONG', '太长应报 TOO_LONG')
  err = null
  try { processPcm([new Float32Array(sr * 5)], sr) } catch (e) { err = e }
  assert(err && err.code === 'TOO_QUIET', '静音应报 TOO_QUIET')
}

function checkReal(file, sampleRate) {
  const pcm = decodeFloat(file, sampleRate)
  const began = Date.now()
  const res = processPcm([pcm], sampleRate)
  const elapsed = Date.now() - began
  const wav = encodeWav(res.pcm, res.sampleRate)
  const n = res.pcm.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 1) out[i] = res.pcm[i] / 32768
  const outRms = rmsDb(out)
  let peak = 0
  for (let i = 0; i < n; i += 1) peak = Math.max(peak, Math.abs(out[i]))
  const peakDb = 20 * Math.log10(peak)

  console.log('[' + sampleRate + 'Hz] 处理 ' + elapsed + 'ms，原长 ' + res.durationSec + 's → 循环 ' + res.loopSec +
    's，增益 ' + res.gainDb + 'dB，WAV ' + (wav.byteLength / 1024 / 1024).toFixed(2) + 'MB')

  assert(res.loopSec > DEFAULTS.minSec && res.loopSec < res.durationSec, '循环时长异常')
  assert(res.gainDb >= -24 && res.gainDb <= 24, '增益异常')
  assert(Math.abs(outRms - DEFAULTS.targetDb) <= 1.5, '成品响度偏离 -18dB 太多：' + outRms.toFixed(2))
  assert(peakDb <= DEFAULTS.peakDb + 0.5, '成品峰值超过限值：' + peakDb.toFixed(2))

  // 20ms 窗口 RMS，检查接缝和整段有没有明显凹陷
  const win = Math.round(sampleRate * 0.02)
  const windows = []
  for (let i = 0; i + win <= n; i += win) {
    let sum = 0
    for (let k = 0; k < win; k += 1) sum += out[i + k] * out[i + k]
    windows.push(10 * Math.log10(Math.max(1e-12, sum / win)))
  }
  const sorted = windows.slice().sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const min = sorted[0]
  assert(min > median - 8, '发现明显音量凹陷，最低 ' + min.toFixed(1) + 'dB')
  assert(min > -40, '发现接近无声的窗口，最低 ' + min.toFixed(1) + 'dB')

  // 循环接缝：首尾相接的跳变不超过相邻采样正常跳变的几倍
  let stepSum = 0
  const stepCount = Math.min(n - 1, Math.round(sampleRate * 0.5))
  for (let i = 1; i <= stepCount; i += 1) stepSum += Math.abs(out[i] - out[i - 1])
  const typicalStep = stepSum / stepCount
  const seamStep = Math.abs(out[0] - out[n - 1])
  assert(seamStep <= typicalStep * 6 + 0.002, '循环接缝跳变过大：' + seamStep + ' vs ' + typicalStep)

  // WAV 头
  const view = new DataView(wav)
  const tag = (offset) => String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
  assert(tag(0) === 'RIFF' && tag(8) === 'WAVE' && tag(36) === 'data', 'WAV 头不对')
  assert(view.getUint32(24, true) === sampleRate && view.getUint16(22, true) === 1, 'WAV 采样率/声道不对')
  assert(view.getUint32(40, true) === n * 2, 'WAV 数据长度不对')
  console.log('[' + sampleRate + 'Hz] 响度 ' + outRms.toFixed(2) + 'dB，峰值 ' + peakDb.toFixed(2) + 'dB，窗口中位 ' +
    median.toFixed(1) + ' / 最低 ' + min.toFixed(1) + 'dB，接缝跳变 ' + seamStep.toFixed(4) + '（常规 ' + typicalStep.toFixed(4) + '）')
}

function main() {
  checkSyntheticErrors()
  if (!fs.existsSync(SRC)) {
    console.log('没找到 ' + SRC + '，跳过真实录音检查')
    console.log('白噪音处理检查通过')
    return
  }
  checkReal(SRC, 44100)
  checkReal(SRC, 48000)
  console.log('白噪音处理检查通过')
}

try {
  main()
} catch (err) {
  console.error(err && err.stack ? err.stack : err)
  process.exitCode = 1
}
