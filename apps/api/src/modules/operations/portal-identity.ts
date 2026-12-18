import { createCipheriv, createDecipheriv, randomBytes, randomInt } from 'node:crypto'
import type { Patient } from '@prisma/client'
import { check, fields, found, str, type Tx } from './access'
import { localDay } from './database'
import type { Body } from './outpatient'

import { fingerprint, key } from './portal-key'
export { fingerprint }
function seal(doc: string, phone: string) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), iv)
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify({ doc, phone })),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64')
}
export function summary(p: Patient) {
  let document = ''
  if (p.identity) {
    const data = Buffer.from(p.identity, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12))
    cipher.setAuthTag(data.subarray(-16))
    const raw = JSON.parse(
      Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString(),
    )
    document = p.documentType + ' ****' + raw.doc.slice(-4)
  }
  return {
    number: p.number,
    name: p.name.slice(0, 1) + '**',
    sex: p.sex,
    birthDate: p.birthDate,
    age: p.birthDate ? years(p.birthDate) : p.age,
    document,
    phone: p.phoneTail ? '****' + p.phoneTail : '',
  }
}
function years(day: string) {
  const today = localDay()
  return +today.slice(0, 4) - +day.slice(0, 4) - Number(today.slice(5) < day.slice(5))
}
export function docHash(type: unknown, input: unknown, birth?: string) {
  const doc = str(input, 20).toUpperCase()
  if (type === '居民身份证') {
    const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
    check(
      /^[1-9]\d{16}[\dX]$/.test(doc) &&
        doc[17] === '10X98765432'[weights.reduce((s, w, i) => s + w * Number(doc[i]), 0) % 11] &&
        (!birth || doc.slice(6, 14) === birth.replaceAll('-', '')),
      400,
      '身份证号码校验失败或出生日期不符',
    )
  } else
    check(type === '护照' && /^[A-Z0-9]{5,20}$/.test(doc), 400, '护照号需为 5 至 20 位字母或数字')
  return fingerprint(type, doc)
}
function patientNumber() {
  return 'P' + String(randomInt(1e10)).padStart(10, '0')
}
export function basicInfo(b: Body) {
  const name = str(b.name, 80),
    sex = str(b.sex),
    birthDate = str(b.birthDate)
  check(
    [...name].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127) &&
      ['男', '女', '未知'].includes(sex),
  )
  check(
    /^\d{4}-\d\d-\d\d$/.test(birthDate) &&
      birthDate >= '1800-01-01' &&
      birthDate <= localDay() &&
      Number.isFinite(Date.parse(birthDate)) &&
      new Date(birthDate).toISOString().startsWith(birthDate),
    400,
    '请填写有效出生日期',
  )
  return { name, sex, birthDate, age: years(birthDate) }
}

// 只有显式提交原档案凭证时才允许访问旧档案，绝不按联系方式猜测身份。
export async function registrationPatient(tx: Tx, b: Body, phone: string) {
  if (b.number !== undefined || b.activation !== undefined) {
    check(b.number && b.activation, 400, '关联已有档案需同时填写患者号和激活凭证')
    const activation = await tx.activation.findUnique({
      where: { digest: fingerprint('激活', str(b.activation).toUpperCase()) },
      include: { patient: true },
    })
    check(
      activation &&
        activation.expiresAt > new Date() &&
        activation.patient.number === str(b.number).toUpperCase(),
      409,
      '患者号或激活凭证有误，或凭证已过期',
    )
    await tx.activation.delete({ where: { digest: activation.digest } })
    return activation.patientId
  }
  const hospital = found(await tx.hospital.findFirst({ select: { id: true } }))
  const number = patientNumber()
  const patient = await tx.patient.create({
    data: {
      hospitalId: hospital.id,
      number,
      name: '患者' + number.slice(-4),
      sex: '未知',
      age: null,
      phoneTail: phone ? phone.slice(-4) : null,
      events: {
        create: { kind: '注册', actor: '患者本人', message: '自助注册成功，患者号为 ' + number },
      },
    },
    select: { id: true },
  })
  return patient.id
}

export async function filing(
  tx: Tx,
  hospitalId: string,
  actor: string,
  windowId: string,
  b: Body,
  save: boolean,
) {
  fields(b, 'name', 'sex', 'birthDate', 'documentType', 'document', 'phone', 'reason', 'proof')
  const { name, sex, birthDate, age } = basicInfo(b)
  const documentType = str(b.documentType),
    phone = str(b.phone ?? '', 30, true).replace(/[\s-]/g, '')
  check(!phone || /^\+?\d{7,15}$/.test(phone), 400, '联系电话格式无效')
  const documentHash = docHash(documentType, b.document, birthDate)
  const match = await tx.patient.findFirst({ where: { hospitalId, documentHash } })
  if (match) {
    check(
      match.name === name && match.birthDate === birthDate && match.sex === sex,
      409,
      '身份信息冲突，请联系院内档案管理人员复核',
    )
    return { patient: summary(match), message: '已建档，请使用原患者号' }
  }
  const similar = !!(await tx.patient.findFirst({
    where: { hospitalId, name, sex, OR: [{ birthDate }, { birthDate: null }] },
  }))
  const proof = fingerprint(
    '查重',
    JSON.stringify({ hospitalId, actor, windowId, name, sex, birthDate, documentHash, similar }),
  )
  if (!save)
    return {
      similar,
      proof,
      message: similar
        ? '疑似重名，确认不同人员后选择复核原因'
        : '查重通过，请与患者核对信息后确认建档',
    }
  check(proof === b.proof, 409, '信息已变更，请重新查重')
  if (similar)
    check(['已核对不同证件', '已核对原始档案'].includes(str(b.reason)), 409, '请先核实重名情况')
  const p = await tx.patient.create({
    data: {
      hospitalId,
      name,
      sex,
      age,
      birthDate,
      documentHash,
      documentType,
      identity: seal(str(b.document).toUpperCase(), phone),
      phoneTail: phone.slice(-4),
      number: patientNumber(),
      events: {
        create: {
          kind: '核验',
          actor,
          message: '窗口建档 ' + windowId + (similar ? ' · ' + b.reason : ''),
        },
      },
    },
  })
  return { id: p.number, patient: summary(p), message: '建档成功' }
}
export async function activate(tx: Tx, p: Patient, actor: string, b: Body) {
  fields(b, 'document', 'verified')
  check(
    p.documentHash &&
      p.documentType &&
      b.verified === true &&
      docHash(p.documentType, b.document) === p.documentHash,
    409,
    '请现场核验原始证件，旧档缺失请转档案管理人员复核',
  )
  const patientId = p.id,
    account = await tx.portalAccount.findUnique({ where: { patientId } })
  check(!account, 409, '已存在账号，请联系院内档案管理人员')
  const code = randomBytes(8).toString('hex').toUpperCase(),
    data = { digest: fingerprint('激活', code), expiresAt: new Date(Date.now() + 600000) }
  await tx.activation.upsert({ where: { patientId }, create: { patientId, ...data }, update: data })
  await tx.patientEvent.create({
    data: { actor, patientId, kind: '核验', message: '已核验本人证件并发放激活凭证' },
  })
  return { id: p.number, code }
}
