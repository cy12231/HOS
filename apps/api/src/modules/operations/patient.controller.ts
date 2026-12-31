import { auditFailed } from '../health/metrics'
import { capabilities, patientScope, patientKnowledge } from '../knowledge/policy'
import { failedUsage } from '../knowledge/usage'
import { catalog } from '../knowledge/catalog'
import { accessFile, attachment, documents, reads } from '../knowledge/document-read'
import {
  addFavorite,
  ask,
  conversationMessages,
  conversations,
  createConversation,
  feedback,
  favorites,
  lookup,
  removeConversation,
  removeFavorite,
  search,
  stopMessage,
} from '../knowledge/qna'
import { download } from './attachments'
import { submitOnce } from './operation-receipt'
import { Controller, Delete, Get, Inject, Post, Put, Req, Res } from '@nestjs/common'
import { randomBytes, randomInt } from 'node:crypto'
import type { Request, Response } from 'express'
import type { Patient, PortalAccount } from '@prisma/client'
import { Database, hashPassword, matches, midnight } from './database'
import { validPassword, passwordError } from '../../../../../packages/contracts/password.cjs'
import {
  date,
  origin,
  csrf,
  check,
  fields,
  found,
  str,
  digest,
  Problem,
  databaseProblem,
  type Tx,
} from './access'
import { emailIdentity, emailPurpose, sendEmailCode } from './patient-email'
import { basicInfo, fingerprint, registrationPatient, summary } from './portal-identity'
import { booking, bookingOptions, expire, registrations, online } from './registration'
import { bills, collect, receipts, printReceipt } from './settlement'
import { pagination } from './queries'
import { uid, type Body } from './outpatient'

