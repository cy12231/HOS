import { maskedName } from './privacy'
import { check, changed, fields, flag, found, str, valid, ver, date, type Context } from './access'
import { localDay } from './database'
import { interval } from './roster'

export type Body = Record<string, unknown>
export const uid = (v: unknown) => {
  const id = str(v, 36)
  check(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
  return id
}
export function requirePage(c: Context, page: string) {
  check(c.can(page), 403, '无权执行此操作')
}
export const categories = ['挂号费', '诊疗费', '检查费', '检验费', '药品费', '护理费']
export async function price(c: Context, b: Body) {
  fields(b, 'code', 'name', 'kind', 'unit', 'price', 'active', 'expectedVersion')
  const code = str(b.code, 24).toUpperCase(),
    kind = str(b.kind)
  check(/^[A-Z0-9_-]+$/.test(code) && categories.includes(kind))
  const price = b.price
  check(
    typeof price === 'number' && Number.isSafeInteger(price) && price >= 0 && price <= 10000000,
    400,
    '请填写有效的单价',
  )
  const info = { name: str(b.name, 60), unit: str(b.unit, 15), price }
  const data = { ...info, active: flag(b.active) }
  let id: string,
    version = 1
  if (b.expectedVersion !== undefined) {
    const old = found(await c.tx.chargeItem.findUnique({ where: { code } }))
    check(old.kind === kind, 409, '不可变更项目类别')
    changed(
      (
        await c.tx.chargeItem.updateMany({
          where: { code, version: ver(b.expectedVersion) },
          data: { ...data, version: { increment: 1 } },
        })
      ).count,
    )
    id = old.id
    version = old.version + 1
  } else id = (await c.tx.chargeItem.create({ data: { ...data, code, kind } })).id
  await c.tx.chargePrice.create({ data: { ...info, itemId: id, actor: c.login, version } })
  return { id: code, version }
}
export async function catalog(c: Context, shared: import('./shared-state').SharedState) {
  const admin = c.can('收费项目')
  const kinds =
    c.role === 'DOCTOR'
      ? [
          ...(c.can('检查检验') ? ['检查费', '检验费'] : []),
          ...(c.can('处方管理') ? ['药品费'] : []),
          ...(c.can('医嘱管理') ? ['护理费'] : []),
          ...(c.can('接诊工作台') ? ['诊疗费'] : []),
        ]
      : c.can('门诊出诊')
        ? ['挂号费']
        : []
  check(admin || kinds.length, 403, '无权查看价目')
  if (!admin) {
    const where = { active: true, kind: { in: kinds } }
    const version = await c.tx.chargeItem.aggregate({
      where: { kind: { in: kinds } },
      _count: true,
      _sum: { version: true },
    })
    return shared.dictionary(JSON.stringify(['有效价目', kinds, version]), () =>
      c.tx.chargeItem.findMany({ where, orderBy: { code: 'asc' } }),
    )
  }
  return c.tx.chargeItem.findMany({
    include: { history: { orderBy: { version: 'desc' } } },
    orderBy: { code: 'asc' },
  })
}
export async function windows(c: Context) {
  const list = await c.tx.cashWindow.findMany({
    include: {
      department: { select: { code: true } },
      staff: { select: { login: true, name: true } },
    },
    orderBy: { name: 'asc' },
  })
  const staff = await c.tx.membership.findMany({
    where: { ...valid(), user: { active: true, role: 'CASHIER' } },
    select: {
      department: { select: { code: true } },
      user: { select: { login: true, name: true } },
    },
  })
  return { list, staff }
}
export async function setWindow(c: Context, b: Body) {
  fields(b, 'id', 'name', 'active', 'staff', 'dept', 'expectedVersion')
  const d = found(await c.tx.department.findFirst({ where: { code: str(b.dept), active: true } }))
  const logins = b.staff
  const active = flag(b.active)
  check(Array.isArray(logins) && logins.every((i) => typeof i === 'string'))
  check(
    !active || logins.length > 0,
    400,
    '启用窗口前请至少勾选一名本科室收费员，暂不授权可先保存为停用',
  )
  const users = await c.tx.user.findMany({
    where: {
      active: true,
      login: { in: logins },
      role: 'CASHIER',
      members: { some: { ...valid(), departmentId: d.id } },
    },
    select: { id: true },
  })
  check(users.length === logins.length, 409, '请核对收费员的任职科室及账号状态')
  const data = { name: str(b.name, 50), active, departmentId: d.id }
  if (!b.id)
    return c.tx.cashWindow.create({
      data: { ...data, staff: { connect: users } },
      select: { id: true },
    })
  return c.tx.cashWindow.update({
    where: { id: uid(b.id), version: ver(b.expectedVersion) },
    data: { ...data, staff: { set: users }, version: { increment: 1 } },
    select: { id: true },
  })
}
export async function registry(c: Context, b: Body) {
  fields(b, 'patientNo')
  const p = found(
    await c.tx.patient.findFirst({
      where: { number: str(b.patientNo), hospitalId: found(await c.tx.hospital.findFirst()).id },
      include: {
        account: { select: { active: true, version: true } },
        events: { where: { kind: '核验' }, orderBy: { time: 'desc' }, take: 50 },
      },
    }),
  )
  return {
    id: p.id,
    number: p.number,
    sex: p.sex,
    age: p.age,
    name: maskedName(p.name),
    account: p.account,
    history: p.events,
  }
}
export async function review(c: Context, b: Body) {
  fields(b, 'id', 'decision', 'active', 'expectedVersion')
  const patientId = uid(b.id)
  const p = found(
    await c.tx.patient.findFirst({
      where: { id: patientId, hospitalId: found(await c.tx.hospital.findFirst()).id },
    }),
  )
  if (b.decision !== undefined) {
    const message = str(b.decision)
    check(['资料已核对', '需人工复核'].includes(message))
    await c.tx.patientEvent.create({ data: { patientId, actor: c.login, kind: '核验', message } })
  } else
    changed(
      (
        await c.tx.portalAccount.updateMany({
          where: { patientId, version: ver(b.expectedVersion) },
          data: { active: flag(b.active), version: { increment: 1 } },
        })
      ).count,
    )
  return { id: p.id }
}
export async function finance(c: Context, q: Body) {
  const day = date(q.day ?? localDay())
  const payments = await c.tx.payment.findMany({
    where: { day },
    orderBy: { time: 'desc' },
    include: { bill: { select: { number: true, department: { select: { name: true } } } } },
  })
  const closings = await c.tx.closing.findMany({ where: { day } })
  const pending = await c.tx.bill.findMany({
    where: { status: { in: ['待退款', '待核对'] } },
    select: { number: true, amount: true, status: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  })
  return { payments, closings, pending }
}
export async function overview(c: Context) {
  const day = localDay()
  const payments = c.can('财务监管')
    ? await c.tx.payment.findMany({ where: { day }, select: { kind: true, amount: true } })
    : null
  return {
    patients: await c.tx.patient.count(),
    registrations: await c.tx.registration.count({
      where: { slot: { day }, status: { not: '已取消' } },
    }),
    net: payments?.reduce((n, p) => n + (p.kind === '退款' ? -p.amount : p.amount), 0),
  }
}
export async function configure(c: Context, b: Body) {
  fields(b, 'checkInMinutes', 'holdMinutes', 'expectedVersion')
  const checkInMinutes = ver(b.checkInMinutes),
    holdMinutes = ver(b.holdMinutes)
  check(
    checkInMinutes <= 180 && holdMinutes <= 60,
    400,
    '报到提前量最多 180 分钟，占号最多 60 分钟',
  )
  const h = found(await c.tx.hospital.findFirst())
  check(h.version === ver(b.expectedVersion), 409, '参数已由其他管理员修改，请刷新后核对')
  await c.tx.audit.create({
    data: {
      requestId: c.requestId,
      actor: c.login,
      role: c.role,
      dept: 'all',
      action: '门诊参数变更',
      target:
        '第 ' +
        (h.version + 1) +
        ' 版 · 提前报到 ' +
        h.checkInMinutes +
        ' → ' +
        checkInMinutes +
        ' 分钟 · 占号 ' +
        h.holdMinutes +
        ' → ' +
        holdMinutes +
        ' 分钟',
      result: '成功',
    },
  })
  return c.tx.hospital.update({
    where: { id: h.id, version: ver(b.expectedVersion) },
    data: { checkInMinutes, holdMinutes, version: { increment: 1 } },
    select: { id: true },
  })
}
export async function qualifications(c: Context, b: Body) {
  fields(b, 'login', 'intro', 'triage', 'examAllowed', 'expectedVersion')
  const m = found(
    await c.tx.membership.findFirst({
      where: {
        departmentId: c.departmentId,
        granted: true,
        user: { login: str(b.login), role: { in: ['DOCTOR', 'NURSE'] } },
      },
      include: { user: { select: { role: true } } },
    }),
  )
  const data =
    m.user.role === 'DOCTOR'
      ? { intro: str(b.intro, 300, true) }
      : {
          triage: flag(b.triage === '开启' ? true : b.triage === '关闭' ? false : b.triage),
          examAllowed: flag(
            b.examAllowed === '开启' ? true : b.examAllowed === '关闭' ? false : b.examAllowed,
          ),
        }
  changed(
    (
      await c.tx.membership.updateMany({
        where: { userId: m.userId, departmentId: c.departmentId, version: ver(b.expectedVersion) },
        data: { ...data, version: { increment: 1 } },
      })
    ).count,
  )
  return { id: m.userId }
}
export async function slots(c: Context, q: Body) {
  const day = date(q.day ?? localDay())
  const admin = c.role === 'SUPER_ADMIN',
    doctor = c.role === 'DOCTOR'
  const departmentId = admin
    ? found(await c.tx.department.findUnique({ where: { code: str(q.dept) } })).id
    : c.departmentId
  check(
    admin ? c.can('科室排班') : doctor ? c.can('我的出诊') : c.can('门诊出诊') || c.can('号源管理'),
    403,
    '无权查看出诊',
  )
  const rows = await c.tx.clinicSlot.findMany({
    where: { departmentId, day, doctorId: doctor ? c.uid : undefined },
    orderBy: { start: 'asc' },
    include: {
      member: { select: { intro: true, user: { select: { name: true } } } },
      registrations: {
        select: { number: true, status: true, expiresAt: true, activeKey: true, queueNo: true },
      },
    },
  })
  const shifts = c.can('门诊出诊')
    ? await c.tx.schedule.findMany({
        where: { departmentId, day, member: { user: { role: 'DOCTOR', active: true } } },
        select: {
          id: true,
          period: true,
          member: { select: { user: { select: { name: true } } } },
        },
      })
    : []
  return {
    shifts,
    items: rows.map(({ registrations, member, ...s }) => ({
      ...s,
      doctor: member.user.name,
      intro: member.intro,
      remaining:
        s.capacity -
        registrations.filter(
          (r) => r.activeKey && (r.status !== '待缴费' || r.expiresAt > new Date()),
        ).length,
      bookings: registrations.map((r) => ({
        number: r.number,
        status: r.status === '待缴费' && r.expiresAt <= new Date() ? '已超时' : r.status,
        queueNo: r.queueNo,
      })),
    })),
  }
}
const time = (x: unknown) => {
  const v = str(x, 5)
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(v))
  return v
}
export async function saveSlot(c: Context, b: Body) {
  fields(b, 'id', 'shiftId', 'itemId', 'room', 'start', 'end', 'capacity', 'expectedVersion')
  const { tx, departmentId } = c
  const shift = found(
    await tx.schedule.findFirst({
      where: {
        id: uid(b.shiftId),
        departmentId,
        member: {
          user: { active: true, role: 'DOCTOR' },
          department: { active: true, clinicEnabled: true },
        },
      },
    }),
  )
  const item = found(
    await tx.chargeItem.findFirst({ where: { id: uid(b.itemId), active: true, kind: '挂号费' } }),
  )
  const start = time(b.start),
    end = time(b.end),
    day = shift.day
  const bounds = interval(day, shift.period)
  const begin = new Date(day + 'T' + start + ':00+08:00'),
    until = new Date(day + 'T' + end + ':00+08:00')
  check(
    start < end && begin >= bounds.start && +until <= +bounds.end + 1 && until > new Date(),
    400,
    '出诊时段必须在有效班次内且尚未结束',
  )
  const doctorId = shift.userId
  found(
    await tx.membership.findFirst({
      where: { ...valid(begin, until), userId: doctorId, departmentId },
    }),
  )
  const capacity = ver(b.capacity),
    room = str(b.room, 50),
    id = b.id ? uid(b.id) : undefined
  check(capacity <= 1000, 400, '号源数量不能超过 1000')
  check(
    !(await tx.clinicSlot.count({
      where: {
        day,
        status: { not: '已停诊' },
        id: id ? { not: id } : undefined,
        OR: [{ doctorId }, { room, departmentId }],
        start: { lt: end },
        end: { gt: start },
      },
    })),
    409,
    '医生或诊室的出诊时间重叠',
  )
  const data = {
    doctorId,
    departmentId,
    day,
    start,
    end,
    room,
    capacity,
    shiftId: shift.id,
    itemId: item.id,
    fee: item.price,
    feeName: item.name,
  }
  if (!id) return tx.clinicSlot.create({ data, select: { id: true } })
  changed(
    (
      await tx.clinicSlot.updateMany({
        where: { id, departmentId, status: '草稿', version: ver(b.expectedVersion) },
        data: { ...data, version: { increment: 1 } },
      })
    ).count,
  )
  return { id }
}
export async function changeSlot(c: Context, b: Body) {
  fields(b, 'id', 'action', 'capacity', 'expectedVersion')
  const { tx } = c,
    id = uid(b.id)
  const slot = found(
    await tx.clinicSlot.findFirst({
      where: { id, departmentId: c.departmentId },
      include: {
        item: true,
        registrations: { where: { activeKey: { not: null } }, include: { bill: true } },
      },
    }),
  )
  const rows = slot.registrations,
    action = str(b.action)
  let status = slot.status,
    capacity = slot.capacity
  check(status !== '已停诊', 409, '已停诊')
  if (action === '发布') {
    check(
      ['草稿', '暂停'].includes(status) &&
        slot.shiftId &&
        slot.item.active &&
        slot.item.price === slot.fee &&
        new Date(slot.day + 'T' + slot.end + ':00+08:00') > new Date(),
      409,
      '请核对班次、出诊时间和有效价格',
    )
    found(
      await tx.membership.findFirst({
        where: {
          ...valid(
            new Date(slot.day + 'T' + slot.start + ':00+08:00'),
            new Date(slot.day + 'T' + slot.end + ':00+08:00'),
          ),
          departmentId: c.departmentId,
          userId: slot.doctorId,
          user: { active: true, role: 'DOCTOR' },
          department: { active: true, clinicEnabled: true },
        },
      }),
    )
    status = '已发布'
  } else if (action === '暂停') {
    check(status === '已发布', 409)
    status = '暂停'
  } else if (action === '调整') {
    capacity = ver(b.capacity)
    check(
      capacity <= 1000 &&
        capacity >= rows.filter((r) => r.status !== '待缴费' || r.expiresAt > new Date()).length,
      409,
      '容量不能低于已占号数量或超过 1000',
    )
  } else {
    check(action === '停诊')
    check(!rows.some((r) => r.status === '候诊中'), 409, '请先由医生处理已报到的候诊患者')
    status = '已停诊'
    for (const r of rows.filter((r) => ['待缴费', '待就诊'].includes(r.status)))
      await cancelRegistration(c, r.id, '医生停诊')
  }
  changed(
    (
      await tx.clinicSlot.updateMany({
        where: { id, version: ver(b.expectedVersion) },
        data: { status, capacity, version: { increment: 1 } },
      })
    ).count,
  )
  return { id, status }
}
export async function cancelRegistration(
  c: Pick<Context, 'tx' | 'login'>,
  id: string,
  reason: string,
) {
  const r = await c.tx.registration.update({
    where: { id, NOT: { activeKey: null } },
    data: { status: '已取消', reason, activeKey: null },
  })
  const paid = await c.tx.bill.findFirst({
    where: { registrationId: id, status: '已缴费', amount: { gt: 0 } },
    include: { payments: { where: { kind: '收费' } } },
  })
  if (paid) {
    await c.tx.bill.update({ where: { id: paid.id, status: '已缴费' }, data: { status: '待退款' } })
    // 挂号费整单原路退。历史单缺少原收款流水时保留待退款，不能虚构收款窗口。
    const payment = paid.payments[0]
    if (payment && payment.amount === paid.amount) {
      await c.tx.refund.create({
        data: {
          billId: paid.id,
          amount: paid.amount,
          quantities: [1],
          reason,
          windowId: payment.windowId,
          actor: c.login,
          status: '待核验',
        },
      })
    }
  }
  await c.tx.bill.updateMany({
    where: { registrationId: id, status: { in: ['待缴费', '免缴'] } },
    data: { status: '已关闭' },
  })
  await c.tx.patientEvent.create({
    data: {
      actor: c.login,
      patientId: r.patientId,
      kind: '挂号',
      message:
        r.number + ' · ' + reason + '，挂号已取消。' + (paid ? '已支付费用转退费处理。' : ''),
    },
  })
}
