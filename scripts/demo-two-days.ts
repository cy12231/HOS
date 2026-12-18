import { online } from '../apps/api/src/modules/operations/registration'
import { PrismaClient, type Prisma } from '@prisma/client'
import { localDay, midnight } from '../apps/api/src/modules/operations/database'
import { interval } from '../apps/api/src/modules/operations/roster'
import { valid } from '../apps/api/src/modules/operations/access'

const today = localDay()
const tomorrow = localDay(new Date(+midnight(today) + 86400000))
const dateCode = today.replaceAll('-', '')
const actor = '本地模拟数据'
const target = '门诊演示' + dateCode
const teams = [
  ['heart', '10021', '10026', '早班', '07:05'],
  ['heart', '10027', '10026', '早班', '07:12'],
  ['heart', '10028', '10029', '中班', '08:10'],
  ['lung', '10024', '10033', '中班', '08:20'],
] as const
const names = [
  '周宁',
  '林桐',
  '方平',
  '陈欣',
  '郭安',
  '张敏',
  '许杰',
  '江晴',
  '郑凯',
  '周岚',
  '王松',
  '何倩',
  '李新',
  '程雅',
  '沈川',
  '罗文',
]
const at = (day: string, time: string) => new Date(day + 'T' + time + ':00+08:00')
const plus = (time: Date, minutes: number) => new Date(+time + minutes * 60000)
type Tx = Prisma.TransactionClient

