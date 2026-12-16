const pageBehavior = require('../../behaviors/page.js')
const { dayKey, durationText } = require('../../utils/date.js')
const { fetchRange } = require('./range.js')
const { openDay } = require('../../utils/nav.js')

const METRICS = [
  { key: 'feed', label: '喂奶', unit: '次', tone: 'feed', icon: 'feed-w', of: (d) => Number(d.feedCount) || 0 },
  { key: 'milk', label: '瓶喂奶量', unit: '毫升', tone: 'bath', icon: 'feed-w', of: (d) => (Number(d.bottleBreastMl) || 0) + (Number(d.formulaMl) || 0) },
  { key: 'pee', label: '小便', unit: '次', tone: 'diaper', icon: 'diaper-w', of: (d) => Number(d.peeCount) || 0 },
  { key: 'poop', label: '大便', unit: '次', tone: 'note', icon: 'stool-w', of: (d) => Number(d.poopCount) || 0 },
  { key: 'sleep', label: '睡眠', unit: '小时', tone: 'sleep', icon: 'sleep-w', of: (d) => Number(d.sleepMin) || 0 },
  { key: 'breast', label: '亲喂', unit: '分钟', tone: 'care', icon: 'baby-w', of: (d) => Number(d.breastMin) || 0 }
]

function metricOf(key) {
  return METRICS.find((m) => m.key === key) || METRICS[0]
}

// 睡眠按分钟存，显示成小时
function shown(metric, value) {
  if (metric.key === 'sleep') return Math.round(value / 6) / 10
  return Math.round(value * 10) / 10
}

function pct(part, whole) {
  return whole > 0 ? Math.round(part / whole * 100) : 0
}

