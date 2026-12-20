// 白噪音云端只做登记：建记录、发上传路径、确认成品（手机上处理好的 58 秒左右无缝循环 WAV）。
// 音频解码、音量归一、交叉淡化都在手机上完成，云函数每次调用不到 1 秒，不受 3 秒超时限制。
const SOUNDS = 'sounds'
const ALLOWED_EXT = ['m4a', 'mp3', 'wav', 'aac']
const MAX_BYTES = 20 * 1024 * 1024
const MAX_NAME = 30
const URL_MAX_AGE = 7200
// 旧版云函数处理时超时上限 60 秒；残留的 processing 记录超过这个时间判定为超时（兼容老数据）。
const PROCESS_TIMEOUT_MS = 65000

let collectionReady = false

function fail(message, code) {
  const err = new Error(message)
  err.code = code || 'BAD_INPUT'
  return err
}

function text(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max)
}

function num(value, min, max, fallback) {
  const n = Number(value)
  if (!isFinite(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

function memberLabel(member) {
  if (!member) return ''
  return member.displayName || member.roleName || '家人'
}

async function ensureCollection(db) {
  if (collectionReady) return
  try {
    await db.createCollection(SOUNDS)
  } catch (e) {
    // 集合已存在时云开发会抛错，忽略即可。
  }
  collectionReady = true
}

async function loadMember(db, openid) {
  if (!openid) return null
  const res = await db.collection('familyMembers').where({ openid }).limit(1).get()
  return res.data[0] || null
}

function requireMember(ctx) {
  if (!ctx.member || !ctx.member.familyId) throw fail('请先打开小程序，建立家庭', 'NO_MEMBER')
  return ctx.member
}

async function fetchWhere(db, name, where, max) {
  const out = []
  const cap = max || 100
  let skip = 0
  while (out.length < cap) {
    const res = await db.collection(name).where(where).skip(skip).limit(50).get()
    out.push.apply(out, res.data)
    if (res.data.length < 50) break
    skip += 50
  }
  return out
}

function present(doc, url) {
  const loopSec = Number(doc.loopSec) || 0
  return {
    _id: doc._id,
    name: doc.name || '',
    status: doc.status || 'uploading',
    error: doc.error || '',
    durationSec: doc.durationSec || 0,
    loopSec,
    loopTotalSec: Number(doc.loopTotalSec) || loopSec,
    gainDb: doc.gainDb || 0,
    size: doc.size || 0,
    createdAt: doc.createdAt || 0,
    startedAt: doc.startedAt || 0,
    processedAt: doc.processedAt || 0,
    memberName: doc.memberName || '',
    rawFileID: doc.rawFileID || '',
    progress: doc.progress || 0,
    stage: doc.stage || '',
    url: url || ''
  }
}

async function tempUrls(ctx, fileIds) {
  const urls = {}
  const list = fileIds.filter(Boolean)
  for (let i = 0; i < list.length; i += 40) {
    const chunk = list.slice(i, i + 40)
    try {
      const res = await ctx.cloud.getTempFileURL({
        fileList: chunk.map((fileID) => ({ fileID, maxAge: URL_MAX_AGE }))
      })
      ;(res.fileList || []).forEach((item, idx) => {
        const id = item.fileID || item.fileId || chunk[idx]
        if (id && item.tempFileURL) urls[id] = item.tempFileURL
      })
    } catch (e) {
      console.warn('getTempFileURL 失败', e)
    }
  }
  return urls
}

async function attachUrls(ctx, docs) {
  const urls = await tempUrls(ctx, docs.filter((doc) => doc.status === 'ready' && doc.fileID).map((doc) => doc.fileID))
  return docs.map((doc) => present(doc, doc.fileID ? urls[doc.fileID] : ''))
}

async function loadOwned(ctx, soundId) {
  const member = requireMember(ctx)
  if (!soundId) throw fail('找不到这段声音', 'NOT_FOUND')
  let doc = null
  try {
    doc = (await ctx.db.collection(SOUNDS).doc(String(soundId)).get()).data
  } catch (e) {
    doc = null
  }
  if (!doc || doc.familyId !== member.familyId) throw fail('找不到这段声音', 'NOT_FOUND')
  return doc
}

// 兼容旧数据：旧版云函数处理被平台超时杀掉时，记录会停在 processing。
async function settleStale(ctx, doc) {
  if (!doc || doc.status !== 'processing') return doc
  const deadline = Number(doc.expiresAt) || ((Number(doc.startedAt) || 0) + PROCESS_TIMEOUT_MS)
  if (!deadline || Date.now() <= deadline) return doc
  const patch = {
    status: 'failed',
    error: '处理超时了，可以点重试',
    processedAt: Date.now(),
    progress: 0,
    stage: '',
    expiresAt: 0
  }
  try {
    await ctx.db.collection(SOUNDS).doc(doc._id).update({ data: patch })
  } catch (e) {}
  return Object.assign({}, doc, patch)
}

function wavPathOf(familyId, soundId) {
  return 'sounds/' + familyId + '/' + soundId + '.wav'
}

async function start(ctx, data) {
  const member = requireMember(ctx)
  const ext = String(data.ext || '').toLowerCase().replace(/^\./, '')
  if (ALLOWED_EXT.indexOf(ext) < 0) throw fail('只支持 m4a、mp3、wav、aac 录音', 'BAD_EXT')
  const size = Number(data.size) || 0
  if (size > MAX_BYTES) throw fail('录音文件太大了，请控制在 20MB 以内', 'TOO_BIG')
  const name = text(data.name, MAX_NAME) || '哄睡声音'
  const add = await ctx.db.collection(SOUNDS).add({
    data: {
      familyId: member.familyId,
      name,
      status: 'uploading',
      ext,
      size,
      rawFileID: '',
      fileID: '',
      error: '',
      progress: 0,
      stage: '',
      loopSec: 0,
      createdAt: Date.now(),
      createdBy: ctx.openid,
      memberName: memberLabel(member)
    }
  })
  const soundId = add._id
  return {
    soundId,
    uploadPath: wavPathOf(member.familyId, soundId),
    name
  }
}

// 旧版失败记录重试时，重新拿一个上传成品的路径（手机下载原始录音、本地处理好再传成品）。
async function reupload(ctx, data) {
  const doc = await settleStale(ctx, await loadOwned(ctx, data.soundId))
  if (doc.status === 'ready') throw fail('这段声音已经处理好了', 'ALREADY_DONE')
  await ctx.db.collection(SOUNDS).doc(doc._id).update({
    data: { status: 'uploading', error: '', progress: 0, stage: '', expiresAt: 0 }
  })
  return {
    soundId: doc._id,
    uploadPath: wavPathOf(doc.familyId, doc._id),
    name: doc.name || '',
    rawFileID: doc.rawFileID || ''
  }
}

async function complete(ctx, data) {
  const doc = await settleStale(ctx, await loadOwned(ctx, data.soundId))
  const familyId = doc.familyId
  const soundId = doc._id
  const fileID = String(data.fileID || '')
  const marker = '/' + wavPathOf(familyId, soundId)
  if (!fileID || fileID.indexOf(marker) < 0) throw fail('成品文件没有找到，请重新添加', 'NO_FILE')

  const loopSec = num(data.loopSec, 0.5, 600, 0)
  if (!loopSec) throw fail('成品信息不完整，请重新添加', 'BAD_INPUT')
  const durationSec = num(data.durationSec, 0, 600, loopSec)
  const gainDb = num(data.gainDb, -24, 24, 0)
  const sampleRate = Math.round(num(data.sampleRate, 8000, 96000, 44100))
  const size = Math.round(num(data.size, 0, 40 * 1024 * 1024, 0))

  const oldRaw = doc.rawFileID || ''
  const done = {
    status: 'ready',
    fileID,
    rawFileID: '',
    error: '',
    durationSec: Math.round(durationSec * 100) / 100,
    loopSec: Math.round(loopSec * 100) / 100,
    loopTotalSec: Math.round(loopSec * 100) / 100,
    gainDb,
    sampleRate,
    size,
    progress: 100,
    stage: '',
    expiresAt: 0,
    processedAt: Date.now()
  }
  await ctx.db.collection(SOUNDS).doc(soundId).update({ data: done })
  if (oldRaw && oldRaw !== fileID) {
    try {
      await ctx.cloud.deleteFile({ fileList: [oldRaw] })
    } catch (e) {
      console.warn('旧录音清理失败', e)
    }
  }
  const urls = await tempUrls(ctx, [fileID])
  return present(Object.assign({}, doc, done), urls[fileID] || '')
}

async function list(ctx) {
  const member = requireMember(ctx)
  const docs = await fetchWhere(ctx.db, SOUNDS, { familyId: member.familyId }, 100)
  const settled = await Promise.all(docs.map((doc) => settleStale(ctx, doc)))
  settled.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return attachUrls(ctx, settled)
}

async function get(ctx, data) {
  const doc = await settleStale(ctx, await loadOwned(ctx, data.soundId))
  if (doc.status !== 'ready' || !doc.fileID) return present(doc, '')
  const urls = await tempUrls(ctx, [doc.fileID])
  return present(doc, urls[doc.fileID] || '')
}

async function rename(ctx, data) {
  const doc = await loadOwned(ctx, data.soundId)
  const name = text(data.name, MAX_NAME)
  if (!name) throw fail('名字不能为空', 'BAD_INPUT')
  await ctx.db.collection(SOUNDS).where({ _id: doc._id, familyId: doc.familyId }).update({
    data: { name, updatedAt: Date.now() }
  })
  let url = ''
  if (doc.status === 'ready' && doc.fileID) {
    const urls = await tempUrls(ctx, [doc.fileID])
    url = urls[doc.fileID] || ''
  }
  return present(Object.assign({}, doc, { name }), url)
}

async function remove(ctx, data) {
  const doc = await loadOwned(ctx, data.soundId)
  await ctx.db.collection(SOUNDS).where({ _id: doc._id, familyId: doc.familyId }).remove()
  const files = [doc.fileID, doc.rawFileID].filter(Boolean)
  if (files.length) {
    try {
      await ctx.cloud.deleteFile({ fileList: files })
    } catch (e) {
      console.warn('声音文件删除失败', e)
    }
  }
  return { _id: doc._id }
}

async function handle(action, data, ctx) {
  await ensureCollection(ctx.db)
  ctx.member = await loadMember(ctx.db, ctx.openid)
  switch (action) {
    case 'start': return start(ctx, data)
    case 'reupload': return reupload(ctx, data)
    case 'complete': return complete(ctx, data)
    case 'list': return list(ctx)
    case 'get': return get(ctx, data)
    case 'rename': return rename(ctx, data)
    case 'delete': return remove(ctx, data)
    default: throw fail('不支持的操作', 'BAD_ACTION')
  }
}

module.exports = {
  SOUNDS,
  MAX_BYTES,
  MAX_NAME,
  handle,
  present,
  start,
  reupload,
  complete,
  list,
  get,
  rename,
  remove
}
