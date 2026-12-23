import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { parseEnv } from 'node:util'

async function main() {
  const dev = process.argv[2] === '--dev'
  if (process.argv.length > (dev ? 3 : 2) || !process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('请在交互终端运行 npm run mail:qq，切勿将授权码写入命令行。')
  const file = dev ? '.env' : 'infra/deploy/private/release.env'
  if (!existsSync(file))
    throw new Error('请先运行 ' + (dev ? 'npm run env:init' : 'npm run deploy:init'))
  const source = readFileSync(file, 'utf8')
  if (parseEnv(source).HOS_RESEND_API_KEY)
    throw new Error('当前已启用 Resend，请先清空对应密钥后再切换。')
  console.log(
    '即将配置' + (dev ? '开发版' : '部署版') + '的 QQ 发件邮箱。请使用开启 SMTP 后生成的授权码。',
  )
  let hidden = false
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) process.stdout.write(chunk)
      done()
    },
  })
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  try {
    const from = (await rl.question('请输入完整 QQ 邮箱地址 > ')).trim().toLowerCase()
    if (!/^[a-z0-9._-]+@qq\.com$/.test(from)) throw new Error('请填写有效的 QQ 邮箱地址。')
    process.stdout.write('请输入 16 位 SMTP 授权码（输入隐藏） > ')
    hidden = true
    const code = (await rl.question('')).trim()
    console.log()
    if (!/^[a-z0-9]{16}$/i.test(code)) throw new Error('请检查 16 位授权码，未保存配置。')
    const pairs = { HOS_EMAIL_FROM: from, HOS_QQ_SMTP_CODE: code }
    let result = source
    for (const [key, value] of Object.entries(pairs)) {
      const pattern = new RegExp('^' + key + '[ \\t]*=.*$', 'm')
      if (pattern.test(result)) result = result.replace(pattern, key + '=' + value)
      else result += '\n' + key + '=' + value + '\n'
    }
    const updated = parseEnv(result)
    if (
      Object.entries(pairs).some(([key, value]) => updated[key] !== value) ||
      readFileSync(file, 'utf8') !== source
    )
      throw new Error('配置文件存在重复项或已被修改，请检查后重试。')
    writeFileSync(file, result)
    console.log(
      '发件邮箱配置已保存，尚未投递邮件。' +
        (dev ? '请重新启动 npm run dev。' : '请执行 npm run deploy:up 更新容器。'),
    )
  } finally {
    rl.close()
  }
}

main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
