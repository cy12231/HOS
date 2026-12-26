import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { testHospital } from './test-hospital'

test('7.9 浏览器联调 · 使用隔离接口验证管理员、收费员及科室主任页面', async (t) => {
  const browser = [
    process.env.HOS_TEST_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].find((x) => x && existsSync(x))
  assert.ok(browser, '请通过 HOS_TEST_BROWSER 指定可用的 Chromium 浏览器')
  const bundle = await build({
    entryPoints: ['scripts/window-browser-client.tsx', 'apps/web/src/app/globals.css'],
    outdir: 'browser',
    bundle: true,
    write: false,
    jsx: 'automatic',
    external: ['tailwindcss', '/*.webp'],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const script = bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.contents
  const css = bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.contents
  // 浏览器等待页面检查完成再导出 DOM。测试资源只提供给本机临时服务。
  let release: (() => void) | undefined
  const { url, db } = await testHospital(t, (req, res, next) => {
    if (req.path === '/')
      return res
        .type('html')
        .send(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/style.css"><body><img hidden src="/wait"><div id="root"></div><script src="/client.js"></script></body></html>',
        )
    if (req.path === '/client.js') return res.type('js').end(script)
    if (req.path === '/style.css') return res.type('css').end(css)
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
  await seedOutpatient(db)
  const origin = new URL(url).origin
  process.env.HOS_WEB_ORIGIN = origin
  for (const login of ['10001', '20001', '10023']) {
    await t.test('工号 ' + login, async () => {
      const profile = mkdtempSync(join(tmpdir(), 'hos-browser-'))
      try {
        const { stdout } = await promisify(execFile)(
          browser,
          [
            '--headless',
            '--user-data-dir=' + profile,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-default-apps',
            '--disable-background-networking',
            '--disable-sync',
            '--disable-breakpad',
            '--disable-component-update',
            '--disable-domain-reliability',
            '--disable-extensions',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
            '--disable-gpu',
            '--dump-dom',
            origin + '/?login=' + login,
          ],
          { windowsHide: true, timeout: 40000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' },
        )
        assert.ok(
          stdout.includes('data-result="通过"'),
          stdout.match(/data-result="([^"]+)"/)?.[1] ?? '浏览器未完成检查',
        )
      } finally {
        rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
      }
    })
  }
})
