const pageBehavior = require('../../behaviors/page.js')
const api = require('../../services/api.js')
const { dayKey, weightText, prettyDay } = require('../../utils/date.js')
const { chartModel } = require('../../utils/growthCurve.js')
const theme = require('../../utils/theme.js')

const NAMES = { weight: '体重', height: '身长', head: '头围' }

function measureParts(item) {
  const parts = []
  if (item.weightG) {
    parts.push('体重 ' + item.weightG + ' 克')
    parts.push('约 ' + (item.weightG / 500).toFixed(2) + ' 斤')
  }
  if (item.heightCm) parts.push('身长 ' + item.heightCm + ' 厘米')
  if (item.headCm) parts.push('头围 ' + item.headCm + ' 厘米')
  if (item.note) parts.push(item.note)
  return parts
}

function valueText(metric, value) {
  if (metric === 'weight') return weightText(value)
  return value + ' 厘米'
}

Page({
  behaviors: [pageBehavior],
  data: {
    loading: true,
    pageError: '',
    formError: '',
    saving: false,
    day: '',
    weightG: 0,
    heightCm: 0,
    headCm: 0,
    weightHint: '',
    list: [],
    history: [],
    metric: 'weight',
    selectedDay: '',
    pointKind: '',
    pointId: '',
    pointType: '',
    readout: '',
    curveNote: '',
    pretermNote: '',
    hasRef: false
  },
  onShow() {
    this.setData({ day: this.data.day || dayKey() })
    this.reload()
  },
  retry() {
    this.setData({ pageError: '', loading: true })
    this.reload()
  },
  reload() {
    if (!this.loaded) this.setData({ loading: true })
    return this.prepare().then((session) => {
      if (!session.baby) {
        wx.navigateBack()
        return null
      }
      this.babyId = session.baby._id
      this.baby = session.baby
      return this.load()
    }).then(() => {
      this.loaded = true
      this.setData({ loading: false, pageError: '' }, () => this.refreshCurve())
    }).catch((err) => {
      this.loaded = true
      this.setData({ loading: false, pageError: err.message || '云服务没有连上' })
    })
  },
  load() {
    return api.listGrowth({ babyId: this.babyId }).then((data) => {
      this.records = data.records || []
      this.setData({
        list: (data.list || []).map((item) => Object.assign({
          parts: measureParts(item),
          pretty: item.day ? prettyDay(item.day) : ''
        }, item))
      })
    })
  },
  refreshCurve() {
    if (!this.baby) return
    const metric = this.data.metric
    const model = chartModel(this.baby, this.data.list, this.records || [], metric, dayKey())
    const known = {}
    this.data.list.forEach((item) => { known[item.day] = true })
    model.points.forEach((point) => { known[point.day] = true })
    let selected = this.data.selectedDay
    if (!selected || !known[selected]) {
      selected = model.points.length ? model.points[model.points.length - 1].day : ''
    }
    const point = model.points.filter((item) => item.day === selected)[0]
    let readout = '还没有' + NAMES[metric]
    if (selected && !point) readout = '这一天没有' + NAMES[metric]
    if (point) {
      const from = point.source === 'birth' ? '出生时 · ' : point.source === 'record' ? '来自记录 · ' : ''
      readout = from + prettyDay(point.day) + ' · ' + valueText(metric, point.value)
    }
    const history = this.data.list.map((item) => Object.assign({ kind: 'measure', key: 'm-' + item._id }, item))
    ;(this.records || []).forEach((rec) => {
      const type = rec.type || (rec.weightG ? 'weight' : 'height')
      const parts = rec.weightG
        ? ['体重 ' + rec.weightG + ' 克', '约 ' + (rec.weightG / 500).toFixed(2) + ' 斤', '来自记录']
        : ['身长 ' + rec.heightCm + ' 厘米', '来自记录']
      history.push({
        key: 'r-' + rec._id,
        kind: 'record',
        _id: rec._id,
        type,
        day: rec.day,
        pretty: prettyDay(rec.day),
        parts
      })
    })
    history.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))
    let curveNote = '对照线来自世界卫生组织 0–5 岁生长标准，供儿保时给医生看，不判断正常或异常。'
    if (!model.sex) curveNote = '档案里还没选男或女，所以只画自己的点。选好后才有对照线。'
    else if (metric === 'height') curveNote += '2 岁前对照的是躺着量的身长，2 岁后是站着量的身高。'
    const weeks = Number(this.baby.gestationalWeeks)
    const pretermNote = weeks > 0 && weeks < 37
      ? '孕周不满 37。对照线仍按出生日画，早产和足月不是同一套，给医生看时说明孕周。'
      : ''
    this.chartModel = model
    this.setData({
      selectedDay: selected,
      pointKind: point ? point.source : '',
      pointId: point && point.source === 'record' ? point.id : '',
      pointType: point && point.source === 'record' ? metric : '',
      readout,
      history,
      curveNote,
      pretermNote,
      hasRef: !!model.sex
    }, () => this.drawChart())
  },
  drawChart() {
    const model = this.chartModel
    if (!model) return
    const selectedDay = this.data.selectedDay
    const elder = !!this.data.elder
    const colors = this.data.night ? theme.night : theme
    wx.createSelectorQuery().select('#growth-chart').fields({ node: true, size: true }).exec((res) => {
      const box = res && res[0]
      if (!box || !box.node || !box.width || !box.height) {
        if (!this.drawRetried) {
          this.drawRetried = true
          wx.nextTick(() => this.drawChart())
        }
        return
      }
      this.drawRetried = false
      const canvas = box.node
      const ctx = canvas.getContext('2d')
      const dpr = (wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()).pixelRatio || 2
      canvas.width = box.width * dpr
      canvas.height = box.height * dpr
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const width = box.width
      const height = box.height
      ctx.clearRect(0, 0, width, height)
      const size = Math.max(elder ? 16 : 14, Math.ceil((elder ? 32 : 28) * width / 618))
      const left = Math.ceil(size * 3.5)
      const right = model.sex ? Math.ceil(size * 2.6) : Math.ceil(size * 1.5)
      const top = 16
      const bottom = elder ? 36 : 28
      const plotW = width - left - right
      const plotH = height - top - bottom
      if (plotW < 20 || plotH < 20 || !(model.yMax > model.yMin)) return
      const xOf = (month) => left + (month / model.xMax) * plotW
      const yOf = (value) => top + (1 - (value - model.yMin) / (model.yMax - model.yMin)) * plotH
      const font = size + 'px sans-serif'
      ctx.font = font
      ctx.lineWidth = 1
      ctx.strokeStyle = colors.line
      ctx.fillStyle = colors.ink2
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      for (let i = 0; i < 3; i += 1) {
        const value = model.yMin + (model.yMax - model.yMin) * (i / 2)
        const y = yOf(value)
        ctx.beginPath()
        ctx.moveTo(left, y)
        ctx.lineTo(left + plotW, y)
        ctx.stroke()
        const label = model.unit === '克' ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
        ctx.fillText(label, left - 6, y)
      }
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      ;[0, model.xMax / 2, model.xMax].forEach((month) => {
        const label = (month % 1 ? String(Math.round(month * 10) / 10) : String(month)) + '月'
        ctx.fillText(label, xOf(month), top + plotH + 8)
      })
      if (model.refs.length) {
        const last = model.refs[model.refs.length - 1]
        const gap = size + 4
        const mid = Math.min(top + plotH - gap, Math.max(top + gap, yOf(last.band[1])))
        const labels = [Math.max(mid + gap, yOf(last.band[0])), mid, Math.min(mid - gap, yOf(last.band[2]))]
        ;[0, 2, 1].forEach((index) => {
          ctx.beginPath()
          model.refs.forEach((row, i) => {
            const x = xOf(row.month)
            const y = yOf(row.band[index])
            if (i === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          })
          ctx.setLineDash(index === 1 ? [] : [4, 4])
          ctx.strokeStyle = index === 1 ? colors.ink2 : colors.ink3
          ctx.lineWidth = index === 1 ? 1.5 : 1
          ctx.stroke()
          ctx.setLineDash([])
          ctx.fillStyle = colors.ink3
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          ctx.fillText(['P3', 'P50', 'P97'][index], xOf(last.month) + 4, labels[index])
        })
      }
      const points = model.points
      if (points.length) {
        ctx.setLineDash([])
        ctx.beginPath()
        points.forEach((point, i) => {
          const x = xOf(point.months)
          const y = yOf(point.value)
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        })
        ctx.strokeStyle = colors.brandStrong
        ctx.lineWidth = 3
        ctx.stroke()
        points.forEach((point) => {
          const x = xOf(point.months)
          const y = yOf(point.value)
          const on = point.day === selectedDay
          ctx.beginPath()
          ctx.arc(x, y, on ? 6 : 4, 0, Math.PI * 2)
          ctx.fillStyle = colors.brandStrong
          ctx.fill()
          if (on) {
            ctx.lineWidth = 2
            ctx.strokeStyle = colors.surface
            ctx.stroke()
          }
        })
      }
    })
  },
  onMetric(e) {
    const metric = e.currentTarget.dataset.metric
    if (!metric || metric === this.data.metric) return
    this.setData({ metric }, () => this.refreshCurve())
  },
  choose(e) {
    this.setData({ selectedDay: e.currentTarget.dataset.day }, () => this.refreshCurve())
  },
  editPoint() {
    const id = this.data.pointId
    const type = this.data.pointType === 'height' ? 'height' : 'weight'
    if (!id) return
    wx.navigateTo({ url: '/pages/event-edit/index?type=' + type + '&id=' + id + '&day=' + this.data.selectedDay })
  },
  editRow(e) {
    const id = e.currentTarget.dataset.id
    const type = e.currentTarget.dataset.type === 'height' ? 'height' : 'weight'
    const day = e.currentTarget.dataset.day
    if (!id) return
    wx.navigateTo({ url: '/pages/event-edit/index?type=' + type + '&id=' + id + '&day=' + day })
  },
  removePoint() {
    this.removeRecord(this.data.pointId)
  },
  removeRow(e) {
    if (e.currentTarget.dataset.kind === 'record') {
      this.removeRecord(e.currentTarget.dataset.id)
      return
    }
    this.remove({ currentTarget: { dataset: { id: e.currentTarget.dataset.id } } })
  },
  removeRecord(id) {
    if (!id || this.busy) return
    wx.showModal({
      title: '删除这条记录？',
      content: '删除后曲线和当天流水里都不会再有它。',
      confirmColor: theme.danger,
      success: (res) => {
        if (!res.confirm) return
        this.busy = true
        api.deleteRecord({ babyId: this.babyId, _id: id }).then(() => this.load()).then(() => {
          this.busy = false
          this.refreshCurve()
          this.ok('已删除')
        }).catch((err) => {
          this.busy = false
          this.fail(err)
        })
      }
    })
  },
  onDay(e) {
    this.setData({ day: e.detail.value, formError: '' })
  },
  onWeight(e) {
    this.setData({ weightG: e.detail.value, weightHint: weightText(e.detail.value), formError: '' })
  },
  onHeight(e) {
    this.setData({ heightCm: e.detail.value, formError: '' })
  },
  onHead(e) {
    this.setData({ headCm: e.detail.value, formError: '' })
  },
  save() {
    if (this.data.saving) return
    if (!(this.data.weightG > 0 || this.data.heightCm > 0 || this.data.headCm > 0)) {
      this.setData({ formError: '体重、身长、头围至少填一项' })
      return
    }
    this.setData({ saving: true, formError: '' })
    api.saveGrowth({
      babyId: this.babyId,
      day: this.data.day,
      weightG: this.data.weightG,
      heightCm: this.data.heightCm,
      headCm: this.data.headCm
    }).then(() => {
      this.setData({ weightG: 0, heightCm: 0, headCm: 0, weightHint: '', saving: false, selectedDay: this.data.day })
      return this.load()
    }).then(() => {
      this.refreshCurve()
      this.ok('已记下')
    }).catch((err) => {
      this.setData({ saving: false })
      this.fail(err)
    })
  },
  remove(e) {
    if (this.busy) return
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '删除这次测量？',
      content: '删除后历史里就看不到这一次了。',
      confirmColor: theme.danger,
      success: (res) => {
        if (!res.confirm) return
        this.busy = true
        api.deleteGrowth({ babyId: this.babyId, _id: id }).then(() => this.load()).then(() => {
          this.busy = false
          this.refreshCurve()
          this.ok('已删除')
        }).catch((err) => {
          this.busy = false
          this.fail(err)
        })
      }
    })
  }
})
