import { Controller, Get, Inject, Req, Patch, Post, Delete, Put } from '@nestjs/common'
import type { Request, Response } from 'express'
import { Res, UseInterceptors, UploadedFile } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { accessFile, attachment, documents, reads, versions } from './document-read'
import { prepare, upload, changeDeletion } from './document-write'
import { inspect, maxSize, type Upload } from './files'
import { Access, check, fields, type Context } from '../operations/access'
import { capabilities, staffScope, staffKnowledge, type Scope } from './policy'
import { catalog, requireEnabled, uuid } from './catalog'
import { authorize, createBase, editBase, permissions, taxonomy } from './management'
import { reindex, retryTask, taskStatus } from './indexer-api'
import { stats } from './stats'
import {
  addGrant,
  grants,
  listReviews,
  publish,
  review,
  revokeGrant,
  submit,
  withdraw,
} from './review'
import {
  addFavorite,
  ask,
  conversationMessages,
  conversations,
  createConversation,
  feedback,
  favorites,
  lookup,
  models,
  removeConversation,
  removeFavorite,
  saveModel,
  search,
  stopMessage,
  testModel,
} from './qna'

@Controller('knowledge')
export class KnowledgeController {
  constructor(@Inject(Access) private readonly access: Access) {}
  @Post(['bases/:base/documents', 'documents/:document/versions'])
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: maxSize + 1, files: 1, fields: 16, fieldSize: 8192 },
    }),
  )
  async upload(@Req() req: Request, @UploadedFile() file: Upload) {
    const prepared = await this.run(req, '校验知识文档上传', (c, s) => prepare(c, s, req, file))
    let preview: Buffer
    try {
      preview = await inspect(file, prepared.format.extension)
    } catch (error) {
      return this.run(req, '上传知识文档', async () => {
        throw error
      })
    }
    return this.run(req, req.params.document ? '上传知识文档新版本' : '上传知识文档', (c, s) =>
      upload(c, s, req, file, preview, prepared),
    )
  }
  @Get('documents')
  documents(@Req() req: Request) {
    return this.run(req, '查询知识文档', (c, s) => documents(c.tx, s, c.uid, req))
  }
  @Get('reads')
  reads(@Req() req: Request) {
    return this.run(req, '最近阅读', (c, s) => reads(c.tx, s, c.uid, req))
  }
  @Get('tasks/:task') task(@Req() req: Request) {
    return this.run(req, '查询知识索引任务', (c, s) => taskStatus(c.tx, s, uuid(req.params.task)))
  }
  @Post('tasks/:task/retry') retry(@Req() req: Request) {
    return this.run(req, '重试知识索引任务', (c, s) => retryTask(c.tx, s, uuid(req.params.task)))
  }
  @Post('versions/:file/reindex') reindex(@Req() req: Request) {
    return this.run(req, '重建知识文档索引', (c, s) => reindex(c.tx, s, c.uid, req))
  }
  @Get('reviews') reviews(@Req() req: Request) {
    return this.run(req, '查询知识文档审核', (c, s) => listReviews(c.tx, s, c.uid, req))
  }
  @Get('models') modelList(@Req() req: Request) {
    return this.run(req, '查询知识库模型配置', (c, s) => models(c.tx, s, req))
  }
  @Put('models/:purpose') modelSave(@Req() req: Request) {
    return this.run(req, '保存知识库模型配置', (c, s) => saveModel(c.tx, s, req))
  }
  @Post('models/:purpose/test') modelTest(@Req() req: Request) {
    return this.run(req, '测试知识库模型', (c, s) => testModel(c.tx, s, req))
  }
  @Post('search') search(@Req() req: Request) {
    return this.run(req, '检索知识库', (c, s) => search(c.tx, s, req))
  }
  @Get(['statistics', 'stats']) statistics(@Req() req: Request) {
    return this.run(req, '查询知识库统计', (c, s) => stats(c.tx, s, req))
  }
  @Get('statistics/topics') topics(@Req() req: Request) {
    return this.run(req, '查询知识库主题统计', (c, s) => stats(c.tx, s, req, true))
  }
  @Post('lookups/:kind') businessLookup(@Req() req: Request) {
    return this.run(req, '查询业务知识', (c, s) => lookup(c.tx, s, req))
  }
  @Post('conversations') conversation(@Req() req: Request) {
    return this.run(req, '新建知识问答会话', (c, s) => createConversation(c.tx, s, c.uid, req))
  }
  @Post('conversations/:conversation/messages') message(@Req() req: Request) {
    return this.run(req, '提交知识问答问题', (c, s) => ask(c.tx, s, c.uid, req))
  }
  @Get('conversations') conversationList(@Req() req: Request) {
    return this.run(req, '查询问答历史', (c, s) => conversations(c.tx, s, c.uid, req))
  }
  @Get('conversations/:conversation/messages') conversationMessages(@Req() req: Request) {
    return this.run(req, '查询问答消息', (c, s) => conversationMessages(c.tx, s, c.uid, req))
  }
  @Delete('conversations/:conversation') conversationRemove(@Req() req: Request) {
    return this.run(req, '删除问答会话', (c, s) => removeConversation(c.tx, s, c.uid, req))
  }
  @Post('conversations/:conversation/messages/:message/stop') messageStop(@Req() req: Request) {
    return this.run(req, '停止生成回答', (c, s) => stopMessage(c.tx, s, c.uid, req))
  }
  @Put('conversations/:conversation/messages/:message/feedback') messageFeedback(
    @Req() req: Request,
  ) {
    return this.run(req, '提交问答反馈', (c, s) => feedback(c.tx, s, c.uid, req))
  }
  @Get('favorites') favoriteList(@Req() req: Request) {
    return this.run(req, '查询知识收藏', (c, s) => favorites(c.tx, s, c.uid, req))
  }
  @Post('favorites') favoriteAdd(@Req() req: Request) {
    return this.run(req, '收藏知识内容', (c, s) => addFavorite(c.tx, s, c.uid, req))
  }
  @Delete('favorites/:favorite') favoriteRemove(@Req() req: Request) {
    return this.run(req, '取消知识收藏', (c, s) => removeFavorite(c.tx, s, c.uid, req))
  }
  @Post('versions/:file/submit') submit(@Req() req: Request) {
    return this.run(req, '提交知识文档审核', (c, s) => submit(c.tx, s, c.uid, req))
  }
  @Post('versions/:file/review') review(@Req() req: Request) {
    return this.run(req, '审核知识文档', (c, s) => review(c.tx, s, c.uid, req))
  }
  @Post('versions/:file/publish') publish(@Req() req: Request) {
    return this.run(req, '发布知识文档', (c, s) => publish(c.tx, s, c.uid, req))
  }
  @Post('versions/:file/withdraw') withdraw(@Req() req: Request) {
    return this.run(req, '撤回知识文档', (c, s) => withdraw(c.tx, s, c.uid, req))
  }
  @Get('reviewer-grants') reviewerGrants(@Req() req: Request) {
    return this.run(req, '查询审核授权', (c, s) => grants(c.tx, s, req))
  }
  @Post('reviewer-grants') addReviewerGrant(@Req() req: Request) {
    return this.run(req, '新增审核授权', (c, s) => addGrant(c.tx, s, c.uid, req))
  }
  @Post('reviewer-grants/:grant/revoke') revokeReviewerGrant(@Req() req: Request) {
    return this.run(req, '撤销审核授权', (c, s) => revokeGrant(c.tx, s, req))
  }
  @Get('documents/:document/versions')
  history(@Req() req: Request) {
    return this.run(req, '查询知识文档版本', (c, s) =>
      versions(c.tx, s, c.uid, String(req.params.document)),
    )
  }
  @Get('versions/:file/preview')
  preview(@Req() req: Request) {
    return this.run(req, '预览知识文档', (c, s) => accessFile(c.tx, s, c.uid, req, false))
  }
  @Get('versions/:file/download')
  async download(@Req() req: Request, @Res() res: Response) {
    attachment(
      res,
      await this.run(req, '下载知识文档', (c, s) => accessFile(c.tx, s, c.uid, req, true)),
    )
  }
  @Delete('documents/:document')
  deleteDocument(@Req() req: Request) {
    return this.run(req, '删除知识文档', (c, s) => changeDeletion(c.tx, s, c.uid, req, false))
  }
  @Post('documents/:document/restore')
  restore(@Req() req: Request) {
    return this.run(req, '恢复知识文档', (c, s) => changeDeletion(c.tx, s, c.uid, req, true))
  }
  private run<T>(req: Request, action: string, fn: (c: Context, s: Scope) => Promise<T>) {
    return this.access.run(req, '', action, async (c) => {
      requireEnabled()
      check(staffKnowledge(c), 404, '当前科室暂未开放知识库')
      if (req.method !== 'GET') fields(req.query)
      return fn(c, await staffScope(c))
    })
  }
  @Get(['bases', 'bases/:base', 'bases/:base/taxonomy'])
  list(@Req() req: Request) {
    return this.run(req, '查看知识库目录', (c, s) => catalog(c.tx, s, req))
  }
  @Post('bases')
  create(@Req() req: Request) {
    return this.run(req, '新建知识库', (c, s) => createBase(c, s, req))
  }
  @Patch('bases/:base')
  edit(@Req() req: Request) {
    return this.run(req, '编辑知识库', async ({ tx }, s) =>
      editBase(tx, await authorize(tx, s, uuid(req.params.base), 'MANAGE'), req.body, false),
    )
  }
  @Post('bases/:base/status')
  status(@Req() req: Request) {
    return this.run(req, req.body?.active ? '启用知识库' : '停用知识库', async ({ tx }, s) =>
      editBase(tx, await authorize(tx, s, uuid(req.params.base), 'MANAGE'), req.body, true),
    )
  }
  @Get('bases/:base/permissions')
  grants(@Req() req: Request) {
    return this.run(req, '查看知识库授权', async ({ tx }, s) =>
      permissions(tx, s, await authorize(tx, s, uuid(req.params.base), 'GRANT')),
    )
  }
  @Put('bases/:base/permissions')
  saveGrants(@Req() req: Request) {
    return this.run(req, '更新知识库授权', async ({ tx }, s) =>
      permissions(tx, s, await authorize(tx, s, uuid(req.params.base), 'GRANT'), req.body ?? {}),
    )
  }
  @Post(['bases/:base/categories', 'bases/:base/tags'])
  add(@Req() req: Request) {
    return this.change(req, '新增')
  }
  @Patch(['categories/:item', 'tags/:item'])
  update(@Req() req: Request) {
    return this.change(req, '编辑')
  }
  @Delete(['categories/:item', 'tags/:item'])
  remove(@Req() req: Request) {
    return this.change(req, '删除')
  }
  private change(req: Request, verb: string) {
    const category = req.path.split('/').includes('categories')
    return this.run(req, verb + '知识库' + (category ? '分类' : '标签'), ({ tx }, s) =>
      taxonomy(tx, s, req, category),
    )
  }
  @Get('capabilities')
  load(@Req() req: Request) {
    return this.access.run(req, '', '查询知识库权限', async (c) => {
      fields(req.query, 'baseId')
      if (!staffKnowledge(c))
        return { enabled: false, actions: [], searchMode: 'OFF', externalAI: false }
      return capabilities(c.tx, await staffScope(c), req.query.baseId)
    })
  }
}
