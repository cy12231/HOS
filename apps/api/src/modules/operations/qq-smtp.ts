import { randomUUID } from 'node:crypto'
import tls from 'node:tls'
import { Problem } from './problem'

const encode = (s: string) => Buffer.from(s, 'utf8').toString('base64')

// 仅向固定的 QQ 邮箱服务器发送纯文本验证码，不接受来自请求的服务器、命令或邮件头。
export async function sendQqMail(
  from: string,
  authorization: string,
  to: string,
  subject: string,
  text: string,
) {
  const host = 'smtp.qq.com'
  const socket = tls.connect({
    host,
    port: 465,
    servername: host,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
  })
  const timeout = setTimeout(() => socket.destroy(new Error('邮件服务器响应超时')), 12000)
  try {
    const message = [
      'From: <' + from + '>',
      'To: <' + to + '>',
      'Subject: =?UTF-8?B?' + encode(subject) + '?=',
      'Date: ' + new Date().toUTCString(),
      'Message-ID: <' + randomUUID() + '@qq.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      encode(text)
        .match(/.{1,76}/g)
        ?.join('\r\n'),
      '.',
    ].join('\r\n')
    const steps: [number, string][] = [
      [220, 'EHLO localhost'],
      [250, 'AUTH LOGIN'],
      [334, encode(from)],
      [334, encode(authorization)],
      [235, 'MAIL FROM:<' + from + '>'],
      [250, 'RCPT TO:<' + to + '>'],
      [250, 'DATA'],
      [354, message],
      [250, 'QUIT'],
    ]
    let buffer = '',
      step = 0
    // 一行应答可能跨多个数据包，多行应答的最后一行才触发下一条命令。
    for await (const chunk of socket) {
      buffer += chunk.toString('utf8')
      if (buffer.length > 16384) break
      let end
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const [expected, command] = steps[step]!
        if (line.slice(0, 3) !== String(expected)) throw new Error()
        if (line[3] === '-') continue
        if (line.length > 3 && line[3] !== ' ') throw new Error()
        socket.write(command + '\r\n')
        if (++step === steps.length) return
      }
    }
    throw new Error()
  } catch {
    // 不将服务端原始应答、授权码或收件地址带入接口错误或日志。
    throw new Problem('邮件发送失败，请稍后重试或联系管理员', 503)
  } finally {
    clearTimeout(timeout)
    socket.destroy()
  }
}
