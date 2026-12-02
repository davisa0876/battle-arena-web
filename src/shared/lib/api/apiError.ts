export type ValidationErrors = Record<string, string[]>

export type ApiErrorKind =
  | 'timeout'
  | 'network'
  | 'validation'
  | 'http'
  | 'aborted'
  | 'invalid_response'
  | 'unknown'

export interface ApiErrorMeta {
  code?: string
  correlationId?: string
  /** True when a 403 looked like an edge/security block (HTML / non-JSON), not an app permission denial. */
  blocked?: boolean
}

export class ApiError extends Error {
  readonly status: number | undefined
  readonly errors: ValidationErrors
  readonly kind: ApiErrorKind
  /** Technical detail for logs only — never render in the UI. */
  readonly debugMessage: string | undefined
  readonly code: string | undefined
  readonly correlationId: string | undefined
  readonly blocked: boolean
  override readonly cause: unknown

  constructor(
    message: string,
    status?: number,
    cause?: unknown,
    errors: ValidationErrors = {},
    kind: ApiErrorKind = 'unknown',
    debugMessage?: string,
    meta: ApiErrorMeta = {},
  ) {
    super(message, { cause })
    this.name = 'ApiError'
    this.status = status
    this.cause = cause
    this.errors = errors
    this.kind = kind
    this.debugMessage = debugMessage
    this.code = meta.code
    this.correlationId = meta.correlationId
    this.blocked = Boolean(meta.blocked)
  }

  get isValidation(): boolean {
    return this.status === 422 || this.kind === 'validation'
  }

  /** First validation message for a field, if the API reported one. */
  firstError(field: string): string | undefined {
    return this.errors[field]?.[0]
  }
}
