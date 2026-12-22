import { randomBytes } from 'node:crypto'

export const serial = (prefix: string) => prefix + randomBytes(8).toString('hex').toUpperCase()
