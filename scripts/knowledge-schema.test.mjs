import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { vector } from '@electric-sql/pglite/vector'
import { businessState, originalTables } from '../infra/deploy/business-state.mjs'
import { checkUpgrade } from './window-release.mjs'

test('8.2 / 8.10 · 内存 PostgreSQL 旧库升级核对、应用账号、目录约束与旧版本写入保护', async () => {
  const db = new PGlite({ extensions: { btree_gist, vector } })
  try {
    await db.exec('CREATE ROLE hos_app')
    const dir = 'packages/database/prisma/migrations'
    const reader = { $queryRawUnsafe: async (sql) => (await db.query(sql)).rows }
    let baseline
    for (const path of readdirSync(dir)
      .filter((x) => /^\d+_/.test(x))
      .sort()) {
      if (path === '202612240001_window_schedule_foundation') {
        const hospitalId = randomUUID()
        const departmentId = randomUUID()
        await db.query(
          `INSERT INTO hospitals (id,name,address,phone,notice) VALUES ($1,'升级测试医院','','','')`,
          [hospitalId],
        )
        await db.query(
          `INSERT INTO departments (id,code,name,location,"hospitalId")
           VALUES ($1,'upgrade','测试科室','一楼',$2)`,
          [departmentId, hospitalId],
        )
        await db.query(
          `INSERT INTO patients (id,"hospitalId",number,name,sex,age)
           VALUES ($1,$2,'TEST-001','模拟患者','女',30)`,
          [randomUUID(), hospitalId],
        )
        await db.query(
          `INSERT INTO cashier_windows (id,name,"departmentId") VALUES ($1,'模拟窗口',$2)`,
          [randomUUID(), departmentId],
        )
        await db.exec('SET ROLE hos_app')
        baseline = await businessState(reader, true)
        assert.deepEqual(Object.keys(baseline), originalTables)
        assert.equal(baseline.patients.total, '1')
        assert.equal(baseline.cashier_windows.total, '1')
        await db.exec('RESET ROLE')
      }
      if (path === '202612280002_knowledge_index')
        await db.exec('CREATE EXTENSION IF NOT EXISTS vector')
      await db.exec(readFileSync(dir + '/' + path + '/migration.sql', 'utf8'))
    }
    const legacy = { attachments: 0, digest: 'empty', audits: 0, bills: [], payments: [], refunds: [] }
    await db.exec('SET ROLE hos_app')
    const business = await businessState(reader)
    checkUpgrade(legacy, { ...legacy, business }, baseline)
    assert.notEqual(baseline.cashier_windows.checksum, business.cashier_windows.checksum)
    assert.deepEqual(baseline.patients, business.patients)
    assert.deepEqual(await businessState(reader, true), business)
    await db.exec('RESET ROLE')

    const grants = readFileSync('infra/deploy/knowledge-worker.sql', 'utf8')
      .split('\\endif')[1]
      .replace('DATABASE hos ', 'DATABASE postgres ')
    await db.exec('CREATE ROLE hos_knowledge_worker LOGIN; BEGIN;' + grants)
    // 同步统计信息后，模拟先扫描 pg_class 再连接 pg_namespace 的执行计划。
    await db.exec('ANALYZE; BEGIN; SET LOCAL enable_nestloop=off;' + grants)
    await db.exec('GRANT SELECT ON patients TO hos_knowledge_worker')
    await assert.rejects(db.exec('BEGIN;' + grants), /知识库任务账号权限异常/)
    await db.exec('ROLLBACK; REVOKE SELECT ON patients FROM hos_knowledge_worker')
    const [rights] = (
      await db.query(`SELECT
      has_column_privilege('hos_app','knowledge_document_versions','publishedAt','UPDATE') AS publish,
      has_table_privilege('hos_app','knowledge_favorites','DELETE') AS unfavorite,
      has_table_privilege('hos_knowledge_worker','knowledge_chunks','INSERT') AS index,
      has_table_privilege('hos_knowledge_worker','patients','SELECT') AS patients,
      has_column_privilege('hos_knowledge_worker','knowledge_document_versions','reviewState','UPDATE') AS review`)
    ).rows
    assert.deepEqual(rights, {
      publish: true,
      unfavorite: true,
      index: true,
      patients: false,
      review: false,
    })
    const hospital = randomUUID(),
      department = randomUUID(),
      user = randomUUID()
    const base = randomUUID(),
      category = randomUUID(),
      tag = randomUUID()
    await db.query(
      `INSERT INTO hospitals (id,name,address,phone,notice)
      VALUES ($1,'模拟医院','模拟地址','000','')`,
      [hospital],
    )
    await db.query(
      `INSERT INTO departments (id,code,name,location,"hospitalId")
      VALUES ($1,'heart','心内科','一楼',$2)`,
      [department, hospital],
    )
    await db.query(
      `INSERT INTO users (id,login,"passwordHash",name,role,active)
      VALUES ($1,'10023','disabled','模拟主任','DEPARTMENT_DIRECTOR',false)`,
      [user],
    )
    await db.exec('SET ROLE hos_app')
    await db.query(
      `INSERT INTO knowledge_bases
      (id,"hospitalId","departmentId",type,name,"normalizedName","createdBy","updatedAt")
      VALUES ($1,$2,$3,'DEPARTMENT','制度','制度',$4,now())`,
      [base, hospital, department, user],
    )
    await assert.rejects(
      db.query(
        `UPDATE knowledge_bases SET type='PATIENT_SERVICE'
      WHERE id=$1`,
        [base],
      ),
      /归属和模板不可变更/,
    )
    await assert.rejects(
      db.query(
        `INSERT INTO knowledge_permissions
      (id,"baseId","subjectType",action,effect)
      VALUES (gen_random_uuid(),$1,'PATIENT','READ','ALLOW')`,
        [base],
      ),
      /授权范围/,
    )
    await db.query(
      `INSERT INTO knowledge_permissions
      (id,"baseId","subjectType","roleCode","departmentId",action,effect)
      VALUES (gen_random_uuid(),$1,'STAFF','DOCTOR',$2,'READ','ALLOW')`,
      [base, department],
    )
    const addCategory = `INSERT INTO knowledge_categories (id,"baseId",name) VALUES ($1,$2,'科内培训')`
    await db.query(addCategory, [category, base])
    await assert.rejects(db.query(addCategory, [randomUUID(), base]), { code: '23505' })
    await db.query(
      `INSERT INTO knowledge_tags (id,"baseId",name,"normalizedName")
      VALUES ($1,$2,'培训','培训')`,
      [tag, base],
    )
    await db.query(`INSERT INTO knowledge_base_tags ("baseId","tagId") VALUES ($1,$2)`, [base, tag])
    await db.query('DELETE FROM knowledge_tags WHERE id=$1', [tag])
    assert.equal((await db.query('SELECT * FROM knowledge_base_tags')).rows.length, 0)
    const activate = `UPDATE knowledge_bases SET active=true, version=version+1,
      "accessVersion"="accessVersion"+1 WHERE id=$1 AND version=1 RETURNING version`
    assert.equal((await db.query(activate, [base])).rows[0].version, 2)
    assert.equal((await db.query(activate, [base])).rows.length, 0)
    const doc = randomUUID(),
      file = randomUUID()
    await db.query(
      `INSERT INTO knowledge_documents(id,"baseId","categoryId",title,"createdBy","updatedAt")
      VALUES ($1,$2,$3,'院内规范',$4,now())`,
      [doc, base, category, user],
    )
    const insert = `INSERT INTO knowledge_document_versions(id,"documentId",revision,"objectKey",mime,extension,bytes,sha256,"previewHash","createdBy")
      VALUES ($1,$2,1,$3,'text/plain','txt',10,repeat('a',64),repeat('b',64),$4)`
    await db.query(insert, [file, doc, 'original', user])
    await assert.rejects(db.query(insert, [randomUUID(), doc, 'duplicate', user]), {
      code: '23505',
    })
    await assert.rejects(db.query(`UPDATE knowledge_document_versions SET "objectKey"='altered'`), {
      code: '42501',
    })
    await assert.rejects(db.query(`DELETE FROM knowledge_documents WHERE id=$1`, [doc]), {
      code: '42501',
    })
    await db.query(
      `UPDATE knowledge_documents SET "deletedAt"=now(),version=version+1 WHERE id=$1`,
      [doc],
    )
    await assert.rejects(
      db.query(`UPDATE knowledge_documents SET "currentVersionId"=$1 WHERE id=$2`, [file, doc]),
      { code: '23514' },
    )
    await assert.rejects(db.query('DELETE FROM knowledge_bases WHERE id=$1', [base]), {
      code: '42501',
    })
    const usage = `INSERT INTO knowledge_usage_events(id,"hospitalId","baseIds","requestId",purpose,result,"durationMs")
      VALUES ($1,$2,$3,$4,'SEARCH','MISS',10)`
    const params = [hospital, JSON.stringify([base]), randomUUID()]
    await db.query(usage, [randomUUID(), ...params])
    await assert.rejects(db.query(usage, [randomUUID(), ...params]), { code: '23505' })
    await assert.rejects(db.query('DELETE FROM knowledge_usage_events'), { code: '42501' })
    await assert.rejects(db.query('UPDATE knowledge_usage_events SET attempt=2'), { code: '42501' })
  } finally {
    await db.close()
  }
})
