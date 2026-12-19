const pageBehavior = require('../../behaviors/page.js')
const api = require('../../services/api.js')
const { requestMedSubscribe, templateReady } = require('../../services/subscribe.js')
const { dayKey, prettyDay, timeKey, diffDays, toTs } = require('../../utils/date.js')
const { groupDoses } = require('../../utils/view.js')
const theme = require('../../utils/theme.js')

const SHEET_PENDING = [
  { key: 'plan', label: '按计划时间补记', hint: '用这一顿安排的时间' },
  { key: 'amount', label: '数量不对，改数量' },
  { key: 'skip', label: '记成没吃', hint: '会算作未吃，之后可以改回来', tone: 'danger' }
]
const SHEET_TAKEN = [
  { key: 'amount', label: '改数量或时间', hint: '数量不对、时间点错了都可以改' },
  { key: 'reset', label: '撤销这条记录', hint: '误点了就撤销，这一顿回到待核对，药还在', tone: 'danger' }
]
const SHEET_SKIPPED = [
  { key: 'taken', label: '改成吃了', hint: '按计划时间补记' },
  { key: 'amount', label: '改数量或时间再记已吃' },
  { key: 'reset', label: '撤销这条记录', hint: '撤销后回到待核对，药还在', tone: 'danger' }
]

function spanText(days) {
  const n = Number(days) || 0
  if (n === 7) return '一周'
  if (n === 30) return '一月'
  if (n === 90) return '3 个月'
  if (n === 180) return '半年'
  if (n === 365 || n === 366) return '一年'
  if (n >= 60 && n % 30 === 0) return (n / 30) + ' 个月'
  return n + ' 天'
}

function rangeText(startDay, endDay) {
  if (!startDay || !endDay) return ''
  const end = startDay.slice(0, 4) === endDay.slice(0, 4) ? prettyDay(endDay) : endDay.slice(0, 4) + '年' + prettyDay(endDay)
  return prettyDay(startDay) + ' 到 ' + end
}

