import { describe, expect, it } from 'vitest'
import {
  AVATAR_MULTIPART_OVERHEAD_BYTES,
  avatarFileBudgetBytes,
  mergeAvatarUploadLimits,
} from './avatarUploadLimits'

describe('avatarUploadLimits', () => {
  it('uses product max alone when no edge ceiling is configured', () => {
    const limits = mergeAvatarUploadLimits(
      { max_upload_kb: 2048, max_request_body_kb: null, output_dimension: 512 },
      {
        maxUploadKb: 2048,
        maxRequestBodyKb: 8,
        outputDimension: 512,
        minDimension: 32,
        acceptedTypes: ['image/jpeg'],
      },
    )

    expect(limits.maxRequestBodyKb).toBeNull()
    expect(avatarFileBudgetBytes(limits)).toBe(2048 * 1024)
  })

  it('targets ~6 KB when the edge ceiling is 8 KB', () => {
    const limits = mergeAvatarUploadLimits({
      max_upload_kb: 2048,
      max_request_body_kb: 8,
      output_dimension: 512,
    })

    const budget = avatarFileBudgetBytes(limits)
    expect(budget).toBe(Math.min(2048 * 1024, 8 * 1024 - AVATAR_MULTIPART_OVERHEAD_BYTES, Math.floor(8 * 1024 * 0.75)))
    expect(budget).toBe(6144)
  })

  it('refuses a zero/negative effective budget when the edge ceiling is tiny', () => {
    const limits = mergeAvatarUploadLimits({ max_request_body_kb: 1, max_upload_kb: 2048 })
    expect(avatarFileBudgetBytes(limits)).toBe(0)
  })
})
