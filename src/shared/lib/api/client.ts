import i18n, { normalizeLanguage } from '../../../i18n'
import { ApiError } from './apiError'
import {
  buildHttpApiError,
  correlationIdFromHeaders,
  invalidSuccessBodyError,
  looksLikeHtml,
} from './httpError'

export { ApiError, type ApiErrorKind, type ValidationErrors } from './apiError'

// The local API is only a development default. A production build without
// VITE_API_BASE_URL uses same-origin paths and never contains a local address.
const DEFAULT_BASE_URL = import.meta.env.DEV ? 'http://localhost:8000' : ''
const DEFAULT_TIMEOUT_MS = 8_000
const XSRF_COOKIE_NAME = 'XSRF-TOKEN'
const XSRF_HEADER_NAME = 'X-XSRF-TOKEN'

export interface ApiClientOptions {
  baseUrl?: string
  timeoutMs?: number
  /** Called whenever the API answers 401 so the app can drop its session state. */
  onUnauthorized?: (error: ApiError) => void
}

export interface RequestOptions {
  body?: unknown
  signal?: AbortSignal
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'

function acceptLanguage(): string {
  return normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)
}

/** Reads the (URL-encoded) XSRF token Laravel stores in a readable cookie. Never persisted elsewhere. */
export function readXsrfToken(): string | null {
  if (typeof document === 'undefined') {
    return null
  }

  for (const part of document.cookie.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) {
      continue
    }
    if (part.slice(0, separator).trim() === XSRF_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim())
      } catch {
        return null
      }
    }
  }

  return null
}

export class ApiClient {
  private readonly baseUrl: string
  private readonly timeoutMs: number
  private unauthorizedHandler: ((error: ApiError) => void) | undefined

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '')
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.unauthorizedHandler = options.onUnauthorized
  }

  setUnauthorizedHandler(handler: ((error: ApiError) => void) | undefined): void {
    this.unauthorizedHandler = handler
  }

  /** Resolves a possibly relative API path/URL (e.g. avatar URLs) against the configured base URL. */
  resolveUrl(pathOrUrl: string): string {
    return /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${this.baseUrl}${pathOrUrl}`
  }

  async get<TResponse>(path: string, signal?: AbortSignal): Promise<TResponse> {
    return this.send<TResponse>('GET', path, { signal })
  }

  async post<TResponse>(path: string, body?: unknown, signal?: AbortSignal): Promise<TResponse> {
    return this.request<TResponse>('POST', path, { body, signal })
  }

  async put<TResponse>(path: string, body?: unknown, signal?: AbortSignal): Promise<TResponse> {
    return this.request<TResponse>('PUT', path, { body, signal })
  }

  async patch<TResponse>(path: string, body?: unknown, signal?: AbortSignal): Promise<TResponse> {
    return this.request<TResponse>('PATCH', path, { body, signal })
  }

  async delete<TResponse = void>(path: string, signal?: AbortSignal): Promise<TResponse> {
    return this.request<TResponse>('DELETE', path, { signal })
  }

  /** Multipart upload; the browser sets the Content-Type boundary itself. */
  async upload<TResponse>(path: string, formData: FormData, signal?: AbortSignal): Promise<TResponse> {
    return this.request<TResponse>('POST', path, { body: formData, signal })
  }

  /** Primes the Sanctum session + XSRF-TOKEN cookies. Call before login/register. */
  async ensureCsrfCookie(signal?: AbortSignal): Promise<void> {
    await this.send<void>('GET', '/sanctum/csrf-cookie', { signal })
  }

  private async request<TResponse>(
    method: Exclude<HttpMethod, 'GET'>,
    path: string,
    options: RequestOptions,
  ): Promise<TResponse> {
    if (readXsrfToken() === null) {
      await this.ensureCsrfCookie(options.signal)
    }

    try {
      return await this.send<TResponse>(method, path, options)
    } catch (error) {
      if (error instanceof ApiError && error.status === 419) {
        // The session/CSRF pair expired: refresh the cookie and retry exactly once.
        await this.ensureCsrfCookie(options.signal)
        return this.send<TResponse>(method, path, options)
      }
      throw error
    }
  }

  private buildHeaders(method: HttpMethod, body: unknown): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Accept-Language': acceptLanguage(),
    }

    if (method === 'GET') {
      return headers
    }

    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json'
    }

    const xsrfToken = readXsrfToken()
    if (xsrfToken) {
      headers[XSRF_HEADER_NAME] = xsrfToken
    }

    return headers
  }

  private async send<TResponse>(
    method: HttpMethod,
    path: string,
    options: RequestOptions,
  ): Promise<TResponse> {
    const timeoutController = new AbortController()
    const timeoutId = window.setTimeout(() => timeoutController.abort(), this.timeoutMs)
    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutController.signal])
      : timeoutController.signal
    const { body } = options

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: this.buildHeaders(method, body),
        credentials: 'include',
        ...(body === undefined
          ? {}
          : { body: body instanceof FormData ? body : JSON.stringify(body) }),
        signal: combinedSignal,
      })

      const correlationId = correlationIdFromHeaders(response.headers)
      const text = await response.text()
      const contentType = response.headers.get('content-type')

      if (!response.ok) {
        throw buildHttpApiError({
          status: response.status,
          text,
          contentType,
          correlationId,
        })
      }

      if (text === '') {
        return undefined as TResponse
      }

      if (looksLikeHtml(text, contentType)) {
        throw invalidSuccessBodyError(new Error('HTML body on success'), correlationId)
      }

      try {
        return JSON.parse(text) as TResponse
      } catch (cause) {
        throw invalidSuccessBodyError(cause, correlationId)
      }
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.status === 401) {
          this.unauthorizedHandler?.(error)
        }
        throw error
      }
      if (options.signal?.aborted) {
        throw new ApiError(i18n.t('errors:generic'), undefined, error, {}, 'aborted', 'Request aborted by caller')
      }
      if (timeoutController.signal.aborted) {
        throw new ApiError(
          i18n.t('errors:timeout'),
          undefined,
          error,
          {},
          'timeout',
          `Request timed out after ${this.timeoutMs}ms`,
        )
      }
      // Only genuine transport failures belong here — never HTTP/HTML/JSON parse issues.
      throw new ApiError(i18n.t('errors:offline'), undefined, error, {}, 'network', 'Network request failed')
    } finally {
      window.clearTimeout(timeoutId)
    }
  }
}

export const apiClient = new ApiClient({
  baseUrl: import.meta.env.VITE_API_BASE_URL || DEFAULT_BASE_URL,
})
