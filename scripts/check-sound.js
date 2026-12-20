// 本地验证白噪音处理管线：node scripts/check-sound.js [录音路径]
// 用本机 ffmpeg（或环境变量 FFMPEG）跑完整处理，检查时长、响度、峰值和循环接缝。
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { processAudio, probe, measure, readWav, DEFAULTS } = require('../cloudfunctions/soundApi/lib/process')

const ROOT = path.join(__dirname, '..')
const SRC = process.argv[2] || path.join(ROOT, '新录音 19.m4a')
const FFMPEG = process.env.FFMPEG || 'ffmpeg'

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

function rmsWindows(pcm, sampleRate, winSec) {
  const size = Math.round(sampleRate * winSec)
  const out = []
  for (let i = 0; i + size <= pcm.length; i += size) {
    let sum = 0
    for (let k = 0; k < size; k += 1) sum += pcm[i + k] * pcm[i + k]
    out.push(10 * Math.log10(Math.max(1e-12, sum / size) / (32768 * 32768)))
  }
  return out
}

function median(list) {
  const sorted = list.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

async function main() {
  assert(fs.existsSync(SRC), '找不到录音：' + SRC)
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-sound-'))
  const outFile = path.join(work, 'output.m4a')
  const started = Date.now()
  try {
    console.log('处理：' + SRC)
    const meta = await processAudio({
      ffmpeg: FFMPEG,
      filePath: SRC,
      ext: path.extname(SRC).toLowerCase().replace(/^\./, ''),
      workDir: work,
      outFile,
      deadlineAt: Date.now() + 58000
    })
    const elapsedSec = (Date.now() - started) / 1000
    console.log('结果：', JSON.stringify(meta))
    console.log('总耗时：' + elapsedSec.toFixed(1) + ' 秒，成品 ' + (meta.size / 1024 / 1024).toFixed(1) + ' MB')

    assert(Math.abs(meta.loopTotalSec - DEFAULTS.loopTotalSec) <= 1, '成品时长应为 30 分钟')
    assert(meta.durationSec > 3 && meta.durationSec <= 300, '剪裁后时长异常')
    assert(meta.loopSec > 0 && meta.loopSec < meta.durationSec, '循环片段时长异常')
    assert(meta.gainDb > -24 && meta.gainDb <= 24, '增益异常')
    assert(meta.size > 1000, '成品是空的')
    assert(elapsedSec < 45, '处理耗时过长：' + elapsedSec)

    const probed = await probe(FFMPEG, outFile, 10000)
    assert(Math.abs(probed.durationSec - DEFAULTS.loopTotalSec) <= 1, '成品探测时长不对')

    // 用头两分钟（两个完整循环）检查响度、峰值和接缝。
    const slice = path.join(work, 'slice.m4a')
    execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', outFile, '-t', '125', '-c', 'copy', slice])
    const loud = await measure(FFMPEG, slice, DEFAULTS, 30000)
    console.log('响度：' + loud.inputI + ' LUFS，真峰值：' + loud.inputTp + ' dBTP')
    assert(Math.abs(loud.inputI - DEFAULTS.targetLufs) <= 1, '响度偏离 -18 LUFS 太多')
    assert(loud.inputTp <= DEFAULTS.peakDb + 0.3, '峰值超过限值')

    const raw = path.join(work, 'slice.wav')
    execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', outFile, '-t', '125', '-c:a', 'pcm_s16le', '-ac', '1', '-f', 'wav', raw])
    const wav = readWav(raw)
    const sampleRate = wav.fmt.sampleRate
    const pcm = new Int16Array(Math.floor(wav.data.length / 2))
    for (let i = 0; i < pcm.length; i += 1) pcm[i] = wav.data.readInt16LE(i * 2)
    console.log('成品解码：' + sampleRate + ' Hz，' + pcm.length + ' 个采样')
    const wins = rmsWindows(pcm, sampleRate, 0.02)
    const mid = median(wins)
    const min = Math.min.apply(null, wins)
    const minAt = wins.indexOf(min) * 0.02
    console.log('20ms 窗口 RMS：中位 ' + mid.toFixed(1) + ' dB，最低 ' + min.toFixed(1) + ' dB（' + minAt.toFixed(2) + 's）')
    assert(min > mid - 8, '发现明显音量凹陷（可能是循环接缝或静音段），最低 ' + min.toFixed(1) + ' dB @ ' + minAt.toFixed(2) + 's')
    assert(min > -40, '发现接近无声的窗口，最低 ' + min.toFixed(1) + ' dB @ ' + minAt.toFixed(2) + 's')

    console.log('白噪音管线检查通过')
  } finally {
    try {
      if (fs.rmSync) fs.rmSync(work, { recursive: true, force: true })
      else fs.rmdirSync(work, { recursive: true })
    } catch (e) {}
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})
