// 哄睡录音处理：去首尾静音 → 统一响度 → 等功率交叉淡化做无缝循环 → 循环渲染成长音频。
// 只归一音量和接缝，不降噪、不滤波，保留宝宝熟悉的声音。
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const ALLOWED_EXT = ['m4a', 'mp3', 'wav', 'aac']

const DEFAULTS = {
  targetLufs: -18,
  peakDb: -1.5,
  crossfadeSec: 2,
  loopTotalSec: 1800,
  sampleRate: 48000,
  // 成品用 32kHz：16kHz 以上能量极低（这段录音低了 28dB），编码快约 1/4，云端 60 秒内更稳。
  renderSampleRate: 32000,
  bitrate: '64k',
  coder: 'fast',
  minSec: 3,
  maxSec: 300,
  maxBytes: 20 * 1024 * 1024,
  silenceThreshold: '-50dB'
}

function fail(message, code) {
  const err = new Error(message)
  err.code = code || 'SOUND_FAILED'
  return err
}

function ffmpegPath() {
  return path.join(__dirname, '../bin/ffmpeg')
}

function exec(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (e) {
      reject(fail('音频处理程序没有启动', 'NO_FFMPEG'))
      return
    }
    let stderr = ''
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      try { child.kill('SIGKILL') } catch (e) {}
    }, Math.max(500, timeoutMs || 55000))
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 200000) stderr = stderr.slice(-100000)
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      if (err && err.code === 'ENOENT') reject(fail('音频处理程序找不到', 'NO_FFMPEG'))
      else reject(fail('音频处理没有跑起来', 'PROCESS_ERROR'))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (killed) {
        reject(fail('处理超时了，可以再试一次', 'TIMEOUT'))
        return
      }
      resolve({ code: code == null ? 1 : code, stderr })
    })
  })
}

function parseDuration(stderr) {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr || '')
  if (!m) return 0
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

async function probe(bin, file, timeoutMs) {
  const res = await exec(bin, ['-hide_banner', '-nostats', '-i', file], timeoutMs)
  const stderr = res.stderr || ''
  if (!/Audio:\s/.test(stderr)) throw fail('这不是能识别的音频文件', 'BAD_AUDIO')
  const durationSec = parseDuration(stderr)
  if (!durationSec) throw fail('读不出这段录音的时长', 'BAD_AUDIO')
  return { durationSec }
}

async function measure(bin, file, opts, timeoutMs) {
  const res = await exec(bin, [
    '-hide_banner', '-nostats', '-i', file, '-vn',
    '-af', 'loudnorm=I=' + opts.targetLufs + ':TP=' + opts.peakDb + ':LRA=11:print_format=json',
    '-f', 'null', '-'
  ], timeoutMs)
  if (res.code !== 0) throw fail('音量分析没有完成', 'PROCESS_ERROR')
  const matches = (res.stderr || '').match(/\{[^{}]*"input_i"[^{}]*\}/g)
  if (!matches || !matches.length) throw fail('音量分析没有完成', 'PROCESS_ERROR')
  let json
  try {
    json = JSON.parse(matches[matches.length - 1])
  } catch (e) {
    throw fail('音量分析没有完成', 'PROCESS_ERROR')
  }
  const inputI = Number(json.input_i)
  const inputTp = Number(json.input_tp)
  if (!isFinite(inputI) || !isFinite(inputTp) || inputI <= -70 || inputTp <= -70) {
    throw fail('录音里几乎没有声音，换一段试试', 'TOO_QUIET')
  }
  return { inputI, inputTp, inputLra: Number(json.input_lra) || 0 }
}

// 线性增益：尽量到目标响度，但不让峰值超过限值。不用动态压缩，避免改变声音质感。
function gainDb(loud, opts) {
  const byLoudness = opts.targetLufs - loud.inputI
  const byPeak = opts.peakDb - loud.inputTp
  const gain = Math.min(byLoudness, byPeak)
  const clamped = Math.max(-24, Math.min(24, gain))
  return Math.round(clamped * 100) / 100
}

async function trimToWav(bin, input, outWav, opts, timeoutMs) {
  const chain = 'silenceremove=start_periods=1:start_threshold=' + opts.silenceThreshold +
    ':start_silence=0.05:stop_periods=1:stop_threshold=' + opts.silenceThreshold + ':stop_duration=0.1,' +
    'aresample=' + opts.sampleRate + ',aformat=sample_fmts=s16:channel_layouts=mono'
  const res = await exec(bin, [
    '-y', '-hide_banner', '-nostats', '-i', input, '-vn',
    '-af', chain, '-c:a', 'pcm_s16le', outWav
  ], timeoutMs)
  if (res.code !== 0 || !fs.existsSync(outWav)) throw fail('这段录音处理不了，换一段试试', 'BAD_AUDIO')
  // 全是静音时 silenceremove 会输出只有 78 字节的空 WAV。
  if (fs.statSync(outWav).size < 44 + opts.sampleRate) throw fail('录音里几乎没有声音，换一段试试', 'TOO_QUIET')
}

function readWav(file) {
  const buf = fs.readFileSync(file)
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw fail('音频处理结果异常', 'PROCESS_ERROR')
  }
  let pos = 12
  let fmt = null
  let data = null
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4)
    let size = buf.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      if (size === 0xFFFFFFFF || body + size > buf.length) size = buf.length - body
      data = buf.subarray(body, body + size)
      break
    }
    pos = body + size + (size % 2)
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1) {
    throw fail('音频处理结果异常', 'PROCESS_ERROR')
  }
  return { fmt, data }
}

