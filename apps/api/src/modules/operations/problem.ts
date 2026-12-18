import { HttpException } from '@nestjs/common'
export class Problem extends HttpException {}
export function check(value: unknown, status = 400, message = '请检查请求参数'): asserts value {
  if (!value) throw new Problem(message, status)
}
