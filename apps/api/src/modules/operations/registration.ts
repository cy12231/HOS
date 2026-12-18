import { randomBytes } from 'node:crypto'
import type { Patient, ClinicSlot } from '@prisma/client'
import { check, fields, found, valid, type Tx } from './access'
import { localDay } from './database'
import { cancelRegistration, uid, type Body } from './outpatient'
import { checkInFor } from './queue'
import { fingerprint } from './portal-key'

export const serial = (prefix: string) => prefix + randomBytes(8).toString('hex').toUpperCase()
export type Desk = { actor: string; windowId: string; windowName: string }
export const online: Desk = {
  actor: '线上自助',
  windowId: '00000000-0000-4000-8000-000000000000',
  windowName: '线上自助',
}
const time = (s: ClinicSlot, k: 'start' | 'end') => Date.parse(s.day + 'T' + s[k] + ':00+08:00')
export async function arrive(tx: Tx, s: ClinicSlot, id: string, number: string) {
  const h = found(
    await tx.hospital.findFirst({ where: { departments: { some: { id: s.departmentId } } } }),
  )
  if (
    Date.now() >= time(s, 'start') - h.checkInMinutes * 60000 &&
    Date.now() < time(s, 'end') &&
    s.day === localDay()
  )
    await checkInFor(tx, s.departmentId, { id, number })
}
export async function expire(tx: Tx, patientId: string, now = new Date()) {
  const rows = await tx.registration.findMany({
    where: { patientId, status: { in: ['待缴费', '待就诊'] }, activeKey: { not: null } },
    include: { slot: true },
  })
  for (const r of rows)
    if (r.status === '待缴费' ? r.expiresAt <= now : time(r.slot, 'end') <= +now) {
      await cancelRegistration(
        { tx, login: '系统' },
        r.id,
        r.status === '待缴费' ? '超时未缴费' : '爽约',
      )
      await tx.audit.create({
        data: {
          actor: '系统',
          action: r.status === '待缴费' ? '超时释放号源' : '登记爽约',
          dept: r.slot.departmentId,
          target: r.number,
          result: '成功',
        },
      })
    }
}
const clinicMember = (hospitalId: string) => ({
  ...valid(),
  department: { hospitalId, active: true, clinicEnabled: true },
  user: { active: true, role: 'DOCTOR' as const },
})
const openSlots = (hospitalId: string) => ({
  day: { gte: localDay() },
  status: '已发布',
  item: { active: true },
  member: clinicMember(hospitalId),
})
// 同名医生及跨科任职分别展示，不向患者返回职工账号或内部主键。
const doctorKey = (dept: string, doctor: string) => fingerprint('门诊医生', dept + ':' + doctor)
const member = {
  select: {
    intro: true,
    validUntil: true,
    user: { select: { name: true } },
    department: { select: { name: true, location: true } },
  },
}
const describe = (
  s: ClinicSlot & {
    member: {
      intro: string
      user: { name: string }
      department: { name: string; location: string }
    }
  },
) => ({
  id: s.id,
  doctorKey: doctorKey(s.departmentId, s.doctorId),
  doctor: s.member.user.name,
  intro: s.member.intro,
  dept: s.member.department.name,
  location: s.member.department.location,
  day: s.day,
  start: s.start,
  end: s.end,
  room: s.room,
  fee: s.fee,
  feeName: s.feeName,
  version: s.version,
})
export async function bookingOptions(tx: Tx, hospitalId: string) {
  const doctors = await tx.membership.findMany({
    where: clinicMember(hospitalId),
    select: {
      userId: true,
      departmentId: true,
      intro: true,
      user: { select: { name: true } },
      department: { select: { name: true, location: true } },
    },
    orderBy: [{ department: { name: 'asc' } }, { user: { name: 'asc' } }, { userId: 'asc' }],
  })
  const slots = await tx.clinicSlot.findMany({
    where: openSlots(hospitalId),
    orderBy: [{ day: 'asc' }, { start: 'asc' }],
    include: {
      member,
      _count: {
        select: {
          registrations: {
            where: {
              activeKey: { not: null },
              OR: [{ status: { not: '待缴费' } }, { expiresAt: { gt: new Date() } }],
            },
          },
        },
      },
    },
  })
  return {
    doctors: doctors.map((m) => ({
      doctorKey: doctorKey(m.departmentId, m.userId),
      doctor: m.user.name,
      dept: m.department.name,
      location: m.department.location,
      intro: m.intro,
    })),
    slots: slots
      .filter(
        (s) =>
          time(s, 'end') > Date.now() &&
          (!s.member.validUntil || +s.member.validUntil >= time(s, 'end')),
      )
      .map((s) => ({ ...describe(s), remaining: s.capacity - s._count.registrations })),
  }
}
export async function registrations(tx: Tx, patientId: string, upcoming = false) {
  const rows = await tx.registration.findMany({
    where: { patientId, status: upcoming ? { in: ['待就诊', '候诊中'] } : undefined },
    include: {
      bill: { select: { number: true, status: true } },
      slot: {
        include: {
          member,
          registrations: {
            where: { status: { in: ['候诊中', '接诊中'] } },
            select: { status: true, queueNo: true, encounter: { select: { calledAt: true } } },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  })
  return rows.map((r) => {
    const q = r.slot.registrations,
      ahead = q.filter((a) => a.status === '候诊中' && Number(a.queueNo) < Number(r.queueNo)).length
    const current = q
      .filter((a) => a.encounter?.calledAt)
      .sort((a, b) => Number(b.encounter?.calledAt) - Number(a.encounter?.calledAt))[0]?.queueNo
    return {
      slot: describe(r.slot),
      number: r.number,
      id: r.id,
      status: r.status,
      reason: r.reason,
      expiresAt: r.expiresAt,
      queueNo: r.queueNo,
      bill: r.bill,
      ...(r.status === '候诊中' ? { ahead, current } : {}),
    }
  })
}
export async function booking(tx: Tx, p: Patient, desk: Desk, action: string, b: Body) {
  const patientId = p.id,
    actor = desk.actor
  if (action !== 'book') {
    fields(b, 'id')
    const r = found(
      await tx.registration.findFirst({
        where: { id: uid(b.id), patientId },
        include: { slot: true },
      }),
    )
    if (action === 'checkin')
      return checkInFor(tx, r.slot.departmentId, { id: r.id, number: r.number })
    check(
      action === 'cancel' && ['待就诊', '待缴费'].includes(r.status),
      409,
      '已报到或已取消，请核对挂号状态',
    )
    await cancelRegistration({ tx, login: actor }, r.id, desk === online ? '本人取消' : '窗口退号')
    return { id: r.number }
  }
  fields(b, 'id', 'version')
  await expire(tx, patientId)
  const s = found(
    await tx.clinicSlot.findFirst({
      where: { ...openSlots(p.hospitalId), id: uid(b.id) },
      include: { member: { include: { department: { include: { hospital: true } } } } },
    }),
  )
  const h = s.member.department.hospital,
    end = time(s, 'end')
  check(
    end > Date.now() &&
      s.version === b.version &&
      (!s.member.validUntil || +s.member.validUntil >= end),
    409,
    '出诊已结束或号源已变动，请刷新',
  )
  const occupied = await tx.registration.count({
    where: {
      slotId: s.id,
      activeKey: { not: null },
      OR: [{ status: { not: '待缴费' } }, { expiresAt: { gt: new Date() } }],
    },
  })
  check(occupied < s.capacity, 409, '已约满')
  const activeKey = patientId + s.id
  check(
    !(await tx.registration.findUnique({ where: { activeKey } })),
    409,
    '已挂号，请查看原挂号记录',
  )
  await tx.clinicSlot.update({
    where: { id: s.id, version: s.version },
    data: { version: { increment: 1 } },
  })
  const r = await tx.registration.create({
    data: {
      patientId,
      slotId: s.id,
      activeKey,
      number: serial('GH'),
      status: s.fee ? '待缴费' : '待就诊',
      expiresAt: new Date(Math.min(end, Date.now() + h.holdMinutes * 60000)),
    },
  })
  await tx.bill.create({
    data: {
      registrationId: r.id,
      patientId,
      departmentId: s.departmentId,
      number: serial('SF'),
      amount: s.fee,
      status: s.fee ? '待缴费' : '免缴',
      lines: [{ name: s.feeName, quantity: 1, price: s.fee, unit: '次' }],
      ...(desk !== online && s.fee
        ? { claimedBy: actor, claimedWindow: desk.windowId, claimedAt: new Date() }
        : {}),
    },
  })
  if (desk !== online && !s.fee) await arrive(tx, s, r.id, r.number)
  await tx.patientEvent.create({
    data: {
      actor,
      patientId,
      kind: '挂号',
      message: r.number + ' · ' + s.day + ' ' + s.start + ' ' + s.room + ' · ' + r.status,
    },
  })
  return { id: r.number }
}
