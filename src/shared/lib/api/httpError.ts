import i18n from '../../../i18n'
import { ApiError, type ApiErrorKind, type ValidationErrors } from './apiError'

export type ParsedApiBody = {
  message?: string
  code?: string
  errors: ValidationErrors
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** True when the payload looks like HTML (WAF/CDN/SPA fallback pages, etc.). */
export function looksLikeHtml(text: string, contentType: string | null): boolean {
  const trimmed = text.trimStart()
  if (/text\/html/i.test(contentType ?? '')) {
    return true
  }
  return /^<!DOCTYPE\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)
}

export function parseApiErrorBody(text: string): ParsedApiBody {
  if (!text.trim()) {
    return { errors: {} }
  }

  try {
    const body: unknown = JSON.parse(text)
    if (!isRecord(body)) {
      return { errors: {} }
    }

    const errors: ValidationErrors = {}
    if (isRecord(body.errors)) {
      for (const [field, value] of Object.entries(body.errors)) {
        if (Array.isArray(value)) {
          errors[field] = value.filter((item): item is string => typeof item === 'string')
        } else if (typeof value === 'string') {
          errors[field] = [value]
        }
      }
    }

    return {
      message: typeof body.message === 'string' ? body.message : undefined,
      code: typeof body.code === 'string' ? body.code : undefined,
      errors,
    }
  } catch {
    return { errors: {} }
  }
}

export function correlationIdFromHeaders(headers: Headers): string | undefined {
  const value = headers.get('X-Request-Id') ?? headers.get('X-Correlation-Id')
  const trimmed = value?.trim()
  return trimmed || undefined
}

/**
 * Localized product copy for known statuses.
 * Does not assume every 403 is WAF — callers distinguish HTML/blocked vs JSON/app denials.
 */
export function statusMessage(status: number, options: { blocked?: boolean } = {}): string {
  switch (status) {
    case 400:
      return i18n.t('errors:badRequest')
    case 401:
      return i18n.t('errors:unauthenticated')
    case 403:
      return options.blocked ? i18n.t('errors:requestBlocked') : i18n.t('errors:forbidden')
    case 404:
      return i18n.t('errors:notFound')
    case 405:
      return i18n.t('errors:methodNotAllowed')
    case 409:
      return i18n.t('errors:conflict')
    case 413:
      return i18n.t('errors:payloadTooLarge')
    case 419:
      return i18n.t('errors:sessionExpired')
    case 429:
      return i18n.t('errors:tooManyRequests')
    case 502:
    case 503:
    case 504:
      return i18n.t('errors:serviceUnavailable')
    default:
      return status >= 500 ? i18n.t('errors:server') : i18n.t('errors:generic')
  }
}

export function buildHttpApiError(input: {
  status: number
  text: string
  contentType: string | null
  correlationId?: string
}): ApiError {
  const { status, text, contentType, correlationId } = input
  const html = looksLikeHtml(text, contentType)
  const parsed = html ? { errors: {} as ValidationErrors } : parseApiErrorBody(text)
  // App denials usually return JSON (even `{}`). Edge/WAF blocks tend to be HTML or empty non-JSON.
  // Do not treat every empty-message 403 as a security block.
  const looksLikeJson =
    !html &&
    (/application\/json/i.test(contentType ?? '') ||
      (() => {
        try {
          JSON.parse(text)
          return true
        } catch {
          return false
        }
      })())
  const blocked = status === 403 && (html || !looksLikeJson)

  let kind: ApiErrorKind = 'http'
  let message: string
  let debugMessage = `HTTP ${status}`

  if (status === 422) {
    kind = 'validation'
    const firstFieldMessage = Object.values(parsed.errors)[0]?.[0]
    message = parsed.message ?? firstFieldMessage ?? i18n.t('errors:validationFailed')
  } else if ([401, 419, 429].includes(status)) {
    message = statusMessage(status)
  } else if (status === 403) {
    message = statusMessage(status, { blocked })
  } else if (status === 413 || status === 405 || status === 409 || status === 400) {
    message = statusMessage(status)
  } else if (status >= 500) {
    message = statusMessage(status)
    if (parsed.message) {
      debugMessage = `HTTP ${status}: ${parsed.message}`
    }
  } else {
    message = parsed.message?.trim() || statusMessage(status)
  }

  if (html) {
    debugMessage = `${debugMessage} (HTML body)`
  }

  return new ApiError(message, status, undefined, parsed.errors, kind, debugMessage, {
    code: parsed.code,
    correlationId,
    blocked,
  })
}

export function invalidSuccessBodyError(cause: unknown, correlationId?: string): ApiError {
  return new ApiError(
    i18n.t('errors:unexpectedResponse'),
    undefined,
    cause,
    {},
    'invalid_response',
    'Successful HTTP response contained invalid JSON or unexpected HTML',
    { correlationId },
  )
}
