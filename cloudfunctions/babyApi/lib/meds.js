const { createHash } = require('crypto')
const { fail, text, num, oneOf, ownBaby, memberLabel } = require('./auth')
const { dayKey, isDay, addDays, toTs, timeKey } = require('./date')
const { planDoses, planText, doseLabel } = require('./medPlan')
const { fetchWhere, runBatches } = require('./query')

const UNITS = ['颗', '片', '粒', '毫升', '滴', '袋', '支', '克', '勺']
const MAX_COURSE_DAYS = 366
const MAX_COURSE_DOSES = 800

function normalizeSlots(data, amount, unit) {
  const slots = Array.isArray(data.slots) ? data.slots : []
  return slots.slice(0, 6).map((slot) => ({
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(slot.time) ? slot.time : '08:00',
    doseAmount: num(slot.doseAmount != null ? slot.doseAmount : amount, 0.25, 1000),
    doseUnit: oneOf(slot.doseUnit, UNITS, unit)
  }))
}

function readCourse(data) {
  const name = text(data.name, 40)
  if (!name) throw fail('请写下药名')
  const frequencyType = oneOf(data.frequencyType, ['timesPerDay', 'intervalHours', 'asNeeded'], 'timesPerDay')
  const doseUnit = oneOf(data.doseUnit, UNITS, '颗')
  const doseAmount = num(data.doseAmount, 0.25, 1000)
  if (!data.doseAmount || doseAmount <= 0) throw fail('请写下一次吃多少')
  const timesPerDay = num(data.timesPerDay, 1, 6)
  const intervalHours = num(data.intervalHours, 1, 24)
  const startDay = isDay(data.startDay) ? data.startDay : dayKey(Date.now())
  const days = num(data.days, 1, MAX_COURSE_DAYS)
  const endDay = addDays(startDay, days - 1)
  const slots = frequencyType === 'timesPerDay' ? normalizeSlots(data, doseAmount, doseUnit) : normalizeSlots(data, doseAmount, doseUnit).slice(0, 1)
  if (frequencyType === 'timesPerDay' && !slots.length) throw fail('请设置每一顿的时间')
  if (new Set(slots.map((slot) => slot.time)).size !== slots.length) throw fail('有两顿时间重复了')
  const slotCount = frequencyType === 'intervalHours'
    ? Math.ceil(days * 24 / intervalHours)
    : (frequencyType === 'timesPerDay' ? days * slots.length : 0)
  if (slotCount > MAX_COURSE_DOSES) {
    throw fail('这一程超过 800 顿。一天一次可以记满一年，次数多就缩短天数')
  }
  const course = {
    name,
    form: text(data.form, 12),
    frequencyType,
    timesPerDay: slots.length || timesPerDay,
    intervalHours,
    doseAmount,
    doseUnit,
    slots,
    mealNote: oneOf(data.mealNote, ['', '饭前', '饭后', '与奶隔开'], ''),
    startDay,
    endDay,
    days,
    remind: data.remind !== false,
    planText: ''
  }
  course.planText = planText(course)
  return course
}

function presentMed(med) {
  return {
    _id: med._id,
    name: med.name,
    frequencyType: med.frequencyType,
    timesPerDay: med.timesPerDay,
    intervalHours: med.intervalHours,
    doseAmount: med.doseAmount,
    doseUnit: med.doseUnit,
    slots: med.slots || [],
    mealNote: med.mealNote || '',
    startDay: med.startDay,
    endDay: med.endDay,
    days: med.days,
    remind: med.remind !== false,
    planText: med.planText || planText(med),
    status: med.status
  }
}

function doseVersion(dose) {
  return dose.updatedAt || dose.createdAt || 0
}

function presentDose(dose, name) {
  return {
    _id: dose._id,
    medicationId: dose.medicationId,
    name: name || '用药',
    day: dose.day,
    planAt: dose.planAt,
    slotTime: dose.slotTime || timeKey(dose.planAt),
    doseAmount: dose.doseAmount,
    doseUnit: dose.doseUnit,
    status: dose.status,
    version: doseVersion(dose),
    takenAt: dose.status === 'taken' ? (dose.takenAt || null) : null,
    actualAmount: dose.status === 'taken' && dose.actualAmount != null ? dose.actualAmount : null,
    note: dose.note || '',
    memberName: dose.memberName || '',
    planDoseText: doseLabel(dose.doseAmount, dose.doseUnit)
  }
}

const DOSE_WINDOW = 14

function windowBounds(med, today) {
  const horizon = addDays(today, DOSE_WINDOW - 1)
  const start = med.startDay > today ? med.startDay : today
  const end = med.endDay < horizon ? med.endDay : horizon
  return { start, end }
}

