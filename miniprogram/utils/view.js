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

// 「最近一次」只写一种时间说法，不再同时摆日期、时刻和多久前。
function handoffWhen(ts, now) {
  const day = dayKey(ts)
  const today = dayKey(now)
  if (day === today) {
    const minutes = Math.floor((now - ts) / 60000)
    if (minutes < 5) return '刚刚'
    return durationText(minutes) + '前'
  }
  if (day === addDays(today, -1)) return '昨天 ' + timeKey(ts)
  const { y, m, d } = parts(ts)
  return (y === parts(now).y ? '' : y + '年') + m + '月' + d + '日 ' + timeKey(ts)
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
      id: rec._id, when: handoffWhen(ts, now),
      member: rec.memberName || '',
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

// 拆成独立小段，窄方块里整段换行，不会把「配方 180 毫升」从中间折断。
function homeTileDetail(label, summary) {
  if (label === '喂奶') {
    if (summary.breastMin) return ['亲喂 ' + summary.breastMin + ' 分钟']
    return summary.feedCount ? ['都是瓶喂'] : []
  }
  if (label === '瓶喂奶量') {
    const parts = []
    if (summary.bottleBreastMl) parts.push('母乳 ' + summary.bottleBreastMl + ' 毫升')
    if (summary.formulaMl) parts.push('配方 ' + summary.formulaMl + ' 毫升')
    return parts
  }
  if (label === '换尿布') {
    const parts = []
    if (summary.peeCount) parts.push('小便 ' + summary.peeCount + ' 次')
    if (summary.poopCount) parts.push('大便 ' + summary.poopCount + ' 次')
    return parts
  }
  return []
}

// 首页总览固定四块两行，0 也保留，方便一眼确认今天还什么都没做；
// 拆分写成独立小段：亲喂多久、母乳/配方各多少、大小便各几次。
function homeTiles(totals, summary, stage) {
  const s = summary || {}
  let rows
  if (stage === 'preschool') {
    rows = totals
      .filter((row) => row.label !== '用药' && row.label !== '最近体温' && !/^0(\D|$)/.test(row.value))
      .slice(0, 4)
  } else {
    const milk = Number(s.formulaMl || 0) + Number(s.bottleBreastMl || 0)
    rows = [
      { label: '喂奶', value: Number(s.feedCount || 0) + ' 次' },
      { label: '瓶喂奶量', value: milk + ' 毫升' },
      { label: '换尿布', value: Number(s.diaperCount || 0) + ' 次' },
      { label: '睡眠', value: durationText(s.sleepMin || 0) }
    ]
  }
  return rows.map((row) => ({
    label: row.label,
    value: row.value,
    detail: homeTileDetail(row.label, s)
  }))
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

module.exports = { statusText, buildVisitText, milkView, groupDoses, ledgerRows, homeTiles, sinceList, handoffWhen, summaryRows, bottleId }
