import { submitOnce } from './operation-receipt'
import { activeDuty, requireDuty } from './window-schedule'
import { shiftSelect, type Desk } from './window-billing'
import { Controller, Get, Inject, Post, Req } from '@nestjs/common'
import type { Request } from 'express'
import { Access, check, digest, found, str, type Context } from './access'
import { localDay } from './database'
import { activate, docHash, filing, summary } from './portal-identity'
import { bookingOptions, booking, expire, registrations } from './registration'
import {
  bills,
  closeDay,
  collect,
  lines,
  pending,
  printReceipt,
  receiptPage,
  requestRefund,
  reviewRefund,
} from './settlement'
import { uid, type Body } from './outpatient'

const permissions: Record<string, string> = {
  dashboard: '收费工作台',
  lookup: '患者查档',
  duplicate: '新增患者',
  create: '新增患者',
  activate: '账号激活',
  schedule: '挂号管理',
  book: '挂号管理',
  cancel: '挂号管理',
  checkin: '挂号管理',
  orders: '门诊收费',
  claim: '门诊收费',
  release: '门诊收费',
  pay: '门诊收费',
  paymentResult: '门诊收费',
  history: '收费记录',
  refund: '退费申请',
  eligible: '退费申请',
  review: '退费确认',
  tickets: '票据管理',
  print: '票据管理',
  closing: '日结对账',
  close: '日结对账',
}
const where = (c: Context) => ({
  active: true,
  departmentId: c.departmentId,
  staff: { some: { id: c.uid, role: 'CASHIER' as const, active: true } },
})
@Controller('cashier')
export class CashierController {
  constructor(@Inject(Access) private readonly access: Access) {}
  @Get('windows') windows(@Req() req: Request) {
    return this.access.run(req, '', '查看授权窗口', async (c) => {
      check(c.role === 'CASHIER', 403)
      return c.tx.cashWindow.findMany({
        where: where(c),
        select: {
          id: true,
          name: true,
          code: true,
          location: true,
          serviceType: true,
          serviceHours: true,
          scheduleEnabled: true,
        },
        orderBy: { name: 'asc' },
      })
    })
  }
  @Post(':action') call(@Req() req: Request) {
    const action = str(req.params.action)
    check(Object.hasOwn(permissions, action) || action === 'refunds', 404)
    const page = permissions[action] ?? ''
    return this.access.run(
      req,
      page,
      '窗口' + (page || '退费查询'),
      async (c): Promise<unknown> => {
        check(c.role === 'CASHIER', 403)
        const { tx, login: actor } = c
        const { windowId, query, ...b } = req.body as Body
        const w = found(
          await tx.cashWindow.findFirst({
            where: { ...where(c), id: uid(windowId) },
            include: { department: { include: { hospital: true } } },
          }),
        )
        const hospital = w.department.hospital,
          hospitalId = hospital.id,
          d: Desk = { actor, windowId: w.id, windowName: w.name }
        if (
          action === 'dashboard' ||
          action === 'history' ||
          action === 'tickets' ||
          action === 'closing'
        ) {
          if (action === 'history' || action === 'tickets') return receiptPage(tx, d, b)
          const where = { actor, windowId: w.id }
          const select = { day: true, kind: true, channel: true, amount: true }
          const today = localDay()
          if (action === 'dashboard') {
            const shift = w.scheduleEnabled ? await activeDuty(c, w.id) : null
            const canCollect =
              c.can('门诊收费') && (!w.scheduleEnabled || shift?.position === 'PRIMARY')
            // 班次可能跨营业日。只汇总本人在该窗口、本班实际经办的流水。
            const totals = shift
              ? await tx.payment.groupBy({
                  by: ['kind'],
                  where: { ...where, scheduleId: shift.id },
                  _sum: { amount: true },
                })
              : []
            return {
              today,
              shiftTotals: shift
                ? {
                    paid: totals.find((x) => x.kind === '收费')?._sum.amount ?? 0,
                    refunded: totals.find((x) => x.kind === '退款')?._sum.amount ?? 0,
                  }
                : null,
              pending: canCollect ? await pending(tx, { ...d, scheduleId: shift?.id }) : [],
              payments: await tx.payment.findMany({
                where: {
                  ...where,
                  day: { gte: localDay(new Date(Date.now() - 6 * 86400000)), lte: today },
                },
                select,
              }),
            }
          }
          const payments = await tx.payment.findMany({
            where,
            select: { ...select, id: true, ticket: true },
            orderBy: { time: 'desc' },
          })

          const closings = await tx.closing.findMany({
            where: { actor, windowId: w.id },
            orderBy: { day: 'desc' },
          })
          const days = Array.from(new Set([...payments.map((p) => p.day), today]))
          return {
            today,
            closings,
            payments: payments.map(({ amount, channel, kind, day }) => ({
              amount,
              channel,
              kind,
              day,
            })),
            stamps: Object.fromEntries(
              days.map((day) => [
                day,
                digest(
                  payments
                    .filter((p) => p.day === day)
                    .sort((a, b) => a.id.localeCompare(b.id))
                    .map((p) => p.ticket)
                    .join(','),
                ),
              ]),
            ),
          }
        }
        // 身份与在岗校验先于业务回执，离岗后仍可核对已付款结果及本人历史、办理日结。
        if (w.scheduleEnabled && !['paymentResult', 'refunds', 'close'].includes(action))
          d.scheduleId = await requireDuty(c, w.id, action)
        const perform = async () => {
          if (action === 'close') return closeDay(tx, d, b)
          if (action === 'print') return printReceipt(tx, d, b)
          if (action === 'create' || action === 'duplicate')
            return filing(tx, hospitalId, actor, w.id, b, action === 'create')
          if (action === 'review') return reviewRefund(tx, d, b)
          if (action === 'refunds') {
            check(c.can('退费申请') || c.can('退费确认'), 403)
            const review =
              c.can('退费确认') &&
              (!w.scheduleEnabled || (await activeDuty(c, w.id))?.position === 'REVIEW')
            const rows = await tx.refund.findMany({
              where: {
                windowId: w.id,
                OR: [{ actor }, { reviewer: actor }, ...(review ? [{ status: '待审核' }] : [])],
              },
              orderBy: { time: 'desc' },
              include: { bill: true, requestSchedule: shiftSelect, reviewSchedule: shiftSelect },
            })
            return {
              refunds: rows.map((r) => ({
                id: r.id,
                number: r.bill.number,
                amount: r.amount,
                actor: r.actor,
                requestShift: r.requestSchedule,
                reviewShift: r.reviewSchedule,
                status: r.status,
                time: r.time,
                reason: r.reason,
                items: lines(r.bill)
                  .map((l, i) => l.name + ' × ' + (r.quantities as number[])[i])
                  .join('、'),
              })),
            }
          }
          const value = str(query, 48).toUpperCase()
          // 早期就诊号为大写 J 加小写十六进制串，仍需精确匹配。
          const encounterNumbers = value.startsWith('J')
            ? [value, 'J' + value.slice(1).toLowerCase()]
            : [value]
          const p = found(
            await tx.patient.findFirst({
              where: {
                hospitalId,
                ...(action === 'lookup' && b.documentType
                  ? { documentHash: docHash(b.documentType, value) }
                  : action === 'orders'
                    ? {
                        OR: [
                          { number: value },
                          { registrations: { some: { number: value } } },
                          { encounters: { some: { number: { in: encounterNumbers } } } },
                        ],
                      }
                    : { number: value }),
              },
            }),
          )
          if (action === 'lookup') return { id: p.number, patient: summary(p) }
          if (action === 'activate') return activate(tx, p, actor, b)
          await expire(tx, p.id)
          if (action === 'schedule')
            return {
              id: p.number,
              patient: summary(p),
              ...(await bookingOptions(tx, hospitalId)),
              registrations: await registrations(tx, p.id),
              hold: hospital.holdMinutes,
            }
          if (action === 'orders' || action === 'eligible')
            return {
              id: p.number,
              patient: summary(p),
              bills: (await bills(tx, p.id, d)).filter(
                (x) => x.status === (action === 'orders' ? '待缴费' : '待退款'),
              ),
            }
          if (action === 'refund') return requestRefund(tx, p.id, d, b)
          if (['claim', 'release', 'pay'].includes(action)) return collect(tx, p.id, d, action, b)
          return booking(tx, p, d, action, b, c.can('门诊收费'))
        }
        if (
          [
            'create',
            'book',
            'cancel',
            'checkin',
            'pay',
            'paymentResult',
            'refund',
            'review',
            'close',
          ].includes(action)
        ) {
          if (action === 'create') check(c.can('患者查档'), 403, '请先配置患者查档权限')
          return submitOnce(tx, req, ['窗口', hospitalId, c.uid, c.departmentId, w.id], perform)
        }
        if (action === 'activate' || action === 'duplicate')
          check(c.can('患者查档'), 403, '请先配置患者查档权限')
        return perform()
      },
    )
  }
}
