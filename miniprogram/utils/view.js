const { durationText, timeKey, dayKey, parts, addDays } = require('./date.js')
const { iconFor, toneFor } = require('./stage.js')

function statusText(status) {
  if (status === 'taken') return '已吃'
  if (status === 'skipped') return '没吃'
  return '未记录'
}

function buildVisitText(baby, range) {
  const lines = []
  lines.push((baby.nickname || '宝宝') + ' 成长记录')
  lines.push(range.startDay + ' 至 ' + range.endDay)
  lines.push('以下是家里自己记的账，给就诊时参考，不是诊断。')
  lines.push('')
  ;(range.days || []).forEach((day) => {
    lines.push(day.day)
    lines.push('喂养 ' + day.feedCount + ' 次，亲喂 ' + day.breastMin + ' 分钟，配方 ' + day.formulaMl + ' 毫升，瓶喂母乳 ' + day.bottleBreastMl + ' 毫升')
    const poop = day.poopBits && day.poopBits.length ? '（' + day.poopBits.join('、') + '）' : ''
    lines.push('尿布 ' + day.diaperCount + ' 次，小便 ' + day.peeCount + ' 次，大便 ' + day.poopCount + ' 次' + poop)
    lines.push('睡眠 ' + durationText(day.sleepMin) + '，用药 ' + day.medTaken + '/' + day.medTotal)
    lines.push('')
  })
  if (range.medLines && range.medLines.length) {
    lines.push('用药明细')
    range.medLines.forEach((line) => {
      lines.push(line.day + ' ' + line.time + ' ' + line.name + ' ' + line.planText + ' ' + statusText(line.status) + (line.note ? ' ' + line.note : ''))
    })
  }
  return lines.join('\n')
}

function dayHint(ts, now) {
  const today = dayKey(now)
  const day = dayKey(ts)
  if (day === today) return '今天'
  if (day === addDays(today, -1)) return parts(ts).hh >= 18 ? '昨晚' : '昨天'
  const { y, m, d } = parts(ts)
  return (y === parts(now).y ? '' : y + '年') + m + '月' + d + '日'
}

function agoText(ts, now) {
  const minutes = Math.floor((now - ts) / 60000)
  if (!minutes) return '刚刚'
  if (minutes >= 1440) return Math.floor(minutes / 1440) + ' 天前'
  return durationText(minutes) + '前'
}

function handoffDetail(type, p) {
  if (type === 'sleep') return '睡了 ' + durationText(p.durationMin)
  if (type === 'diaper') return p.pee && p.poop ? '小便和大便' : p.pee ? '小便' : '大便'
  const milk = []
  if (p.formulaMl) milk.push('配方奶 ' + p.formulaMl + ' 毫升')
  if (p.bottleBreastMl) milk.push('瓶喂母乳 ' + p.bottleBreastMl + ' 毫升')
  const nursing = Number(p.leftMin || 0) + Number(p.rightMin || 0)
  if (nursing) milk.push('亲喂 ' + nursing + ' 分钟')
  return milk.join('、')
}

function sinceList(records, now, stage) {
  const latest = {}
  ;(records || []).forEach((rec) => {
    const ts = rec.type === 'sleep' ? rec.payload.endAt : rec.happenedAt
    if (ts > 0 && ts <= now && (!latest[rec.type] || ts > latest[rec.type].ts)) latest[rec.type] = { ts, rec }
  })
  const labels = { feed: '喂奶', diaper: '换尿布', sleep: '睡醒' }
  const types = stage === 'preschool' ? ['sleep'] : ['feed', 'diaper', 'sleep']
  return types.map((type) => {
    const row = { type, label: labels[type] }
    if (!latest[type]) return row
    const { rec, ts } = latest[type]
    return Object.assign(row, {
      id: rec._id, day: dayHint(ts, now), clock: timeKey(ts), ago: agoText(ts, now),
      member: rec.memberName ? rec.memberName + '记的' : '',
      detail: handoffDetail(type, rec.payload || {})
    })
  })
}

function bottleId(records) {
  const feed = (records || []).find((r) => r.type === 'feed')
  const p = feed && feed.payload
  return p && (p.bottleBreastMl || p.formulaMl) ? feed._id : ''
}

