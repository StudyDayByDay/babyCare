const { toTs } = require('./date.js')
const { band } = require('./whoGrowth.js')

const DAY = 24 * 60 * 60 * 1000
const MONTH = 30.4375
const RANK = { birth: 1, record: 2, measure: 3 }

function ageInMonths(birthday, day) {
  if (!birthday || !day) return null
  const days = Math.round((toTs(day, '12:00') - toTs(birthday, '12:00')) / DAY)
  if (!isFinite(days) || days < 0) return null
  return days / MONTH
}

function put(byDay, day, value, source, id, seq) {
  if (!(Number(value) > 0) || !day) return
  const prev = byDay[day]
  if (prev && RANK[prev.source] > RANK[source]) return
  if (prev && prev.source === source && prev.seq > seq) return
  byDay[day] = { day, value: Number(value), source, id: id || '', seq }
}

function collectPoints(baby, measures, records, metric) {
  const byDay = {}
  let seq = 0
  const birthValue = metric === 'weight' ? baby.birthWeightG : metric === 'height' ? baby.birthLengthCm : baby.birthHeadCm
  put(byDay, baby.birthday, birthValue, 'birth', '', seq)
  const extras = (records || []).slice().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  extras.forEach((rec) => {
    seq += 1
    if (metric === 'weight') put(byDay, rec.day, rec.weightG, 'record', rec._id, seq)
    if (metric === 'height') put(byDay, rec.day, rec.heightCm, 'record', rec._id, seq)
  })
  const visits = (measures || []).slice().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : (a._id < b._id ? -1 : 1)))
  visits.forEach((item) => {
    seq += 1
    const value = metric === 'weight' ? item.weightG : metric === 'height' ? item.heightCm : item.headCm
    put(byDay, item.day, value, 'measure', item._id, seq)
  })
  return Object.keys(byDay).map((day) => {
    const point = byDay[day]
    return {
      day: point.day,
      value: point.value,
      source: point.source,
      id: point.id,
      months: ageInMonths(baby.birthday, point.day)
    }
  }).filter((point) => point.months != null).sort((a, b) => a.months - b.months)
}

function xMaxFor(span) {
  const windows = [6, 12, 24, 36, 60]
  if (span <= 60) {
    for (let i = 0; i < windows.length; i += 1) {
      if (windows[i] >= span) return windows[i]
    }
    return 60
  }
  return Math.ceil(span)
}

function chartModel(baby, measures, records, metric, today) {
  const sex = baby.gender === '男' || baby.gender === '女' ? baby.gender : ''
  const points = collectPoints(baby, measures, records, metric)
  const age = ageInMonths(baby.birthday, today)
  const last = points.length ? points[points.length - 1].months : 0
  const xMax = xMaxFor(Math.max(age || 0, last))
  const refs = []
  if (sex) {
    const end = Math.min(60, xMax)
    for (let month = 0; month <= end; month += 1) refs.push({ month, band: band(sex, metric, month) })
  }
  let lo = Infinity
  let hi = -Infinity
  refs.forEach((row) => {
    lo = Math.min(lo, row.band[0])
    hi = Math.max(hi, row.band[2])
  })
  points.forEach((point) => {
    if (point.months <= xMax) {
      lo = Math.min(lo, point.value)
      hi = Math.max(hi, point.value)
    }
  })
  if (!isFinite(lo) || !isFinite(hi) || lo === hi) {
    lo = isFinite(lo) ? lo * 0.9 : 0
    hi = isFinite(hi) && hi > lo ? hi * 1.1 : lo + 1
  }
  const pad = (hi - lo) * 0.1
  return {
    sex,
    points: points.filter((point) => point.months <= xMax),
    refs,
    xMax,
    yMin: Math.max(0, lo - pad),
    yMax: hi + pad,
    unit: metric === 'weight' ? '克' : '厘米'
  }
}

module.exports = { ageInMonths, collectPoints, chartModel }
