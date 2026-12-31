import { PrismaClient } from '@prisma/client'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { seed } from '../apps/api/src/modules/operations/fixtures'
import { knowledgeStorage, ensurePrivate } from '../apps/api/src/modules/knowledge/storage'
import { scheduleProbe, knowledgeQueue } from '../apps/api/src/modules/knowledge/tasks'

export async function upgradeKnowledge(owner: PrismaClient, upgrade: () => void) {
  await seed(owner, '123456', false)
  const visit = await owner.encounter.findFirstOrThrow({ where: { seen: true } })
  await owner.recordVersion.create({
    data: {
      encounterId: visit.id,
      authorId: visit.doctorId,
      version: 1,
      submitted: true,
      complaint: '测试',
      present: '测试',
      past: '无',
      allergies: '无',
      diagnosis: '测试',
      note: '模拟病历',
      reason: '初始化',
    },
  })
  const desk = await owner.cashWindow.create({
    data: {
      name: '测试窗口',
      departmentId: visit.departmentId,
      staff: {
        create: {
          name: '模拟收费员',
          login: '20001',
          role: 'CASHIER',
          passwordHash: 'disabled',
          active: false,
        },
      },
    },
  })
  const charge = await owner.consultationCharge.create({
    data: {
      encounter: { connect: { id: visit.id } },
      author: { connect: { id: visit.doctorId } },
      quantity: 1,
      item: {
        create: { code: 'TEST01', name: '模拟诊疗', kind: '诊疗费', price: 1000, unit: '次' },
      },
    },
  })
  await owner.bill.create({
    data: {
      consultationId: charge.id,
      number: 'TEST01',
      patientId: visit.patientId,
      departmentId: visit.departmentId,
      lines: [],
      amount: 1000,
      status: '已缴费',
      payments: {
        create: {
          ticket: 'TEST01',
          kind: '收费',
          actor: '模拟收费员',
          windowId: desk.id,
          windowName: desk.name,
          day: '2026-12-26',
          channel: '模拟支付',
          amount: 1000,
        },
      },
    },
  })
  const baseline = async () =>
    Promise.all([
      owner.user.findMany({
        select: { id: true, login: true, role: true, active: true },
        orderBy: { id: 'asc' },
      }),
      owner.role.findMany({ orderBy: { code: 'asc' } }),
      owner.patient.count(),
      owner.encounter.count(),
      owner.cashWindow.findMany({ include: { staff: { select: { id: true } } } }),
      owner.recordVersion.findMany(),
      owner.bill.findMany({ include: { payments: true } }),
    ])
  const counts = await baseline()
  assert.ok(counts[0].length > 0)
  upgrade()
  assert.deepEqual(await baseline(), counts)
  const db = new PrismaClient()
  try {
    const { id: hospitalId } = await db.hospital.findFirstOrThrow()
    const { id: createdBy } = await db.user.findFirstOrThrow()
    const data = {
      hospitalId,
      createdBy,
      name: '隔离验收',
      normalizedName: '隔离验收',
      type: 'HOSPITAL' as const,
    }
    const base = await db.knowledgeBase.create({ data })
    assert.equal(base.active, false)
    await assert.rejects(db.knowledgeBase.create({ data }), { code: 'P2002' })
    const foreign = await owner.hospital.create({
      data: {
        name: '外院',
        address: '模拟',
        phone: '000',
        notice: '',
        departments: { create: { code: 'foreign', name: '外科', location: '门诊' } },
      },
      include: { departments: true },
    })
    await assert.rejects(
      db.knowledgeBase.create({ data: { ...data, departmentId: foreign.departments[0]!.id } }),
      /禁止跨院/,
    )
    await assert.rejects(
      db.knowledgePermission.create({
        data: { baseId: base.id, subjectType: 'PATIENT', action: 'READ', effect: 'ALLOW' },
      }),
      /授权范围/,
    )
    const rule = {
      baseId: base.id,
      subjectType: 'STAFF',
      roleCode: 'DOCTOR',
      action: 'READ',
      effect: 'ALLOW',
    } as const
    await db.knowledgePermission.create({ data: rule })
    await assert.rejects(db.knowledgePermission.create({ data: rule }), { code: 'P2002' })
    const [{ allowed }] = await db.$queryRaw<
      { allowed: boolean }[]
    >`SELECT has_table_privilege(current_user, 'knowledge_tasks', 'TRUNCATE, DELETE') as allowed`
    assert.equal(allowed, false)
    console.log('旧库升级、数据对照、范围约束与应用账号授权通过')
    if (process.env.KNOWLEDGE_VECTOR_ENABLED === '1') {
      const { enableVector } = await import('./knowledge-vector.mjs')
      await enableVector(owner)
    }
    if (process.execArgv.includes('--test-name-pattern=8.1') || process.env.HOS_TEST_REDIS === '1')
      await infrastructure(db, hospitalId)
    assert.deepEqual(await baseline(), counts)
  } finally {
    await db.$disconnect()
  }
}