function wavBuffer(sampleRate, pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

// 循环片段：原音频去掉开头 cross 秒，末尾 cross 秒与开头 cross 秒等功率混合，同时套上响度增益。
// 结尾落在原音频的 cross 秒处，正好接回片段开头，循环处没有停顿。
// 直接处理 PCM，不依赖 ffmpeg 的 acrossfade，各个 ffmpeg 版本结果一致。
function buildLoopWav(inputWav, outputWav, gain, crossSec) {
  const { fmt, data } = readWav(inputWav)
  const n = Math.floor(data.length / 2)
  if (n < fmt.sampleRate * 1) throw fail('录音里有声音的部分太短了', 'TOO_SHORT')
  const cross = Math.max(1, Math.min(Math.round(crossSec * fmt.sampleRate), Math.floor(n / 4)))
  const outLen = n - cross
  const bodyEnd = outLen - cross
  const out = Buffer.alloc(outLen * 2)
  const factor = Math.pow(10, gain / 20)
  for (let j = 0; j < outLen; j += 1) {
    let value
    if (j < bodyEnd) {
      value = data.readInt16LE((j + cross) * 2) * factor
    } else {
      const k = j - bodyEnd
      const t = k / cross
      const tail = data.readInt16LE((j + cross) * 2) * Math.cos(t * Math.PI / 2)
      const head = data.readInt16LE(k * 2) * Math.sin(t * Math.PI / 2)
      value = (tail + head) * factor
    }
    let sample = Math.round(value)
    if (sample > 32767) sample = 32767
    else if (sample < -32768) sample = -32768
    out.writeInt16LE(sample, j * 2)
  }
  fs.writeFileSync(outputWav, wavBuffer(fmt.sampleRate, out))
  return {
    crossfadeSec: Math.round((cross / fmt.sampleRate) * 100) / 100,
    loopSec: Math.round((outLen / fmt.sampleRate) * 100) / 100
  }
}

async function renderLong(bin, loopWav, outFile, opts, timeoutMs) {
  const res = await exec(bin, [
    '-y', '-hide_banner', '-nostats',
    '-stream_loop', '-1', '-i', loopWav,
    '-t', String(opts.loopTotalSec),
    '-c:a', 'aac', '-aac_coder', opts.coder, '-b:a', opts.bitrate,
    '-ar', String(opts.renderSampleRate), '-ac', '1',
    '-movflags', '+faststart', '-f', 'mp4', outFile
  ], timeoutMs)
  if (res.code !== 0 || !fs.existsSync(outFile)) throw fail('生成循环音频没有完成', 'PROCESS_ERROR')
}

async function processAudio(input) {
  const opts = Object.assign({}, DEFAULTS, input.options || {})
  const bin = input.ffmpeg || ffmpegPath()
  const ext = String(input.ext || path.extname(input.filePath || '')).toLowerCase().replace(/^\./, '')
  if (ALLOWED_EXT.indexOf(ext) < 0) throw fail('只支持 m4a、mp3、wav、aac 录音', 'BAD_EXT')
  if (!fs.existsSync(input.filePath)) throw fail('没有找到录音文件', 'BAD_AUDIO')

  const size = fs.statSync(input.filePath).size
  if (!size) throw fail('录音文件是空的', 'BAD_AUDIO')
  if (size > opts.maxBytes) throw fail('录音文件太大了，请控制在 20MB 以内', 'TOO_BIG')

  const deadlineAt = input.deadlineAt || (Date.now() + 55000)
  const left = () => Math.max(500, deadlineAt - Date.now())
  const started = Date.now()

  const source = await probe(bin, input.filePath, left())
  if (source.durationSec < opts.minSec) throw fail('录音太短了，至少要有 3 秒', 'TOO_SHORT')
  if (source.durationSec > opts.maxSec) throw fail('录音太长了，请控制在 5 分钟以内', 'TOO_LONG')

  const base = input.workDir || path.dirname(input.outFile)
  const trimmedWav = path.join(base, 'trimmed.wav')
  const loopWav = path.join(base, 'loop.wav')

  await trimToWav(bin, input.filePath, trimmedWav, opts, left())
  const trimmed = await probe(bin, trimmedWav, left())
  if (trimmed.durationSec < opts.minSec) throw fail('录音里有声音的部分太短了', 'TOO_SHORT')

  const loud = await measure(bin, trimmedWav, opts, left())
  const gain = gainDb(loud, opts)
  const loop = buildLoopWav(trimmedWav, loopWav, gain, opts.crossfadeSec)
  await renderLong(bin, loopWav, input.outFile, opts, left())

  const out = await probe(bin, input.outFile, left())
  if (Math.abs(out.durationSec - opts.loopTotalSec) > 2) throw fail('生成的音频时长不对', 'PROCESS_ERROR')

  return {
    durationSec: Math.round(trimmed.durationSec * 100) / 100,
    loopSec: loop.loopSec,
    loopTotalSec: Math.round(out.durationSec),
    gainDb: gain,
    inputLufs: Math.round(loud.inputI * 100) / 100,
    size: fs.statSync(input.outFile).size,
    elapsedMs: Date.now() - started
  }
}

module.exports = {
  ALLOWED_EXT,
  DEFAULTS,
  fail,
  ffmpegPath,
  exec,
  parseDuration,
  probe,
  measure,
  gainDb,
  trimToWav,
  readWav,
  wavBuffer,
  buildLoopWav,
  renderLong,
  processAudio
}
