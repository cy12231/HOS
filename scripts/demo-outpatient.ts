import type { PrismaClient } from '@prisma/client'
import { fingerprint } from '../apps/api/src/modules/operations/portal-key'
import { hashPassword, localDay, midnight, demo } from '../apps/api/src/modules/operations/database'

// 只向本地 SQLite 演示库补充模拟上游数据，原有工作台没有收款或创建患者账号的权限。
export async function seedOutpatient(db: PrismaClient) {
  if (!demo) throw new Error('仅允许在本地演示库导入模拟挂号')
  const day = localDay()
  const key = 'DEMO' + day.replaceAll('-', '')
  await db.$transaction(async (tx) => {
    const hospital = await tx.hospital.findFirstOrThrow()
    const department = await tx.department.findFirstOrThrow({
      where: { code: 'heart', active: true, clinicEnabled: true, hospitalId: hospital.id },
    })
    const patient = await tx.patient.findFirstOrThrow({
      where: { hospitalId: hospital.id, number: 'P1001' },
    })
    const departmentId = department.id

    if (!(await tx.cashWindow.findUnique({ where: { name: '门诊一号窗口' } }))) {
      const staff = []
      for (const [login, name] of [
        ['20001', '陈悦'],
        ['20002', '李安'],
      ] as const) {
        if (await tx.user.findUnique({ where: { login } })) continue
        const row = await tx.user.create({
          data: {
            login,
            name,
            passwordHash: await hashPassword('123456'),
            role: 'CASHIER',
            members: { create: { departmentId } },
          },
        })
        staff.push({ id: row.id })
      }
      if (staff.length)
        await tx.cashWindow.create({
          data: {
            name: '门诊一号窗口',
            code: 'CK-001',
            location: '门诊一楼',
            serviceHours: '08:00-17:00',
            departmentId,
            staff: { connect: staff },
          },
        })
    }
    const phoneHash = fingerprint('手机', '13800001001')
    const account = await tx.portalAccount.findUnique({ where: { patientId: patient.id } })
    if (
      !account?.passwordHash &&
      account?.active !== false &&
      !(await tx.portalAccount.findUnique({ where: { phoneHash } }))
    ) {
      const data = { phoneHash, phoneTail: '1001', passwordHash: await hashPassword('123456') }
      await tx.portalAccount.upsert({
        where: { patientId: patient.id },
        create: { patientId: patient.id, ...data },
        update: data,
      })
    }
    if (await tx.registration.findUnique({ where: { number: key } })) return
    const doctor = await tx.user.findFirstOrThrow({
      where: {
        login: '10021',
        active: true,
        role: 'DOCTOR',
        members: { some: { departmentId, active: true, granted: true } },
      },
    })
    const doctorId = doctor.id
    const data: [string, string, string, number, string][] = [
      ['SF001', '普通门诊挂号', '挂号费', 1000, '次'],
      ['SF002', '专家门诊挂号', '挂号费', 3000, '次'],
      ['SF003', '血常规', '检验费', 2500, '次'],
      ['SF004', '心电图', '检查费', 3500, '次'],
      ['SF005', '基础护理', '护理费', 2000, '次'],
      ['SF006', '模拟药品（10 片装）', '药品费', 1500, '盒'],
      ['SF007', '模拟检查（免缴）', '检查费', 0, '次'],
    ]
    for (const [code, name, kind, price, unit] of data) {
      await tx.chargeItem.upsert({
        where: { code },
        create: {
          code,
          name,
          kind,
          price,
          unit,
          history: { create: { name, unit, price, version: 1, actor: '演示初始化' } },
        },
        update: {},
      })
    }
    const item = await tx.chargeItem.findFirstOrThrow({
      where: { code: 'SF001', active: true, kind: '挂号费' },
    })
    if (await tx.clinicSlot.count({ where: { day, doctorId, status: { not: '已停诊' } } })) return
    const slot = await tx.clinicSlot.create({
      data: {
        day,
        doctorId,
        departmentId,
        room: '模拟诊室',
        start: '00:00',
        end: '23:59',
        capacity: 12,
        feeName: item.name,
        fee: item.price,
        itemId: item.id,
        status: '已发布',
      },
    })

    const tomorrow = localDay(new Date(Date.now() + 86400000))
    if (!(await tx.clinicSlot.count({ where: { day: tomorrow, doctorId } })))
      await tx.clinicSlot.create({
        data: {
          day: tomorrow,
          doctorId,
          departmentId,
          room: '模拟诊室',
          start: '08:00',
          end: '12:00',
          capacity: 12,
          feeName: item.name,
          fee: item.price,
          itemId: item.id,
          status: '已发布',
        },
      })
    const r = await tx.registration.create({
      data: {
        slotId: slot.id,
        patientId: patient.id,
        number: key,
        activeKey: patient.id + slot.id,
        status: '待就诊',
        expiresAt: new Date(+midnight(day) + 86400000),
      },
    })
    const window = await tx.cashWindow.upsert({
      where: { name: '模拟收费窗口' },
      create: { name: '模拟收费窗口', code: 'CK-DEMO', departmentId },
      update: {},
    })
    const bill = await tx.bill.create({
      data: {
        number: 'SF' + key,
        patientId: patient.id,
        registrationId: r.id,
        amount: item.price,
        lines: [
          { code: item.code, name: item.name, unit: item.unit, quantity: 1, price: item.price },
        ],
        departmentId,
        status: item.price ? '已缴费' : '免缴',
      },
    })
    if (item.price)
      await tx.payment.create({
        data: {
          day,
          kind: '收费',
          billId: bill.id,
          windowName: window.name,
          windowId: window.id,
          actor: '模拟窗口',
          ticket: 'PJ' + key,
          channel: '模拟支付',
          amount: item.price,
        },
      })
    await tx.portalAccount.upsert({
      where: { patientId: patient.id },
      create: { patientId: patient.id },
      update: {},
    })
    await tx.audit.create({
      data: {
        action: '导入门诊模拟挂号',
        actor: '演示初始化',
        dept: department.code,
        target: key,
        result: '成功',
      },
    })
  })
  return key
}
