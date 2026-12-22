import { maskedName } from './privacy'
import { serial } from './identifiers'
import { check, changed, fields, found, str, ver, type Context } from './access'
import { localDay } from './database'
import { cancelRegistration, uid, type Body } from './outpatient'
import { entry } from './clinical'
import { scope } from './queries'
async function professional(c: Context, permission: 'triage' | 'examAllowed') {
  const m = await c.tx.membership.findFirst({
    where: { departmentId: c.departmentId, userId: c.uid },
  })
  check(
    m?.[permission],
    403,
    permission === 'triage' ? '请由科室主任在科室人员中授权分诊' : '未获检查执行授权',
  )
}
export async function queue(c: Context, b: Body) {
  fields(b, 'number')
  const number = str(b.number ?? '', 48, true)
  if (c.role === 'NURSE') {
    await professional(c, 'triage')
    check(c.can(number ? '患者报到' : '候诊管理'), 403, '无权访问')
  } else check(c.can('科室患者'), 403, '无权访问')
  const list = await c.tx.registration.findMany({
    where: {
      slot: { departmentId: c.departmentId, day: localDay() },
      ...(number
        ? { OR: [{ number }, { patient: { number } }] }
        : c.role === 'NURSE'
          ? { status: '候诊中' }
          : {}),
    },
    include: {
      slot: { include: { member: { select: { user: { select: { name: true } } } } } },
      encounter: {
        select: { calledAt: true, doctor: { select: { user: { select: { name: true } } } } },
      },
      patient: { select: { name: true } },
      bill: { select: { status: true } },
    },
    orderBy: { queueNo: 'asc' },
  })
  return list.map((r) => ({
    id: r.id,
    number: r.number,
    name: maskedName(r.patient.name),
    doctor: r.encounter?.doctor.user.name ?? r.slot.member.user.name,
    time: r.slot.start + '–' + r.slot.end,
    room: r.slot.room,
    queue: r.queueNo,
    status:
      r.status === '待就诊' && Date.parse(r.slot.day + 'T' + r.slot.end + ':00+08:00') <= Date.now()
        ? '爽约'
        : r.encounter?.calledAt && r.status === '候诊中'
          ? '已叫号'
          : r.status,
    payment: r.bill?.status,
  }))
}
export async function checkIn(c: Context, b: Body) {
  fields(b, 'id', 'number')
  await professional(c, 'triage')
  return checkInFor(c.tx, c.departmentId, b)
}
export async function checkInFor(tx: Context['tx'], departmentId: string, b: Body) {
  const r = found(
    await tx.registration.findFirst({
      where: {
        id: uid(b.id),
        slot: { departmentId },
        OR: [{ number: str(b.number) }, { patient: { number: str(b.number) } }],
      },
      include: { slot: true, bill: true, patient: true },
    }),
  )
  const s = r.slot
  const h = found(
    await tx.hospital.findFirst({
      where: {
        id: r.patient.hospitalId,
        departments: { some: { id: departmentId, clinicEnabled: true } },
      },
    }),
  )
  check(
    s.day === localDay() &&
      Date.now() >= Date.parse(s.day + 'T' + s.start + ':00+08:00') - h.checkInMinutes * 60000 &&
      Date.now() < Date.parse(s.day + 'T' + s.end + ':00+08:00'),
    409,
    '当前不在报到时间内',
  )
  check(
    ['已发布', '暂停'].includes(s.status) &&
      r.status === '待就诊' &&
      r.activeKey &&
      r.bill?.amount === s.fee &&
      r.bill.patientId === r.patientId &&
      r.bill.departmentId === departmentId &&
      r.bill.status === (s.fee ? '已缴费' : '免缴'),
    409,
    '请核对缴费和挂号状态，不能重复报到',
  )
  const slot = await tx.clinicSlot.update({
    where: { id: s.id, version: s.version },
    data: { sequence: { increment: 1 }, version: { increment: 1 } },
  })
  const number = serial('J').slice(0, 16)
  await tx.registration.update({
    where: { id: r.id, status: '待就诊' },
    data: { queueNo: slot.sequence, status: '候诊中' },
  })
  await tx.encounter.create({
    data: {
      registrationId: r.id,
      number,
      patientId: r.patientId,
      doctorId: s.doctorId,
      departmentId,
      startedAt: new Date(),
    },
  })
  return { id: number, status: '候诊中' }
}
export async function encounterAction(c: Context, b: Body) {
  fields(b, 'number', 'action', 'version', 'reason')
  const number = str(b.number),
    action = str(b.action)
  const v = found(await c.tx.encounter.findFirst({ where: { ...scope(c), number } }))
  const { tx } = c
  if (action === '发布' || action === '撤回') {
    check(c.can('电子病历'), 403, '无权发布')
    const source = v.id,
      version = ver(b.version)
    if (action === '发布') {
      const record = found(
        await tx.recordVersion.findFirst({
          where: { encounterId: source, submitted: true, version, authorId: c.uid },
        }),
      )
      check(version === v.recordVersion, 409, '仅允许发布最新已提交版本')
      await tx.release.updateMany({
        where: { activeKey: source },
        data: { activeKey: null, withdrawnAt: new Date(), reason: '发布新版本' },
      })
      await tx.release.create({
        data: {
          source,
          activeKey: source,
          version,
          authorId: c.uid,
          encounterId: source,
          text: JSON.stringify({
            主诉: record.complaint,
            诊断: record.diagnosis,
            诊疗记录: record.note,
          }),
        },
      })
    } else
      changed(
        (
          await tx.release.updateMany({
            where: { activeKey: source, version },
            data: { activeKey: null, withdrawnAt: new Date(), reason: str(b.reason, 300) },
          })
        ).count,
      )
  } else {
    check(c.can('接诊工作台'), 403, '无权接诊')
    if (action === '完成') {
      check(v.seen && !v.finishedAt, 409, '请先接诊且不可重复完成')
      await tx.encounter.update({
        where: { id: v.id, finishedAt: null },
        data: { finishedAt: new Date() },
      })
      if (v.registrationId)
        await tx.registration.update({
          where: { id: v.registrationId, status: '接诊中' },
          data: { status: '已完成' },
        })
    } else {
      check(!v.seen, 409, '患者已经接诊')
      if (action === '退号') {
        check(v.registrationId, 409, '非挂号就诊不可退号')
        check(
          !(await tx.clinicalEntry.count({ where: { encounterId: v.id } })),
          409,
          '已有护理记录，请转人工复核',
        )
        await cancelRegistration(c, v.registrationId, str(b.reason, 120))
        await tx.encounter.update({
          where: { id: v.id, seen: false },
          data: { cancelledAt: new Date() },
        })
        await tx.careAssignment.updateMany({
          where: { encounterId: v.id },
          data: { active: false },
        })
      } else {
        check(action === '叫号')
        if (v.registrationId) {
          const r = found(await tx.registration.findUnique({ where: { id: v.registrationId } }))
          check(
            !(await tx.encounter.count({
              where: {
                registration: { slotId: r.slotId },
                id: { not: v.id },
                seen: false,
                cancelledAt: null,
                calledAt: { not: null },
              },
            })),
            409,
            '请先处理当前叫号',
          )
        }
        await tx.encounter.update({
          where: { id: v.id, seen: false },
          data: { calledAt: new Date() },
        })
        await tx.patientEvent.create({
          data: {
            actor: c.login,
            patientId: v.patientId,
            kind: '叫号',
            message: '请前往诊室就诊 · ' + number,
          },
        })
      }
    }
  }
  return { id: number, status: action }
}
export async function exams(c: Context) {
  await professional(c, 'examAllowed')
  return c.tx.clinicalEntry.findMany({
    where: {
      kind: 'EXAM',
      status: { in: ['已申请', '检查中'] },
      encounter: {
        ...scope(c),
        care: { some: { nurseId: c.uid, active: true, completed: false } },
      },
    },
    select: {
      id: true,
      version: true,
      status: true,
      content: true,
      encounter: { select: { number: true, patient: { select: { name: true } } } },
      bill: { select: { status: true } },
    },
  })
}
export async function examAction(c: Context, b: Body) {
  fields(b, 'id', 'expectedVersion', 'action', 'text')
  const source = uid(b.id),
    action = str(b.action)
  const row = await entry(c, 'EXAM', source)
  const { tx } = c
  if (c.role === 'NURSE') {
    await professional(c, 'examAllowed')
    check(
      row.encounter.care.length &&
        ((action === '执行' && ['已申请', '检查中'].includes(row.status)) ||
          (action === '开始' && row.status === '已申请')),
      409,
      '请核对检查状态和护理分工',
    )
    const bill = await tx.bill.findUnique({ where: { entryId: source } })
    check(!bill || ['已缴费', '免缴'].includes(bill.status), 409, '该常规检查尚未缴费')
    await tx.clinicalEntry.update({
      where: { id: source, version: ver(b.expectedVersion) },
      data:
        action === '开始'
          ? { version: { increment: 1 }, status: '检查中' }
          : {
              version: { increment: 1 },
              result: str(b.text, 800),
              finishedAt: new Date(),
              status: '报告待出',
            },
    })
  } else {
    check(c.role === 'DOCTOR' && row.authorId === c.uid, 403, '仅责任医生可操作')
    const e = found(
      await tx.clinicalEntry.findUnique({ where: { id: source }, include: { encounter: true } }),
    )
    const version = ver(b.expectedVersion)
    if (action === '发布') {
      check(row.status === '报告待出', 409, '检查尚未执行')
      await tx.release.create({
        data: {
          source,
          activeKey: source,
          authorId: c.uid,
          version,
          text: str(b.text, 800),
          encounterId: e.encounterId,
        },
      })
      await tx.patientEvent.create({
        data: {
          patientId: e.encounter.patientId,
          kind: '报告',
          actor: c.login,
          message: '检查报告已发布',
        },
      })
    } else {
      check(action === '撤回' && row.status === '已出报告', 409)
      changed(
        (
          await tx.release.updateMany({
            where: { activeKey: source },
            data: { activeKey: null, withdrawnAt: new Date(), reason: str(b.text, 300) },
          })
        ).count,
      )
    }
    await tx.clinicalEntry.update({
      where: { id: source, version },
      data: { version: { increment: 1 }, status: action === '发布' ? '已出报告' : '报告待出' },
    })
  }
  return { id: source }
}
