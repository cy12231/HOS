import { Controller, Inject, Get, Post, Patch, Req } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import type { Request } from 'express'
import { Access, check } from './access'
import {
  accept,
  cancel,
  createEntry,
  entry,
  execute,
  listEntries,
  once,
  resource,
  saveRecord,
  updateTask,
  versions,
  visit,
} from './clinical'

@ApiTags('接诊、病历与护理')
@Controller()
export class ClinicalController {
  constructor(@Inject(Access) private readonly access: Access) {}

  @Post('encounters/:number/start')
  start(@Req() r: Request) {
    return this.access.run(r, '接诊工作台', '开始接诊', async (c) => {
      const v = await visit(c, String(r.params.number))
      return once(c, r, () => accept(c, v, r.body))
    })
  }

  @Get('encounters/:number/records')
  history(@Req() r: Request) {
    return this.access.run(r, '电子病历', '查看病历版本', async (c) =>
      versions(c, await visit(c, String(r.params.number))),
    )
  }

  @Post('encounters/:number/records')
  record(@Req() r: Request) {
    return this.access.run(
      r,
      '电子病历',
      r.body?.submitted === true ? '提交病历' : '保存病历草稿',
      async (c) => {
        const v = await visit(c, String(r.params.number))
        return once(c, r, () => saveRecord(c, v, r.body))
      },
    )
  }

  @Get('clinical/:resource')
  list(@Req() r: Request) {
    const [kind, page] = resource(String(r.params.resource))
    return this.access.run(r, kind === 'ORDER' ? '' : page, '查询' + page, async (c) => {
      if (kind === 'ORDER')
        check(c.can(c.role === 'NURSE' ? '医嘱执行' : '医嘱管理'), 403, '无权查看医嘱')
      return listEntries(c, kind, r.query)
    })
  }

  @Get('orders/pending')
  pending(@Req() r: Request) {
    return this.access.run(r, '医嘱执行', '查询待执行医嘱', (c) =>
      listEntries(c, 'ORDER', { ...r.query, status: '待执行' }),
    )
  }

  @Post('encounters/:number/:resource')
  create(@Req() r: Request) {
    const [kind, page, action] = resource(String(r.params.resource))
    return this.access.run(r, page, action, async (c) => {
      const number = String(r.params.number)
      // 交班后原分工立即结束，重放只返回原提交回执，不重新授予患者可见性。
      if (kind === 'HANDOVER')
        return once(c, r, async () => createEntry(c, await visit(c, number), kind, r.body))
      const v = await visit(c, number)
      return once(c, r, () => createEntry(c, v, kind, r.body))
    })
  }

  @Patch(['orders/:id', 'exam-requests/:id', 'prescriptions/:id'])
  cancel(@Req() r: Request) {
    const [kind, page] = resource(r.path.split('/').filter(Boolean).at(-2)!)
    const action = kind === 'ORDER' ? '停止医嘱' : kind === 'EXAM' ? '撤销申请' : '作废处方'
    return this.access.run(r, page, action, async (c) => {
      const row = await entry(c, kind, String(r.params.id))
      return once(c, r, () => cancel(c, row, kind, r.body))
    })
  }

  @Post('orders/:id/executions')
  execute(@Req() r: Request) {
    return this.access.run(r, '医嘱执行', '登记医嘱执行', async (c) => {
      const row = await entry(c, 'ORDER', String(r.params.id))
      return once(c, r, () => execute(c, row, r.body))
    })
  }

  @Patch('nursing-tasks/:id')
  update(@Req() r: Request) {
    return this.access.run(r, '护理任务', '更新护理任务', async (c) => {
      const row = await entry(c, 'TASK', String(r.params.id))
      return once(c, r, () => updateTask(c, row, r.body))
    })
  }
}