async function infrastructure(db: PrismaClient, hospitalId: string) {
  assert.match(new URL(process.env.DATABASE_URL!).pathname, /^\/hos_test_[a-f0-9]{20}$/)
  for (const endpoint of [process.env.REDIS_URL, process.env.MINIO_ENDPOINT]) {
    assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint!).hostname))
  }
  const bucket = 'hos-knowledge-' + randomBytes(8).toString('hex')
  const env = {
    ...process.env,
    KNOWLEDGE_BUCKET: bucket,
    KNOWLEDGE_ACCESS_KEY: process.env.MINIO_ROOT_USER,
    KNOWLEDGE_SECRET_KEY: process.env.MINIO_ROOT_PASSWORD,
  }
  const store = knowledgeStorage(env)
  const { client } = store
  await client.makeBucket(bucket)
  try {
    await ensurePrivate(store)
    await client.putObject(bucket, 'test', 'test')
    try {
      const response = await fetch(new URL('/' + bucket + '/test', env.MINIO_ENDPOINT), {
        redirect: 'error',
      })
      assert.equal(response.status, 403)
    } finally {
      await client.removeObject(bucket, 'test')
    }
    const jobs = knowledgeQueue(db, env)
    try {
      const id = randomUUID()
      const task = await scheduleProbe(db, hospitalId, id)
      assert.equal((await scheduleProbe(db, hospitalId, id)).id, task.id)
      const expired = await scheduleProbe(db, hospitalId, randomUUID())
      const crash = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'scripts/knowledge-interrupt.ts', expired.id],
        {
          timeout: 15000,
          stdio: 'inherit',
        },
      )
      assert.equal(crash.status, 86)
      const held = await db.knowledgeTask.findUniqueOrThrow({ where: { id: expired.id } })
      assert.equal(held.status, 'RUNNING')
      assert.equal(held.attempts, 1)
      // 只推进隔离测试记录的租约，避免真实等待一分钟。
      await db.knowledgeTask.update({
        where: { id: expired.id },
        data: { leaseUntil: new Date(0) },
      })
      await Promise.all([jobs.dispatch(), jobs.dispatch()])
      for (let i = 0; i < 80; i++) {
        if ((await db.knowledgeTask.count({ where: { status: 'SUCCEEDED' } })) === 2) break
        await delay(150)
      }
      const rows = await db.knowledgeTask.findMany({ orderBy: { attempts: 'asc' } })
      assert.deepEqual(
        rows.map((r) => [r.attempts, r.status, r.progress]),
        [
          [1, 'SUCCEEDED', 100],
          [2, 'SUCCEEDED', 100],
        ],
      )
      assert.equal(await jobs.dispatch(), 0)
      console.log('MinIO 匿名拒绝、私有读写、Redis 投递去重及 Worker 租约恢复通过')
    } finally {
      try {
        await jobs.queue.obliterate({ force: true })
      } finally {
        await jobs.close()
      }
    }
  } finally {
    await client.removeBucket(bucket)
  }
}
