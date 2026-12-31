import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common'
import type { ApiFailure, ApiSuccess } from '@hos/contracts'
import type { Response } from 'express'
import { map, type Observable } from 'rxjs'
import { Problem, databaseProblem } from '../modules/operations/access'

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<ApiSuccess<unknown>> {
    const response = context.switchToHttp().getResponse<Response>()
    return next.handle().pipe(map((data) => ({ data, requestId: response.locals.requestId })))
  }
}

const errors: Record<number, [string, string]> = {
  400: ['INVALID_REQUEST', '请检查请求参数'],
  401: ['SESSION_INVALID', '请重新登录'],
  403: ['ACTION_FORBIDDEN', '无权执行此操作'],
  404: ['RESOURCE_NOT_FOUND', '请求的资源不存在'],
  409: ['CONFLICT', '数据已变更，请刷新后重试'],
  413: ['FILE_TOO_LARGE', '上传文件不能超过 5 兆字节'],
  429: ['RATE_LIMITED', '操作过于频繁，请稍后重试'],
  503: ['SERVICE_UNAVAILABLE', '服务暂时不可用'],
}

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>()
    const requestId = response.locals.requestId
    const cause = databaseProblem(error) ?? error
    const status = cause instanceof HttpException ? cause.getStatus() : 500
    const [code, message] =
      status === 413 && host.switchToHttp().getRequest().path.includes('/knowledge/')
        ? ['FILE_TOO_LARGE', '知识文档不能超过 20 兆字节']
        : errors[status] ?? ['REQUEST_FAILED', '请求失败，请稍后重试']
    if (status >= 500) Logger.error({ requestId, status, code }, '接口异常')
    if (!response.headersSent)
      response.status(status).json({
        code,
        message: cause instanceof Problem ? cause.message : message,
        requestId,
      } satisfies ApiFailure)
  }
}
