import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger'
import type { NextFunction, Request, Response } from 'express'
import { HttpErrorFilter, ResponseInterceptor } from './common/http'
import { HealthController, HealthService } from './modules/health/health'
import { OperationsController } from './modules/operations/controller'
import { Access } from './modules/operations/access'
import { Database } from './modules/operations/database'

@Module({
  controllers: [HealthController, OperationsController],
  providers: [HealthService, Database, Access],
})
class AppModule {}

export async function createApp() {
  const port = Number(process.env.API_PORT ?? 3100)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('接口端口配置无效')
  const app = await NestFactory.create(AppModule)
  app.enableShutdownHooks()
  app.setGlobalPrefix('api/v1')
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.requestId = randomUUID()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Request-Id', res.locals.requestId)
    next()
  })
  app.useGlobalInterceptors(new ResponseInterceptor())
  app.useGlobalFilters(new HttpErrorFilter())

  const config = new DocumentBuilder()
    .setTitle('智慧医院接口文档')
    .setDescription('账号会话、组织任职、科室排班、患者查询与运营统计')
    .setVersion('1.0')
    .build()
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config), {
    customSiteTitle: '智慧医院接口文档',
    swaggerOptions: { validatorUrl: null },
  })
  return app
}

if (require.main === module)
  void createApp().then((app) => app.listen(Number(process.env.API_PORT ?? 3100), '127.0.0.1'))
