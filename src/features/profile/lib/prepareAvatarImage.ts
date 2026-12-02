import {
  AVATAR_MIN_ENCODE_QUALITY,
  type AvatarUploadLimits,
  avatarFileBudgetBytes,
} from './avatarUploadLimits'

export type PrepareAvatarFailureReason = 'unsupported' | 'decode_failed' | 'cannot_compress' | 'too_small'

export type PrepareAvatarResult =
  | { ok: true; file: File; previewUrl: string; width: number; height: number }
  | { ok: false; reason: PrepareAvatarFailureReason }

const DIMENSION_STEPS = [512, 384, 256, 192, 128, 96] as const
const QUALITY_STEPS = [0.82, 0.7, 0.58, 0.5, AVATAR_MIN_ENCODE_QUALITY] as const

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('decode_failed'))
    }
    image.src = url
  })
}

function drawSquare(image: HTMLImageElement, size: number): HTMLCanvasElement {
  const side = Math.min(image.naturalWidth, image.naturalHeight)
  const sx = Math.floor((image.naturalWidth - side) / 2)
  const sy = Math.floor((image.naturalHeight - side) / 2)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('canvas_unavailable')
  }
  // Flatten transparency onto a dark surface so JPEG fallback stays readable.
  ctx.fillStyle = '#0B0F1B'
  ctx.fillRect(0, 0, size, size)
  ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size)
  return canvas
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality)
  })
}

/**
 * Centre-crops, resizes and compresses an avatar so the multipart request can
 * satisfy product + optional edge body ceilings. Never silently ships an oversize file.
 */
export async function prepareAvatarImage(file: File, limits: AvatarUploadLimits): Promise<PrepareAvatarResult> {
  if (!limits.acceptedTypes.includes(file.type)) {
    return { ok: false, reason: 'unsupported' }
  }

  let image: HTMLImageElement
  try {
    image = await loadImage(file)
  } catch {
    return { ok: false, reason: 'decode_failed' }
  }

  const minSide = Math.min(image.naturalWidth, image.naturalHeight)
  if (minSide < limits.minDimension) {
    return { ok: false, reason: 'too_small' }
  }

  const budget = avatarFileBudgetBytes(limits)
  if (budget <= 0) {
    return { ok: false, reason: 'cannot_compress' }
  }

  const maxDim = Math.min(limits.outputDimension, minSide)
  const dimensions: number[] = DIMENSION_STEPS.filter((step) => step <= maxDim)
  if (dimensions.length === 0 || dimensions[0] !== maxDim) {
    dimensions.unshift(maxDim)
  }

  // Prefer WebP; fall back to JPEG when the browser cannot encode WebP blobs.
  const mimeCandidates = ['image/webp', 'image/jpeg'] as const
  let bestUnderBudget: { blob: Blob; type: string; size: number } | null = null

  for (const size of dimensions) {
    const canvas = drawSquare(image, size)
    for (const type of mimeCandidates) {
      for (const quality of QUALITY_STEPS) {
        const blob = await canvasToBlob(canvas, type, quality)
        if (!blob || blob.size <= 0) {
          continue
        }
        if (blob.size <= budget) {
          const extension = type === 'image/webp' ? 'webp' : 'jpg'
          const prepared = new File([blob], `avatar.${extension}`, { type, lastModified: Date.now() })
          const previewUrl = URL.createObjectURL(prepared)
          return { ok: true, file: prepared, previewUrl, width: size, height: size }
        }
        if (!bestUnderBudget || blob.size < bestUnderBudget.size) {
          bestUnderBudget = { blob, type, size: blob.size }
        }
      }
    }
  }

  // Could not meet the budget above the minimum quality/size floor.
  void bestUnderBudget
  return { ok: false, reason: 'cannot_compress' }
}
