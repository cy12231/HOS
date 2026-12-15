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
  console.log('四种固定角色及应用账号只读权限验证通过。')
} finally {
  await db.$disconnect()
}