async function populate(tx: Tx) {
  const hospital = await tx.hospital.findFirstOrThrow()
  if ((await tx.hospital.count()) !== 1) throw new Error('仅适用于单院演示环境')
  if (await tx.audit.findFirst({ where: { actor, target, action: '导入两日模拟数据' } })) {
    console.log('当日模拟批次已导入，保留原有记录。')
    return
  }
  const counts = {
    今日新增排班: 0,
    明日新增排班: 0,
    新增患者: 0,
    候诊: 0,
    接诊中: 0,
    已完成: 0,
    今日护理任务: 0,
    明日护理任务: 0,
  }
  for (const [i, [code, doc, nurse, period, start]] of teams.entries()) {
    const department = await tx.department.findFirstOrThrow({
      where: { code, active: true, hospitalId: hospital.id },
    })
    const departmentId = department.id
    const personnel = async (login: string, role: 'DOCTOR' | 'NURSE') => {
      const bounds = interval(today, period)
      const m = await tx.membership.findFirstOrThrow({
        where: {
          ...valid(bounds.start, interval(tomorrow, '中班').end),
          departmentId,
          user: { login, role, active: true },
        },
      })
      const userId = m.userId
      for (const day of [today, tomorrow]) {
        const assigned = day === today ? period : '中班'
        const current = await tx.schedule.findUnique({ where: { userId_day: { day, userId } } })
        if (current) {
          if (current.departmentId !== departmentId || current.period !== assigned)
            throw new Error(day + ' 工号 ' + login + ' 已有其他排班，已取消本批导入')
          continue
        }
        await tx.schedule.create({ data: { day, period: assigned, userId, departmentId } })
        if (day === today) counts.今日新增排班++
        else counts.明日新增排班++
      }
      return userId
    }
    const doctorId = await personnel(doc, 'DOCTOR')
    const nurseId = await personnel(nurse, 'NURSE')

    // 今天的就诊分别展示已完成、接诊中与候诊。明日只安排计划，不提前落诊疗结果。
    for (let j = 0; j < 4; j++) {
      const index = i * 4 + j
      const suffix = dateCode + String(index + 1).padStart(2, '0')
      const startedAt = plus(at(today, start), j * 12)
      if (startedAt > new Date()) throw new Error('请在北京时间 09:00 后导入，避免提前生成就诊')
      const seen = j < 2,
        done = j === 0
      const age = 24 + index * 3
      const p = await tx.patient.create({
        data: {
          hospitalId: hospital.id,
          number: 'PM' + suffix,
          name: '模拟' + names[index]!,
          sex: index % 2 ? '女' : '男',
          age,
          birthDate: String(Number(today.slice(0, 4)) - age) + '-01-01',
        },
      })
      const v = await tx.encounter.create({
        data: {
          patientId: p.id,
          number: 'JM' + suffix,
          departmentId,
          doctorId,
          startedAt,
          seen,
          acceptedAt: seen ? plus(startedAt, 2) : null,
          finishedAt: done ? plus(startedAt, 11) : null,
          recordVersion: seen ? 1 : 0,
        },
      })
      await tx.careAssignment.create({
        data: { departmentId, encounterId: v.id, nurseId, completed: done },
      })
      counts.新增患者++
      if (!seen) {
        counts.候诊++
        continue
      }
      if (done) counts.已完成++
      else counts.接诊中++
      const encounterId = v.id
      await tx.recordVersion.create({
        data: {
          encounterId,
          authorId: doctorId,
          createdAt: plus(startedAt, 6),
          version: 1,
          submitted: done,
          complaint: code === 'heart' ? '模拟 · 门诊复查' : '模拟 · 呼吸科随访',
          present: '演示用就诊记录',
          past: '未填写',
          allergies: '未填写',
          diagnosis: done ? '模拟复查已完成' : '模拟评估中',
          note: '仅用于测试工作台和病历版本',
          reason: '',
        },
      })
      const temp = 36.3 + (index % 5) / 10,
        pulse = 68 + index
      const base = {
        encounterId,
        authorId: nurseId,
        createdAt: plus(startedAt, 4),
        occurredAt: plus(startedAt, 4),
        status: '已记录',
      }
      await tx.clinicalEntry.create({
        data: {
          ...base,
          kind: 'VITAL',
          content: '模拟 · 体温 ' + temp.toFixed(1) + ' ℃ · 脉搏 ' + pulse + ' 次/分',
          details: {
            '体温（℃）': Number(temp.toFixed(1)),
            '脉搏（次/分）': pulse,
            '心率（次/分）': pulse,
            '收缩压（毫米汞柱）': 112 + index,
            '舒张压（毫米汞柱）': 70 + index,
            来源: '医护录入',
          },
        },
      })
      if (done) {
        await tx.clinicalEntry.create({
          data: {
            ...base,
            kind: 'NURSING',
            createdAt: plus(startedAt, 8),
            occurredAt: plus(startedAt, 8),
            content: '模拟 · 完成门诊护理评估',
            details: { 患者状态: '模拟复诊', 护理结果: '模拟记录完成' },
          },
        })
      } else {
        await tx.clinicalEntry.create({
          data: {
            ...base,
            kind: 'ORDER',
            authorId: doctorId,
            createdAt: plus(startedAt, 7),
            occurredAt: plus(startedAt, 7),
            content: '模拟 · 核对护理记录',
            details: {},
            status: '待执行',
          },
        })
        for (const day of [today, tomorrow]) {
          await tx.clinicalEntry.create({
            data: {
              ...base,
              kind: 'TASK',
              assigneeId: nurseId,
              occurredAt:
                day === today ? plus(at(day, start), 37) : plus(at(tomorrow, '09:00'), i * 15),
              content: day === today ? '模拟 · 整理本次就诊记录' : '模拟 · 次日随访信息核对',
              details: {},
              status: '待执行',
            },
          })
          if (day === today) counts.今日护理任务++
          else counts.明日护理任务++
        }
      }
    }
  }
  await slots(tx, hospital.id, hospital.holdMinutes)
  await tx.audit.create({
    data: { actor, dept: 'all', target, action: '导入两日模拟数据', result: '成功' },
  })
  console.log(today, tomorrow, counts)
}

