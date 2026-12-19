// 本地运行：node scripts/check-handoff.js。固定北京时间，不连接微信或真实家庭数据。
const assert = require('node:assert/strict')
const { toTs } = require('../cloudfunctions/babyApi/lib/date')
const { saveDaily, saveRecord, deleteRecord } = require('../cloudfunctions/babyApi/lib/records')
const { getDay } = require('../cloudfunctions/babyApi/lib/stats')
const { markDose } = require('../cloudfunctions/babyApi/lib/meds')
const { sinceList, handoffWhen, ledgerRows, homeTiles, summaryRows, bottleId } = require('../miniprogram/utils/view')

// 覆盖本例用到的查询、唯一主键和带条件的原子更新，隔离并发测试。
function memoryDb(tables) {
  let id = 0
  function collection(name) {
    const table = tables[name]
    let where = {}
    let limit = 100
    let offset = 0
    const order = []
    const field = (row, path) => path.split('.').reduce((v, key) => v && v[key], row)
    function matches(row) {
      return Object.entries(where).every(([key, test]) => {
        const value = field(row, key)
        return typeof test === 'function' ? test(value) : test === value
      })
    }
    return {
      where(filter) { where = filter; return this },
      skip(n) { offset = n; return this },
      limit(n) { limit = n; return this },
      orderBy(path, dir) { order.unshift({ path, dir }); return this },
      async get() {
        const rows = table.filter(matches)
        order.forEach(({ path, dir }) => rows.sort((a, b) => (field(a, path) - field(b, path)) * (dir === 'desc' ? -1 : 1)))
        return { data: structuredClone(rows.slice(offset, offset + limit)) }
      },
      async add({ data }) {
        const _id = data._id || String(++id)
        if (table.some((item) => item._id === _id)) throw new Error('duplicate')
        table.push({ ...data, _id })
        return { _id }
      },
      async update({ data }) {
        const rows = table.filter(matches)
        rows.forEach((row) => Object.assign(row, data))
        return { stats: { updated: rows.length } }
      },
      async remove() {
        const rows = table.filter(matches)
        rows.forEach((row) => table.splice(table.indexOf(row), 1))
        return { stats: { removed: rows.length } }
      },
      doc(_id) {
        const find = () => table.findIndex((row) => row._id === _id)
        return {
          async get() { return { data: structuredClone(table[find()]) } },
          async update({ data }) { Object.assign(table[find()], data) },
          async remove() { assert.notEqual(find(), -1); table.splice(find(), 1) }
        }
      }
    }
  }
  return { collection }
}

