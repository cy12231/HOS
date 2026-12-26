import { PrismaClient } from '@prisma/client'
import { storage, download } from '../../apps/api/dist/modules/operations/attachments.js'
import { createHash } from 'node:crypto'
const db = new PrismaClient()
// 冷备时服务已停止写入。只保留行数和内容校验值，不输出患者资料或病历。
async function businessState() {
  const result = {}
  for (const table of [
    'patients',
    'patient_accounts',
    'outpatient_slots',
    'registrations',
    'encounters',
    'record_versions',
    'clinical_entries',
    'clinical_releases',
    'billing_orders',
    'payment_events',
    'refund_requests',
    'daily_closings',
    'cashier_windows',
    '_CashWindowToUser',
    'receipt_prints',
    'cashier_shift_templates',
    'cash_window_schedules',
    'cashier_attendance',
    'cashier_shift_requests',
    'cashier_handovers',
    'cashier_shift_closings',
    'report_attachments',
  ]) {
    const [row] = await db.$queryRawUnsafe(
      `SELECT count(*)::text AS total, bit_xor(hashtextextended(to_jsonb(t)::text, 0))::text AS checksum FROM public."${table}" t`,
    )
    result[table] = row
  }
  return result
}
try {
  const { client, bucket } = storage()
  if (!(await client.bucketExists(bucket))) throw new Error('存储桶不存在')
  try {
    await client.getBucketPolicy(bucket)
    throw new Error('存储桶非私有')
  } catch (e) {
    if (e.code !== 'NoSuchBucketPolicy') throw e
  }
  const digest = createHash('sha256')
  let cursor,
    count = 0
  for (;;) {
    const rows = await db.reportAttachment.findMany({
      orderBy: { id: 'asc' },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    if (!rows.length) break
    for (const file of rows) {
      await download(file)
      digest.update(file.id + file.sha256)
      cursor = file.id
      count++
    }
  }
  console.log(
    JSON.stringify({
      attachments: count,
      digest: digest.digest('hex'),
      business: await businessState(),
      audits: await db.audit.count(),
      bills: await db.bill.groupBy({
        by: ['status'],
        orderBy: { status: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
      payments: await db.payment.groupBy({
        by: ['channel'],
        orderBy: { channel: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
      refunds: await db.refund.groupBy({
        by: ['status'],
        orderBy: { status: 'asc' },
        _count: true,
        _sum: { amount: true },
      }),
    }),
  )
} catch {
  console.error('存储桶、报告附件或账务核对失败')
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