// 只为现有有效班次新增独立的模拟诊室，不改已有出诊和价格。
async function slots(tx: Tx, hospitalId: string, holdMinutes: number) {
  const item = await tx.chargeItem.findFirstOrThrow({
    where: { code: 'REG001', kind: '挂号费', active: true, price: 1000 },
  })
  const plan = [
    [today, '10024', '08:00', '12:00', '模拟呼吸 201', [13, 14, 15, 16]],
    [today, '10024', '13:00', '16:00', '模拟呼吸 201', [1]],
    [tomorrow, '10021', '08:00', '12:00', '模拟心内 301', [1]],
    [tomorrow, '10027', '09:00', '12:00', '模拟心内 302', [5]],
    [tomorrow, '10028', '13:00', '16:00', '模拟心内 303', [9]],
    [tomorrow, '10024', '08:00', '12:00', '模拟呼吸 201', [13]],
  ] as const
  for (const [day, login, start, end, room, indices] of plan) {
    const begin = at(day, start),
      until = at(day, end)
    const shift = await tx.schedule.findFirstOrThrow({
      where: {
        day,
        member: {
          ...valid(begin, until),
          user: { login, active: true, role: 'DOCTOR' },
          department: { hospitalId, active: true, clinicEnabled: true },
        },
      },
    })
    const { userId: doctorId, departmentId } = shift
    const bounds = interval(day, shift.period)
    if (begin < bounds.start || +until > +bounds.end + 1 || until <= new Date())
      throw new Error(day + ' ' + room + ' 已过期或不在班次内')
    const conflict = await tx.clinicSlot.findFirst({
      where: {
        day,
        status: { not: '已停诊' },
        start: { lt: end },
        end: { gt: start },
        OR: [{ doctorId }, { room, departmentId }],
      },
    })
    if (conflict) throw new Error(day + ' ' + room + ' 存在排班冲突')
    const checkedIn = day === today && start === '08:00'
    const slot = await tx.clinicSlot.create({
      data: {
        doctorId,
        departmentId,
        day,
        shiftId: shift.id,
        itemId: item.id,
        fee: item.price,
        feeName: item.name,
        room,
        start,
        end,
        status: '已发布',
        capacity: 12,
        sequence: checkedIn ? indices.length : 0,
      },
    })
    for (const [position, n] of indices.entries()) {
      const suffix = dateCode + String(n).padStart(2, '0')
      const v = await tx.encounter.findUniqueOrThrow({ where: { number: 'JM' + suffix } })
      if (checkedIn && (v.doctorId !== doctorId || v.startedAt < begin || v.startedAt >= until))
        throw new Error('模拟就诊与出诊时间不符')
      const patientId = v.patientId
      const key = 'M' + day.replaceAll('-', '') + login + String(n).padStart(2, '0')
      const createdAt = checkedIn ? plus(v.startedAt, -3) : new Date()
      const registration = await tx.registration.create({
        data: {
          slotId: slot.id,
          patientId,
          number: 'GH' + key,
          activeKey: patientId + slot.id,
          createdAt,
          expiresAt: new Date(Math.min(+until, +plus(createdAt, holdMinutes))),
          status: checkedIn ? (v.finishedAt ? '已完成' : v.seen ? '接诊中' : '候诊中') : '待就诊',
          queueNo: checkedIn ? position + 1 : null,
        },
      })
      if (checkedIn)
        await tx.encounter.update({
          where: { id: v.id, AND: [{ registrationId: null }] },
          data: { registrationId: registration.id, calledAt: v.seen ? plus(v.startedAt, 1) : null },
        })
      await tx.bill.create({
        data: {
          patientId,
          departmentId,
          registrationId: registration.id,
          number: 'SF' + key,
          status: '已缴费',
          createdAt,
          amount: item.price,
          lines: [
            {
              name: item.name,
              unit: item.unit,
              code: item.code,
              version: item.version,
              quantity: 1,
              price: item.price,
            },
          ],
          payments: {
            create: {
              ...online,
              actor: '模拟线上自助',
              windowName: '模拟线上自助',
              time: createdAt,
              day: today,
              kind: '收费',
              channel: '模拟支付',
              amount: item.price,
              ticket: 'PJ' + key,
            },
          },
        },
      })
    }
    console.log(day, room, login, start + '–' + end, '剩余号源', 12 - indices.length)
  }
}
async function main() {
  const url = new URL(process.env.DATABASE_URL!)
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.HOS_LOCAL_DEMO === '1' ||
    url.protocol !== 'postgresql:' ||
    url.hostname !== '127.0.0.1' ||
    url.port !== '55432' ||
    url.pathname !== '/hos' ||
    url.username !== 'hos_app' ||
    [...url.searchParams].some(([k, v]) =>
      k === 'schema'
        ? v !== 'public'
        : !['connect_timeout', 'pool_timeout'].includes(k) || !/^\d+$/.test(v),
    )
  )
    throw new Error('仅允许本机 HOS 开发库')
  const db = new PrismaClient()
  const preview = new Error('预览结束，数据已回滚')
  try {
    await db.$transaction(
      async (tx) => {
        await populate(tx)
        if (!process.argv.includes('--apply=' + today)) throw preview
      },
      { isolationLevel: 'Serializable', timeout: 20000 },
    )
  } catch (e) {
    if (e !== preview) throw e
    console.log(preview.message)
  } finally {
    await db.$disconnect()
  }
}
main().catch((error) => {
  console.error(
    error.name?.startsWith('Prisma')
      ? '导入未完成，已回滚，请检查任职、排班及编号是否冲突。' + (error.code ?? error.name)
      : error.message,
  )
  process.exitCode = 1
})
