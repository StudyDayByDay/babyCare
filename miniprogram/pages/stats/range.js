const api = require('../../services/api.js')
const { dayKey, addDays, prettyDay } = require('../../utils/date.js')

function dateLabel(day, showYear) {
  const label = prettyDay(day)
  return showYear && !label.includes('年') ? day.slice(0, 4) + '年' + label : label
}

// 统计和导出使用同一段北京时间自然日，空白日也在日均的分母里。
async function fetchRange(baby, span) {
  const endDay = dayKey()
  const startDay = addDays(endDay, 1 - span)
  const query = { babyId: baby._id, startDay, endDay }
  const range = await api.getRange(query)
  const showYear = startDay.slice(0, 4) !== endDay.slice(0, 4)
  const days = range.days.map((day) => ({
    ...day,
    pretty: dateLabel(day.day, showYear)
  }))
  return {
    query,
    range,
    days,
    header: {
      nickname: baby.nickname || '宝宝',
      startLabel: dateLabel(startDay, showYear),
      endLabel: dateLabel(endDay, showYear)
    }
  }
}

module.exports = { fetchRange }
