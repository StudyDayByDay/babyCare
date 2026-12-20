// 本地运行：node cloudfunctions/soundApi/lib/process.test.js
// 不连接微信云：用假的 ffmpeg 脚本和内存数据库测处理流程、状态流转、重试和越权。
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')
const { processAudio, parseDuration, gainDb, buildLoopWav, readWav, wavBuffer, DEFAULTS, fail } = require('./process')
const sounds = require('./sounds')

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-sound-test-'))

function makeScript(name, body) {
  const file = path.join(work, name)
  fs.writeFileSync(file, '#!/bin/sh\n' + body + '\n')
  fs.chmodSync(file, 0o755)
  return file
}

// 假的 ffmpeg：根据是否带 -i 判断是探测、测量还是处理。
const fakeProbeLong = makeScript('fake-long', 'echo "  Duration: 00:06:00.00, start: 0, bitrate: 64 kb/s" >&2; echo "  Stream #0:0: Audio: aac, 48000 Hz, mono" >&2; exit 0')
const fakeProbeShort = makeScript('fake-short', 'echo "  Duration: 00:00:02.00, start: 0" >&2; echo "  Stream #0:0: Audio: aac, 48000 Hz, mono" >&2; exit 0')
const fakeNoAudio = makeScript('fake-video', 'echo "  Duration: 00:01:00.00" >&2; echo "  Stream #0:0: Video: h264" >&2; exit 0')
const fakeFails = makeScript('fake-fail', 'echo "  Duration: 00:01:00.00" >&2; echo "  Stream #0:0: Audio: aac, 48000 Hz, mono" >&2; exit 1')

function memoryDb(tables) {
  let seq = 0
  function collection(name) {
    if (!tables[name]) tables[name] = []
    const table = tables[name]
    let filter = null
    let skipN = 0
    let limitN = 100
    const matches = (row) => !filter || Object.keys(filter).every((key) => row[key] === filter[key])
    return {
      where(where) { filter = where; return this },
      skip(n) { skipN = n; return this },
      limit(n) { limitN = n; return this },
      async get() { return { data: table.filter(matches).slice(skipN, skipN + limitN).map((row) => Object.assign({}, row)) } },
      async add({ data }) {
        const _id = data._id || ('id' + (++seq))
        if (table.some((row) => row._id === _id)) throw new Error('duplicate')
        table.push(Object.assign({}, data, { _id }))
        return { _id }
      },
      doc(id) {
        return {
          async get() {
            const row = table.find((item) => item._id === id)
            if (!row) throw new Error('document not found')
            return { data: Object.assign({}, row) }
          },
          async update({ data }) {
            const row = table.find((item) => item._id === id)
            if (!row) throw new Error('document not found')
            Object.assign(row, data)
            return { stats: { updated: 1 } }
          }
        }
      },
      async update({ data }) {
        const rows = table.filter(matches)
        rows.forEach((row) => Object.assign(row, data))
        return { stats: { updated: rows.length } }
      },
      async remove() {
        const rows = table.filter(matches)
        rows.forEach((row) => table.splice(table.indexOf(row), 1))
        return { stats: { removed: rows.length } }
      }
    }
  }
  return { collection }
}

function makeCloud(state) {
  return {
    async downloadFile({ fileID }) {
      state.downloads.push(fileID)
      return { fileContent: Buffer.from('raw-audio') }
    },
    async uploadFile({ cloudPath, fileContent }) {
      state.uploads.push({ cloudPath, size: fileContent.length })
      return { fileID: 'cloud://env.bucket/' + cloudPath }
    },
    async deleteFile({ fileList }) {
      state.deletes.push.apply(state.deletes, fileList)
      return { fileList: fileList.map((fileID) => ({ fileID, status: 0 })) }
    },
    async getTempFileURL({ fileList }) {
      return {
        fileList: fileList.map((item) => ({
          fileID: item.fileID,
          tempFileURL: 'https://tmp.example/' + encodeURIComponent(item.fileID),
          status: 0
        }))
      }
    }
  }
}

async function rejects(promise, code, label) {
  let err = null
  try {
    await promise
  } catch (e) {
    err = e
  }
  assert.ok(err, label + ' 应该报错')
  assert.equal(err.code, code, label + ' 错误码')
  return err
}

