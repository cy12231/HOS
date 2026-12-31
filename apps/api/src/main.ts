import { observe } from './modules/health/metrics'
import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import { AttachmentController } from './modules/operations/attachments'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger'
import type { NextFunction, Request, Response } from 'express'
import { HttpErrorFilter, ResponseInterceptor } from './common/http'
import { HealthController, HealthService } from './modules/health/health'
import { OperationsController } from './modules/operations/controller'
import { ClinicalController } from './modules/operations/clinical.controller'
import { OutpatientController } from './modules/operations/outpatient.controller'
import { Access } from './modules/operations/access'
import { SharedState } from './modules/operations/shared-state'
import { Expiry } from './modules/operations/expiry'
import { Database } from './modules/operations/database'

import { CashierController } from './modules/operations/cashier.controller'
import { PatientController } from './modules/operations/patient.controller'
import { KnowledgeController } from './modules/knowledge/knowledge.controller'

// 应用模块
@Module({
  controllers: [
    KnowledgeController,
    HealthController, // 系统运行状态检查控制器
    OperationsController, // 操作控制器，负责处理操作相关接口
    ClinicalController, // 临床控制器，负责处理临床相关操作
    AttachmentController, // 附件控制器，负责处理文件上传和下载
    OutpatientController, // 外科控制器，负责处理门诊相关操作
    PatientController, // 患者控制器，负责处理患者相关操作
    CashierController, // 收银控制器，负责处理收银相关操作
  ],
  providers: [HealthService, Database, Access, Expiry, SharedState],
})
class AppModule {}

// 创建应用实例
export async function createApp() {
  const port = Number(process.env.API_PORT ?? 3100)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('接口端口配置无效')
  const app = await NestFactory.create(AppModule)
  app.enableShutdownHooks()
  app.setGlobalPrefix('api/v1')
  app.use((_req: Request, res: Response, next: NextFunction) => {
    observe(res)
    res.locals.requestId = randomUUID()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Request-Id', res.locals.requestId)
    next()
  })
  app.useGlobalInterceptors(new ResponseInterceptor())
  app.useGlobalFilters(new HttpErrorFilter())

  if (process.env.NODE_ENV === 'production') return app
  const config = new DocumentBuilder()
    .setTitle('智慧医院接口文档')
    .setDescription(
      '账号会话、组织任职、科室排班、患者查询、接诊病历、医嘱执行、护理交接与运营统计',
    )
    .setVersion('1.0')
    .build()
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config), {
    customSiteTitle: '智慧医院接口文档',
    swaggerOptions: { validatorUrl: null },
  })
  return app
}

if (require.main === module)
  void createApp().then((app) =>
    app.listen(Number(process.env.API_PORT ?? 3100), process.env.API_HOST ?? '127.0.0.1'),
  )
