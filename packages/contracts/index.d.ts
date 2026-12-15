export type ServiceKey = 'api' | 'database' | 'cache' | 'storage'

export interface HealthReport {
  checkedAt: string
  databaseMode: 'sqlite' | 'postgresql'
  services: Record<ServiceKey, boolean>
}

export interface ApiSuccess<T> {
  data: T
  requestId: string
}

export interface ApiFailure {
  code: string
  message: string
  requestId: string
}