async function main() {
  // --- 纯函数 ---
  assert.equal(parseDuration('Duration: 00:01:00.64, start: 0'), 60.64)
  assert.equal(parseDuration('Duration: 00:00:00.00'), 0)
  assert.equal(gainDb({ inputI: -25, inputTp: -11.4 }, DEFAULTS), 7)
  assert.equal(gainDb({ inputI: -24.97, inputTp: -11.38 }, DEFAULTS), 6.97)
  assert.equal(gainDb({ inputI: -25, inputTp: -2 }, DEFAULTS), 0.5, '峰值先到限值')
  assert.equal(gainDb({ inputI: -5, inputTp: -1 }, DEFAULTS), -13, '太响要降低')
  assert.equal(gainDb({ inputI: -90, inputTp: -30 }, DEFAULTS), 24, '增益封顶')

  // --- 无缝循环（纯 JS 处理 PCM）---
  const sr = 48000
  const ramp = new Int16Array(sr)
  for (let i = 0; i < sr; i += 1) ramp[i] = Math.round(-10000 + (20000 * i) / (sr - 1))
  const rampPcm = Buffer.alloc(sr * 2)
  for (let i = 0; i < sr; i += 1) rampPcm.writeInt16LE(ramp[i], i * 2)
  const rampWav = path.join(work, 'ramp.wav')
  fs.writeFileSync(rampWav, wavBuffer(sr, rampPcm))
  const loopWav = path.join(work, 'loop.wav')
  const loopInfo = buildLoopWav(rampWav, loopWav, 0, 2)
  const cross = Math.floor(sr / 4)
  assert.equal(loopInfo.loopSec, Math.round(((sr - cross) / sr) * 100) / 100)
  const outData = readWav(loopWav).data
  const outLen = outData.length / 2
  assert.equal(outLen, sr - cross, '循环长度 = 原长 - 交叉淡化')
  assert.equal(outData.readInt16LE(0), ramp[cross], '开头接在原音频 cross 处')
  assert.ok(Math.abs(outData.readInt16LE((outLen - 1) * 2) - ramp[cross - 1]) <= 2, '结尾接回原音频 cross 前')
  assert.ok(Math.abs(outData.readInt16LE((outLen - 1) * 2) - outData.readInt16LE(0)) <= 2, '循环接缝连续')
  const doubled = path.join(work, 'loop2.wav')
  buildLoopWav(rampWav, doubled, 6.02, 2)
  const doubledData = readWav(doubled).data
  assert.ok(Math.abs(doubledData.readInt16LE(0) - Math.round(ramp[cross] * 2)) <= 2, '套用增益')
  const loudLoop = path.join(work, 'loop3.wav')
  buildLoopWav(rampWav, loudLoop, 20, 2)
  const loudData = readWav(loudLoop).data
  assert.ok(Math.abs(loudData.readInt16LE((outLen - cross - 1) * 2)) <= 32767, '正峰削顶')
  assert.ok(loudData.readInt16LE((outLen - cross - 1) * 2) > 30000, '增益后接近上限')

  // --- 输入校验 ---
  const wav = path.join(work, 'a.m4a')
  fs.writeFileSync(wav, 'x')
  await rejects(processAudio({ ffmpeg: fakeProbeLong, filePath: wav, ext: 'ogg', workDir: work, outFile: path.join(work, 'o.m4a') }), 'BAD_EXT', '不支持的格式')
  await rejects(processAudio({ ffmpeg: fakeProbeLong, filePath: path.join(work, 'missing.m4a'), ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'BAD_AUDIO', '文件不存在')
  const empty = path.join(work, 'empty.m4a')
  fs.writeFileSync(empty, '')
  await rejects(processAudio({ ffmpeg: fakeProbeLong, filePath: empty, ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'BAD_AUDIO', '空文件')
  const big = path.join(work, 'big.m4a')
  fs.writeFileSync(big, 'x')
  fs.truncateSync(big, 21 * 1024 * 1024)
  await rejects(processAudio({ ffmpeg: fakeProbeLong, filePath: big, ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'TOO_BIG', '文件过大')
  await rejects(processAudio({ ffmpeg: fakeProbeShort, filePath: wav, ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'TOO_SHORT', '太短')
  await rejects(processAudio({ ffmpeg: fakeProbeLong, filePath: wav, ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'TOO_LONG', '太长')
  await rejects(processAudio({ ffmpeg: fakeNoAudio, filePath: wav, ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'BAD_AUDIO', '没有音频流')
  await rejects(processAudio({ ffmpeg: fakeFails, filePath: wav, ext: 'm4a', workDir: work, outFile: path.join(work, 'o.m4a') }), 'BAD_AUDIO', '处理失败')

  // --- 云函数动作 ---
  const tables = {
    familyMembers: [
      { _id: 'm1', openid: 'open-a', familyId: 'fam1', roleName: '妈妈', displayName: '妈妈' },
      { _id: 'm2', openid: 'open-b', familyId: 'fam2', roleName: '妈妈' }
    ],
    sounds: []
  }
  const db = memoryDb(tables)
  const state = { downloads: [], uploads: [], deletes: [] }
  const cloud = makeCloud(state)
  let meta = { durationSec: 60.64, loopSec: 58.64, loopTotalSec: 1800, gainDb: 6.97, size: 14800000 }
  let audioError = null
  const fakeAudio = async (input) => {
    if (audioError) throw audioError
    fs.writeFileSync(input.outFile, Buffer.from('processed-audio'))
    return meta
  }
  const base = { db, cloud, processAudio: fakeAudio }

  // 没加入家庭不能操作
  await rejects(sounds.handle('list', {}, Object.assign({ openid: 'ghost' }, base)), 'NO_MEMBER', '无家庭 list')
  await rejects(sounds.handle('start', { name: 'x', ext: 'm4a' }, Object.assign({ openid: 'ghost' }, base)), 'NO_MEMBER', '无家庭 start')

  // start 校验
  await rejects(sounds.handle('start', { name: 'x', ext: 'txt' }, Object.assign({ openid: 'open-a' }, base)), 'BAD_EXT', 'start 格式')
  await rejects(sounds.handle('start', { name: 'x', ext: 'm4a', size: 21 * 1024 * 1024 }, Object.assign({ openid: 'open-a' }, base)), 'TOO_BIG', 'start 大小')

  const started = await sounds.handle('start', { name: '  风扇声  ', ext: 'M4A', size: 500000 }, Object.assign({ openid: 'open-a' }, base))
  assert.equal(started.name, '风扇声')
  const soundId = started.soundId
  assert.equal(started.uploadPath, 'sounds/raw/fam1/' + soundId + '.m4a')
  assert.equal(tables.sounds[0].status, 'uploading')
  assert.equal(tables.sounds[0].familyId, 'fam1')

  // 别的家庭看不到、改不了
  const other = Object.assign({ openid: 'open-b' }, base)
  await rejects(sounds.handle('get', { soundId }, other), 'NOT_FOUND', '跨家庭 get')
  await rejects(sounds.handle('rename', { soundId, name: 'hack' }, other), 'NOT_FOUND', '跨家庭 rename')
  await rejects(sounds.handle('delete', { soundId }, other), 'NOT_FOUND', '跨家庭 delete')
  await rejects(sounds.handle('process', { soundId, rawFileID: 'cloud://env.bucket/sounds/raw/fam2/' + soundId + '.m4a' }, other), 'NOT_FOUND', '跨家庭 process')

  // 路径不对的原始文件拒绝
  const mine = Object.assign({ openid: 'open-a' }, base)
  const rawFileID = 'cloud://env.bucket/sounds/raw/fam1/' + soundId + '.m4a'
  await rejects(sounds.handle('process', { soundId, rawFileID: 'cloud://env.bucket/sounds/raw/fam1/other.m4a' }, mine), 'NO_RAW', '路径不匹配')
  await rejects(sounds.handle('process', { soundId, rawFileID: 'cloud://env.bucket/sounds/raw/fam2/' + soundId + '.m4a' }, mine), 'NO_RAW', '别人家的路径')

  // 第一次处理失败 → failed，保留原始文件，可重试
  audioError = fail('录音里几乎没有声音，换一段试试', 'TOO_QUIET')
  await rejects(sounds.handle('process', { soundId, rawFileID }, mine), 'TOO_QUIET', '处理失败')
  assert.equal(tables.sounds[0].status, 'failed')
  assert.match(tables.sounds[0].error, /几乎没有声音/)
  assert.equal(tables.sounds[0].rawFileID, rawFileID, '失败时保留原始文件路径')
  assert.equal(state.deletes.length, 0, '失败时不删原始文件')
  assert.equal(tables.sounds[0].fileID || '', '', '失败时没有成品')

  // 重试成功
  audioError = null
  const done = await sounds.handle('process', { soundId, rawFileID }, mine)
  assert.equal(done.status, 'ready')
  assert.equal(done.loopTotalSec, 1800)
  assert.equal(done.url, 'https://tmp.example/' + encodeURIComponent('cloud://env.bucket/sounds/fam1/' + soundId + '.m4a'))
  assert.equal(done.rawFileID, '', '成功后不再暴露原始文件')
  assert.equal(tables.sounds[0].status, 'ready')
  assert.deepEqual(state.deletes, [rawFileID], '成功后删除原始上传文件')
  assert.equal(state.uploads[state.uploads.length - 1].cloudPath, 'sounds/fam1/' + soundId + '.m4a')

  // list：只有自己家庭，带可播放地址
  const mineList = await sounds.handle('list', {}, mine)
  assert.equal(mineList.length, 1)
  assert.equal(mineList[0]._id, soundId)
  assert.ok(mineList[0].url.indexOf('https://') === 0)
  const otherList = await sounds.handle('list', {}, other)
  assert.equal(otherList.length, 0)

  // 改名
  const renamed = await sounds.handle('rename', { soundId, name: '空调声' }, mine)
  assert.equal(renamed.name, '空调声')
  assert.equal(tables.sounds[0].name, '空调声')
  await rejects(sounds.handle('rename', { soundId, name: '   ' }, mine), 'BAD_INPUT', '空名字')

  // 删除：记录和成品一起删
  state.deletes = []
  await sounds.handle('delete', { soundId }, mine)
  assert.equal(tables.sounds.length, 0)
  assert.ok(state.deletes.indexOf('cloud://env.bucket/sounds/fam1/' + soundId + '.m4a') >= 0)
  await rejects(sounds.handle('get', { soundId }, mine), 'NOT_FOUND', '删掉后 get')

  console.log('soundApi 单元检查通过')
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
}).finally(() => {
  try { fs.rmSync(work, { recursive: true, force: true }) } catch (e) {}
})
