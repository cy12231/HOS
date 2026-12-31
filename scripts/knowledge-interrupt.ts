import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'
import { consume } from '../apps/api/src/modules/knowledge/tasks'

// 只在随机临时库中模拟消费者抢到任务后进程退出，故意不提交完成状态。
async function interrupt() {
  assert.equal(process.env.NODE_ENV, 'test')
  const url = new URL(process.env.DATABASE_URL!)
  assert.match(url.pathname, /^\/hos_test_[a-f0-9]{20}$/)
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  const db = new PrismaClient()
  await consume(db, process.argv[2]!, async () => process.exit(86))
  await db.$disconnect()
  assert.fail('测试消费者未能领取任务')
}
void interrupt()