async function fillOne(ctx, med, onlyDay) {
  if (!med || med.status === 'finished' || med.frequencyType === 'asNeeded') return 0
  if (!med.startDay || !med.endDay) return 0
  let start
  let end
  if (onlyDay) {
    if (onlyDay < med.startDay || onlyDay > med.endDay) return 0
    start = onlyDay
    end = onlyDay
  } else {
    const today = dayKey(ctx.now)
    if (med.endDay < today) return 0
    const bounds = windowBounds(med, today)
    if (bounds.start > bounds.end) return 0
    start = bounds.start
    end = bounds.end
  }
  const existing = await fetchWhere(ctx.db, 'medDoses', { medicationId: med._id, familyId: med.familyId })
  const have = {}
  const fromTs = toTs(start, '00:00')
  existing.forEach((dose) => {
    if (dose.planAt >= fromTs) have[dose.planAt] = true
  })
  // 间隔疗程以首日为锚点，查看单日时不能从当天重新排第一顿。
  const startDay = med.frequencyType === 'intervalHours' ? med.startDay : start
  const planned = planDoses(Object.assign({}, med, { startDay, endDay: end }))
    .filter((dose) => dose.planAt >= fromTs && !have[dose.planAt])
  const collection = ctx.db.collection('medDoses')
  let added = 0
  await runBatches(planned, async (dose) => {
    // 两人同时打开尚未排顿的日期，只允许插入一份，不能用 set 覆盖已经确认的记录。
    const id = createHash('sha256').update(med._id + ':' + dose.planAt).digest('hex').slice(0, 32)
    const data = {
      _id: id,
      familyId: med.familyId,
      babyId: med.babyId,
      medicationId: med._id,
      day: dose.day,
      planAt: dose.planAt,
      slotTime: dose.slotTime,
      doseAmount: dose.doseAmount,
      doseUnit: dose.doseUnit,
      status: 'pending',
      reminded: false,
      note: '',
      createdAt: ctx.now,
      updatedAt: ctx.now
    }
    try {
      await collection.add({ data })
      added += 1
    } catch (err) {
      const existingDose = (await collection.doc(id).get()).data
      if (!existingDose || existingDose.medicationId !== med._id || existingDose.planAt !== dose.planAt) throw err
    }
  })
  return added
}

async function fillBabyMeds(ctx, baby, onlyDay) {
  const meds = await fetchWhere(ctx.db, 'medications', {
    babyId: baby._id,
    familyId: baby.familyId,
    status: 'active'
  })
  for (let i = 0; i < meds.length; i += 1) await fillOne(ctx, meds[i], onlyDay)
}

async function fillAllActive(db, now) {
  const ctx = { db, now: now || Date.now() }
  const today = dayKey(ctx.now)
  const meds = await fetchWhere(db, 'medications', { status: 'active' })
  let added = 0
  const list = meds.filter((med) => med.endDay >= today).slice(0, 40)
  for (let i = 0; i < list.length; i += 1) added += await fillOne(ctx, list[i])
  return { added }
}

async function saveMedication(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  const course = readCourse(data)
  const now = ctx.now
  let medId = data._id
  if (medId) {
    let old = null
    try {
      old = (await ctx.db.collection('medications').doc(medId).get()).data
    } catch (e) {
      old = null
    }
    if (!old || old.familyId !== baby.familyId || old.babyId !== baby._id) throw fail('找不到这个疗程', 'NOT_FOUND')
    await ctx.db.collection('medications').doc(medId).update({
      data: Object.assign({ status: 'active', updatedAt: now }, course)
    })
  } else {
    const added = await ctx.db.collection('medications').add({
      data: Object.assign({
        familyId: baby.familyId,
        babyId: baby._id,
        status: 'active',
        createdAt: now,
        updatedAt: now
      }, course)
    })
    medId = added._id
  }

  const todayStart = toTs(dayKey(now), '00:00')
  const existing = await fetchWhere(ctx.db, 'medDoses', { medicationId: medId, familyId: baby.familyId })
  const removing = []
  existing.forEach((dose) => {
    if (dose.status === 'pending' && dose.planAt >= todayStart) removing.push(dose._id)
  })
  await runBatches(removing, (id) => ctx.db.collection('medDoses').where({ _id: id, status: 'pending' }).remove())
  await fillOne(ctx, Object.assign({
    _id: medId,
    familyId: baby.familyId,
    babyId: baby._id,
    status: 'active'
  }, course))
  return { _id: medId, planText: course.planText }
}

async function stopMedication(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  let med = null
  try {
    med = (await ctx.db.collection('medications').doc(data._id).get()).data
  } catch (e) {
    med = null
  }
  if (!med || med.familyId !== baby.familyId || med.babyId !== baby._id) throw fail('找不到这个疗程', 'NOT_FOUND')
  await ctx.db.collection('medications').doc(med._id).update({
    data: { status: 'finished', updatedAt: ctx.now }
  })
  const doses = await fetchWhere(ctx.db, 'medDoses', { medicationId: med._id, familyId: baby.familyId })
  for (let i = 0; i < doses.length; i += 1) {
    if (doses[i].status === 'pending' && doses[i].planAt >= ctx.now) {
      await ctx.db.collection('medDoses').where({ _id: doses[i]._id, status: 'pending' }).remove()
    }
  }
  return { ok: true }
}

async function listMedications(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  const meds = await fetchWhere(ctx.db, 'medications', { babyId: baby._id, familyId: baby.familyId, status: 'active' })
  meds.sort((a, b) => a.createdAt - b.createdAt)
  return { list: meds.map(presentMed) }
}

