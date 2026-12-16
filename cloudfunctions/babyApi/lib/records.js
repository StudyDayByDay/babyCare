const { createHash } = require('crypto')
const { fail, text, num, oneOf, ownBaby, memberLabel } = require('./auth')
const { dayKey, isDay, toTs } = require('./date')
const { fetchWhere } = require('./query')
const { describeRecord } = require('./describe')
const { simpleKeys, simpleByKey, sanitizeSimple } = require('./recordTypes')

const TYPES = ['feed', 'diaper', 'sleep', 'solid', 'milestone', 'note'].concat(simpleKeys())

function resolveSleep(startAt, endAt) {
  let end = Number(endAt)
  const start = Number(startAt)
  if (!isFinite(start) || !isFinite(end)) return null
  if (end <= start) end += 24 * 60 * 60 * 1000
  const durationMin = Math.round((end - start) / 60000)
  return { startAt: start, endAt: end, durationMin }
}

function sanitizePayload(type, payload, now = Date.now()) {
  const src = payload || {}
  const simple = simpleByKey(type)
  if (simple) return sanitizeSimple(simple, src, { num, text, oneOf })
  if (type === 'feed') {
    const data = {
      leftMin: num(src.leftMin, 0, 180),
      rightMin: num(src.rightMin, 0, 180),
      bottleBreastMl: num(src.bottleBreastMl, 0, 500),
      formulaMl: num(src.formulaMl, 0, 500),
      spit: oneOf(src.spit, ['无', '少', '多'], '无'),
      note: text(src.note, 80)
    }
    if (!data.leftMin && !data.rightMin && !data.bottleBreastMl && !data.formulaMl) {
      throw fail('请记下左侧、右侧或奶量')
    }
    return data
  }
  if (type === 'diaper') {
    const data = {
      pee: !!src.pee,
      poop: !!src.poop,
      color: oneOf(src.color, ['胎便', '黄', '绿', '棕', '白陶土', '血丝'], '黄'),
      texture: oneOf(src.texture, ['糊', '稀', '干', '黏液', '颗粒'], '糊'),
      amount: oneOf(src.amount, ['少', '中', '多'], '中'),
      note: text(src.note, 80)
    }
    if (!data.pee && !data.poop) throw fail('请选择小便、大便，或两者都有')
    if (!data.poop) {
      data.color = ''
      data.texture = ''
      data.amount = ''
    }
    return data
  }
  if (type === 'sleep') {
    // resolveSleep 保留旧版按钟点推算跨夜的能力；新写入必须传明确的两个日期。
    if (Number(src.endAt) <= Number(src.startAt)) throw fail('睡醒要晚于入睡，跨夜请选对日期')
    if (Number(src.endAt) > now) throw fail('睡醒时间不能晚于现在')
    const resolved = resolveSleep(src.startAt, src.endAt)
    if (!resolved || resolved.startAt < Date.UTC(2020, 0, 1) || resolved.durationMin <= 0 || resolved.durationMin > 18 * 60) {
      throw fail('睡眠时间看起来不对，请改一下起止时间')
    }
    return {
      startAt: resolved.startAt,
      endAt: resolved.endAt,
      durationMin: resolved.durationMin,
      direction: oneOf(src.direction, ['左', '右', '仰'], '仰'),
      note: text(src.note, 80)
    }
  }
  if (type === 'solid') {
    const name = text(src.name, 40)
    if (!name) throw fail('请写下吃了什么')
    return {
      name,
      texture: oneOf(src.texture, ['泥', '碎末', '手指食物', '正餐'], '泥'),
      amountText: text(src.amountText, 20),
      isNew: !!src.isNew,
      reaction: oneOf(src.reaction, ['爱吃', '一般', '拒', '未填'], '未填'),
      note: text(src.note, 80)
    }
  }
  if (type === 'milestone') {
    const name = text(src.name, 40)
    if (!name) throw fail('请写下这一次里程碑')
    return { name }
  }
  if (type === 'note') {
    const body = text(src.text, 200)
    if (!body) throw fail('请写下要记的话')
    return { category: oneOf(src.category, ['生病', '就医', '其他'], '其他'), text: body }
  }
  throw fail('不认识这种记录')
}

function presentRecord(rec) {
  return {
    _id: rec._id,
    type: rec.type,
    happenedAt: rec.happenedAt,
    day: rec.day,
    payload: rec.payload,
    memberName: rec.memberName || '',
    text: describeRecord(rec)
  }
}

async function readRecord(ctx, baby, id) {
  let rec
  try {
    rec = (await ctx.db.collection('records').doc(id).get()).data
  } catch (e) {
    rec = null
  }
  if (!rec || rec.familyId !== baby.familyId || rec.babyId !== baby._id) {
    throw fail('找不到这条记录', 'NOT_FOUND')
  }
  return rec
}

