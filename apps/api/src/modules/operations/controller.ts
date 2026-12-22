import { workload } from './queries'
import { audits } from './audits'
import { Controller, Delete, Get, Inject, Patch, Post, Put, Req, Res } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import type { Request, Response } from 'express'
import { Access, changed, fields, found, str, valid, ver, demo } from './access'
import {
  account,
  department,
  hospital,
  members,
  permissions,
  setPassword,
  settings,
  workspace,
} from './organization'
import { scheduleList, schedule, updateMember } from './roster'
import { encounters, report } from './queries'
import { assignments, transfer } from './assignments'

// 操作控制器，负责处理操作相关接口
@Controller()
@ApiTags('工作区与科室运营')
@Controller()
export class OperationsController {
  constructor(@Inject(Access) private readonly access: Access) {}
  // 获取当前登录模式
  @Get('auth/mode') mode() {
    return { demo }
  }
  // 登录
  @Post('auth/login') login(@Req() r: Request, @Res({ passthrough: true }) res: Response) {
    return this.access.login(r, res)
  }
  // 退出登录
  @Post('auth/logout') async logout(@Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const value = await this.access.run(r, '', '退出登录', async (c) => {
      await c.tx.session.delete({ where: { digest: c.session } })
      return { ok: true }
    })
    res.clearCookie('hos_session', { path: '/api' })
    return value
  }
  @Get('reports/workload') workload(@Req() r: Request) {
    return this.access.run(r, '', '查看本人工作量', workload)
  }
  @Get('audits') audits(@Req() req: Request) {
    return this.access.run(
      req,
      '操作日志',
      '查询操作日志',
      (c) => audits(c, req.query),
      'auditSnapshot',
    )
  }
  @Get('me') me(@Req() r: Request) {
    return this.access.run(r, '', '加载工作区', workspace, 'auditSnapshot')
  }
  @Put('me/department') switchDepartment(@Req() r: Request) {
    return this.access.run(r, '', '切换科室', async (c) => {
      fields(r.body, 'department', 'expectedVersion')
      const code = str(r.body.department)
      const m = found(
        await c.tx.membership.findFirst({
          where: { ...valid(), userId: c.uid, department: { active: true, code } },
        }),
      )
      changed(
        (
          await c.tx.session.updateMany({
            where: { digest: c.session, version: ver(r.body.expectedVersion) },
            data: { departmentId: m.departmentId, version: { increment: 1 } },
          })
        ).count,
      )
      return { id: code, version: c.version + 1 }
    })
  }
  @Patch('me') profile(@Req() r: Request) {
    return this.access.run(r, '', '更新个人资料', async (c) => {
      fields(r.body, 'name', 'phone', 'expectedVersion')
      changed(
        (
          await c.tx.user.updateMany({
            where: { id: c.uid, version: ver(r.body.expectedVersion) },
            data: {
              name: str(r.body.name),
              phone: str(r.body.phone, 40, true),
              version: { increment: 1 },
            },
          })
        ).count,
      )
      return { id: c.login }
    })
  }
  @Patch('hospitals/:id') hospital(@Req() r: Request) {
    return this.access.run(r, '医院管理', '修改医院', (c) =>
      hospital(c, String(r.params.id), r.body),
    )
  }
  @Put('settings/general') settings(@Req() r: Request) {
    return this.access.run(r, '系统参数', '修改系统参数', (c) => settings(c, r.body))
  }
  @Post('departments') createDepartment(@Req() r: Request) {
    return this.access.run(r, '科室管理', '新增科室', (c) => department(c, undefined, r.body))
  }
  @Patch('departments/:id') editDepartment(@Req() r: Request) {
    return this.access.run(r, '科室管理', '修改科室', (c) =>
      department(c, String(r.params.id), r.body),
    )
  }
  @Post('users') createUser(@Req() r: Request) {
    return this.access.run(r, '用户管理', '创建账号', (c) => account(c, undefined, r.body))
  }
  @Put('users/:id/password') async password(
    @Req() r: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.access.run(r, '用户管理', '设置用户密码', (c) =>
      setPassword(c, String(r.params.id), r.body),
    )
    if (result.signedOut) res.clearCookie('hos_session', { path: '/api' })
    return result
  }
  @Get('users/:id/assignments') assignments(@Req() r: Request) {
    return this.access.run(r, '用户管理', '查看用户分工', (c) =>
      assignments(c, String(r.params.id)),
    )
  }
  @Post('users/:id/assignments/:dept/transfer') transfer(@Req() r: Request) {
    return this.access.run(r, '用户管理', '转交用户分工', (c) =>
      transfer(c, String(r.params.id), String(r.params.dept), r.body),
    )
  }
  @Patch('users/:id') editUser(@Req() r: Request) {
    return this.access.run(r, '用户管理', '维护账号及科室任职', (c) =>
      account(c, String(r.params.id), r.body),
    )
  }
  @Put('roles/:code/permissions') policy(@Req() r: Request) {
    return this.access.run(r, '角色权限', '调整访问权限', (c) =>
      permissions(c, String(r.params.code), r.body),
    )
  }
  @Get('departments/:dept/staff') staff(@Req() r: Request) {
    return this.access.run(r, '科室人员', '查询人员', (c) =>
      members(c, String(r.params.dept), r.query),
    )
  }
  @Put('departments/:dept/staff/:login') editStaff(@Req() r: Request) {
    return this.access.run(r, '科室人员', '维护任职', (c) =>
      updateMember(c, String(r.params.dept), String(r.params.login), r.body),
    )
  }
  @Get(['schedules', 'departments/:dept/schedules']) list(@Req() r: Request) {
    return this.access.run(r, '科室排班', '查询排班', (c) => scheduleList(c, r.query))
  }
  @Post(['schedules', 'departments/:dept/schedules']) create(@Req() r: Request) {
    return this.access.run(r, '科室排班', '新增排班', (c) => schedule(c, undefined, r.body))
  }
  @Patch(['schedules/:id', 'departments/:dept/schedules/:id']) edit(@Req() r: Request) {
    return this.access.run(r, '科室排班', '调整排班', (c) =>
      schedule(c, String(r.params.id), r.body),
    )
  }
  @Delete(['schedules/:id', 'departments/:dept/schedules/:id']) remove(@Req() r: Request) {
    return this.access.run(r, '科室排班', '移除排班', (c) =>
      schedule(c, String(r.params.id), r.body, true),
    )
  }
  @Get('reports/department') report(@Req() r: Request) {
    return this.access.run(r, '', '科室统计', (c) => report(c, r.query))
  }
  @Get('patients') patients(@Req() r: Request) {
    return this.access.run(r, '', '查询患者', (c) => encounters(c, r.query))
  }
  @Get('patients/:number/encounters') history(@Req() r: Request) {
    return this.access.run(r, '', '查询就诊历史', (c) =>
      encounters(c, r.query, String(r.params.number)),
    )
  }
  @Get('encounters/:id') detail(@Req() r: Request) {
    return this.access.run(r, '', '查看就诊详情', (c) =>
      encounters(c, r.query, undefined, String(r.params.id)),
    )
  }
}
