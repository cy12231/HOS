import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'

test('旧 SQLite 演示库保留已有账单，重复升级不创建重复收费', () => {
  const cwd = mkdtempSync(resolve('node_modules/hos-demo-upgrade-'))
  try {
    const dir = join(cwd, 'node_modules/.hos-demo')
    mkdirSync(join(dir, 'client'), { recursive: true })
    mkdirSync(join(cwd, 'packages/database/prisma'), { recursive: true })
    const cli = 'packages/database/prisma-cli.mjs'
    const schema = 'packages/database/prisma/schema.prisma'
    for (const path of [cli, schema]) copyFileSync(path, join(cwd, path))
    const env = { ...process.env, DATABASE_URL: 'file:./local.db' }
    function run(...args) {
      execFileSync(process.execPath, args, { cwd, env })
    }
    run(resolve('scripts/local-database.mjs'), '--test')
    const current = readFileSync(join(dir, 'schema.prisma'), 'utf8')
    const old = current
      .replace(/model ConsultationCharge \{[^}]+\}/, '')
      .split('\n')
      .filter(
        (line) => !/^\s*(consultations?\s|consultationId\s|verifiedReturn\s|snapshot\s)/.test(line),
      )
      .join('\n')
    const pre = join(dir, 'old.prisma')
    writeFileSync(pre, old)
    run(cli, 'db', 'push', '--skip-generate', '--schema', pre)
    const dbFile = join(dir, 'local.db')
    const db = new DatabaseSync(dbFile)
    try {
      db.exec(`INSERT INTO hospitals(id,name,address,phone,notice) VALUES('h','模拟医院','','','');
        INSERT INTO departments(id,code,name,location,hospitalId) VALUES('d','old','测试科室','','h');
        INSERT INTO patients(id,hospitalId,number,name,sex) VALUES('p','h','P1','测试患者','未知');
        INSERT INTO billing_orders(id,number,patientId,departmentId,lines,amount,status) VALUES('b','SF1','p','d','[]',1250,'已缴费');`)
    } finally {
      db.close()
    }
    for (let i = 0; i < 2; i++) run(resolve('scripts/local-database.mjs'))
    const check = new DatabaseSync(dbFile, { readOnly: true })
    try {
      const rows = check
        .prepare('SELECT amount,status,consultationId,verifiedReturn FROM billing_orders')
        .all()
      assert.equal(rows.length, 1)
      assert.deepEqual(
        { ...rows[0] },
        { amount: 1250, status: '已缴费', consultationId: null, verifiedReturn: null },
      )
      assert.deepEqual(check.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      check.close()
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