function summaryRows(summary, records, stage) {
  const rows = []
  if (stage !== 'preschool' || summary.feedCount) {
    const milk = Number(summary.formulaMl || 0) + Number(summary.bottleBreastMl || 0)
    const detail = summary.breastMin ? '亲喂 ' + summary.breastMin + ' 分钟' : ''
    rows.push({ label: '喂奶', value: summary.feedCount + ' 次', detail })
    if (milk) rows.push({
      label: '瓶喂奶量', value: milk + ' 毫升',
      detail: '瓶喂母乳 ' + summary.bottleBreastMl + ' 毫升，配方奶 ' + summary.formulaMl + ' 毫升'
    })
  }
  if (stage !== 'preschool' || summary.diaperCount) {
    rows.push({
      label: '换尿布', value: summary.diaperCount + ' 次',
      detail: summary.diaperCount ? '小便 ' + summary.peeCount + ' 次，大便 ' + summary.poopCount + ' 次' : ''
    })
  }
  rows.push({ label: '睡眠', value: durationText(summary.sleepMin), detail: '按入睡日期统计' })
  if (summary.medTotal) rows.push({ label: '用药', value: '已吃 ' + summary.medTaken + ' / ' + summary.medTotal + ' 顿' })
  const temps = (records || []).filter((r) => r.type === 'temp')
  if (temps.length) rows.push({ label: '最近体温', value: temps[temps.length - 1].payload.celsius + ' ℃', detail: '共测了 ' + temps.length + ' 次' })
  return rows
}

function ledgerRows(records, doses) {
  const rows = []
  ;(records || []).forEach((item) => {
    rows.push({
      key: 'rec-' + item._id,
      kind: 'record',
      sortAt: item.happenedAt || 0,
      timeText: timeKey(item.happenedAt),
      icon: iconFor(item.type),
      tone: toneFor(item.type),
      text: item.text,
      memberName: item.memberName || '',
      id: item._id,
      type: item.type
    })
  })
  ;(doses || []).forEach((dose) => {
    if (dose.status === 'pending') return
    const taken = dose.status === 'taken'
    const ts = taken && dose.takenAt ? dose.takenAt : dose.planAt
    const actual = taken && dose.actualAmount != null ? dose.actualAmount + ' ' + dose.doseUnit : dose.planDoseText
    const plan = taken && dose.takenAt !== dose.planAt ? '计划 ' + dose.slotTime : ''
    rows.push({
      key: 'dose-' + dose._id,
      kind: 'dose',
      sortAt: ts,
      timeText: timeKey(ts),
      dayHint: dose.day && dayKey(ts) !== dose.day ? dayHint(ts, dose.planAt) : '',
      icon: 'med',
      tone: 'med',
      text: (dose.name || '用药') + (taken ? ' ' + actual : '') + ' · ' + statusText(dose.status),
      memberName: [plan, dose.memberName ? dose.memberName + '记的' : ''].filter(Boolean).join(' · '),
      id: dose._id,
      type: ''
    })
  })
  rows.sort((a, b) => b.sortAt - a.sortAt)
  return rows
}
function milkView(summary) {
  const bottle = Number(summary.formulaMl || 0) + Number(summary.bottleBreastMl || 0)
  const breast = Number(summary.breastMin || 0)
  if (bottle && breast) return { num: bottle + '毫升', sub: '亲喂 ' + breast + ' 分钟' }
  if (bottle) return { num: bottle + '毫升', sub: '瓶喂合计' }
  if (breast) return { num: breast + '分钟', sub: '亲喂时长' }
  return { num: '0', sub: '还没记喂奶' }
}

function groupDoses(doses) {
  const groups = []
  ;(doses || []).forEach((dose) => {
    let group = null
    groups.forEach((item) => {
      if (item.time === dose.slotTime) group = item
    })
    if (!group) {
      group = { time: dose.slotTime, items: [], pending: false, done: true }
      groups.push(group)
    }
    group.items.push(Object.assign({ statusText: statusText(dose.status) }, dose))
    if (dose.status === 'pending') group.pending = true
    if (dose.status !== 'taken') group.done = false
  })
  let nextGroup = null
  groups.forEach((group) => {
    if (!nextGroup && group.pending) nextGroup = group
  })
  return { groups, nextGroup }
}

module.exports = { statusText, buildVisitText, milkView, groupDoses, ledgerRows, sinceList, summaryRows, bottleId }