Page({
  behaviors: [pageBehavior],
  data: {
    loading: true,
    needBaby: false,
    templateReady,
    doseGroups: [],
    takenToday: 0,
    totalToday: 0,
    medPercent: 0,
    meds: [],
    editId: '',
    editAmount: 0,
    editDay: '',
    editTime: '',
    today: '',
    sheet: { show: false, title: '', items: [] },
    sheetDoseId: '',
    viewDay: '',
    dayPretty: '',
    isToday: true,
    theme
  },
  onLoad(query) {
    this.viewDay = query.day === dayKey() ? '' : query.day
  },
  onShow() {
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
        this.loaded = true
        this.setData({ needBaby: true, loading: false, pageError: '' })
        return null
      }
      this.babyId = session.baby._id
      const day = this.viewDay || dayKey()
      const today = dayKey()
      this.setData({
        needBaby: false,
        nickname: session.baby.nickname,
        viewDay: day,
        today,
        isToday: day === today,
        dayPretty: prettyDay(day)
      })
      return Promise.all([
        api.getDay({ babyId: this.babyId, day }),
        api.listMedications({ babyId: this.babyId })
      ]).then(([day, meds]) => {
        const grouped = groupDoses(day.doses)
        let taken = 0
        let total = 0
        const doseGroups = grouped.groups.map((group) => ({
          time: group.time,
          pending: group.pending,
          done: group.done,
          items: group.items.map((item) => {
            total += 1
            if (item.status === 'taken') taken += 1
            const when = item.takenAt ? (dayKey(item.takenAt) === item.day ? '' : prettyDay(dayKey(item.takenAt)) + ' ') + timeKey(item.takenAt) : ''
            const amount = item.actualAmount == null ? item.planDoseText : item.actualAmount + ' ' + item.doseUnit
            return Object.assign({
              actual: item.status === 'taken' ? [when, '已吃 ' + amount].filter(Boolean).join(' · ') : '',
              statusClass: item.status === 'taken' ? 'done' : (item.status === 'skipped' ? 'skip' : 'pending')
            }, item)
          })
        }))
        this.setData({
          doseGroups,
          takenToday: taken,
          totalToday: total,
          medPercent: total ? Math.round(taken / total * 100) : 0,
          meds: (meds.list || []).map((med) => {
            const days = med.days || (med.startDay && med.endDay ? diffDays(med.startDay, med.endDay) : 0)
            return Object.assign({
              rangeText: rangeText(med.startDay, med.endDay),
              spanText: spanText(days)
            }, med)
          }),
          editId: '',
          'sheet.show': false,
          pageError: ''
        })
      })
    }).then(() => {
      this.loaded = true
      this.setData({ loading: false })
    }).catch((err) => {
      this.loaded = true
      this.setData({ loading: false, pageError: err.message || '云服务没有连上' })
    })
  },
  findDose(id) {
    const groups = this.data.doseGroups || []
    for (let i = 0; i < groups.length; i += 1) {
      const found = groups[i].items.find((item) => item._id === id)
      if (found) return found
    }
    return null
  },
  allowRemind() {
    requestMedSubscribe().then((ok) => {
      this.toast(ok ? '已允许，到点会发服务通知' : '这次没有允许')
    })
  },
  markTaken(e) {
    this.markTakenById(e.currentTarget.dataset.id, e.currentTarget.dataset.when || 'now')
  },
  markTakenById(id, when) {
    if (!id || this.busy) return
    this.saveDose(this.findDose(id), { status: 'taken', when })
  },
  async saveDose(dose, change, doneText) {
    if (!dose || this.busy) return
    this.busy = true
    try {
      await api.markDose(Object.assign({
        babyId: this.babyId, _id: dose._id,
        expectedStatus: dose.status, expectedVersion: dose.version
      }, change))
      await this.reload()
      if (!this.data.pageError) this.ok(doneText || '已记下')
    } catch (err) {
      if (err.code === 'CONFLICT') {
        await this.reload()
        wx.showModal({ title: '这顿记录有变化', content: '你的操作没有覆盖家人的记录，请核对最新清单。', showCancel: false })
      } else this.fail(err)
    } finally {
      this.busy = false
    }
  },
  openSheet(e) {
    const id = e.currentTarget.dataset.id
    const status = e.currentTarget.dataset.status
    const items = status === 'pending'
      ? SHEET_PENDING
      : (status === 'taken' ? SHEET_TAKEN : SHEET_SKIPPED)
    this.setData({
      sheet: { show: true, title: this.findDose(id).name, items },
      sheetDoseId: id,
      editId: ''
    })
  },
  closeSheet() {
    this.setData({ 'sheet.show': false })
  },
  onSheetSelect(e) {
    const key = e.detail && e.detail.item ? e.detail.item.key : ''
    const id = this.data.sheetDoseId
    this.setData({ 'sheet.show': false })
    if (!id) return
    if (key === 'plan') this.markTakenById(id, 'plan')
    else if (key === 'taken') this.markTakenById(id, 'plan')
    else if (key === 'skip') this.skipDose(id)
    else if (key === 'reset') this.resetDose(id)
    else if (key === 'amount') this.startEditById(id)
  },
  resetDose(id) {
    if (this.busy) return
    const dose = this.findDose(id)
    if (!dose) return
    wx.showModal({
      title: '撤销这条记录？',
      content: this.data.dayPretty + ' ' + dose.slotTime + ' 的' + dose.name + '会回到待核对，已记的用量和时间会清掉，药还在。',
      confirmText: '撤销',
      confirmColor: theme.danger,
      success: (res) => {
        if (!res.confirm) return
        this.saveDose(dose, { status: 'pending' }, '已撤销')
      }
    })
  },
  skipDose(id) {
    if (this.busy) return
    const dose = this.findDose(id)
    if (!dose) return
    wx.showModal({
      title: '记成没吃？',
      content: this.data.dayPretty + ' ' + dose.slotTime + ' 的' + dose.name + '将记为没吃。',
      confirmColor: theme.danger,
      success: (res) => {
        if (!res.confirm) return
        this.saveDose(dose, { status: 'skipped' })
      }
    })
  },
  startEditById(id) {
    const dose = this.findDose(id)
    const takenAt = dose && dose.takenAt > 0
      ? dose.takenAt
      : (dose && dose.status === 'pending' && this.data.isToday ? Date.now() : (dose ? dose.planAt : Date.now()))
    this.setData({
      editId: id,
      editAmount: dose ? Number(dose.actualAmount || dose.doseAmount) : 0,
      editDay: dayKey(takenAt),
      editTime: timeKey(takenAt)
    })
  },
  onEditAmount(e) {
    this.setData({ editAmount: e.detail.value })
  },
  onEditDay(e) {
    this.setData({ editDay: e.detail.value })
  },
  onEditTime(e) {
    this.setData({ editTime: e.detail.value })
  },
  cancelEdit() {
    this.setData({ editId: '' })
  },
  confirmAmount() {
    const amount = Number(this.data.editAmount)
    if (this.busy) return
    if (!(amount > 0)) {
      this.toast('数量要大于 0')
      return
    }
    const takenAt = toTs(this.data.editDay, this.data.editTime)
    if (takenAt > Date.now()) {
      this.toast('用药时间不能晚于现在')
      return
    }
    this.saveDose(this.findDose(this.data.editId), {
      status: 'taken', actualAmount: amount, takenAt
    })
  },
  takeNow(e) {
    if (this.busy) return
    this.busy = true
    api.addAsNeededDose({ babyId: this.babyId, medicationId: e.currentTarget.dataset.id })
      .then(() => this.reload())
      .then(() => {
        this.busy = false
        this.ok('已记下')
      })
      .catch((err) => {
        this.busy = false
        this.fail(err)
      })
  },
  edit(e) {
    wx.navigateTo({ url: '/pages/med-edit/index?id=' + e.currentTarget.dataset.id })
  },
  create() {
    const day = this.data.isToday ? '' : this.data.viewDay
    wx.navigateTo({ url: '/pages/med-edit/index' + (day ? '?day=' + day : '') })
  },
  goToday() {
    this.viewDay = ''
    this.setData({ loading: true })
    this.reload()
  },
  stop(e) {
    if (this.busy) return
    const id = e.currentTarget.dataset.id
    wx.showModal({
      title: '结束这个疗程？',
      content: '还没到的提醒会停掉。已经吃过的记录还在。',
      confirmColor: theme.danger,
      success: (res) => {
        if (!res.confirm) return
        this.busy = true
        api.stopMedication({ babyId: this.babyId, _id: id })
          .then(() => this.reload())
          .then(() => {
            this.busy = false
            this.ok('已结束')
          })
          .catch((err) => {
            this.busy = false
            this.fail(err)
          })
      }
    })
  },
  goBaby() {
    wx.navigateTo({ url: '/pages/baby-edit/index' })
  }
})
