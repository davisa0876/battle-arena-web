/**
 * Avatar upload budgets.
 *
 * - Product max (`maxUploadKb`) mirrors Laravel validation.
 * - Edge body ceiling (`maxRequestBodyKb`) is optional and environment-specific
 *   (production CloudFront WAF SizeRestrictions_BODY ≈ 8 KB). Never hardcode WAF
 *   into the whole app — prefer API rules + Vite env for the active deploy.
 */

export interface AvatarUploadLimits {
  maxUploadKb: number
  maxRequestBodyKb: number | null
  outputDimension: number
  minDimension: number
  acceptedTypes: readonly string[]
}

/** Multipart form overhead allowance (field headers + boundary), bytes. */
export const AVATAR_MULTIPART_OVERHEAD_BYTES = 1_500

/** Lowest acceptable encode quality before we refuse the upload. */
export const AVATAR_MIN_ENCODE_QUALITY = 0.45

const DEFAULT_LIMITS: AvatarUploadLimits = {
  maxUploadKb: 2048,
  maxRequestBodyKb: null,
  outputDimension: 512,
  minDimension: 32,
  acceptedTypes: ['image/jpeg', 'image/png', 'image/webp'],
}

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number.parseInt(value, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

/** Bootstrap limits from Vite env (used before / while game rules load). */
export function envAvatarUploadLimits(): AvatarUploadLimits {
  const bodyKb = parsePositiveInt(import.meta.env.VITE_AVATAR_MAX_REQUEST_BODY_KB)
  const uploadKb = parsePositiveInt(import.meta.env.VITE_AVATAR_MAX_UPLOAD_KB)

  return {
    ...DEFAULT_LIMITS,
    maxUploadKb: uploadKb ?? DEFAULT_LIMITS.maxUploadKb,
    maxRequestBodyKb: bodyKb,
  }
}

/** Merge published `GET /api/game/rules` avatar fields over env/defaults. */
export function mergeAvatarUploadLimits(
  rulesAvatar: Partial<{
    max_upload_kb: number | null
    max_request_body_kb: number | null | undefined
    output_dimension: number | null
    min_dimension: number | null
    allowed_mime_types: string[] | null
  }> | null | undefined,
  base: AvatarUploadLimits = envAvatarUploadLimits(),
): AvatarUploadLimits {
  if (!rulesAvatar) {
    return base
  }

  const maxUploadKb = parsePositiveInt(rulesAvatar.max_upload_kb) ?? base.maxUploadKb
  const outputDimension = parsePositiveInt(rulesAvatar.output_dimension) ?? base.outputDimension
  const minDimension = parsePositiveInt(rulesAvatar.min_dimension) ?? base.minDimension
  // Explicit null from API means “no edge ceiling” (local); undefined keeps env override.
  const maxRequestBodyKb =
    rulesAvatar.max_request_body_kb === null
      ? null
      : rulesAvatar.max_request_body_kb === undefined
        ? base.maxRequestBodyKb
        : (parsePositiveInt(rulesAvatar.max_request_body_kb) ?? base.maxRequestBodyKb)
  const acceptedTypes =
    Array.isArray(rulesAvatar.allowed_mime_types) && rulesAvatar.allowed_mime_types.length > 0
      ? rulesAvatar.allowed_mime_types.filter((item): item is string => typeof item === 'string')
      : base.acceptedTypes

  return {
    maxUploadKb,
    maxRequestBodyKb,
    outputDimension,
    minDimension,
    acceptedTypes,
  }
}

/**
 * Max file bytes we may put in the multipart part.
 * When an edge body ceiling exists, target ~75% of that ceiling (~6 KB for 8 KB WAF).
 */
export function avatarFileBudgetBytes(limits: AvatarUploadLimits): number {
  const productBytes = limits.maxUploadKb * 1024
  if (limits.maxRequestBodyKb === null) {
    return productBytes
  }

  const edgeBytes = limits.maxRequestBodyKb * 1024
  const afterOverhead = Math.max(0, edgeBytes - AVATAR_MULTIPART_OVERHEAD_BYTES)
  const target = Math.floor(edgeBytes * 0.75)

  return Math.min(productBytes, afterOverhead, target)
}
