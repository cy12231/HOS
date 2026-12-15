import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'

const db = new PrismaClient()
try {
  const roles = await db.role.findMany()
  assert.deepEqual(Object.fromEntries(roles.map((role) => [role.code, role.displayName])), {
    SUPER_ADMIN: '超级管理员',
    DEPARTMENT_DIRECTOR: '科室主任',
    DOCTOR: '医生',
    NURSE: '护士',
  })
  const [access] = await db.$queryRaw`
    SELECT has_table_privilege(current_user, 'roles', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writable
  `
  assert.equal(access.writable, false, '应用账号不得修改角色表')
  const [hospitals, policies, admins] = await Promise.all([
    db.hospital.count(),
    db.policy.count(),
    db.user.count({ where: { active: true, role: 'SUPER_ADMIN' } }),
  ])
  assert.ok(hospitals > 0, '医院信息尚未初始化')
  assert.equal(policies, 4, '四类角色权限配置不完整')
  assert.ok(admins > 0, '缺少启用的管理员账号')
  await db.session.count()
  console.log('数据库连接、业务表、角色、权限与管理员账号验证通过。')
} catch (error) {
  console.error(
    error.name === 'AssertionError'
      ? error.message
      : '无法读取 HOS 数据库，请检查连接、账号权限和迁移状态。',
  )
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
