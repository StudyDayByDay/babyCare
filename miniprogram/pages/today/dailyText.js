function describeDaily(sheet) {
  if (!sheet) return ''
  const bits = []
  const careMap = { face: '洗脸', nose: '鼻腔', hands: '洗手', nails: '剪指甲', bath: '洗澡', moisture: '保湿' }
  const eduMap = { visual: '视觉', auditory: '听觉', gross: '大动作', fine: '精细' }
  Object.keys(careMap).forEach((key) => {
    if (sheet.care && sheet.care[key]) bits.push(careMap[key])
  })
  Object.keys(eduMap).forEach((key) => {
    if (sheet.earlyEdu && sheet.earlyEdu[key]) bits.push(eduMap[key])
  })
  if (sheet.supplements && sheet.supplements.vd) bits.push('维生素D')
  if (sheet.supplements && sheet.supplements.ad) bits.push('AD')
  const custom = sheet.supplements && sheet.supplements.custom
  Object.keys(custom || {}).forEach((key) => { if (custom[key]) bits.push(key) })
  if (sheet.tummyMin) bits.push('俯卧 ' + sheet.tummyMin + ' 分钟')
  if (sheet.mood) bits.push('精神' + sheet.mood)
  if (sheet.jaundice) bits.push('黄疸：' + sheet.jaundice)
  if (sheet.umbilical) bits.push('脐带：' + sheet.umbilical)
  if (sheet.weather) bits.push(sheet.weather)
  if (sheet.note) bits.push(sheet.note)
  return bits.join('、')
}

module.exports = { describeDaily }
