import { dispense, verifyReturn } from './simulated-pharmacy'
// 只模拟药房系统的回执，收费窗口和患者端都没有发药权限。
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('仅限本地演示')
  process.env.HOS_LOCAL_DEMO = '1'
  const verify = process.argv[2] === '--verify-return'
  const [id, counts, reason] = process.argv.slice(verify ? 3 : 2)
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error('请输入有效的处方、检查或医嘱编号')
  const { openDatabase } = await import('../apps/api/src/modules/operations/database')
  const db = openDatabase()
  try {
    if (verify) {
      const data = counts ?? ''
      if (!/^\d+(,\d+)*$/.test(data)) throw new Error('请按原单顺序输入各项数量，以英文逗号分隔')
      await verifyReturn(db, id, data.split(',').map(Number), reason ?? '')
      console.log('已模拟核验可退数量，需由窗口申请和另一人复核')
      return
    }
    await dispense(db, id)
    console.log('已模拟整张处方发药')
  } finally {
    await db.$disconnect()
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