Page({
  behaviors: [pageBehavior],
  data: {
    loading: true,
    needBaby: false,
    span: 7,
    markedDays: [],
    hasData: false,
    chartMetric: 'feed',
    chartLabel: '喂奶',
    chartTone: 'feed',
    chart: [],
    chartAvg: '0',
    chartTotal: '0',
    chartMax: '0',
    chartUnit: '次',
    chartAvgPercent: 0,
    chartRange: '',
    overview: [],
    milkBottle: 0,
    milkFormula: 0,
    milkTotal: 0,
    milkBottlePct: 0,
    milkFormulaPct: 0,
    breastMin: 0,
    peeCount: 0,
    poopCount: 0,
    diaperTotal: 0,
    peePct: 0,
    poopPct: 0
  },
  onShow() {
    this.reload()
  },
  onPullDownRefresh() {
    this.reload().finally(() => wx.stopPullDownRefresh())
  },
  retry() {
    this.setData({ pageError: '', loading: true })
    this.reload()
  },
  reload() {
    const version = this.version = (this.version || 0) + 1
    if (!this.loaded) this.setData({ loading: true })
    return this.prepare().then((session) => {
      if (version !== this.version) return
      this.syncTab(2, !!(session.member && session.member.elderMode))
      if (!session.baby) {
        this.loaded = true
        this.setData({ needBaby: true, loading: false, pageError: '' })
        return null
      }
      if (!this.baby || this.baby._id !== session.baby._id) this.setData({ loading: true })
      this.baby = session.baby
      return this.load(version)
    }).then(() => {
      if (version !== this.version) return
      this.loaded = true
      this.setData({ loading: false })
    }).catch((err) => {
      if (version !== this.version) return
      this.loaded = true
      this.setData({ loading: false, pageError: err.message || '云服务没有连上' })
    })
  },
  load(version) {
    return fetchRange(this.baby, this.data.span).then(({ range, days: labeled, header, query }) => {
      if (version !== this.version) return
      const totals = range.totals || {}
      const hasData = !!(
        totals.feedCount || totals.formulaMl || totals.bottleBreastMl || totals.breastMin ||
        totals.diaperCount || totals.peeCount || totals.poopCount || totals.sleepMin || totals.medTotal || labeled.some((day) => day.recordCount)
      )
      this.rangeDays = labeled
      const days = this.rangeDays.map((day) => {
        const marked = !!(
          day.feedCount || day.formulaMl || day.bottleBreastMl || day.breastMin ||
          day.diaperCount || day.poopCount || day.sleepMin || day.medTotal || day.recordCount
        )
        const minis = []
        const feed = Number(day.feedCount) || 0
        const diaper = Number(day.diaperCount) || ((Number(day.peeCount) || 0) + (Number(day.poopCount) || 0))
        const sleep = Number(day.sleepMin) || 0
        if (feed) minis.push({ key: 'feed', tone: 'feed', text: '喂奶 ' + feed + ' 次' })
        if (diaper) minis.push({ key: 'diaper', tone: 'diaper', text: '尿布 ' + diaper + ' 次' })
        if (sleep) minis.push({ key: 'sleep', tone: 'sleep', text: '睡 ' + durationText(sleep) })
        if (day.medTotal) minis.push({ key: 'med', tone: 'med', text: '用药已吃 ' + day.medTaken + '/' + day.medTotal })
        return { day: day.day, pretty: day.pretty, marked, minis }
      }).reverse()
      const spanDays = this.rangeDays.length || this.data.span
      const overview = METRICS.map((metric) => {
        const total = this.rangeDays.reduce((sum, day) => sum + metric.of(day), 0)
        return {
          key: metric.key,
          label: metric.label,
          tone: metric.tone,
          icon: metric.icon,
          unit: metric.unit,
          avg: shown(metric, total / spanDays),
          total: shown(metric, total)
        }
      })
      const milkBottle = Number(totals.bottleBreastMl) || 0
      const milkFormula = Number(totals.formulaMl) || 0
      const milkTotal = milkBottle + milkFormula
      const peeCount = Number(totals.peeCount) || 0
      const poopCount = Number(totals.poopCount) || 0
      const diaperTotal = peeCount + poopCount
      this.setData({
        hasData,
        overview,
        markedDays: days.filter((day) => day.marked),
        header, query, needBaby: false,
        chartRange: header.startLabel.split(' ')[0] + ' – ' + header.endLabel.split(' ')[0],
        milkBottle,
        milkFormula,
        milkTotal,
        milkBottlePct: pct(milkBottle, milkTotal),
        milkFormulaPct: milkTotal ? 100 - pct(milkBottle, milkTotal) : 0,
        breastMin: Number(totals.breastMin) || 0,
        peeCount,
        poopCount,
        diaperTotal,
        peePct: pct(peeCount, diaperTotal),
        poopPct: diaperTotal ? 100 - pct(peeCount, diaperTotal) : 0,
        pageError: ''
      })
      this.buildChart()
    })
  },
  buildChart() {
    const metric = metricOf(this.data.chartMetric)
    const days = this.rangeDays || []
    const raw = days.map(metric.of)
    const max = Math.max.apply(null, raw.concat([1]))
    const compact = days.length > 7
    const today = dayKey()
    const chart = days.map((day, index) => {
      const value = raw[index]
      return {
        day: day.day,
        label: compact ? '' : day.day.slice(-2) + '日',
        value: compact || !value || String(shown(metric, value)).length > 3 ? '' : String(shown(metric, value)),
        percent: value > 0 ? Math.max(6, Math.round(value / max * 100)) : 0,
        isToday: day.day === today
      }
    })
    const total = raw.reduce((sum, value) => sum + value, 0)
    const avg = days.length ? total / days.length : 0
    const maxValue = Math.max.apply(null, raw.concat([0]))
    this.setData({
      chart,
      chartLabel: metric.label,
      chartTone: metric.tone,
      chartUnit: metric.unit,
      chartTotal: String(shown(metric, total)),
      chartAvg: String(shown(metric, avg)),
      chartMax: String(shown(metric, maxValue)),
      chartAvgPercent: avg > 0 ? Math.round(avg / max * 100) : 0
    })
  },
  onChartMetric(e) {
    const metric = e.currentTarget.dataset.metric
    if (metric === this.data.chartMetric) return
    this.setData({ chartMetric: metric }, () => this.buildChart())
  },
  onSpan(e) {
    const span = Number(e.currentTarget.dataset.span)
    if (span === this.data.span) return
    this.setData({ span, loading: true })
    this.reload()
  },
  openChartDay(e) {
    openDay(e.detail.value)
  },
  openDay(e) {
    openDay(e.currentTarget.dataset.day)
  },
  goExport() {
    wx.navigateTo({ url: '/pages/export/index?span=' + this.data.span })
  },
  goRecord() {
    wx.switchTab({ url: '/pages/record/index' })
  },
  goBaby() {
    wx.navigateTo({ url: '/pages/baby-edit/index' })
  }
})
