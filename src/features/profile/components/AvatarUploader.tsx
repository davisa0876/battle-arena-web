import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert } from '../../../shared/components/ui/Alert'
import { Button } from '../../../shared/components/ui/Button'
import { useFormSubmission } from '../../../shared/hooks/useFormSubmission'
import { ApiError, apiClient, asRecord, unwrapData } from '../../../shared/lib/api'
import { deleteAvatar, uploadAvatar } from '../api/profile'
import { bumpAvatarVersion, withAvatarVersion } from '../lib/avatarUrl'
import {
  type AvatarUploadLimits,
  envAvatarUploadLimits,
  mergeAvatarUploadLimits,
} from '../lib/avatarUploadLimits'
import { prepareAvatarImage } from '../lib/prepareAvatarImage'
import type { PlayerProfile } from '../types'
import { PlayerAvatar } from './PlayerAvatar'

/** @deprecated Prefer limits from game rules / env — kept for tests that import the product default. */
export const AVATAR_MAX_BYTES = envAvatarUploadLimits().maxUploadKb * 1024
export const AVATAR_ACCEPTED_TYPES = envAvatarUploadLimits().acceptedTypes

interface AvatarUploaderProps {
  profile: PlayerProfile
  /** Called after the API accepted an upload/removal so the app can reload `/api/me`. */
  onChanged: () => Promise<unknown>
}