async function saveRecord(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  const type = oneOf(data.type, TYPES, '')
  if (!type) throw fail('不认识这种记录')
  const happenedAt = Number(data.happenedAt)
  if (!isFinite(happenedAt) || happenedAt < Date.UTC(2020, 0, 1) || happenedAt > Date.UTC(2100, 0, 1)) {
    throw fail('时间不对')
  }
  const now = ctx.now
  const payload = sanitizePayload(type, data.payload, now)
  const base = {
    familyId: baby.familyId,
    babyId: baby._id,
    type,
    happenedAt: type === 'sleep' ? payload.startAt : happenedAt,
    day: dayKey(type === 'sleep' ? payload.startAt : happenedAt),
    payload,
    updatedAt: now
  }
  if (data._id) {
    const old = await readRecord(ctx, baby, data._id)
    if (old.type !== type) throw fail('不能改成另一种记录')
    await ctx.db.collection('records').doc(data._id).update({ data: base })
    return { _id: data._id }
  }
  base.memberId = ctx.member._id
  base.memberName = memberLabel(ctx.member)
  base.createdAt = now
  const added = await ctx.db.collection('records').add({ data: base })
  return { _id: added._id }
}

async function deleteRecord(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  await readRecord(ctx, baby, data._id)
  await ctx.db.collection('records').doc(data._id).remove()
  return { ok: true }
}

function emptyCare() {
  return { face: false, nose: false, hands: false, nails: false, bath: false, moisture: false }
}

function emptyEdu() {
  return { visual: false, auditory: false, gross: false, fine: false }
}

function sanitizeDaily(data, customNames) {
  const src = data || {}
  const care = emptyCare()
  const edu = emptyEdu()
  Object.keys(care).forEach((key) => { care[key] = !!(src.care && src.care[key]) })
  Object.keys(edu).forEach((key) => { edu[key] = !!(src.earlyEdu && src.earlyEdu[key]) })
  const custom = {}
  ;(customNames || []).forEach((name) => {
    custom[name] = !!(src.supplements && src.supplements.custom && src.supplements.custom[name])
  })
  return {
    mood: oneOf(src.mood, ['好', '一般', '较差', ''], ''),
    weather: text(src.weather, 12),
    note: text(src.note, 200),
    supplements: {
      vd: !!(src.supplements && src.supplements.vd),
      ad: !!(src.supplements && src.supplements.ad),
      custom
    },
    care,
    earlyEdu: edu,
    jaundice: oneOf(src.jaundice, ['无', '轻', '明显', ''], ''),
    umbilical: oneOf(src.umbilical, ['干燥', '渗出', '脱落', ''], ''),
    tummyMin: num(src.tummyMin, 0, 180)
  }
}

function dailyConflict() {
  return fail('护理记录已更新，请核对后再保存', 'DAILY_CONFLICT')
}

async function saveDaily(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  if (!isDay(data.day) || dayKey(toTs(data.day, '12:00')) !== data.day) throw fail('日期不对')
  const key = { familyId: baby.familyId, babyId: baby._id, day: data.day }
  const sheets = ctx.db.collection('dailySheets')
  // 兼容旧随机 ID、无版本和历史重复单；与 getDay 一样只编辑最新的一张。
  const rows = await fetchWhere(ctx.db, 'dailySheets', key)
  const old = rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
  const sheet = sanitizeDaily(data.sheet, baby.customSupplements)
  if (old) {
    if (data.sheetId !== old._id || data.expectedUpdatedAt !== (old.updatedAt || 0)) throw dailyConflict()
    const where = Object.assign({}, key, {
      _id: old._id,
      updatedAt: old.updatedAt === undefined ? ctx._.exists(false) : old.updatedAt
    })
    // 即使两次请求落在同一毫秒，也不能复用旧版本。未改的历史署名、停用补剂不丢失。
    sheet.updatedAt = Math.max(ctx.now, Number(old.updatedAt || 0) + 1)
    sheet.supplements.custom = Object.assign({}, old.supplements && old.supplements.custom, sheet.supplements.custom)
    const result = await sheets.where(where).update({ data: sheet })
    if (!result.stats.updated) throw dailyConflict()
    return { _id: old._id, updatedAt: sheet.updatedAt }
  }
  if (data.sheetId || data.expectedUpdatedAt) throw dailyConflict()

  // 确定性主键配合只插入的 add，由数据库裁决两个家庭成员同时首次保存。
  const id = createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 32)
  const payload = Object.assign({}, key, sheet, {
    _id: id, memberName: memberLabel(ctx.member), createdAt: ctx.now, updatedAt: ctx.now
  })
  try {
    await sheets.add({ data: payload })
  } catch (err) {
    const found = await sheets.where(key).limit(1).get()
    if (found.data.length) throw dailyConflict()
    throw err
  }
  return { _id: id, updatedAt: ctx.now }
}

async function getRecord(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  return presentRecord(await readRecord(ctx, baby, data._id))
}

module.exports = {
  TYPES,
  resolveSleep,
  sanitizePayload,
  presentRecord,
  saveRecord,
  deleteRecord,
  getRecord,
  saveDaily,
  sanitizeDaily
}
