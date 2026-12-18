import type { PrismaClient } from '@prisma/client'
function simulationOnly() {
  if (
    process.env.NODE_ENV === 'production' ||
    (process.env.HOS_LOCAL_DEMO !== '1' && process.env.NODE_ENV !== 'test')
  )
    throw new Error('仅供模拟环境使用')
  if (
    process.env.HOS_LOCAL_DEMO !== '1' &&
    !/^\/hos_test_[a-f0-9]{20}$/.test(new URL(process.env.DATABASE_URL!).pathname)
  )
    throw new Error('仅允许隔离联调库')
}
export async function dispense(db: PrismaClient, id: string) {
  simulationOnly()
  await db.$transaction(async (tx) => {
    const e = await tx.clinicalEntry.findFirst({
      where: {
        id,
        kind: 'PRESCRIPTION',
        status: '已开具',
        bill: { status: { in: ['已缴费', '免缴'] } },
      },
      include: { encounter: true },
    })
    if (!e) throw new Error('未找到已结清且待取药的处方')
    await tx.clinicalEntry.update({
      where: { id, version: e.version, status: '已开具' },
      data: { status: '已取药', version: { increment: 1 }, finishedAt: new Date() },
    })
    const actor = '模拟药房'
    await tx.patientEvent.create({
      data: {
        patientId: e.encounter.patientId,
        kind: '取药',
        actor,
        message: '处方已完成模拟取药，请在我的处方查看。',
      },
    })
    await tx.audit.create({
      data: { actor, dept: 'all', action: '模拟药房确认发药', target: id, result: '成功' },
    })
  })
}

// 仅模拟专业系统返回的核验结果。没有给职工、患者增加核验入口。
export async function verifyReturn(
  db: PrismaClient,
  id: string,
  quantities: number[],
  reason: string,
) {
  simulationOnly()
  if (!reason.trim() || reason.length > 180) throw new Error('请填写核验依据，最多 180 字')
  return db.$transaction(
    async (tx) => {
      const bill = await tx.bill.findFirst({
        where: {
          entryId: id,
          status: '已缴费',
          entry: {
            OR: [
              { kind: 'PRESCRIPTION', status: '已取药' },
              { kind: 'EXAM', status: { in: ['报告待出', '已出报告'] } },
              { kind: 'ORDER', status: '已执行' },
            ],
          },
        },
        include: { entry: { select: { kind: true } } },
      })
      if (!bill || bill.verifiedReturn) throw new Error('未找到已收款、已执行且尚未核验的项目')
      const lines = bill.lines as { quantity: number; price: number }[]
      if (
        quantities.length !== lines.length ||
        !quantities.every((q, i) => Number.isSafeInteger(q) && q >= 0 && q <= lines[i]!.quantity) ||
        !quantities.some((q, i) => q > 0 && lines[i]!.price > 0)
      )
        throw new Error('核验数量必须与原单逐项对应且不超出已收数量')
      const actor = bill.entry?.kind === 'PRESCRIPTION' ? '模拟药房' : '模拟执行科室'
      await tx.bill.update({
        where: { id: bill.id, status: '已缴费' },
        data: {
          status: '待退款',
          verifiedReturn: {
            actor,
            quantities,
            reason: reason.trim(),
            time: new Date().toISOString(),
          },
        },
      })
      await tx.audit.create({
        data: {
          actor,
          dept: bill.departmentId,
          action: '模拟退费数量核验',
          target: bill.number,
          result: '成功',
        },
      })
      await tx.patientEvent.create({
        data: {
          actor,
          patientId: bill.patientId,
          kind: '退费',
          message: bill.number + ' 已完成模拟核验，可到收费窗口申请退费。',
        },
      })
    },
    { isolationLevel: 'Serializable' },
  )
}