export function AvatarUploader({ profile, onChanged }: AvatarUploaderProps) {
  const { t } = useTranslation(['profile', 'validation', 'errors'])
  const { submitting, fieldErrors, formError, submit, fail, clear } = useFormSubmission()
  const [limits, setLimits] = useState<AvatarUploadLimits>(() => envAvatarUploadLimits())
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [notice, setNotice] = useState<'uploaded' | 'removed' | null>(null)
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null)
  const [preparing, setPreparing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void apiClient
      .get<unknown>('/api/game/rules', controller.signal)
      .then((payload) => {
        const data = asRecord(unwrapData(payload))
        const avatar = asRecord(data.avatar)
        setLimits(
          mergeAvatarUploadLimits({
            max_upload_kb: typeof avatar.max_upload_kb === 'number' ? avatar.max_upload_kb : null,
            max_request_body_kb:
              avatar.max_request_body_kb === null
                ? null
                : typeof avatar.max_request_body_kb === 'number'
                  ? avatar.max_request_body_kb
                  : undefined,
            output_dimension: typeof avatar.output_dimension === 'number' ? avatar.output_dimension : null,
            min_dimension: typeof avatar.min_dimension === 'number' ? avatar.min_dimension : null,
            allowed_mime_types: Array.isArray(avatar.allowed_mime_types)
              ? avatar.allowed_mime_types.filter((item): item is string => typeof item === 'string')
              : null,
          }),
        )
      })
      .catch(() => {
        // Keep env/defaults; upload still works with product max only.
      })
    return () => controller.abort()
  }, [])

  useEffect(
    () => () => {
      if (previewRef.current) {
        URL.revokeObjectURL(previewRef.current)
      }
    },
    [],
  )

  const replacePreview = (nextUrl: string | null) => {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current)
    }
    previewRef.current = nextUrl
    setPreview(nextUrl)
  }

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0] ?? null
    setNotice(null)
    clear()
    setFile(null)
    replacePreview(null)

    if (!selected) {
      return
    }

    if (!limits.acceptedTypes.includes(selected.type)) {
      fail({ avatar: [t('validation:avatarType')] })
      event.target.value = ''
      return
    }

    const productMaxBytes = limits.maxUploadKb * 1024
    if (selected.size > productMaxBytes && limits.maxRequestBodyKb === null) {
      fail({ avatar: [t('validation:avatarSize', { maxMb: limits.maxUploadKb / 1024 })] })
      event.target.value = ''
      return
    }

    setPreparing(true)
    void prepareAvatarImage(selected, limits)
      .then((result) => {
        if (!result.ok) {
          const message =
            result.reason === 'unsupported'
              ? t('validation:avatarType')
              : result.reason === 'too_small'
                ? t('validation:avatarTooSmall', { min: limits.minDimension })
                : result.reason === 'cannot_compress'
                  ? t('validation:avatarCannotCompress')
                  : t('validation:avatarDecodeFailed')
          fail({ avatar: [message] })
          event.target.value = ''
          return
        }
        setFile(result.file)
        replacePreview(result.previewUrl)
      })
      .finally(() => {
        setPreparing(false)
      })
  }

  const reset = () => {
    setFile(null)
    replacePreview(null)
    if (inputRef.current) {
      inputRef.current.value = ''
    }
  }

  const upload = async () => {
    setNotice(null)
    if (!file) {
      fail({ avatar: [t('validation:avatarRequired')] })
      return
    }

    setBusy('upload')
    const ok = await submit(async () => {
      try {
        await uploadAvatar(file)
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.status === 413) {
            throw new ApiError(t('errors:payloadTooLarge'), 413, error, {}, 'http', error.debugMessage, {
              correlationId: error.correlationId,
            })
          }
          if (error.blocked || (error.status === 403 && error.kind === 'http')) {
            // Blocked edge responses often look like 403 HTML; keep actionable upload copy.
            if (error.blocked) {
              throw new ApiError(t('errors:requestBlocked'), 403, error, {}, 'http', error.debugMessage, {
                correlationId: error.correlationId,
                blocked: true,
              })
            }
          }
        }
        throw error
      }
      bumpAvatarVersion()
      await onChanged()
    })
    setBusy(null)
    if (ok) {
      reset()
      setNotice('uploaded')
    }
  }

  const remove = async () => {
    setNotice(null)
    setBusy('remove')
    const ok = await submit(async () => {
      await deleteAvatar()
      bumpAvatarVersion()
      await onChanged()
    })
    setBusy(null)
    if (ok) {
      reset()
      setNotice('removed')
    }
  }

  const error = fieldErrors.avatar?.[0]
  const hintMaxMb = limits.maxUploadKb / 1024
  const edgeKb = limits.maxRequestBodyKb
  const disabled = submitting || preparing

  return (
    <section aria-labelledby="avatar-section-heading" className="rounded-[24px] border border-border bg-surface/70 p-6 shadow-card">
      <h2 id="avatar-section-heading" className="mb-4 mt-0 font-display text-xl font-semibold text-white">
        {t('profile:edit.avatarSection')}
      </h2>
      <div className="flex flex-wrap items-center gap-6">
        <PlayerAvatar
          src={preview ?? withAvatarVersion(profile.avatar_url)}
          alt={t('profile:identity.avatarAlt', { name: profile.display_name })}
          initialsFrom={profile.display_name}
          className="size-28"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div>
            <label htmlFor="avatar-file" className="mb-1.5 block text-sm font-semibold text-white">
              {t('profile:edit.chooseFile')}
            </label>
            <input
              ref={inputRef}
              id="avatar-file"
              type="file"
              name="avatar"
              accept={limits.acceptedTypes.join(',')}
              onChange={handleChange}
              aria-describedby="avatar-hint"
              aria-invalid={error ? true : undefined}
              disabled={disabled}
              className="block w-full text-sm text-arena-300 file:mr-3 file:cursor-pointer file:rounded-lg file:border file:border-border file:bg-background file:px-3 file:py-2 file:font-semibold file:text-electric"
            />
            <p id="avatar-hint" className="mb-0 mt-1.5 text-xs text-arena-300/60">
              {edgeKb
                ? t('profile:edit.avatarHintEdge', { maxMb: hintMaxMb, edgeKb })
                : t('profile:edit.avatarHint', { maxMb: hintMaxMb })}
            </p>
            {preparing && (
              <p className="mb-0 mt-1 text-xs text-arena-300/80">{t('profile:edit.preparing')}</p>
            )}
            {file && !preparing && (
              <p className="mb-0 mt-1 text-xs text-arena-300/80">
                {t('profile:edit.selectedFile', { name: file.name })}{' '}
                ({Math.round(file.size / 1024 * 10) / 10} KB)
              </p>
            )}
          </div>
          {error && (
            <p role="alert" className="m-0 text-xs font-semibold text-signal-bad">
              {error}
            </p>
          )}
          {formError && <Alert variant="error">{formError}</Alert>}
          {notice && (
            <Alert variant="success">
              {notice === 'uploaded' ? t('profile:edit.avatarUploaded') : t('profile:edit.avatarRemoved')}
            </Alert>
          )}
          <div className="flex flex-wrap gap-3">
            <Button disabled={disabled || !file} onClick={() => void upload()}>
              {busy === 'upload' ? t('profile:edit.uploading') : t('profile:edit.upload')}
            </Button>
            {profile.avatar_url && (
              <Button variant="danger" disabled={disabled} onClick={() => void remove()}>
                {busy === 'remove' ? t('profile:edit.removing') : t('profile:edit.remove')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
