import type { PrismaClient, RoleCode } from '@prisma/client'
import { hashPassword, localDay, midnight } from './database'

const roles: Record<RoleCode, string> = {
  SUPER_ADMIN: '超级管理员',
  DEPARTMENT_DIRECTOR: '科室主任',
  DOCTOR: '医生',
  NURSE: '护士',
  CASHIER: '收费员',
}
const people: [string, string, RoleCode, string[], number][] = [
  ['10001', '周明远', 'SUPER_ADMIN', [], 0],
  ['10023', '刘建华', 'DEPARTMENT_DIRECTOR', ['heart'], 1],
  ['10021', '林晓雨', 'DOCTOR', ['heart', 'lung'], 2],
  ['10022', '陈思敏', 'NURSE', ['heart'], 3],
  ['10024', '王晨', 'DOCTOR', ['lung'], 4],
  ['10026', '沈悦', 'NURSE', ['heart'], 6],
  ['10027', '徐文博', 'DOCTOR', ['heart'], 7],
  ['10028', '陈宇', 'DOCTOR', ['heart'], 8],
  ['10029', '许曼', 'NURSE', ['heart'], 5],
  ['10030', '周岚', 'NURSE', ['heart'], 6],
  ['10031', '李佳', 'NURSE', ['heart'], 3],
  ['10032', '秦川', 'DEPARTMENT_DIRECTOR', ['lung'], 7],
  ['10033', '许清', 'NURSE', ['lung'], 6],
]
export async function seed(db: PrismaClient, password: string, local: boolean) {
  const hashes = await Promise.all(people.map(() => hashPassword(password)))
  await db.$transaction(
    async (tx) => {
      if (await tx.hospital.count()) return
      for (const [code, displayName] of Object.entries(roles)) {
        const role = code as RoleCode
        if (local) await tx.role.create({ data: { code: role, displayName } })
        await tx.policy.create({
          data: { role, denied: role === 'CASHIER' ? ['账号激活', '退费确认'] : [] },
        })
      }
      const hospital = await tx.hospital.create({
        data: {
          name: '仁和医院',
          address: '滨江路 128 号',
          phone: '010-88886666',
          notice: '请及时核对科室排班与待办事项。',
        },
      })
      const depts: Record<string, string> = {},
        users: Record<string, string> = {}
      for (const [code, name, location] of [
        ['heart', '心内科', '门诊楼 3 层'],
        ['lung', '呼吸内科', '门诊楼 2 层'],
      ] as const) {
        depts[code] = (
          await tx.department.create({ data: { code, name, location, hospitalId: hospital.id } })
        ).id
      }
      const day = localDay()
      const start = midnight(day).getTime()
      for (const [i, [login, name, role, codes, photo]] of people.entries()) {
        users[login] = (
          await tx.user.create({
            data: {
              login,
              name,
              role,
              photo,
              passwordHash: hashes[i]!,
              members: {
                create: codes.map((code) => ({
                  departmentId: depts[code]!,
                  validFrom: new Date(start - 8 * 86400000),
                })),
              },
            },
          })
        ).id
        if (codes[0] === 'heart' && role !== 'DEPARTMENT_DIRECTOR' && login !== '10028') {
          await tx.schedule.create({
            data: {
              userId: users[login]!,
              departmentId: depts.heart!,
              day,
              period: ['早班', '中班', '晚班'][i % 3]!,
            },
          })
        }
      }
      const names = [
        '张明',
        '李芳',
        '孙文海',
        '周敏',
        '吴强',
        '高阳',
        '许宁',
        '郑凯',
        '林静',
        '郭浩',
        '乔安',
        '姚立',
      ]
      const patients: string[] = []
      for (const [i, name] of names.entries()) {
        patients.push(
          (
            await tx.patient.create({
              data: {
                hospitalId: hospital.id,
                number: 'P' + (1001 + i),
                name,
                age: 35 + i,
                sex: i % 2 ? '女' : '男',
              },
            })
          ).id,
        )
      }
      async function visit(
        n: number,
        index: number,
        dept: string,
        doctor: string,
        nurse: string,
        seen: boolean,
        days = 0,
      ) {
        const departmentId = depts[dept]!
        const enc = await tx.encounter.create({
          data: {
            number: String(260001 + n),
            patientId: patients[index]!,
            departmentId,
            doctorId: users[doctor]!,
            startedAt: new Date(start - days * 86400000 + 9 * 3600000 + index * 900000),
            seen,
          },
        })
        await tx.careAssignment.create({
          data: {
            encounterId: enc.id,
            departmentId,
            nurseId: users[nurse]!,
            completed: seen && index % 2 === 0,
          },
        })
      }
      for (let i = 0; i < 11; i++)
        await visit(i, i, 'heart', i < 8 ? '10021' : '10027', i < 9 ? '10022' : '10026', i >= 5)
      await visit(11, 11, 'lung', '10021', '10033', false)
      await visit(12, 0, 'lung', '10024', '10033', true)
      await visit(13, 0, 'heart', '10027', '10026', true)
      for (let i = 1; i <= 6; i++)
        for (let j = 0; j < 1 + (i % 4); j++)
          await visit(20 + i * 10 + j, j, 'heart', '10021', '10022', true, i)
    },
    { timeout: 20000 },
  )
}
