import { passwordError, validPassword } from '../packages/contracts/password.cjs'

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('禁止在生产环境导入示例数据')
  const local = process.argv.includes('--demo')
  process.env.HOS_LOCAL_DEMO = local ? '1' : '0'
  const { openDatabase } = await import('../apps/api/src/modules/operations/database')
  const { seed } = await import('../apps/api/src/modules/operations/fixtures')
  const password = local ? '123456' : process.env.HOS_SEED_PASSWORD
  const db = openDatabase()
  try {
    async function example() {
      if (local) {
        const { seedOutpatient } = await import('./demo-outpatient')
        try {
          await seedOutpatient(db)
        } catch (e) {
          if (process.argv.includes('--outpatient')) throw e
          console.warn('未添加门诊示例，请检查心内科、医生及收费项目。')
          return
        }
        console.log(
          '门诊演示 · 初始收费员 20001、20002，患者 P1001 手机号 13800001001。激活与退费确认请由管理员单独授权。',
        )
      }
    }
    const existing = await db.hospital.count()
    if (existing) {
      if (local)
        await db.$transaction(async (tx) => {
          await tx.role.upsert({
            where: { code: 'CASHIER' },
            create: { code: 'CASHIER', displayName: '收费员' },
            update: {},
          })
          await tx.policy.upsert({
            where: { role: 'CASHIER' },
            create: { role: 'CASHIER', denied: ['账号激活', '退费确认'] },
            update: {},
          })
        })
      await example()
      console.log('已保留原有医院、账号与密码。')
      return
    }
    if ((await db.user.count()) || (await db.policy.count()))
      throw new Error('检测到部分初始化数据，已停止导入以免覆盖，请检查现有账号与授权。')
    if (!validPassword(password))
      throw new Error('请修改 .env 中的 HOS_SEED_PASSWORD，初始' + passwordError)
    await seed(db, password, local)
    await example()
    console.log(
      local
        ? '本地演示账号已就绪。'
        : '已创建开发账号。工号 10001 或 10023，首次密码请查看本机 .env 中的 HOS_SEED_PASSWORD。',
    )
  } finally {
    await db.$disconnect()
  }
}
main().catch((error) => {
  console.error(
    error.name?.startsWith('Prisma')
      ? '无法导入初始数据，请检查数据库连接与迁移结果。'
      : error.message,
  )
  process.exitCode = 1
})
