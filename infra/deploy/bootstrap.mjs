import { PrismaClient } from '@prisma/client'
import { hashPassword } from '../../apps/api/dist/modules/operations/database.js'
import passwordRules from '../../packages/contracts/password.cjs'

const db = new PrismaClient()
try {
  await db.$transaction(
    async (tx) => {
      const roles = await tx.role.findMany()
      if (roles.length !== 5) throw new Error('请先完成角色迁移')
      if (await tx.hospital.count()) return
      if ((await tx.user.count()) || (await tx.policy.count())) throw new Error('初始化状态异常')
      const password = process.env.HOS_INITIAL_PASSWORD
      if (!passwordRules.validPassword(password)) throw new Error('请配置初始管理员密码')
      await tx.hospital.create({ data: { name: '智慧医院', address: '', phone: '', notice: '' } })
      for (const { code: role } of roles) {
        await tx.policy.create({
          data: { role, denied: role === 'CASHIER' ? ['账号激活', '退费确认'] : [] },
        })
      }
      await tx.user.create({
        data: {
          login: '10001',
          name: '系统管理员',
          role: 'SUPER_ADMIN',
          passwordHash: await hashPassword(password),
        },
      })
    },
    { isolationLevel: 'Serializable' },
  )
  console.log('医院初始化检查完成，已有账号和权限保持不变。')
} catch {
  console.error('初始化失败，请检查迁移、已有数据及初始密码配置。')
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
