import { check, str } from './access'
import { fingerprint } from './portal-key'

// 邮箱按不区分大小写的登录名处理。档案中只保存查重摘要和展示用掩码。
export function emailIdentity(value: unknown) {
  const email = str(value, 254).toLowerCase()
  const [local, domain, ...extra] = email.split('@')
  check(
    local &&
      domain &&
      !extra.length &&
      local.length <= 64 &&
      /^[a-z0-9!#$%&'*+/=?^_{|}~.-]+$/.test(local) &&
      !local.startsWith('.') &&
      !local.endsWith('.') &&
      !local.includes('..') &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain),
    400,
    '请填写有效的邮箱地址',
  )
  return { email, hash: fingerprint('邮箱', email), hint: local[0] + '***@' + domain }
}
const reasons = { register: '注册患者账号', reset: '重置密码', email: '换绑邮箱' }
export function emailPurpose(input: unknown) {
  const purpose = str(input ?? 'register')
  check(Object.hasOwn(reasons, purpose), 400, '验证码用途无效')
  return purpose as keyof typeof reasons
}
export async function sendEmailCode(
  to: ReturnType<typeof emailIdentity>,
  purpose: keyof typeof reasons,
  code: string,
) {
  const key = process.env.HOS_RESEND_API_KEY?.trim(),
    from = process.env.HOS_EMAIL_FROM?.trim()
  if (!key && !from && process.env.NODE_ENV !== 'production') {
    console.info(
      '本地模拟邮件 · ' +
        to.hint +
        ' · ' +
        reasons[purpose] +
        ' · 验证码 ' +
        code +
        '（5 分钟有效）',
    )
    return '模拟邮件验证码已输出到后端终端，5 分钟内有效'
  }
  check(key && from, 503, '邮箱发送服务尚未配置，请联系管理员')
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [to.email],
      subject: '智慧医院 · ' + reasons[purpose] + '验证码',
      text:
        '您正在' +
        reasons[purpose] +
        '，验证码为 ' +
        code +
        '，5 分钟内有效。请勿转发。如非本人操作，请忽略此邮件。',
    }),
  }).catch(() => null)
  check(res?.ok, 503, '邮件发送失败，请稍后重试或联系管理员')
  return '验证码已发送至 ' + to.hint + '，5 分钟内有效'
}
