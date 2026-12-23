import { Controller, Get, Post, Inject, Req, UploadedFile, UseInterceptors } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { createHash, randomUUID } from 'node:crypto'
import { Client } from 'minio'
import type { Request } from 'express'
import type { ReportAttachment } from '@prisma/client'
import { Access, Problem, check, found, ver, type Context } from './access'
import { entry } from './clinical'

const max = 5 * 1024 * 1024
const checksum = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
const unavailable = () => new Problem('报告附件存储暂不可用，请稍后重试', 503)
export function storage() {
  const e = process.env
  const url = new URL(e.MINIO_ENDPOINT!)
  const bucket = e.MINIO_BUCKET!
  const client = new Client({
    endPoint: url.hostname,
    port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
    useSSL: url.protocol === 'https:',
    accessKey: e.MINIO_ACCESS_KEY ?? e.MINIO_ROOT_USER!,
    secretKey: e.MINIO_SECRET_KEY ?? e.MINIO_ROOT_PASSWORD!,
  })
  return { client, bucket }
}
async function privateStorage() {
  try {
    const store = storage()
    try {
      await store.client.getBucketPolicy(store.bucket)
    } catch (e) {
      if ((e as { code?: string }).code === 'NoSuchBucketPolicy') return store
      throw unavailable()
    }
  } catch {
    throw unavailable()
  }
  throw new Problem('存储桶需关闭公开访问策略后使用', 503)
}
export async function download(file: ReportAttachment) {
  const { client, bucket } = await privateStorage()
  try {
    const stream = await client.getObject(bucket, file.objectKey)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > max) throw unavailable()
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks)
    if (data.length !== file.bytes || checksum(data) !== file.sha256) throw unavailable()
    return { id: file.id, mediaType: file.mediaType, content: data.toString('base64') }
  } catch {
    throw unavailable()
  }
}
type Upload = { buffer: Buffer; mimetype: string }
function validate(file: Upload) {
  check(file?.buffer?.length && file.buffer.length <= max, 400, '请上传不超过 5 兆字节的非空文件')
  const b = file.buffer
  const format =
    file.mimetype === 'application/pdf'
      ? b.subarray(0, 5).toString() === '%PDF-' && b.subarray(-1024).includes('%%EOF')
      : file.mimetype === 'image/png'
        ? b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
          b.subarray(-8).toString('hex') === '49454e44ae426082'
        : file.mimetype === 'image/jpeg' &&
          b.subarray(0, 3).toString('hex') === 'ffd8ff' &&
          b.subarray(-2).toString('hex') === 'ffd9'
  check(format, 400, '仅支持内容与格式一致的 PDF、PNG 或 JPEG 文件')
}
async function published(c: Context, req: Request) {
  check(c.role === 'DOCTOR', 403)
  const row = await entry(c, 'EXAM', String(req.params.id))
  check(row.authorId === c.uid, 403)
  check(
    row.status === '已出报告' && row.version === ver(Number(req.params.version)),
    409,
    '报告版本已变动，请刷新',
  )
  return found(
    await c.tx.release.findFirst({
      where: { source: row.id, activeKey: row.id, authorId: c.uid, withdrawnAt: null },
      include: { attachment: true },
    }),
  )
}
@Controller('outpatient/reports/:id/:version/attachment')
export class AttachmentController {
  constructor(@Inject(Access) private readonly access: Access) {}
  @Get() read(@Req() req: Request) {
    return this.access.run(req, '检查检验', '下载检查报告附件', async (c) =>
      download(found((await published(c, req)).attachment)),
    )
  }
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: max, files: 1, fields: 0 } }))
  async upload(@Req() req: Request, @UploadedFile() file: Upload) {
    const key = 'reports/' + randomUUID()
    let cleanup: (() => Promise<void>) | undefined
    try {
      return await this.access.run(req, '检查检验', '上传检查报告附件', async (c) => {
        const release = await published(c, req)
        check(!release.attachment, 409, '本次发布已有附件，更正请撤回后重新发布')
        validate(file)
        const { client, bucket } = await privateStorage()
        cleanup = () => client.removeObject(bucket, key)
        try {
          await client.putObject(bucket, key, file.buffer, file.buffer.length, {
            'Content-Type': file.mimetype,
          })
        } catch {
          throw unavailable()
        }
        return c.tx.reportAttachment.create({
          data: {
            releaseId: release.id,
            objectKey: key,
            mediaType: file.mimetype,
            bytes: file.buffer.length,
            sha256: checksum(file.buffer),
          },
          select: { id: true },
        })
      })
    } catch (e) {
      if (cleanup) await cleanup().catch(() => console.warn('报告附件清理失败，请检查对象存储'))
      throw e
    }
  }
}
