import { beforeEach, describe, expect, it } from 'vitest'
import i18n from '../../../i18n'
import { buildHttpApiError, looksLikeHtml, parseApiErrorBody } from './httpError'

describe('httpError helpers', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('detects HTML bodies', () => {
    expect(looksLikeHtml('<!DOCTYPE html><html></html>', 'text/html')).toBe(true)
    expect(looksLikeHtml('{"message":"ok"}', 'application/json')).toBe(false)
  })

  it('parses Laravel validation envelopes', () => {
    expect(parseApiErrorBody(JSON.stringify({ message: 'fail', errors: { avatar: ['too big'] } }))).toEqual({
      message: 'fail',
      code: undefined,
      errors: { avatar: ['too big'] },
    })
  })

  it('preserves correlation ids on HTTP errors', () => {
    const error = buildHttpApiError({
      status: 500,
      text: '',
      contentType: null,
      correlationId: 'abc',
    })
    expect(error.correlationId).toBe('abc')
    expect(error.message).toBe('Something went wrong on our end. Please try again.')
  })
})
