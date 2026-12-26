import { consultationList, confirmCharge, cancelCharge } from './consultation'
import { Controller, Get, Post, Inject, Req } from '@nestjs/common'
import type { Request } from 'express'
import { Access, check, fields, found, str, valid, ver } from './access'
import { once } from './clinical'
import * as op from './outpatient'
import * as flow from './queue'
import { windows, setWindow, windowShifts } from './window-management'
import { attendance, punch, releaseShiftClaims } from './window-attendance'
import * as calendar from './window-calendar'
import * as handover from './window-handover'
import * as shiftRequests from './window-request'
import { windowOperations } from './window-operations'
import { setWindowControl } from './window-schedule'

@Controller('outpatient')
export class OutpatientController {
  constructor(@Inject(Access) private readonly access: Access) {}
  @Get('diagnoses') diagnoses(@Req() r: Request) {
    return this.access.run(r, '诊断管理', '查询本人诊断', async (c) => {
      op.requirePage(c, '电子病历')
      const rows = await c.tx.encounter.findMany({
        where: {
          doctorId: c.uid,
          departmentId: c.departmentId,
          cancelledAt: null,
          seen: true,
          recordVersion: { gt: 0 },
        },
        take: 100,
        orderBy: { startedAt: 'desc' },
        select: {
          number: true,
          id: true,
          patient: { select: { name: true } },
          revisions: {
            orderBy: { version: 'desc' },
            take: 1,
            select: { version: true, submitted: true, diagnosis: true },
          },
        },
      })
      return rows.map((e) => ({
        id: e.id,
        number: e.number,
        patient: e.patient.name,
        ...e.revisions[0],
      }))
    })
  }
  @Post('consultations') consultations(@Req() r: Request) {
    return this.access.run(r, '接诊工作台', '查询诊疗费', (c) =>
      consultationList(c, str(r.body?.number)),
    )
  }
  @Get('catalog') catalog(@Req() r: Request) {
    return this.access.run(r, '', '查看有效价目', (c) => op.catalog(c, this.access.shared))
  }
  @Get('summary') summary(@Req() r: Request) {
    return this.access.run(r, '系统概览', '门诊概览', op.overview)
  }
  @Get('finance') finance(@Req() r: Request) {
    return this.access.run(r, '财务监管', '财务监管查询', (c) => op.finance(c, r.query))
  }
  @Get('window-statistics') windowStatistics(@Req() r: Request) {
    return this.access.run(r, '窗口运营统计', '查询窗口运营统计', (c) =>
      windowOperations(c, r.query, false),
    )
  }
  @Get('window-alerts') windowAlerts(@Req() r: Request) {
    return this.access.run(r, '窗口异常监管', '查询窗口运营异常', (c) =>
      windowOperations(c, r.query, true),
    )
  }
  @Get('windows') windows(@Req() r: Request) {
    return this.access.run(r, '收费窗口', '查看收费窗口', windows)
  }
  @Get('window-attendance') attendance(@Req() r: Request) {
    return this.access.run(r, '', '查看窗口考勤', (c) => attendance(c, r.query))
  }
  @Get('window-requests') requests(@Req() r: Request) {
    return this.access.run(r, '', '查询窗口调班申请', (c) => shiftRequests.requests(c, r.query))
  }
  @Get('window-request-options') requestOptions(@Req() r: Request) {
    return this.access.run(r, '调班申请', '查看可调整班次', (c) =>
      shiftRequests.options(c, r.query),
    )
  }
  @Get('window-closings') closings(@Req() r: Request) {
    return this.access.run(r, '班结', '查询本人班结', (c) => handover.closings(c, r.query))
  }
  @Get('window-closing') closing(@Req() r: Request) {
    return this.access.run(r, '班结', '核对本人班结单', (c) => handover.preview(c, r.query))
  }
  @Get('window-handovers') handovers(@Req() r: Request) {
    return this.access.run(r, '', '查询窗口交接记录', (c) => handover.handovers(c, r.query))
  }
  @Get('window-calendar') calendar(@Req() r: Request) {
    return this.access.run(r, '', '查询收费窗口排班', (c) => calendar.calendar(c, r.query))
  }
  @Get('window-shifts') windowShifts(@Req() r: Request) {
    return this.access.run(r, '收费窗口', '查看窗口排班', (c) => windowShifts(c, r.query))
  }
  @Get('slots') slots(@Req() r: Request) {
    return this.access.run(r, '', '查看门诊出诊', (c) => op.slots(c, r.query))
  }
  @Get('exams') exams(@Req() r: Request) {
    return this.access.run(r, '医嘱执行', '查询授权检查', flow.exams)
  }
  @Get('config') config(@Req() r: Request) {
    return this.access.run(r, '系统参数', '查看门诊参数', async (c) => ({
      ...(await c.tx.hospital.findFirstOrThrow({
        select: { version: true, checkInMinutes: true, holdMinutes: true },
      })),
      changes: await c.tx.audit.findMany({
        where: { action: '门诊参数变更' },
        select: { actor: true, target: true, time: true },
        orderBy: { time: 'desc' },
        take: 10,
      }),
    }))
  }
  @Post('registry') registry(@Req() r: Request) {
    return this.access.run(r, '患者管理', '查询患者档案摘要', (c) => op.registry(c, r.body))
  }
  @Post('search') queue(@Req() r: Request) {
    return this.access.run(r, '', '查询挂号与候诊', (c) => flow.queue(c, r.body))
  }
  @Post('actions/:action') write(@Req() r: Request) {
    const key = String(r.params.action)
    const actions = {
      consultation: ['接诊工作台', '确认诊疗费', confirmCharge],
      cancelConsultation: ['接诊工作台', '撤销诊疗费', cancelCharge],
      price: ['收费项目', '维护收费项目', op.price],
      window: ['收费窗口', '维护窗口授权', setWindow],
      shiftIn: ['上下班签到', '收费员上班签到', punch('SIGN_IN')],
      shiftLeave: ['上下班签到', '收费员暂离', punch('LEAVE')],
      shiftResume: ['上下班签到', '收费员返岗', punch('RESUME')],
      shiftOut: ['上下班签到', '收费员下班签退', punch('SIGN_OUT')],
      shiftAbsent: ['在岗监管', '确认收费员缺勤', punch('ABSENCE')],
      shiftRelease: ['上下班签到', '释放本班待收订单', releaseShiftClaims],
      shiftApply: ['调班申请', '提交调班申请', shiftRequests.apply],
      shiftWithdraw: ['调班申请', '撤回调班申请', shiftRequests.decide('withdraw')],
      shiftPartner: [
        '调班申请',
        r.body?.agree ? '同意换班或代班' : '拒绝换班或代班',
        shiftRequests.decide('partner'),
      ],
      shiftReview: [
        '调班审批',
        r.body?.agree ? '批准调班申请' : '驳回调班申请',
        shiftRequests.decide('review'),
      ],
      shiftSettle: ['班结', '确认班结并交班', handover.settle],
      handoverAccept: ['交接班管理', '确认窗口接班', handover.processHandover('accept')],
      handoverReport: ['交接班管理', '上报交接异常', handover.processHandover('report')],
      handoverResolve: ['异常交班审批', '审批异常交班', handover.processHandover('resolve')],
      shiftTemplate: ['收费窗口排班', '维护窗口班次模板', calendar.template],
      shiftDraft: [
        '收费窗口排班',
        r.body?.id ? '修改窗口排班草稿' : '新增窗口排班草稿',
        calendar.draft,
      ],
      shiftPublish: ['收费窗口排班', '发布窗口排班', calendar.publish],
      shiftCopy: ['收费窗口排班', '复制窗口排班', calendar.copyWeek],
      shiftCancel: ['收费窗口排班', '取消窗口排班', calendar.cancelPlan],
      windowControl: [
        '收费窗口排班',
        r.body?.scheduleEnabled ? '启用窗口排班控制' : '关闭窗口排班控制',
        setWindowControl,
      ],
      review: [
        '患者管理',
        r.body?.decision ? '核验档案' : r.body?.active ? '启用患者账号' : '停用患者账号',
        op.review,
      ],
      configure: ['系统参数', '修改门诊参数', op.configure],
      qualify: ['科室人员', '维护出诊资料与护理授权', op.qualifications],
      slot: ['门诊出诊', '维护门诊出诊', op.saveSlot],
      source: ['号源管理', '号源管理', op.changeSlot],
      checkin: ['患者报到', '办理患者报到', flow.checkIn],
      encounter: ['接诊工作台', '接诊操作', flow.encounterAction],
      record: ['电子病历', '病历管理', flow.encounterAction],
      exam: ['医嘱执行', '登记检查执行', flow.examAction],
      report: ['检查检验', '检查报告', flow.examAction],
    } as const
    check(Object.hasOwn(actions, key), 404)
    const [page, title, fn] = actions[key as keyof typeof actions]
    const action = r.body?.action
    const name = ['发布', '撤回', '停诊', '调整', '暂停', '叫号', '完成', '退号'].includes(action)
      ? title + ' · ' + action
      : title
    return this.access.run(r, page, name, (c) => once(c, r, () => fn(c, r.body)))
  }
  @Post('assign') assign(@Req() r: Request) {
    return this.access.run(r, '科室患者', '指定责任护士', (c) =>
      once(c, r, async () => {
        fields(r.body, 'number', 'login')
        const { departmentId, tx } = c
        const e = found(
          await tx.encounter.findFirst({
            where: {
              departmentId,
              number: str(r.body.number),
              cancelledAt: null,
              finishedAt: null,
              care: { none: { active: true } },
            },
          }),
        )
        const m = found(
          await tx.membership.findFirst({
            where: {
              ...valid(),
              departmentId,
              user: { login: str(r.body.login), active: true, role: 'NURSE' },
            },
          }),
        )
        await tx.careAssignment.create({
          data: { departmentId, encounterId: e.id, nurseId: m.userId },
        })
        return { id: e.number }
      }),
    )
  }
  @Post('clinic') clinic(@Req() r: Request) {
    return this.access.run(r, '科室管理', '配置门诊科室', (c) =>
      once(c, r, async () => {
        fields(r.body, 'dept', 'enabled', 'expectedVersion')
        const code = str(r.body.dept),
          clinicEnabled = r.body.enabled
        check(typeof clinicEnabled === 'boolean')
        if (!clinicEnabled)
          check(
            !(await c.tx.clinicSlot.count({
              where: { member: { department: { code } }, status: { in: ['已发布', '暂停'] } },
            })),
            409,
            '请先处理门诊时段',
          )
        await c.tx.department.update({
          where: { code, version: ver(r.body.expectedVersion) },
          data: { clinicEnabled, version: { increment: 1 } },
        })
        return { id: code }
      }),
    )
  }
}
