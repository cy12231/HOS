import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { testHospital } from './test-hospital'

function pdf() {
  const stream = 'BT /F1 12 Tf 20 50 Td (Hospital Guide) Tj ET'
  let body = '%PDF-1.4\n'
  const offsets = ['0000000000 65535 f ']
  const objects = [
    '/Type /Catalog /Pages 2 0 R',
    '/Type /Pages /Count 1 /Kids [3 0 R]',
    '/Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R',
    '/Type /Font /Subtype /Type1 /BaseFont /Helvetica',
    '/Length ' + stream.length,
  ]
  objects.forEach((o, i) => {
    offsets.push(String(body.length).padStart(10, '0') + ' 00000 n ')
    body +=
      i +
      1 +
      ' 0 obj\n<< ' +
      o +
      ' >>\n' +
      (i === 4 ? 'stream\n' + stream + '\nendstream\n' : '') +
      'endobj\n'
  })
  return (
    body +
    'xref\n0 6\n' +
    offsets.join('\n') +
    '\ntrailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' +
    body.length +
    '\n%%EOF'
  )
}
function docx() {
  const parts: Buffer[] = [],
    dir: Buffer[] = []
  for (const [path, text] of [
    [
      '[Content_Types].xml',
      '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ],
    [
      'word/document.xml',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hospital Guide</w:t></w:r></w:p></w:body></w:document>',
    ],
  ] as const) {
    const name = Buffer.from(path),
      data = Buffer.from(text),
      local = Buffer.alloc(30),
      central = Buffer.alloc(46)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    central.writeUInt32LE(0x02014b50)
    local.copy(central, 6, 4)
    central.writeUInt32LE(Buffer.concat(parts).length, 42)
    parts.push(local, name, data)
    dir.push(central, name)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(2, 8)
  end.writeUInt16LE(2, 10)
  end.writeUInt32LE(Buffer.concat(dir).length, 12)
  end.writeUInt32LE(Buffer.concat(parts).length, 16)
  return Uint8Array.from(Buffer.concat([...parts, ...dir, end]))
}

test('8.3 · 四种文档、重复请求、授权、版本、回收站与最近阅读', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { db, session, url } = await testHospital(t)
  const admin = await session('10001'),
    doctor = await session('10021'),
    nurse = await session('10022')
  const base = await admin('/knowledge/bases', 'POST', {
    name: '门诊资料',
    type: 'PATIENT_SERVICE',
    tags: ['导诊'],
  })
  const route = '/knowledge/bases/' + base.id
  const { itemId } = await admin(route + '/categories', 'POST', {
    name: '导诊',
    expectedVersion: 1,
  })
  const rules = [
    ...['READ', 'CONTRIBUTE', 'DOWNLOAD'].map((action) => ({
      action,
      subjectType: 'STAFF',
      roleCode: 'DOCTOR',
      effect: 'ALLOW',
    })),
    { action: 'READ', subjectType: 'STAFF', roleCode: 'NURSE', effect: 'ALLOW' },
    { action: 'READ', subjectType: 'PATIENT', effect: 'ALLOW' },
  ]
  await admin(route + '/permissions', 'PUT', { expectedVersion: 2, rules })
  await admin(route + '/status', 'POST', { expectedVersion: 3, active: true })
  const tagId = (await doctor(route)).tags[0].id
  const create = route + '/documents',
    list = '/knowledge/documents?baseId=' + base.id
  function form(ext = 'txt', content: BlobPart = '导诊服务', version?: number) {
    const f = new FormData()
    f.set('file', new Blob([content]), 'file.' + ext)
    if (version) f.set('expectedVersion', String(version))
    else {
      f.set('title', '服务指南')
      f.set('categoryId', itemId)
      f.set('tagIds', tagId)
    }
    return f
  }
  await nurse(create, 'POST', form(), 403)
  await doctor(create, 'POST', form('txt', new Uint8Array(20 * 1024 * 1024 + 1)), 413)
  await doctor(create, 'POST', form('pdf', pdf().replace('Hospital Guide', '              ')), 400)
  await doctor(create, 'POST', form('pdf', pdf().replace('/Catalog', '/Encrypt')), 400)
  for (const [ext, value] of [
    ['pdf', 'bad'],
    ['docx', 'PK'],
    ['txt', '患者姓名：测试'],
    ['md', '<script>'],
    ['exe', 'program'],
    ['txt', ''],
  ] as const)
    await doctor(create, 'POST', form(ext, value), 400)
  const sensitive = form()
  sensitive.set('summary', '住院号：000000')
  await doctor(create, 'POST', sensitive, 400)
  assert.equal(await db.knowledgeDocument.count(), 0)
  const key = randomUUID()
  const d = await doctor(create, 'POST', form(), 201, key)
  await doctor(create, 'POST', form(), 409)
  assert.equal((await doctor(create, 'POST', form(), 201, key)).id, d.id)
  await doctor(create, 'POST', form('txt', '变更'), 409, key)
  const path = '/knowledge/documents/' + d.id,
    file = '/knowledge/versions/' + d.versionId
  for (const [ext, value] of [
    ['docx', docx()],
    ['pdf', pdf()],
    ['md', '# Hospital Guide'],
  ] as const) {
    const v = await doctor(create, 'POST', form(ext, value))
    assert.match(
      (await doctor('/knowledge/versions/' + v.versionId + '/preview')).text,
      /Hospital Guide/,
    )
  }
  assert.equal((await doctor(list + '&view=mine&categoryId=' + itemId + '&pageSize=2')).total, 4)
  assert.equal(
    (await doctor(list + '&view=mine&tagId=' + tagId + '&q=指南&pageSize=2&page=2')).items.length,
    2,
  )
  await admin('/knowledge/categories/' + itemId, 'DELETE', { expectedVersion: 4 }, 409)
  assert.equal((await doctor(list)).total, 0)
  await nurse(file + '/preview', 'GET', undefined, 404)
  await admin(file + '/preview', 'GET', undefined, 404)
  assert.equal((await doctor(file + '/preview')).text, '导诊服务')
  assert.deepEqual(await doctor(file + '/download'), Buffer.from('导诊服务'))
  assert.equal((await doctor('/knowledge/reads')).total, 4)
  const concurrent = await Promise.all(
    ['第二版', '冲突版本'].map((content) =>
      doctor(path + '/versions', 'POST', form('txt', content, 1), [201, 409]),
    ),
  )
  assert.deepEqual(concurrent.sort(), [201, 409])
  await doctor(path + '/versions', 'POST', form('txt', '冲突', 1), 409)
  assert.equal((await doctor(path + '/versions')).items.length, 2)
  await nurse(path + '/versions', 'GET', undefined, 404)
  // 仅在临时测试库构造已发布的第一版，独立验证读权限
  await db.knowledgeDocumentVersion.update({
    where: { id: d.versionId },
    data: {
      reviewState: 'PUBLISHED',
      processState: 'READY',
      publishedAt: new Date(),
      activeGeneration: 1,
      audience: 'STAFF',
    },
  })
  await db.knowledgeDocument.update({
    where: { id: d.id },
    data: { currentVersionId: d.versionId },
  })
  assert.equal((await nurse(list)).items[0].file.revision, 1)
  assert.equal((await nurse(route)).documentCount, 1)
  assert.equal((await doctor(list + '&view=mine&state=READY')).total, 0)
  assert.equal((await doctor(list + '&view=mine&state=QUEUED')).total, 4)
  assert.equal((await nurse(file + '/preview')).text, '导诊服务')
  await nurse(file + '/download', 'GET', undefined, 403)
  const patient = await db.patient.findFirstOrThrow()
  const account = await db.portalAccount.create({ data: { patientId: patient.id } })
  const { digest } = await import('../apps/api/src/modules/operations/access')
  const token = randomUUID()
  await db.portalSession.create({
    data: {
      digest: digest(token),
      patientId: patient.id,
      version: account.version,
      expiresAt: new Date(Date.now() + 60000),
    },
  })
  const get = (path: string) =>
    fetch(url + '/patient' + path, { headers: { cookie: 'hos_patient=' + token } })
  assert.equal((await get(file + '/preview')).status, 404)
  await db.knowledgeDocumentVersion.update({
    where: { id: d.versionId },
    data: { audience: 'PATIENT' },
  })
  assert.equal((await (await get(list)).json()).data.total, 1)
  assert.equal((await get(file + '/preview')).status, 200)
  assert.equal((await get(file + '/download')).status, 403)
  assert.equal((await nurse('/knowledge/reads')).total, 0)
  await doctor(path, 'DELETE', { expectedVersion: 2 }, 403)
  await admin(path, 'DELETE', { expectedVersion: 2 })
  assert.equal((await get(file + '/preview')).status, 404)
  assert.equal((await (await get('/knowledge/reads')).json()).data.total, 0)
  assert.equal((await admin(list + '&view=trash')).total, 1)
  await admin(path + '/restore', 'POST', { expectedVersion: 3 })
  for (const action of [
    '上传知识文档',
    '上传知识文档新版本',
    '预览知识文档',
    '下载知识文档',
    '删除知识文档',
    '恢复知识文档',
  ])
    assert.ok(await db.audit.count({ where: { action, result: '成功' } }), action)
  assert.ok(await db.audit.count({ where: { action: '上传知识文档', result: { not: '成功' } } }))
  assert.equal(await db.knowledgeTask.count({ where: { kind: 'DOCUMENT_INDEX' } }), 5)
  assert.equal((await get(file + '/preview')).status, 404)
  assert.equal((await doctor(path + '/versions')).items[0].reviewState, 'DRAFT')
  await admin(route + '/status', 'POST', { expectedVersion: 4, active: false })
  assert.equal((await doctor('/knowledge/reads')).total, 0)
  await doctor(file + '/preview', 'GET', undefined, 404)
})
