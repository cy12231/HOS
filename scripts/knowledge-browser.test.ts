import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { build } from 'esbuild'
import { testHospital } from './test-hospital'

test('8.2 · 六种身份、目录授权和宽窄屏工作台往返', async (t) => {
  const browser = [
    process.env.HOS_TEST_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium',
  ].find((x) => x && existsSync(x))
  assert.ok(browser, '请设置 HOS_TEST_BROWSER 指向 Chromium 浏览器')
  const bundle = await build({
    entryPoints: ['scripts/knowledge-browser-client.tsx', 'apps/web/src/app/globals.css'],
    outdir: 'browser',
    bundle: true,
    write: false,
    jsx: 'automatic',
    external: ['tailwindcss', '/*.webp'],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const script = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents
  const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents
  const previous = {
    KNOWLEDGE_ENABLED: process.env.KNOWLEDGE_ENABLED,
    KNOWLEDGE_PILOT_DEPARTMENTS: process.env.KNOWLEDGE_PILOT_DEPARTMENTS,
    KNOWLEDGE_PATIENT_ENABLED: process.env.KNOWLEDGE_PATIENT_ENABLED,
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.KNOWLEDGE_PILOT_DEPARTMENTS = ''
  process.env.KNOWLEDGE_PATIENT_ENABLED = '1'
  for (const size of ['1440,930', '390,844'])
    await t.test(size, async (ctx) => {
      const token = randomUUID()
      let release: (() => void) | undefined
      let blockedRequests = 0
      const { db, url } = await testHospital(ctx, (req, res, next) => {
        if (req.path === '/test/patient-bases' && req.method === 'POST') {
          void addPatientBases().then(() => res.sendStatus(204), next)
          return
        }
        // 仅隔离测试服务使用，验证入口不随开放开关消失，重新核验后可进入。
        if (req.path === '/test/close' || req.path === '/test/open') {
          process.env.KNOWLEDGE_ENABLED = req.path === '/test/open' ? '1' : '0'
          return res.status(204).end()
        }
        if (
          process.env.KNOWLEDGE_ENABLED === '0' &&
          req.path.includes('/knowledge/') &&
          !req.path.endsWith('/capabilities')
        )
          blockedRequests++
        if (req.path === '/')
          return res
            .cookie('hos_patient', token, { path: '/api/v1/patient', httpOnly: true })
            .type('html')
            .send(
              '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><body><img hidden src="/wait"><div id="root"></div><script src="/client.js"></script></body></html>',
            )
        if (req.path === '/style.css') return res.type('css').end(css)
        if (req.path === '/client.js') return res.type('js').end(script)
        if (/^\/[\w-]+\.webp$/.test(req.path))
          return res.sendFile(resolve('apps/web/public', req.path.slice(1)))
        if (req.path === '/wait') {
          release = () => res.status(204).end()
          return
        }
        if (req.path === '/done') {
          release?.()
          return res.status(204).end()
        }
        next()
      })
      const { seedOutpatient } = await import('./demo-outpatient')
      const { digest } = await import('../apps/api/src/modules/operations/access')
      await seedOutpatient(db)
      async function addPatientBases() {
        const hospital = await db.hospital.findFirstOrThrow()
        const admin = await db.user.findUniqueOrThrow({ where: { login: '10001' } })
        for (const name of ['挂号指南', '就诊服务', '只读资料']) {
          const actions: ('READ' | 'ASK')[] = name === '只读资料' ? ['READ'] : ['READ', 'ASK']
          await db.knowledgeBase.create({
            data: {
              hospitalId: hospital.id,
              createdBy: admin.id,
              name,
              normalizedName: name,
              active: true,
              type: 'PATIENT_SERVICE',
              permissions: {
                create: actions.map((action) => ({
                  subjectType: 'PATIENT' as const,
                  action,
                  effect: 'ALLOW' as const,
                })),
              },
            },
          })
        }
      }
      const account = await db.portalAccount.findFirstOrThrow()
      await db.portalSession.create({
        data: {
          digest: digest(token),
          patientId: account.patientId,
          version: account.version,
          expiresAt: new Date(Date.now() + 120000),
        },
      })
      const origin = new URL(url).origin
      process.env.HOS_WEB_ORIGIN = origin
      const profile = mkdtempSync(join(tmpdir(), 'hos-kb-browser-'))
      try {
        const { stdout } = await promisify(execFile)(
          browser,
          [
            '--headless',
            '--user-data-dir=' + profile,
            '--window-size=' + size,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-default-apps',
            '--disable-background-networking',
            '--proxy-server=http://127.0.0.1:1',
            '--proxy-bypass-list=127.0.0.1',
            '--disable-quic',
            '--disable-crash-reporter',
            '--metrics-recording-only',
            '--disable-sync',
            '--disable-breakpad',
            '--disable-component-update',
            '--disable-domain-reliability',
            '--disable-extensions',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
            '--disable-gpu',
            '--dump-dom',
            origin + '/',
          ],
          { windowsHide: true, timeout: 50000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' },
        )
        assert.equal(stdout.match(/data-result="([^"]+)"/)?.[1], '通过')
        assert.equal(blockedRequests, 0, '未开放时不应加载知识内容')
      } finally {
        release?.()
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
      }
    })
})
