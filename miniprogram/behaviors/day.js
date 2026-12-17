const api = require('../services/api.js')
const session = require('../services/session.js')
const { dayKey, timeKey, dayNumber, prettyDay, stageOf } = require('../utils/date.js')
const { recordActions, hiddenCareActions } = require('../utils/stage.js')
const { openAction } = require('../utils/nav.js')
const { ledgerRows, homeTiles, sinceList, summaryRows, bottleId } = require('../utils/view.js')
const { describeDaily } = require('../pages/today/dailyText.js')

// 今天与记录共用同一份快照。新的日期和数据必须一起显示。
module.exports = Behavior({
  data: {
    loading: true, refreshing: false, needBaby: false, baby: null,
    day: '', isToday: true, pretty: '', quick: [], extraActions: [],
    ledger: [], totals: [], homeTiles: [], dailyText: '', medHint: '', syncError: ''
  },
  methods: {
    async loadDay(day, home, resetSession) {
      const request = this.requestId = (this.requestId || 0) + 1
      const current = () => request === this.requestId
      let keep = !resetSession && this.data.baby && this.data.day === day
      this.setData({ loading: !keep, refreshing: true, pageError: '' })
      try {
        if (resetSession) await session.refresh()
        if (!current()) return
        const { baby, member } = await this.prepare()
        if (!current()) return
        this.syncTab(home ? 0 : 1, member.elderMode)
        if (!baby) {
          this.setData({ needBaby: true, baby: null, day: '' })
          return
        }
        keep = keep && this.data.baby._id === baby._id
        if (!keep) this.setData({ loading: true })
        const isToday = day === dayKey()
        const data = await api.getDay({ babyId: baby._id, day, handoff: isToday })
        if (!current()) return
        if (home && day !== dayKey()) return this.loadDay(dayKey(), true)
        const stage = stageOf(baby.birthday, day)
        const actions = recordActions(stage)
        const latest = data.latest || data.records.slice().reverse()
        const now = Date.now()
        const ledger = ledgerRows(data.records, data.doses)
        const totals = summaryRows(data.summary, data.records, stage)
        const pending = data.doses.filter((d) => d.status === 'pending')
        const first = pending[0]
        const medHint = first
          ? first.slotTime + (first.planAt > now ? ' 计划用药' : ' 用药未记录')
          : data.doses.length ? '用药清单 · 已记录' : ''
        this.copyId = isToday ? bottleId(latest) : ''
        this.latest = latest
        this.stage = stage
        this.setData({
          baby, day, today: dayKey(now), isToday, needBaby: false, syncError: '',
          pretty: (day.slice(0, 4) === dayKey().slice(0, 4) ? '' : day.slice(0, 4) + '年') + prettyDay(day),
          dayNo: dayNumber(baby.birthday, day),
          quick: actions.slice(0, 4), extraActions: actions.slice(4).concat(hiddenCareActions(stage)),
          totals,
          homeTiles: homeTiles(totals, data.summary, stage),
          ledger: home ? ledger.slice(0, 3) : ledger, dailyText: home ? '' : describeDaily(data.daily),
          medHint,
          medName: first ? first.name + (pending.some(d => d.slotTime === first.slotTime && d.medicationId !== first.medicationId) ? ' 等' : '') : '',
          since: home ? sinceList(latest, now, stage) : [],
          todayOnly: !data.latest, syncTime: timeKey(now)
        })
      } catch (err) {
        if (current()) {
          const message = err.message || '请检查网络后再试'
          this.setData(keep && err.code !== 'NOT_FOUND' && err.code !== 'NO_MEMBER'
            ? { syncError: '同步失败，显示的是上次的记录' }
            : { pageError: message })
        }
      } finally {
        if (current()) this.setData({ loading: false, refreshing: false })
      }
    },
    goBaby() {
      wx.navigateTo({ url: '/pages/baby-edit/index' })
    },
    goStats() {
      wx.switchTab({ url: '/pages/stats/index' })
    },
    openMeds() {
      openAction('med', this.data.day)
    },
    onAction(e) {
      const key = e.currentTarget.dataset.key
      const day = this.data.isToday ? dayKey() : this.data.day
      openAction(key, day, key === 'feed' && this.copyId)
    },
    openLine(e) {
      const { kind, id, type } = e.currentTarget.dataset
      if (kind === 'dose') return this.openMeds()
      wx.navigateTo({ url: '/pages/event-edit/index?type=' + type + '&id=' + id })
    }
  }
})
