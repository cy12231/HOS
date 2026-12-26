import { createRoot } from 'react-dom/client'
import Home from '../apps/web/src/app/page'

const roles: Record<string, Record<string, string>> = {
  '10001': {
    收费窗口: '门诊一号窗口',
    收费窗口排班: '门诊一号窗口',
    在岗监管: '当日暂无已发布班次',
    调班审批: '申请人 / 类型',
    交接班记录: '暂无窗口交接记录',
    窗口运营统计: '运营明细',
    窗口异常监管: '异常明细',
    财务监管: '全院模拟交易',
  },
  '20001': {
    收费工作台: '今日收费笔数',
    我的排班: '本期暂无已发布排班',
    上下班签到: '当日暂无已发布班次',
    调班申请: '申请人 / 类型',
    交接班管理: '暂无窗口交接记录',
    班结: '当天没有已签到班次',
    日结对账: '生成日结预览',
  },
  '10023': { 本科室窗口排班: '门诊一号窗口' },
}
async function waitFor(condition: () => boolean, message: string) {
  for (let n = 0; n < 140; n++) {
    if (condition()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(
    message +
      ' · ' +
      (
        document.querySelector('[role=alert]')?.textContent ??
        document.querySelector('.empty')?.textContent ??
        '未显示目标内容'
      ).slice(0, 90),
  )
}
async function verify() {
  const login = new URLSearchParams(location.search).get('login')!
  const pages = roles[login]!
  createRoot(document.getElementById('root')!).render(<Home />)
  await waitFor(() => !!document.querySelector('input[autocomplete=username]'), '职工登录')
  const inputs = document.querySelectorAll<HTMLInputElement>('form input')
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  for (const [index, text] of [login, '123456'].entries()) {
    const el = inputs[index]!
    setter.call(el, text)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  document.querySelector('form')!.requestSubmit()
  await waitFor(() => !!document.querySelector('nav button'), '工作台登录失败')
  const button = (title: string) =>
    document.querySelector<HTMLButtonElement>('nav button[title="' + title + '"]')
  for (const title of new Set(Object.values(roles).flatMap((x) => Object.keys(x)))) {
    if (!!button(title) !== Object.hasOwn(pages, title)) throw new Error('菜单权限错误 ' + title)
  }
  for (const [name, target] of Object.entries(pages)) {
    button(name)!.click()
    await waitFor(
      () =>
        button(name)?.getAttribute('aria-current') === 'page' &&
        !!document.querySelector('main')?.textContent?.includes(target),
      name,
    )
    if (name === '窗口运营统计') {
      const tab = [...document.querySelectorAll<HTMLButtonElement>('main button')].find(
        (b) => b.innerText === '支付方式',
      )
      tab?.click()
      await waitFor(() => tab?.getAttribute('aria-pressed') === 'true', '支付方式切换')
    }
  }
}
verify()
  .then(() => {
    document.body.dataset.result = '通过'
  })
  .catch((e) => {
    document.body.dataset.result = String(e)
  })
  .finally(() => fetch('/done'))