async function run() {
  const day = '2026-12-16'
  const yesterday = '2026-12-15'
  const now = toTs(day, '07:25')
  const babyId = 'a'
  const familyId = 'f'
  const tables = {
    babies: [{ _id: 'a', familyId }, { _id: 'b', familyId }],
    records: [], dailySheets: [], medDoses: [], medications: []
  }
  const dad = {
    db: memoryDb(tables), now, family: { _id: familyId },
    member: { _id: 'dad', roleName: '爸爸', familyId },
    _: { lte: (n) => (v) => v <= n, exists: (yes) => (v) => (v !== undefined) === yes }
  }
  const gran = { ...dad, member: { _id: 'gran', roleName: '奶奶', familyId } }
  const today = () => getDay(gran, { babyId, day, handoff: true })
  assert.deepEqual((await today()).latest, [])
  const feed = { babyId, type: 'feed', happenedAt: toTs(yesterday, '23:50'), payload: { formulaMl: 120, note: '昨晚', spit: '少' } }
  const original = await saveRecord(dad, feed)
  await saveRecord(dad, { ...feed, babyId: 'b', happenedAt: now })
  const earlier = await saveRecord(gran, { ...feed, happenedAt: toTs(yesterday, '18:00') })
  const sleep = { startAt: toTs(yesterday, '22:00'), endAt: toTs(day, '06:20') }
  await saveRecord(dad, { babyId, type: 'sleep', happenedAt: sleep.startAt, payload: sleep })
  await assert.rejects(saveRecord(dad, { babyId, type: 'sleep', happenedAt: now, payload: { startAt: now, endAt: now + 60000 } }), /晚于现在/)
  await saveRecord(gran, { babyId, type: 'diaper', happenedAt: toTs(day, '06:30'), payload: { pee: true, poop: true } })
  const data = await today()
  assert.equal(data.summary.feedCount, 0)
  assert.equal(data.summary.sleepMin, 0)
  assert.equal(data.summary.diaperCount, 1)
  assert.equal((await getDay(dad, { babyId, day: yesterday })).summary.sleepMin, 500)
  const rows = sinceList(data.latest, now, 'infant')
  assert.deepEqual(rows.map((r) => r.detail), ['配方奶 120 毫升', '小便和大便', '睡了 8小时20分'])
  assert.deepEqual(rows.map((r) => r.when), ['昨天 23:50', '55分钟前', '1小时5分前'])
  assert.equal(handoffWhen(toTs('2026-12-14', '21:05'), now), '12月14日 21:05')
  assert.equal(handoffWhen(toTs('2025-12-15', '21:05'), now), '2025年12月15日 21:05')
  assert.equal(bottleId(data.latest), original._id)
  assert.equal(sinceList(data.latest, now, 'preschool').length, 1)
  assert.equal(summaryRows({ ...data.summary, formulaMl: 1090, bottleBreastMl: 120 }, [])[1].value, '1210 毫升')
  const split = { ...data.summary, feedCount: 3, formulaMl: 200, bottleBreastMl: 50, breastMin: 15, peeCount: 2, poopCount: 1 }
  assert.deepEqual(homeTiles(summaryRows(split, [], 'infant'), split, 'infant').map((t) => t.detail), [
    ['亲喂 15 分钟'], ['母乳 50 毫升', '配方 200 毫升'], ['小便 2 次', '大便 1 次'], []
  ])
  assert.equal(homeTiles([], { feedCount: 2, diaperCount: 1 }, 'infant').length, 4)
  await saveRecord(gran, { ...feed, ...original, payload: { formulaMl: 100 } })
  assert.equal((await today()).latest[0].memberName, '爸爸')
  await deleteRecord(gran, { babyId, ...original })
  assert.equal(bottleId((await today()).latest), earlier._id)

  const care = { babyId, day, sheet: { care: { face: true } } }
  const created = await Promise.allSettled([saveDaily(gran, care), saveDaily(dad, care)])
  assert.equal(created.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(tables.dailySheets.length, 1)
  const sheet = (await today()).daily
  const changed = { ...care, sheetId: sheet._id, expectedUpdatedAt: sheet.updatedAt }
  await saveDaily(gran, changed)
  await assert.rejects(saveDaily(dad, changed), { code: 'DAILY_CONFLICT' })

  const planAt = toTs(day, '07:00')
  const dose = { _id: 'dose', babyId, familyId, planAt, day, status: 'pending', doseUnit: '滴', doseAmount: 2, createdAt: planAt }
  tables.medDoses.push(dose)
  assert.equal(ledgerRows([], [dose]).length, 0)
  const mark = { babyId, _id: dose._id, expectedStatus: 'pending', expectedVersion: planAt, status: 'taken' }
  const race = await Promise.allSettled([markDose(dad, mark), markDose(gran, mark)])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(race.find((r) => r.status === 'rejected').reason.code, 'CONFLICT')
  const author = dose.memberName
  await markDose({ ...gran, now: now + 60000 }, { ...mark, expectedStatus: 'taken', expectedVersion: dose.updatedAt, actualAmount: 1 })
  assert.equal(dose.takenAt, now)
  assert.equal(dose.memberName, author)
  const line = ledgerRows([], (await today()).doses)[0]
  assert.equal(line.timeText, '07:25')
  assert.ok(line.text.includes('1 滴') && line.memberName.includes(author))

  // 误点已吃可以删掉记录：按顿安排的回到待核对，按需用药直接移除。
  const undo = { babyId, _id: dose._id, expectedStatus: 'taken', expectedVersion: dose.updatedAt, status: 'pending' }
  await markDose({ ...gran, now: now + 120000 }, undo)
  assert.equal(dose.status, 'pending')
  assert.equal(dose.takenAt, 0)
  assert.equal(dose.memberName, '')
  assert.equal(ledgerRows([], (await today()).doses).length, 0)
  assert.equal((await today()).doses.find((d) => d._id === dose._id).status, 'pending')
  // 改实际用药时间：允许改到不晚于现在的时间，晚于现在拒绝。
  await markDose({ ...gran, now: now + 240000 }, {
    babyId, _id: dose._id, expectedStatus: 'pending', expectedVersion: dose.updatedAt, status: 'taken', actualAmount: 1, takenAt: toTs(day, '07:10')
  })
  assert.equal(dose.status, 'taken')
  assert.equal(dose.takenAt, toTs(day, '07:10'))
  await assert.rejects(markDose({ ...gran, now: now + 240000 }, {
    babyId, _id: dose._id, expectedStatus: 'taken', expectedVersion: dose.updatedAt, status: 'taken', actualAmount: 1, takenAt: now + 3600000
  }), /晚于现在/)
  await markDose({ ...gran, now: now + 300000 }, {
    babyId, _id: dose._id, expectedStatus: 'taken', expectedVersion: dose.updatedAt, status: 'taken', actualAmount: 2, takenAt: toTs(day, '07:15')
  })
  assert.equal(dose.actualAmount, 2)
  assert.equal(dose.takenAt, toTs(day, '07:15'))
  console.log('handoff ok: 跨夜、补改删除、多宝宝、双人护理与用药')
}

run().catch((error) => { console.error(error); process.exitCode = 1 })
