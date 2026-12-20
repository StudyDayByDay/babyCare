// 本地运行：node cloudfunctions/soundApi/lib/sounds.test.js
// 不连接微信云：用内存数据库和假的云存储对象测登记流程、越权和旧数据兼容。
const assert = require('node:assert/strict')
const sounds = require('./sounds')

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
  const tables = {
    familyMembers: [
      { _id: 'm1', openid: 'open-a', familyId: 'fam1', roleName: '妈妈', displayName: '妈妈' },
      { _id: 'm2', openid: 'open-b', familyId: 'fam2', roleName: '妈妈' }
    ],
    sounds: []
  }
  const db = memoryDb(tables)
  const state = { deletes: [] }
  const cloud = makeCloud(state)
  const base = { db, cloud }
  const mine = Object.assign({ openid: 'open-a' }, base)
  const other = Object.assign({ openid: 'open-b' }, base)

  await rejects(sounds.handle('list', {}, Object.assign({ openid: 'ghost' }, base)), 'NO_MEMBER', '无家庭 list')
  await rejects(sounds.handle('start', { name: 'x', ext: 'm4a' }, Object.assign({ openid: 'ghost' }, base)), 'NO_MEMBER', '无家庭 start')

  // start 校验与建档
  await rejects(sounds.handle('start', { name: 'x', ext: 'txt' }, mine), 'BAD_EXT', 'start 格式')
  await rejects(sounds.handle('start', { name: 'x', ext: 'm4a', size: 21 * 1024 * 1024 }, mine), 'TOO_BIG', 'start 大小')
  const started = await sounds.handle('start', { name: '  雾化机声音  ', ext: 'M4A', size: 500000 }, mine)
  const soundId = started.soundId
  assert.equal(started.name, '雾化机声音')
  assert.equal(started.uploadPath, 'sounds/fam1/' + soundId + '.wav')
  assert.equal(tables.sounds[0].status, 'uploading')
  assert.equal(tables.sounds[0].familyId, 'fam1')

  // 别的家庭看不到、改不了
  await rejects(sounds.handle('get', { soundId }, other), 'NOT_FOUND', '跨家庭 get')
  await rejects(sounds.handle('rename', { soundId, name: 'hack' }, other), 'NOT_FOUND', '跨家庭 rename')
  await rejects(sounds.handle('delete', { soundId }, other), 'NOT_FOUND', '跨家庭 delete')
  await rejects(sounds.handle('reupload', { soundId }, other), 'NOT_FOUND', '跨家庭 reupload')
  await rejects(sounds.handle('complete', { soundId, fileID: 'cloud://env/sounds/fam1/' + soundId + '.wav', loopSec: 58.64 }, other), 'NOT_FOUND', '跨家庭 complete')

  // complete 校验：成品路径必须属于本家庭和这条记录，时长信息必须完整
  const fileID = 'cloud://env.bucket/sounds/fam1/' + soundId + '.wav'
  await rejects(sounds.handle('complete', { soundId, fileID: 'cloud://env.bucket/sounds/fam1/other.wav', loopSec: 58 }, mine), 'NO_FILE', '路径不匹配')
  await rejects(sounds.handle('complete', { soundId, fileID: 'cloud://env.bucket/sounds/fam2/' + soundId + '.wav', loopSec: 58 }, mine), 'NO_FILE', '别人家的路径')
  await rejects(sounds.handle('complete', { soundId, fileID }, mine), 'BAD_INPUT', '缺时长')

  const done = await sounds.handle('complete', {
    soundId, fileID, durationSec: 60.64, loopSec: 58.64, gainDb: 7.01, sampleRate: 44100, size: 5172500
  }, mine)
  assert.equal(done.status, 'ready')
  assert.equal(done.loopSec, 58.64)
  assert.equal(done.loopTotalSec, 58.64)
  assert.equal(done.gainDb, 7.01)
  assert.equal(done.url, 'https://tmp.example/' + encodeURIComponent(fileID))
  assert.equal(tables.sounds[0].status, 'ready')
  assert.equal(tables.sounds[0].fileID, fileID)
  await rejects(sounds.handle('reupload', { soundId }, mine), 'ALREADY_DONE', '已完成不能 reupload')

  // list：只有自己家庭，带可播放地址
  const mineList = await sounds.handle('list', {}, mine)
  assert.equal(mineList.length, 1)
  assert.equal(mineList[0]._id, soundId)
  assert.ok(mineList[0].url.indexOf('https://') === 0)
  assert.equal((await sounds.handle('list', {}, other)).length, 0)

  // 改名
  const renamed = await sounds.handle('rename', { soundId, name: '空调声' }, mine)
  assert.equal(renamed.name, '空调声')
  await rejects(sounds.handle('rename', { soundId, name: '   ' }, mine), 'BAD_INPUT', '空名字')

  // 删除：记录和成品一起删
  state.deletes = []
  await sounds.handle('delete', { soundId }, mine)
  assert.equal(tables.sounds.length, 0)
  assert.ok(state.deletes.indexOf(fileID) >= 0)
  await rejects(sounds.handle('get', { soundId }, mine), 'NOT_FOUND', '删掉后 get')

  // 旧版云函数留下的失败记录：可重试，reupload → 手机本地处理后 complete，旧原始录音被清理
  const oldRaw = 'cloud://env.bucket/sounds/raw/fam1/legacy1.m4a'
  tables.sounds.push({
    _id: 'legacy1', familyId: 'fam1', name: '雾化机声音', status: 'processing', ext: 'm4a',
    rawFileID: oldRaw, fileID: '', error: '', startedAt: Date.now() - 70000, createdAt: 1, createdBy: 'open-a'
  })
  const settled = await sounds.handle('get', { soundId: 'legacy1' }, mine)
  assert.equal(settled.status, 'failed')
  assert.match(settled.error, /超时/)
  assert.equal(settled.rawFileID, oldRaw)
  const up = await sounds.handle('reupload', { soundId: 'legacy1' }, mine)
  assert.equal(up.uploadPath, 'sounds/fam1/legacy1.wav')
  assert.equal(up.rawFileID, oldRaw)
  assert.equal(tables.sounds.find((row) => row._id === 'legacy1').status, 'uploading')
  state.deletes = []
  const fixed = await sounds.handle('complete', {
    soundId: 'legacy1', fileID: 'cloud://env.bucket/sounds/fam1/legacy1.wav',
    durationSec: 60.64, loopSec: 58.64, gainDb: 7, sampleRate: 44100, size: 5172500
  }, mine)
  assert.equal(fixed.status, 'ready')
  assert.equal(fixed.rawFileID, '')
  assert.deepEqual(state.deletes, [oldRaw], '旧原始录音应清理')
  assert.equal(tables.sounds.find((row) => row._id === 'legacy1').status, 'ready')

  // 刚启动不到 65 秒的旧版 processing 记录仍算处理中（兼容）
  tables.sounds.push({
    _id: 'busy1', familyId: 'fam1', name: '处理中', status: 'processing', ext: 'm4a',
    rawFileID: 'cloud://env.bucket/sounds/raw/fam1/busy1.m4a', fileID: '', error: '',
    startedAt: Date.now() - 5000, createdAt: 2, createdBy: 'open-a'
  })
  assert.equal((await sounds.handle('get', { soundId: 'busy1' }, mine)).status, 'processing')

  console.log('soundApi 单元检查通过')
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err)
  process.exit(1)
})
