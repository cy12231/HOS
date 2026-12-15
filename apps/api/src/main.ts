import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger'
import type { NextFunction, Request, Response } from 'express'
import { HttpErrorFilter, ResponseInterceptor } from './common/http'
import { HealthController, HealthService } from './modules/health/health'

@Module({
  controllers: [HealthController],
  providers: [HealthService],
})
class AppModule {}

async function bootstrap() {
  const port = Number(process.env.API_PORT ?? 3100)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('接口端口配置无效')
  const app = await NestFactory.create(AppModule)
  app.enableShutdownHooks()
  app.setGlobalPrefix('api/v1')
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.locals.requestId = randomUUID()
    res.setHeader('X-Request-Id', res.locals.requestId)
    next()
  })
  app.useGlobalInterceptors(new ResponseInterceptor())
  app.useGlobalFilters(new HttpErrorFilter())

  const config = new DocumentBuilder()
    .setTitle('智慧医院接口文档')
    .setDescription('开发环境的服务状态与依赖检查')
    .setVersion('1.0')
    .build()
  SwaggerModule.setup('api/docs', app, SwaggerModule.createDocument(app, config), {
    customSiteTitle: '智慧医院接口文档',
    swaggerOptions: { validatorUrl: null },
  })
  await app.listen(port, '127.0.0.1')
}

void bootstrap()
