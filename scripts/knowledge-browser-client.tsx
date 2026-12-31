import { createRoot } from 'react-dom/client'
import Home from '../apps/web/src/app/page'
import Patient from '../apps/web/src/app/patient/page'

async function wait(check: () => unknown, step: string) {
  for (let i = 0; i < 180; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 45))
  }
  throw Error(step + ' ' + (document.querySelector('[role="alert"]')?.textContent ?? ''))
}
const by = (selector: string) => document.querySelector<HTMLButtonElement>(selector)
const click = (name: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('.kb-center button'))
    .find((b) => b.innerText.trim() === name)!
    .click()
async function verify() {
  for (const login of ['10001', '10023', '10021', '10022', '20001', '患者']) {
    await fetch('/test/close', { method: 'POST' })
    const patient = login === '患者'
    if (!patient) {
      const result = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password: '123456' }),
      })
      if (!result.ok) throw Error('模拟登录失败 ' + login)
    }
    history.replaceState(null, '', patient ? '/patient' : '/')
    const root = createRoot(document.getElementById('root')!)
    root.render(patient ? <Patient /> : <Home />)
    await wait(() => by('.topbar .kb-entry + .bell'), '入口位置 ' + login)
    if (login === '10001') {
      by('nav button[title="科室管理"]')!.click()
      await wait(() => by('nav [aria-current]')?.textContent?.includes('科室管理'), '切换职工页')
    }
    const org = by('.org')!.textContent
    const current = by('nav [aria-current]')?.textContent
    const entry = by('[aria-label="医院知识库"]')!
    entry.focus()
    if (entry !== document.activeElement || entry.offsetWidth < 44 || entry.offsetHeight < 44)
      throw Error('入口交互面积')
    entry.click()
    await wait(
      () => by('.kb-access [role=status]')?.textContent?.includes('暂未'),
      '未开放提示 ' + login,
    )
    if (by('.kb-cards,.kb-nav,.kb-detail,.kb-hero')) throw Error('未授权显示知识内容 ' + login)
    await fetch('/test/open', { method: 'POST' })
    click('重新核验')
    await wait(() => by('.kb-heading span'), '读取目录 ' + login)
    if (location.pathname !== (patient ? '/patient/knowledge' : '/knowledge'))
      throw Error('跳转错误')
    const panel = by('.kb-center')!
    if (!panel.contains(document.activeElement) || panel.scrollWidth > panel.clientWidth + 1)
      throw Error('焦点或横向溢出 ' + login)
    if (!!by('.kb-heading .kb-primary') !== ['10001', '10023'].includes(login))
      throw Error('建库权限 ' + login)
    const allowed = ['10001', '10023'].includes(login)
    if (by('.kb-nav')!.textContent!.includes('使用统计') !== allowed)
      throw Error('统计入口权限 ' + login)
    if (allowed) {
      click('使用统计')
      await wait(() => by('.kb-stats-cards'), '加载使用统计')
      click('近7天')
      await wait(() => by('.kb-stats-panel')?.textContent?.includes('近7天'), '统计周期')
      click('阅读')
      await wait(() => by('.kb-stats-panel')?.textContent?.includes('暂无阅读记录'), '阅读趋势')
      if (panel.scrollWidth > panel.clientWidth + 1) throw Error('统计横向溢出')
      click('知识库')
      await wait(() => by('.kb-heading .kb-primary'), '退出使用统计')
    }
    if (login === '10023') {
      click('新建知识库')
      await wait(() => by('.kb-dialog input[name=name]'), '新建表单')
      const input = document.querySelector<HTMLInputElement>('.kb-dialog input[name=name]')!
      input.value = '科室培训'
      input.form!.requestSubmit()
      await wait(() => by('.kb-overview'), '创建知识库')
      click('新增分类')
      await wait(() => by('.kb-dialog input[name=name]'), '分类编辑')
      const category = document.querySelector<HTMLInputElement>('.kb-dialog input[name=name]')!
      category.value = '操作规范'
      category.form!.requestSubmit()
      await wait(() => by('.kb-columns')?.textContent?.includes('操作规范'), '分类保存')
      click('角色授权')
      await wait(() => by('select[aria-label="医生阅读"]'), '读取授权')
      const control = document.querySelector<HTMLSelectElement>('select[aria-label="医生阅读"]')!
      control.value = 'ALLOW'
      control.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(() => control.value === 'ALLOW', '设置阅读')
      const post = document.querySelector<HTMLSelectElement>('select[aria-label="医生投稿"]')!
      post.value = 'ALLOW'
      post.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(() => post.value === 'ALLOW', '设置投稿')
      click('保存')
      await wait(() => by('.kb-overview') && !by('.kb-dialog'), '授权返回')
      click('启用')
      await wait(() => by('.kb-dialog'), '启用确认')
      click('确认启用')
      await wait(() => by('.kb-overview')?.textContent?.includes('已启用'), '启用知识库')
    } else if (login === '10021') {
      await wait(() => by('.kb-cards')?.textContent?.includes('科室培训'), '医生可见')
      click('筛选')
      await wait(
        () => by('select[aria-label="筛选分类"]')?.textContent?.includes('操作规范'),
        '分类筛选',
      )
      if (panel.scrollWidth > panel.clientWidth + 1) throw Error('筛选区域超出屏幕')
      by('.kb-cards button')!.click()
      await wait(() => by('.kd-section .kb-primary'), '进入知识文档')
      click('上传文档')
      await wait(() => by('.kd-drop input'), '文件选择')
      const files = new DataTransfer()
      files.items.add(new File(['窗口导诊说明'], '指南.txt', { type: 'text/plain' }))
      files.items.add(new File(['伪装文档'], '错误.pdf', { type: 'application/pdf' }))
      const input = document.querySelector<HTMLInputElement>('.kd-drop input')!
      input.files = files.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const category = document.querySelector<HTMLSelectElement>(
        '.kd-dialog select[name=categoryId]',
      )!
      category.selectedIndex = 1
      await wait(() => by('.kd-entry'), '上传标题')
      const dialog = by('.kd-dialog')!
      if (dialog.scrollWidth > dialog.clientWidth + 1) throw Error('上传界面超出屏幕')
      click('开始上传')
      await wait(
        () => by('.kd-entry [role=alert]') && dialog.textContent?.includes('已上传 1 / 2'),
        '混合上传',
      )
      click('完成')
      await wait(() => by('.kd-row')?.textContent?.includes('指南'), '查看投稿')
      click('预览')
      await wait(() => by('.kd-page')?.textContent?.includes('窗口导诊说明'), '预览正文')
      by('.kd-dialog button[aria-label="关闭弹窗"]')!.click()
      await wait(() => !by('.kd-dialog'), '退出预览')
      if (panel.scrollWidth > panel.clientWidth + 1) throw Error('文档列表超出屏幕')
    } else if (by('.kb-cards')?.textContent?.includes('科室培训')) throw Error('越权可见 ' + login)
    if (patient) {
      click('智能问答')
      await wait(() => by('.kb-ask-hint'), '等待患者问答空状态')
      const input = document.querySelector<HTMLTextAreaElement>('.kb-ask textarea')!
      const submit = by('.kb-ask button[type=submit]')!
      if (input.disabled || by('.kb-ask select')) throw Error('空目录应可输入且无无效下拉框')
      const question = '如何查询挂号记录？'
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        question,
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await wait(
        () => by('.kb-ask-actions small')?.textContent === question.length + '/1000',
        '输入问题',
      )
      if (!submit.disabled) throw Error('未授权时不应发送')
      const prepared = await fetch('/test/patient-bases', { method: 'POST' })
      if (!prepared.ok) throw Error('准备问答测试库失败')
      click('刷新列表')
      await wait(() => !submit.disabled && by('#kb-ask-source'), '授权后加载问答库')
      const select = document.querySelector<HTMLSelectElement>('#kb-ask-source')!
      if (
        select.disabled ||
        select.options.length !== 2 ||
        select.textContent?.includes('只读资料')
      )
        throw Error('患者问答库过滤错误')
      select.selectedIndex = 1
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(() => select.selectedIndex === 1 && input.value === question, '切换知识库保留问题')
      submit.click()
      await wait(() => by('.kb-ask-answer'), '患者发送问题')
      if (panel.scrollWidth > panel.clientWidth + 1) throw Error('问答页面横向溢出')
    }
    click('返回工作台')
    await wait(() => !by('.kb-center'), '返回工作台 ' + login)
    if (current !== by('nav [aria-current]')?.textContent || org !== by('.org')!.textContent)
      throw Error('返回状态改变')
    root.unmount()
  }
}
verify()
  .then(() => {
    document.body.dataset.result = '通过'
  })
  .catch((error) => {
    document.body.dataset.result = String(error)
  })
  .finally(() => fetch('/done'))
