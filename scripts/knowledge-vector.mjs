import { PrismaClient } from '@prisma/client'
import { pathToFileURL } from 'node:url'

// 只在显式启用向量能力时由迁移账号执行。探针表随事务结束自动清理。
export async function enableVector(db) {
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS vector')
    await tx.$executeRawUnsafe(
      'CREATE TEMP TABLE hos_vector_probe (id integer, value vector(3)) ON COMMIT DROP',
    )
    await tx.$executeRawUnsafe("INSERT INTO hos_vector_probe VALUES (1,'[1,0,0]'),(2,'[0,1,0]')")
    const [row] = await tx.$queryRawUnsafe(
      "SELECT id FROM hos_vector_probe ORDER BY value <-> '[0,1,0]'::vector LIMIT 1",
    )
    if (row?.id !== 2) throw new Error('向量查询校验失败')
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (
    process.env.KNOWLEDGE_VECTOR_ENABLED !== '1' ||
    !process.env.MIGRATION_DATABASE_URL ||
    process.env.HOS_LOCAL_DEMO === '1' ||
    process.env.MIGRATION_DATABASE_URL === process.env.DATABASE_URL
  ) {
    console.error('需启用知识库向量功能并配置 PostgreSQL 迁移账号。')
    process.exitCode = 1
  } else {
    const db = new PrismaClient({ datasourceUrl: process.env.MIGRATION_DATABASE_URL })
    try {
      await enableVector(db)
      console.log('知识库向量扩展及临时读写验证通过')
    } catch {
      console.error('向量验证失败，请在隔离环境核对 pgvector 镜像和迁移账号权限。')
      process.exitCode = 1
    } finally {
      await db.$disconnect()
    }
  }
}
