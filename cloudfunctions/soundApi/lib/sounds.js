const fs = require('fs')
const os = require('os')
const path = require('path')
const { processAudio, ALLOWED_EXT, fail } = require('./process')

const SOUNDS = 'sounds'
const MAX_BYTES = 20 * 1024 * 1024
const MAX_NAME = 30
const URL_MAX_AGE = 7200

let collectionReady = false

function removeDir(dir) {
  try {
    if (fs.rmSync) fs.rmSync(dir, { recursive: true, force: true })
    else fs.rmdirSync(dir, { recursive: true })
  } catch (e) {}
}

function text(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max)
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
  return {
    _id: doc._id,
    name: doc.name || '',
    status: doc.status || 'uploading',
    error: doc.error || '',
    durationSec: doc.durationSec || 0,
    loopSec: doc.loopSec || 0,
    loopTotalSec: doc.loopTotalSec || 0,
    size: doc.size || 0,
    createdAt: doc.createdAt || 0,
    startedAt: doc.startedAt || 0,
    processedAt: doc.processedAt || 0,
    memberName: doc.memberName || '',
    rawFileID: doc.rawFileID || '',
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
      createdAt: Date.now(),
      createdBy: ctx.openid,
      memberName: memberLabel(member)
    }
  })
  const soundId = add._id
  return {
    soundId,
    uploadPath: 'sounds/raw/' + member.familyId + '/' + soundId + '.' + ext,
    name
  }
}

async function process(ctx, data) {
  const doc = await loadOwned(ctx, data.soundId)
  const soundId = doc._id
  const familyId = doc.familyId
  const ext = String(doc.ext || '').toLowerCase()
  const rawFileID = String(data.rawFileID || doc.rawFileID || '')
  const marker = '/sounds/raw/' + familyId + '/' + soundId + '.' + ext
  if (!rawFileID || rawFileID.indexOf(marker) < 0) throw fail('没有找到要处理的录音，请重新上传', 'NO_RAW')

  const now = Date.now()
  await ctx.db.collection(SOUNDS).doc(soundId).update({
    data: { status: 'processing', rawFileID, error: '', startedAt: now, processedAt: 0 }
  })

  const workDir = path.join(os.tmpdir(), 'sound-' + soundId + '-' + now)
  let done = null
  try {
    fs.mkdirSync(workDir, { recursive: true })
    const downloaded = await ctx.cloud.downloadFile({ fileID: rawFileID })
    const raw = downloaded && downloaded.fileContent
    if (!raw || !raw.length) throw fail('录音没有上传成功，请重新上传', 'NO_RAW')
    if (raw.length > MAX_BYTES) throw fail('录音文件太大了，请控制在 20MB 以内', 'TOO_BIG')

    const inputPath = path.join(workDir, 'input.' + ext)
    const outPath = path.join(workDir, 'output.m4a')
    fs.writeFileSync(inputPath, raw)

    const runAudio = ctx.processAudio || processAudio
    const meta = await runAudio({
      ffmpeg: ctx.ffmpegPath || path.join(__dirname, '../bin/ffmpeg'),
      filePath: inputPath,
      ext,
      workDir,
      outFile: outPath,
      deadlineAt: now + 48000
    })

    const uploaded = await ctx.cloud.uploadFile({
      cloudPath: 'sounds/' + familyId + '/' + soundId + '.m4a',
      fileContent: fs.readFileSync(outPath)
    })
    const fileID = uploaded.fileID
    done = {
      status: 'ready',
      fileID,
      rawFileID: '',
      error: '',
      durationSec: meta.durationSec,
      loopSec: meta.loopSec,
      loopTotalSec: meta.loopTotalSec,
      gainDb: meta.gainDb,
      size: meta.size,
      processedAt: Date.now()
    }
    await ctx.db.collection(SOUNDS).doc(soundId).update({ data: done })
    try {
      await ctx.cloud.deleteFile({ fileList: [rawFileID] })
    } catch (e) {
      console.warn('原始录音删除失败', e)
    }
  } catch (err) {
    const message = (err && err.message) || '这段录音没有处理成功'
    try {
      await ctx.db.collection(SOUNDS).doc(soundId).update({
        data: { status: 'failed', error: message, processedAt: Date.now() }
      })
    } catch (e) {
      console.warn('写入失败状态出错', e)
    }
    throw err
  } finally {
    removeDir(workDir)
  }

  const urls = await tempUrls(ctx, [done.fileID])
  return present(Object.assign({}, doc, done), urls[done.fileID] || '')
}

async function list(ctx) {
  const member = requireMember(ctx)
  const docs = await fetchWhere(ctx.db, SOUNDS, { familyId: member.familyId }, 100)
  docs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return attachUrls(ctx, docs)
}

async function get(ctx, data) {
  const doc = await loadOwned(ctx, data.soundId)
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
    case 'process': return process(ctx, data)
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
  process,
  list,
  get,
  rename,
  remove
}