import { SharedState } from './shared-state'
export function phoneKey(v: unknown) {
  const phone = str(v)
  check(/^1\d{10}$/.test(phone), 400, '请填写有效的手机号码')
  return fingerprint('手机', phone)
}
async function state(tx: Tx, p: Patient, a: PortalAccount, q: Body) {
  fields(q, 'section', 'page', 'pageSize', 'day', 'dept')
  const section = str(q.section ?? 'all')
  check(
    [
      'all',
      'home',
      'booking',
      'registrations',
      'history',
      'reports',
      'rx',
      'payment',
      'health',
      'settings',
    ].includes(section),
  )
  const needs = (...keys: string[]) => section === 'all' || keys.includes(section)
  const home = section === 'home'
  const page = section === 'history' ? pagination(q) : undefined
  const since = page && q.day ? midnight(date(q.day)) : undefined
  const dept = page && q.dept ? str(q.dept, 60, true) : ''
  const patientId = p.id
  if (needs('home', 'booking', 'registrations', 'payment')) await expire(tx, patientId)
  const hospital = found(await tx.hospital.findUnique({ where: { id: p.hospitalId } }))
  const where = {
    patientId,
    cancelledAt: null,
    startedAt: since ? { gte: since, lt: new Date(+since + 86400000) } : undefined,
    department: dept ? { name: { contains: dept } } : undefined,
  }
  const total = page ? await tx.encounter.count({ where }) : undefined
  const visits = !needs('home', 'history', 'reports', 'rx', 'health')
    ? []
    : await tx.encounter.findMany({
        where,
        take: home ? 3 : page?.take,
        skip: page?.skip,
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        include: {
          doctor: { select: { user: { select: { name: true } } } },
          department: { select: { name: true } },
          releases: {
            where: { withdrawnAt: null, activeKey: { not: null } },
            select: { id: true, source: true, attachment: { select: { id: true } } },
          },
          entries: {
            where: {
              kind: {
                in:
                  section === 'health'
                    ? ['VITAL']
                    : section === 'rx'
                      ? ['PRESCRIPTION']
                      : section === 'reports'
                        ? ['EXAM']
                        : section === 'all'
                          ? ['EXAM', 'PRESCRIPTION', 'VITAL']
                          : ['EXAM', 'PRESCRIPTION'],
              },
            },
            include: {
              medicines: { orderBy: { position: 'asc' } },
              bill: { select: { lines: true, status: true, amount: true } },
            },
          },
        },
      })
  const viewed = Array.isArray(a.viewed) ? a.viewed : []
  const history = visits.map((v) => ({
    number: v.number,
    doctor: v.doctor.user.name,
    dept: v.department.name,
    time: v.startedAt,
    status: v.finishedAt ? '已完成' : v.seen ? '接诊中' : '候诊中',
    record: v.releases.find((x) => x.source === v.id)?.id,
    reports: v.entries
      .filter((e) => e.kind === 'EXAM')
      .map((e) => {
        const report = v.releases.find((r) => r.source === e.id)
        return {
          name: e.content,
          time: e.createdAt,
          status: report
            ? '已出报告'
            : e.status === '已申请'
              ? '待检查'
              : e.status === '已出报告'
                ? '报告待出'
                : e.status,
          release: report?.id,
          hasFile: !!report?.attachment,
          unread: !!report && !viewed.includes(report.id),
        }
      }),
    prescriptions: v.entries
      .filter((e) => e.kind === 'PRESCRIPTION')
      .map((e) => ({
        id: e.id,
        time: e.createdAt,
        medicines: e.medicines.map((m) => ({
          medicine: m.medicine,
          directions: m.directions,
          quantity: m.quantity,
        })),
        bill: e.bill,
        status:
          e.status === '已作废'
            ? '已作废'
            : e.status === '已取药'
              ? '已取药'
              : e.bill?.status === '待缴费'
                ? '待缴费'
                : e.bill && ['已缴费', '免缴'].includes(e.bill.status)
                  ? '待取药'
                  : '待核实',
      })),
  }))
  const readings = [
    ...visits.flatMap((v) =>
      v.entries
        .filter((e) => e.kind === 'VITAL')
        .map((e) => ({ time: e.occurredAt, details: e.details, source: '医护录入' })),
    ),
    ...(needs('health') ? await tx.reading.findMany({ where: { patientId } }) : []).map((r) => ({
      time: r.time,
      details: r.details,
      source: '本人填写',
    })),
  ].sort((x, y) => +y.time - +x.time)
  const events = await tx.patientEvent.findMany({
    where: { patientId, kind: { not: '核验' } },
    select: { time: true, kind: true, message: true },
    orderBy: { time: 'desc' },
    take: 60,
  })
  const summaryCounts = home
    ? {
        due:
          (
            await tx.bill.aggregate({
              where: { patientId, status: '待缴费' },
              _sum: { amount: true },
            })
          )._sum.amount ?? 0,
        pickup: await tx.clinicalEntry.count({
          where: {
            kind: 'PRESCRIPTION',
            status: '已开具',
            encounter: { patientId, cancelledAt: null },
            bill: { status: { in: ['免缴', '已缴费'] } },
          },
        }),
        unread: (
          await tx.release.findMany({
            where: {
              withdrawnAt: null,
              activeKey: { not: null },
              encounter: { patientId, cancelledAt: null },
              id: { notIn: viewed.filter((id): id is string => typeof id === 'string') },
            },
            select: { source: true, encounterId: true },
          })
        ).filter((r) => r.source !== r.encounterId).length,
      }
    : undefined
  return {
    section,
    total,
    summaryCounts,
    patient: {
      ...summary(p),
      birthDate: p.birthDate,
      name: p.name,
      phone: a.phoneTail ? '*******' + a.phoneTail : '',
      email: a.emailHint,
    },
    profile: a.profile ?? {},
    notify: a.notify,
    readAt: a.readAt,
    events,
    hospital: hospital.name,
    knowledgeEnabled: patientKnowledge(),
    notice: hospital.notice,
    hold: hospital.holdMinutes,
    ...(needs('booking') ? await bookingOptions(tx, p.hospitalId) : { slots: [], doctors: [] }),
    registrations: needs('home', 'registrations') ? await registrations(tx, patientId, home) : [],
    bills: needs('payment') ? await bills(tx, patientId, online) : [],
    payments: needs('payment') ? await receipts(tx, patientId) : [],
    history,
    readings,
  }
}
const path = '/api/v1/patient'
const actions: Record<string, string> = {
  knowledgeCapabilities: '查询患者知识库权限',
  knowledgeCatalog: '查看患者服务知识库',
  knowledgePreview: '预览患者服务资料',
  knowledgeDownload: '下载患者服务资料',
  knowledgeDocuments: '查询患者服务资料',
  knowledgeReads: '患者知识库最近阅读',
  knowledgeSearch: '检索患者服务知识',
  knowledgeLookup: '查询业务知识',
  knowledgeConversation: '新建问答会话',
  knowledgeMessage: '提交问答问题',
  knowledgeConversations: '查询问答历史',
  knowledgeMessages: '查询问答消息',
  knowledgeConversationDelete: '删除问答会话',
  knowledgeStop: '停止生成回答',
  knowledgeFeedback: '提交问答反馈',
  knowledgeFavorites: '查询知识收藏',
  knowledgeFavoriteAdd: '收藏知识内容',
  knowledgeFavoriteDelete: '取消知识收藏',
  state: '就医概览',
  read: '读取通知',
  profile: '修改个人资料',
  identity: '补充患者基本信息',
  reading: '自测记录',
  report: '查看发布内容',
  attachment: '下载检查报告附件',
  pay: '模拟缴费',
  paymentResult: '核对模拟缴费回执',
  book: '预约挂号',
  checkin: '报到',
  cancel: '退号',
  logout: '退出登录',
  password: '修改密码',
  mobile: '更换手机',
  email: '更换邮箱',
  print: '打印票据',
}
@Controller('patient')
export class PatientController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SharedState) private readonly shared: SharedState,
  ) {}
  private async transaction(fn: (tx: Tx) => Promise<unknown>) {
    try {
      return await this.db.client.$transaction(fn, {
        isolationLevel: 'Serializable',
        timeout: 10000,
      })
    } catch (e) {
      if (['P2002', 'P2034', 'P2025'].includes((e as { code: string }).code))
        throw new Problem('记录已变动或存在重复，请重新核对', 409)
      throw databaseProblem(e) ?? e
    }
  }
  @Post('auth/:mode') async auth(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    origin(req)
    const mode = str(req.params.mode),
      b: Body = req.body
    check(['code', 'register', 'reset', 'login'].includes(mode), 404)
    check(
      (b.phone === undefined) !== (b.email === undefined),
      400,
      '请使用手机号或邮箱其中一种方式',
    )
    if (mode === 'register')
      fields(b, 'phone', 'email', 'code', 'password', 'confirm', 'number', 'activation')
    const mail = b.email !== undefined ? emailIdentity(b.email) : undefined
    const phone = mail ? '' : str(b.phone)
    const key = mail?.hash ?? phoneKey(phone)
    await this.shared.limit(req.ip ?? 'local', 50)
    await this.shared.limit(key, 10)
    if (mode === 'code') {
      await this.shared.limit('发送' + key, 2)
      const code = String(randomInt(100000, 1000000))
      let message
      const purpose = !mail && b.purpose === 'mobile' ? 'mobile' : emailPurpose(b.purpose)
      check(
        mail ? purpose !== 'mobile' : purpose !== 'email' && purpose !== 'login',
        400,
        '请核对验证码用途',
      )
      const target = purpose + ':' + key
      if (mail && purpose !== 'mobile') {
        message = await sendEmailCode(mail, purpose, code)
      } else {
        check(process.env.NODE_ENV !== 'production', 503, '生产环境尚未启用短信通道')
        console.info(
          '本地模拟短信 · 手机尾号 ' + phone.slice(-4) + ' · 验证码 ' + code + '（5 分钟有效）',
        )
        message = '验证码已发送至本地后端终端，有效期 5 分钟'
      }
      await this.shared.issue(target, code)
      return { message }
    }
    const password = b.password
    const emailLogin = mode === 'login' && b.code !== undefined
    if (emailLogin) {
      fields(b, 'email', 'code')
      check(
        mail && typeof b.code === 'string' && /^\d{6}$/.test(b.code),
        400,
        '请输入邮箱和 6 位验证码',
      )
      await this.shared.verify('login:' + key, b.code)
    }
    const token = randomBytes(32).toString('hex')
    const result = await this.transaction(async (tx) => {
      let a = await tx.portalAccount.findUnique({
        where: mail ? { emailHash: key } : { phoneHash: key },
      })
      if (mode === 'login') {
        if (emailLogin) {
          check(a?.active, 401, '邮箱尚未注册或账号已停用')
        } else {
          check(validPassword(password), 400, passwordError)
          const ok = await matches(password, a?.passwordHash ?? 'missing')
          check(a?.active && ok, 401, '登录账号或密码错误，或账号已停用')
        }
      } else {
        check(mode === 'register' || mode === 'reset')
        check(validPassword(password), 400, passwordError)
        check(password === b.confirm, 400, '两次输入的密码不一致')
        await this.shared.verify(mode + ':' + key, b.code)
        const passwordHash = await hashPassword(password)
        if (mode === 'register') {
          check(!a, 409, '该手机号或邮箱已注册，请直接登录或找回密码')
          const patientId = await registrationPatient(tx, b, phone)
          a = await tx.portalAccount.create({
            data: {
              patientId,
              passwordHash,
              ...(mail
                ? { emailHash: key, emailHint: mail.hint }
                : { phoneHash: key, phoneTail: phone.slice(-4) }),
            },
          })
        } else {
          check(a?.active, 400, '无法重置，请联系窗口核验')
          await tx.portalSession.deleteMany({ where: { patientId: a.patientId } })
          a = await tx.portalAccount.update({
            where: { patientId: a.patientId },
            data: { passwordHash, version: { increment: 1 } },
          })
        }
      }
      const patientId = a.patientId
      await tx.portalSession.deleteMany({ where: { patientId, expiresAt: { lte: new Date() } } })
      await tx.portalSession.create({
        data: {
          patientId,
          version: a.version,
          digest: digest(token),
          expiresAt: new Date(Date.now() + 1800000),
        },
      })
      await tx.audit.create({
        data: {
          actor: '患者本人',
          requestId: req.res?.locals.requestId,
          target: '患者-' + fingerprint('审计', patientId).slice(0, 16),
          dept: 'all',
          action:
            mode === 'register'
              ? b.number
                ? '激活患者账号'
                : '患者自助注册'
              : mode === 'login'
                ? '患者登录'
                : '重置患者密码',
          result: '成功',
        },
      })
      return { ok: true }
    }).catch(async (e) => {
      if (mode === 'login')
        await this.db.client.audit.create({
          data: {
            actor: '患者本人',
            target: '患者账号',
            dept: 'all',
            action: '患者登录',
            result: '身份核验失败',
            requestId: res.locals.requestId,
          },
        })
      throw e
    })
    res.cookie('hos_patient', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure:
        process.env.NODE_ENV === 'production' || !!process.env.HOS_WEB_ORIGIN?.startsWith('https:'),
      path,
      maxAge: 1800000,
    })
    return result
  }
  @Get('state') load(@Req() req: Request) {
    return this.execute(req, 'state')
  }
  @Get('knowledge/capabilities') knowledge(@Req() req: Request) {
    return this.execute(req, 'knowledgeCapabilities')
  }
  @Get(['knowledge/bases', 'knowledge/bases/:base', 'knowledge/bases/:base/taxonomy'])
  catalog(@Req() req: Request) {
    return this.execute(req, 'knowledgeCatalog')
  }
  @Get('knowledge/documents')
  documents(@Req() req: Request) {
    return this.execute(req, 'knowledgeDocuments')
  }
  @Get('knowledge/reads')
  reads(@Req() req: Request) {
    return this.execute(req, 'knowledgeReads')
  }
  @Post('knowledge/search')
  knowledgeSearch(@Req() req: Request) {
    return this.execute(req, 'knowledgeSearch')
  }
  @Post('knowledge/conversations')
  knowledgeConversation(@Req() req: Request) {
    return this.execute(req, 'knowledgeConversation')
  }
  @Post('knowledge/conversations/:conversation/messages')
  knowledgeMessage(@Req() req: Request) {
    return this.execute(req, 'knowledgeMessage')
  }
  @Post('knowledge/lookups/:kind') knowledgeLookup(@Req() req: Request) {
    return this.execute(req, 'knowledgeLookup')
  }
  @Get('knowledge/conversations') knowledgeConversations(@Req() req: Request) {
    return this.execute(req, 'knowledgeConversations')
  }
  @Get('knowledge/conversations/:conversation/messages') knowledgeMessages(@Req() req: Request) {
    return this.execute(req, 'knowledgeMessages')
  }
  @Delete('knowledge/conversations/:conversation') knowledgeConversationDelete(
    @Req() req: Request,
  ) {
    return this.execute(req, 'knowledgeConversationDelete')
  }
  @Post('knowledge/conversations/:conversation/messages/:message/stop') knowledgeStop(
    @Req() req: Request,
  ) {
    return this.execute(req, 'knowledgeStop')
  }
  @Put('knowledge/conversations/:conversation/messages/:message/feedback') knowledgeFeedback(
    @Req() req: Request,
  ) {
    return this.execute(req, 'knowledgeFeedback')
  }
  @Get('knowledge/favorites') knowledgeFavorites(@Req() req: Request) {
    return this.execute(req, 'knowledgeFavorites')
  }
  @Post('knowledge/favorites') knowledgeFavoriteAdd(@Req() req: Request) {
    return this.execute(req, 'knowledgeFavoriteAdd')
  }
  @Delete('knowledge/favorites/:favorite') knowledgeFavoriteDelete(@Req() req: Request) {
    return this.execute(req, 'knowledgeFavoriteDelete')
  }
  @Get('knowledge/versions/:file/preview')
  preview(@Req() req: Request) {
    return this.execute(req, 'knowledgePreview')
  }
  @Get('knowledge/versions/:file/download')
  async downloadKnowledge(@Req() req: Request, @Res() res: Response) {
    attachment(res, await this.execute(req, 'knowledgeDownload'))
  }
  @Post(':action') async mutate(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    origin(req)
    const action = str(req.params.action)
    const result = await this.execute(req, action)
    if (['logout', 'password', 'mobile', 'email'].includes(action))
      res.clearCookie('hos_patient', { path })
    return result
  }
  private async execute(req: Request, action: string) {
    check(Object.hasOwn(actions, action), 404)
    const token = req.headers.cookie?.match(/(?:^|;\s*)hos_patient=([^;]+)/)?.[1]
    check(token, 401, '请登录患者账号')
    if (req.method !== 'GET') check(req.get('x-csrf-token') === csrf(token), 403, '请刷新页面')
    const b: Body = req.body
    let auditTarget = '未核验身份'
    return this.transaction(async (tx) => {
      const session = await tx.portalSession.findUnique({
        where: { digest: digest(token) },
        include: { account: { include: { patient: true } } },
      })
      check(
        session &&
          session.expiresAt > new Date() &&
          session.account.active &&
          session.version === session.account.version,
        401,
        '请重新登录患者账号',
      )
      const { patientId, account: a } = session,
        p = a.patient
      auditTarget = '患者-' + fingerprint('审计', patientId).slice(0, 16)
      if (action.startsWith('knowledge')) {
        if (action !== 'knowledgeCapabilities') check(patientKnowledge(), 404, '患者知识库尚未开放')
        check(
          req.method === 'GET' ||
            [
              'knowledgeSearch',
              'knowledgeLookup',
              'knowledgeConversation',
              'knowledgeMessage',
              'knowledgeConversations',
              'knowledgeMessages',
              'knowledgeConversationDelete',
              'knowledgeStop',
              'knowledgeFeedback',
              'knowledgeFavorites',
              'knowledgeFavoriteAdd',
              'knowledgeFavoriteDelete',
            ].includes(action),
          404,
        )
        if (typeof req.params.file === 'string' && /^[a-f0-9-]{36}$/i.test(req.params.file))
          auditTarget += ' · 知识版本 ' + req.params.file
      }
      if (
        ['report', 'attachment'].includes(action) &&
        typeof b.id === 'string' &&
        /^[a-f0-9-]{36}$/i.test(b.id)
      )
        auditTarget += ' · 发布版本 ' + b.id
      await tx.audit.create({
        data: {
          actor: '患者本人',
          requestId: req.res?.locals.requestId,
          target: auditTarget,
          dept: 'all',
          action: actions[action]!,
          result: '成功',
        },
      })
      if (action === 'knowledgeDocuments')
        return documents(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeReads') return reads(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgePreview' || action === 'knowledgeDownload')
        return accessFile(
          tx,
          patientScope(p.hospitalId),
          patientId,
          req,
          action === 'knowledgeDownload',
        )
      if (action === 'knowledgeCatalog') {
        check(req.method === 'GET', 404)
        return catalog(tx, patientScope(p.hospitalId), req)
      }
      if (action === 'knowledgeCapabilities') {
        check(req.method === 'GET', 404)
        fields(req.query, 'baseId')
        return capabilities(tx, patientScope(p.hospitalId), req.query.baseId)
      }
      if (action === 'knowledgeSearch') return search(tx, patientScope(p.hospitalId), req)
      if (action === 'knowledgeLookup') return lookup(tx, patientScope(p.hospitalId), req)
      if (action === 'knowledgeConversation')
        return createConversation(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeMessage') return ask(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeConversations')
        return conversations(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeMessages')
        return conversationMessages(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeConversationDelete')
        return removeConversation(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeStop')
        return stopMessage(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeFeedback')
        return feedback(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeFavorites')
        return favorites(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeFavoriteAdd')
        return addFavorite(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'knowledgeFavoriteDelete')
        return removeFavorite(tx, patientScope(p.hospitalId), patientId, req)
      if (action === 'state')
        return { ...(await state(tx, p, a, req.query)), csrf: csrf(token), version: a.version }
      if (action === 'logout') {
        await tx.portalSession.delete({ where: { digest: session.digest } })
        return { ok: true }
      }
      if (['book', 'cancel', 'checkin', 'pay', 'paymentResult'].includes(action))
        return submitOnce(tx, req, ['患者', p.hospitalId, patientId], () =>
          action === 'pay'
            ? collect(tx, patientId, online, action, b)
            : booking(tx, p, online, action, b),
        )
      if (action === 'print') return printReceipt(tx, patientId, b)

      if (action === 'attachment') {
        fields(b, 'id')
        const r = found(
          await tx.release.findFirst({
            where: {
              id: uid(b.id),
              withdrawnAt: null,
              activeKey: { not: null },
              encounter: { patientId, cancelledAt: null },
            },
            select: { attachment: true },
          }),
        )
        return download(found(r.attachment))
      }
      if (action === 'report') {
        const r = found(
          await tx.release.findFirst({
            where: {
              id: uid(b.id),
              withdrawnAt: null,
              activeKey: { not: null },
              encounter: { patientId, cancelledAt: null },
            },
            select: { id: true, version: true, publishedAt: true, text: true },
          }),
        )
        const viewed = Array.isArray(a.viewed) ? a.viewed : []
        if (!viewed.includes(r.id))
          await tx.portalAccount.update({
            where: { patientId },
            data: { viewed: [...viewed, r.id] },
          })
        return r
      }
      if (action === 'read')
        await tx.portalAccount.update({ where: { patientId }, data: { readAt: new Date() } })
      if (action === 'identity') {
        fields(b, 'name', 'sex', 'birthDate')
        const data = basicInfo(b)
        const updated = await tx.patient.updateMany({
          where: {
            id: patientId,
            age: null,
            birthDate: null,
            documentHash: null,
            events: { some: { kind: '注册', actor: '患者本人' } },
            encounters: { none: {} },
          },
          data,
        })
        check(updated.count === 1, 409, '该档案不能重复填写基本信息')
        return { ok: true }
      }
      if (action === 'profile') {
        fields(b, 'profile', 'notify')
        const data = b.profile
        fields(
          data,
          '身高',
          '体重',
          '血型',
          '过敏史',
          '既往病史',
          '慢性病史',
          '紧急联系人',
          '头像',
          '提醒',
        )
        const profile = Object.fromEntries(
          Object.entries(data).map(([k, v]) => [k, str(v, 200, true)]),
        )
        check(typeof b.notify === 'boolean')
        await tx.portalAccount.update({ where: { patientId }, data: { profile, notify: b.notify } })
      }
      if (action === 'reading') {
        fields(
          b,
          '体温（℃）',
          '收缩压（毫米汞柱）',
          '舒张压（毫米汞柱）',
          '心率（次/分）',
          '血糖（毫摩尔/升）',
          '体重（千克）',
        )
        const details = Object.fromEntries(
          Object.entries(b)
            .filter(([, v]) => v !== '')
            .map(([k, v]) => [k, Number(str(v, 10))]),
        )
        check(
          Object.keys(details).length &&
            Object.values(details).every((v) => Number.isFinite(v) && v > 0 && v < 10000),
          400,
          '请填写有效的自测数据',
        )
        await tx.reading.create({ data: { patientId, details } })
      }
      if (action === 'password' || action === 'mobile' || action === 'email') {
        await this.shared.limit(patientId, 8)
        check(validPassword(b.old) && (await matches(b.old, a.passwordHash!)), 400, '原密码错误')
        if (action === 'password') {
          check(
            validPassword(b.password) && b.password === b.confirm,
            400,
            '请核对两次输入的密码，长度 6 至 18 位',
          )
          await tx.portalAccount.update({
            where: { patientId },
            data: { passwordHash: await hashPassword(b.password), version: { increment: 1 } },
          })
        } else if (action === 'email') {
          const before = emailIdentity(b.previous),
            after = emailIdentity(b.email)
          check(
            before.hash === a.emailHash && before.hash !== after.hash,
            400,
            '请核对原邮箱与新邮箱',
          )
          await this.shared.verify('email:' + before.hash, b.oldCode)
          await this.shared.verify('email:' + after.hash, b.code)
          await tx.portalAccount.update({
            where: { patientId },
            data: { emailHash: after.hash, emailHint: after.hint, version: { increment: 1 } },
          })
        } else {
          const phoneHash = phoneKey(b.phone)
          check(
            phoneHash !== a.phoneHash && phoneKey(b.previous) === a.phoneHash,
            400,
            '请核对原手机号与新手机号',
          )
          await this.shared.verify('mobile:' + a.phoneHash, b.oldCode)
          await this.shared.verify('mobile:' + phoneHash, b.code)
          await tx.portalAccount.update({
            where: { patientId },
            data: { phoneHash, phoneTail: str(b.phone).slice(-4), version: { increment: 1 } },
          })
        }
        await tx.portalSession.deleteMany({ where: { patientId } })
      }
      return { ok: true }
    }).catch(async (error) => {
      if (!(error instanceof Problem) || error.getStatus() >= 500)
        await failedUsage(req, this.db.client, error)
      if (action === 'attachment' || action === 'report') {
        await this.db.client.audit
          .create({
            data: {
              actor: '患者本人',
              dept: 'all',
              target: auditTarget,
              requestId: req.res?.locals.requestId,
              action: actions[action]!,
              result: '访问失败',
            },
          })
          .catch(() => {
            auditFailed()
            throw new Problem('审计服务暂不可用', 503)
          })
      }
      throw error
    })
  }
}