async function getMedication(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  let med = null
  try {
    med = (await ctx.db.collection('medications').doc(data._id).get()).data
  } catch (e) {
    med = null
  }
  if (!med || med.familyId !== baby.familyId || med.babyId !== baby._id) throw fail('找不到这个疗程', 'NOT_FOUND')
  return presentMed(med)
}

function doseConflict() {
  return fail('这一顿已变更，请刷新后核对', 'CONFLICT')
}

function actualAmount(value) {
  const amount = Number(value)
  if (!(amount > 0 && amount <= 1000) || num(amount, 0, 1000) !== amount) throw fail('请核对实际用量')
  return amount
}

async function markDose(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  const doses = ctx.db.collection('medDoses')
  const where = { _id: data._id, familyId: baby.familyId, babyId: baby._id }
  const dose = (await doses.where(where).limit(1).get()).data[0]
  if (!dose) throw doseConflict()
  // 旧客户端没有版本，仅允许首次确认未记录的一顿。
  const version = doseVersion(dose)
  if ((data.expectedStatus || 'pending') !== dose.status ||
      (data.expectedVersion == null ? dose.status !== 'pending' : data.expectedVersion !== version)) {
    throw doseConflict()
  }
  const status = data.status || 'taken'
  if (status !== 'taken' && status !== 'skipped' && status !== 'pending') throw fail('请核对用药状态')
  const patch = { updatedAt: Math.max(ctx.now, version + 1) }
  if (status === 'pending') {
    if (dose.status === 'pending') throw doseConflict()
    // 按需用药没有计划这一顿，误记时直接删掉；按顿安排的药回到待核对。
    let med = null
    try {
      med = (await ctx.db.collection('medications').doc(dose.medicationId).get()).data
    } catch (e) {
      med = null
    }
    if (med && med.frequencyType === 'asNeeded') {
      const removed = await doses.where(Object.assign({}, where, {
        status: dose.status,
        updatedAt: dose.updatedAt === undefined ? ctx._.exists(false) : dose.updatedAt
      })).remove()
      if (!removed.stats || removed.stats.removed !== 1) throw doseConflict()
      return { ok: true }
    }
    patch.status = 'pending'
    patch.takenAt = 0
    patch.actualAmount = 0
    patch.memberId = ''
    patch.memberName = ''
    patch.note = ''
  } else if (dose.status === 'taken') {
    // 已吃只改数量，旧记录缺失的时间和署名也不补猜。
    if (status !== 'taken' || data.actualAmount == null) throw doseConflict()
    patch.actualAmount = actualAmount(data.actualAmount)
  } else {
    if (status === 'skipped' && dose.status !== 'pending') throw doseConflict()
    patch.status = status
    patch.memberId = ctx.member._id
    patch.memberName = memberLabel(ctx.member)
    if (data.note != null) patch.note = text(data.note, 80)
    patch.takenAt = status === 'taken' ? (data.when === 'plan' ? dose.planAt : (Number(data.takenAt) || ctx.now)) : 0
    if (patch.takenAt > ctx.now) throw fail('实际用药时间不能晚于现在')
    patch.actualAmount = status === 'taken' ? actualAmount(data.actualAmount == null ? dose.doseAmount : data.actualAmount) : 0
  }
  const result = await doses.where(Object.assign({}, where, {
    status: dose.status,
    updatedAt: dose.updatedAt === undefined ? ctx._.exists(false) : dose.updatedAt
  })).update({ data: patch })
  if (result.stats.updated !== 1) throw doseConflict()
  return { ok: true }
}

async function addAsNeededDose(ctx, data) {
  const baby = await ownBaby(ctx, data.babyId)
  let med = null
  try {
    med = (await ctx.db.collection('medications').doc(data.medicationId).get()).data
  } catch (e) {
    med = null
  }
  if (!med || med.familyId !== baby.familyId || med.babyId !== baby._id || med.status !== 'active' || med.frequencyType !== 'asNeeded') throw fail('找不到进行中的按需用药', 'NOT_FOUND')
  const takenAt = Number(data.takenAt) || ctx.now
  if (takenAt > ctx.now) throw fail('实际用药时间不能晚于现在')
  const added = await ctx.db.collection('medDoses').add({
    data: {
      familyId: baby.familyId,
      babyId: baby._id,
      medicationId: med._id,
      day: dayKey(takenAt),
      planAt: takenAt,
      slotTime: timeKey(takenAt),
      doseAmount: med.doseAmount,
      doseUnit: med.doseUnit,
      status: 'taken',
      takenAt,
      actualAmount: actualAmount(data.actualAmount == null ? med.doseAmount : data.actualAmount),
      reminded: true,
      note: text(data.note, 80),
      memberId: ctx.member._id,
      memberName: memberLabel(ctx.member),
      createdAt: ctx.now
    }
  })
  return { _id: added._id }
}

module.exports = {
  saveMedication,
  stopMedication,
  listMedications,
  getMedication,
  markDose,
  addAsNeededDose,
  presentDose,
  fillBabyMeds,
  fillAllActive
}
