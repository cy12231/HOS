import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite/vector'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { enableVector } from './knowledge-vector.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

test('8.1 隔离 PostgreSQL 迁移、向量扩展、重复初始化与临时表清理', async () => {
  const db = new PGlite({ extensions: { vector, btree_gist } })
  try {
    await db.exec('CREATE ROLE hos_app')
    const dir = 'packages/database/prisma/migrations'
    const paths = readdirSync(dir)
      .filter((x) => /^\d+_/.test(x))
      .sort()
    for (const path of paths) {
      const migration = readFileSync(dir + '/' + path + '/migration.sql', 'utf8')
      if (path === '202612280002_knowledge_index')
        await db.exec('CREATE EXTENSION IF NOT EXISTS vector')
      if (path === '202612260001_knowledge_foundation') {
        // 先在内存库回滚整批 DDL，确认失败重试不会留下半套表。
        assert.match(migration, /COMMIT;\s*$/)
        await db.exec(migration.replace(/COMMIT;\s*$/, 'ROLLBACK;'))
        const result = await db.query(
          "SELECT to_regclass('knowledge_bases') AS kb, to_regclass('cashier_windows') AS windows",
        )
        assert.equal(result.rows[0].kb, null)
        assert.ok(result.rows[0].windows)
      }
      await db.exec(migration)
    }
    const adapter = {
      $transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            $executeRawUnsafe: (q) => tx.exec(q),
            $queryRawUnsafe: async (q) => (await tx.query(q)).rows,
          }),
        ),
    }
    await enableVector(adapter)
    await enableVector(adapter)
    const {
      rows: [row],
    } = await db.query(
      "SELECT extversion, to_regclass('hos_vector_probe') AS probe, (SELECT count(*)::int FROM knowledge_bases) AS bases FROM pg_extension WHERE extname = 'vector'",
    )
    assert.ok(row.extversion)
    assert.equal(row.probe, null)
    assert.equal(row.bases, 0)
    console.log('已在隔离 PostgreSQL 中应用', paths.length, '个迁移，向量扩展版本', row.extversion)
  } finally {
    await db.close()
  }
})
