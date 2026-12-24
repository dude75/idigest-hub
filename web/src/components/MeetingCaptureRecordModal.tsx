import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Mic, MonitorUp, PauseIcon, PlayIcon, XIcon } from 'lucide-react'
import { Modal } from './Modal'
import { MicrophoneLevelVisualizer } from './MicrophoneLevelVisualizer'
import { AppSelect } from './app/AppSelect'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { AppSubmitButton } from './app/AdminUi'
import { cn } from '@/lib/utils'
import { appMuted } from './app/appTypography'
import {
  detachMediaRecorder,
  listAudioInputDevices,
  mediaBlobToRecordingFile,
  mediaStreamStopTracks,
  MIN_RECORDING_UPLOAD_BYTES,
  pickMediaRecorderMimeType,
  waitForMediaRecorderStop,
} from '../util/microphoneRecord'
import {
  mixMediaStreamAudio,
  releaseAudioMixSession,
  requestDisplayMediaWithAudio,
  stopDisplayVideoTracks,
  type AudioMixSession,
} from '../util/audioStreamMix'
import { detectDisplayAudioCaptureSupport } from '../util/displayCaptureSupport'
import { showError } from '../util'

type Props = {
  onClose: () => void
  onSave: (file: File) => void
  busy?: boolean
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function MeetingCaptureRecordModal({ onClose, onSave, busy }: Props) {
  const { t } = useTranslation()
  const audioSupport = detectDisplayAudioCaptureSupport()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState('default')
  const [includeMic, setIncludeMic] = useState(true)
  const [recording, setRecording] = useState(false)
  const [paused, setPaused] = useState(false)
  const [awaitingShare, setAwaitingShare] = useState(true)
  const [starting, setStarting] = useState(false)
  const [switchingDevice, setSwitchingDevice] = useState(false)
  const [durationSec, setDurationSec] = useState(0)
  const [hasAudio, setHasAudio] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deviceRestartNote, setDeviceRestartNote] = useState(false)
  const [noTabAudio, setNoTabAudio] = useState(false)
  const [shareEnded, setShareEnded] = useState(false)
  const [captureStream, setCaptureStream] = useState<MediaStream | null>(null)

  const displayStreamRef = useRef<MediaStream | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const mixSessionRef = useRef<AudioMixSession | null>(null)
  const recordStreamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const captureGenerationRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const durationRef = useRef(0)
  const mimeTypeRef = useRef<string | undefined>(undefined)

  const clearTimer = useCallback(() => {
    if (timerRef.current != null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const startDurationTimer = useCallback(() => {
    clearTimer()
    timerRef.current = window.setInterval(() => {
      durationRef.current += 1
      setDurationSec(durationRef.current)
    }, 1000)
  }, [clearTimer])

  const releaseCapture = useCallback(
    async (opts: { discardChunks: boolean }) => {
      clearTimer()
      const rec = recorderRef.current
      recorderRef.current = null
      captureGenerationRef.current += 1

      if (rec) {
        detachMediaRecorder(rec)
        if (rec.state !== 'inactive') {
          try {
            await waitForMediaRecorderStop(rec)
          } catch {
            /* drop broken session */
          }
        }
      }

      if (opts.discardChunks) {
        chunksRef.current = []
        setHasAudio(false)
      }

      releaseAudioMixSession(mixSessionRef.current)
      mixSessionRef.current = null
      mediaStreamStopTracks(micStreamRef.current)
      micStreamRef.current = null
      mediaStreamStopTracks(displayStreamRef.current)
      displayStreamRef.current = null
      recordStreamRef.current = null
      setCaptureStream(null)
      setRecording(false)
      setPaused(false)
      setNoTabAudio(false)
      setShareEnded(false)
      setAwaitingShare(true)
    },
    [clearTimer],
  )

  const pauseCapture = useCallback(() => {
    const rec = recorderRef.current
    if (!rec || rec.state !== 'recording') return
    clearTimer()
    try {
      rec.pause()
      setRecording(false)
      setPaused(true)
    } catch (e) {
      showError(e)
    }
  }, [clearTimer])

  const resumeCapture = useCallback(() => {
    const rec = recorderRef.current
    if (!rec || rec.state !== 'paused') return
    try {
      rec.resume()
      setPaused(false)
      setRecording(true)
      startDurationTimer()
    } catch (e) {
      showError(e)
    }
  }, [startDurationTimer])

  const attachShareEndedHandlers = useCallback(
    (stream: MediaStream, generation: number) => {
      const onEnded = () => {
        if (generation !== captureGenerationRef.current) return
        setShareEnded(true)
        pauseCapture()
      }
      for (const track of [...stream.getVideoTracks(), ...stream.getAudioTracks()]) {
        track.addEventListener('ended', onEnded, { once: true })
      }
    },
    [pauseCapture],
  )

  const startCapture = useCallback(
    async (opts: { selectedDeviceId: string; withMic: boolean }) => {
      if (!navigator.mediaDevices?.getDisplayMedia || !navigator.mediaDevices?.getUserMedia) {
        showError(new Error(t('library.recordMeetingUnsupported')))
        onClose()
        return
      }
      const mime = pickMediaRecorderMimeType()
      if (!mime) {
        showError(new Error(t('library.recordUnsupported')))
        onClose()
        return
      }

      await releaseCapture({ discardChunks: true })
      mimeTypeRef.current = mime
      durationRef.current = 0
      setDurationSec(0)
      setStarting(true)
      setAwaitingShare(false)

      const generation = captureGenerationRef.current

      try {
        const displayStream = await requestDisplayMediaWithAudio()
        if (generation !== captureGenerationRef.current) {
          mediaStreamStopTracks(displayStream)
          return
        }

        displayStreamRef.current = displayStream
        stopDisplayVideoTracks(displayStream)
        attachShareEndedHandlers(displayStream, generation)

        const hasDisplayAudio = displayStream.getAudioTracks().length > 0
        setNoTabAudio(!hasDisplayAudio)

        if (!hasDisplayAudio && audioSupport !== 'likely') {
          showError(new Error(t('library.recordMeetingBrowserNoAudio')))
          setStarting(false)
          await releaseCapture({ discardChunks: true })
          return
        }

        let micStream: MediaStream | null = null
        if (opts.withMic) {
          const audioConstraints: MediaTrackConstraints =
            opts.selectedDeviceId && opts.selectedDeviceId !== 'default'
              ? { deviceId: { exact: opts.selectedDeviceId } }
              : {}
          micStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
          if (generation !== captureGenerationRef.current) {
            mediaStreamStopTracks(micStream)
            mediaStreamStopTracks(displayStream)
            return
          }
          micStreamRef.current = micStream
        }

        const sources = [displayStream, micStream].filter(Boolean) as MediaStream[]
        if (sources.length === 0 || (!hasDisplayAudio && !micStream)) {
          showError(new Error(t('library.recordMeetingNoAudio')))
          setStarting(false)
          await releaseCapture({ discardChunks: true })
          return
        }

        const mixSession = mixMediaStreamAudio(sources)
        mixSessionRef.current = mixSession
        recordStreamRef.current = mixSession.stream
        setCaptureStream(mixSession.stream)

        const recorder = new MediaRecorder(mixSession.stream, { mimeType: mime })
        recorderRef.current = recorder
        recorder.ondataavailable = (e) => {
          if (generation !== captureGenerationRef.current) return
          if (e.data.size > 0) {
            chunksRef.current.push(e.data)
            setHasAudio(true)
          }
        }
        recorder.onerror = () => {
          if (generation !== captureGenerationRef.current) return
          showError(new Error(t('library.recordFailed')))
        }
        recorder.start(1000)
        setRecording(true)
        setPaused(false)
        setStarting(false)
        startDurationTimer()

        const inputs = await listAudioInputDevices()
        setDevices(inputs)
      } catch (e) {
        setStarting(false)
        if (e instanceof DOMException && e.name === 'NotAllowedError') {
          setAwaitingShare(true)
          return
        }
        showError(e)
        onClose()
      }
    },
    [attachShareEndedHandlers, audioSupport, onClose, releaseCapture, startDurationTimer, t],
  )

  useEffect(() => {
    return () => {
      void releaseCapture({ discardChunks: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount cleanup only
  }, [])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        if (navigator.mediaDevices?.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
          mediaStreamStopTracks(stream)
        }
        const inputs = await listAudioInputDevices()
        if (!cancelled) setDevices(inputs)
      } catch {
        try {
          const inputs = await listAudioInputDevices()
          if (!cancelled) setDevices(inputs)
        } catch {
          /* keep default-only list */
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  async function handleDeviceChange(nextId: string) {
    if (nextId === deviceId || switchingDevice || saving) return
    setDeviceId(nextId)
    if (awaitingShare) return
    setDeviceRestartNote(true)
    setSwitchingDevice(true)
    try {
      await startCapture({ selectedDeviceId: nextId, withMic: includeMic })
    } finally {
      setSwitchingDevice(false)
    }
  }

  async function handleIncludeMicChange(checked: boolean) {
    if (saving || starting || switchingDevice) return
    setIncludeMic(checked)
    if (awaitingShare || (!recording && !paused)) return
    setSwitchingDevice(true)
    try {
      await startCapture({ selectedDeviceId: deviceId, withMic: checked })
    } finally {
      setSwitchingDevice(false)
    }
  }

  async function finalizeRecordingBlob(): Promise<Blob> {
    const mime = mimeTypeRef.current || 'audio/webm'
    const rec = recorderRef.current
    recorderRef.current = null
    captureGenerationRef.current += 1

    if (rec) {
      detachMediaRecorder(rec)
      if (rec.state !== 'inactive') {
        await waitForMediaRecorderStop(rec)
      }
    }

    return new Blob(chunksRef.current, { type: mime })
  }

  async function handleSave() {
    if ((!hasAudio && !recording) || saving || busy || starting || switchingDevice || awaitingShare) return
    setSaving(true)
    setRecording(false)
    setPaused(false)
    clearTimer()
    try {
      const blob = await finalizeRecordingBlob()
      await releaseCapture({ discardChunks: false })

      if (blob.size < MIN_RECORDING_UPLOAD_BYTES) {
        showError(new Error(t('library.recordTooShort')))
        setSaving(false)
        setAwaitingShare(true)
        return
      }

      const mime = mimeTypeRef.current || blob.type || 'audio/webm'
      onSave(mediaBlobToRecordingFile(blob, mime))
    } catch (e) {
      showError(e)
      setSaving(false)
      setAwaitingShare(true)
    }
  }

  function handleClose() {
    void releaseCapture({ discardChunks: true })
    onClose()
  }

  const vizMode =
    awaitingShare || starting || switchingDevice
      ? 'starting'
      : recording
        ? 'recording'
        : paused
          ? 'paused'
          : 'idle'

  const statusLabel = awaitingShare
    ? ''
    : starting || switchingDevice
      ? t('library.recordStarting')
      : shareEnded
        ? t('library.recordMeetingShareEnded')
        : recording
          ? t('library.recordStatusActive')
          : paused
            ? t('library.recordStatusPaused')
            : ''

  const deviceOptions = [
    { value: 'default', label: t('library.recordDefaultMic') },
    ...devices.map((d) => ({
      value: d.deviceId,
      label: d.label || t('library.recordMicUnnamed', { id: d.deviceId.slice(0, 8) }),
    })),
  ]

  const transportDisabled = saving || Boolean(busy) || starting || switchingDevice || awaitingShare

  const transportToggleLabel = recording ? t('library.recordStop') : t('library.recordResume')
  const canToggleFromPanel =
    (recording || paused) && !starting && !switchingDevice && !saving && !busy && !awaitingShare

  const toggleRecordingTransport = () => {
    if (!canToggleFromPanel) return
    if (recording) pauseCapture()
    else resumeCapture()
  }

  const transportActions = (
    <>
      <Button type="button" variant="outline" size="sm" disabled={busy || saving} onClick={handleClose}>
        {t('common.cancel')}
      </Button>
      {recording || paused ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={transportDisabled}
          className="gap-1.5 px-2.5"
          onClick={() => toggleRecordingTransport()}
        >
          {recording ? (
            <PauseIcon className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <PlayIcon className="size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{transportToggleLabel}</span>
        </Button>
      ) : null}
      <AppSubmitButton
        size="sm"
        className="shrink-0"
        ready={(hasAudio || recording || paused) && !starting && !switchingDevice && !awaitingShare}
        busy={saving || Boolean(busy)}
        onClick={() => void handleSave()}
      >
        {t('library.recordSave')}
      </AppSubmitButton>
    </>
  )

  return (
    <Modal
      title={t('library.recordMeetingTitle')}
      description={t('library.recordMeetingHint')}
      onClose={handleClose}
      closeOnBackdrop={!recording && !paused && awaitingShare}
      panelClassName="mic-record-modal sm:max-w-xl bg-gradient-to-t from-primary/5 to-card shadow-xs dark:bg-card dark:bg-none"
    >
      <div className="flex min-w-0 flex-col gap-4">
        {awaitingShare ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border bg-card px-4 py-8 shadow-xs">
            <MonitorUp className={cn('size-10', appMuted)} aria-hidden />
            {audioSupport !== 'likely' ? (
              <p className="max-w-sm rounded-lg border border-amber-200/90 bg-amber-50 px-3 py-2 text-center text-sm text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200">
                {audioSupport === 'unavailable'
                  ? t('library.recordMeetingUnsupported')
                  : t('library.recordMeetingBrowserLimited')}
              </p>
            ) : null}
            {audioSupport === 'unavailable' ? null : (
              <p className="max-w-sm text-center text-sm text-muted-foreground">
                {audioSupport === 'likely'
                  ? t('library.recordMeetingPickHint')
                  : t('library.recordMeetingPickHintLimited')}
              </p>
            )}
            {audioSupport === 'unavailable' ? null : (
              <Button
                type="button"
                disabled={busy || saving}
                onClick={() => void startCapture({ selectedDeviceId: deviceId, withMic: includeMic })}
              >
                {t('library.recordMeetingPick')}
              </Button>
            )}
          </div>
        ) : (
          <div
            role={canToggleFromPanel ? 'button' : undefined}
            tabIndex={canToggleFromPanel ? 0 : undefined}
            aria-label={
              canToggleFromPanel
                ? recording
                  ? t('library.recordStop')
                  : t('library.recordResume')
                : undefined
            }
            onClick={() => toggleRecordingTransport()}
            onKeyDown={(event) => {
              if (!canToggleFromPanel) return
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                toggleRecordingTransport()
              }
            }}
            className={cn(
              'mic-record-panel flex w-full min-w-0 flex-col items-center gap-3 overflow-hidden rounded-xl border bg-card px-4 py-5 shadow-xs outline-none',
              recording && 'mic-record-panel--recording',
              paused && 'mic-record-panel--paused',
              (starting || switchingDevice) && 'mic-record-panel--starting',
              canToggleFromPanel &&
                'cursor-pointer transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            )}
          >
            <MicrophoneLevelVisualizer stream={captureStream} mode={vizMode} className="w-full" />
            <div className="flex min-h-[4.75rem] flex-col items-center justify-center gap-1" aria-live="polite">
              <span className="font-mono text-3xl font-medium tabular-nums tracking-tight">
                {starting || switchingDevice ? '—:——' : formatDuration(durationSec)}
              </span>
              <span
                className={cn(
                  'inline-flex h-5 min-w-[10.5rem] items-center justify-center gap-2 text-sm font-medium',
                  !statusLabel && 'invisible',
                  recording && 'text-red-600 dark:text-red-400',
                  paused && 'text-amber-700 dark:text-amber-400',
                  (starting || switchingDevice || shareEnded) && appMuted,
                )}
              >
                <span
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    recording && 'animate-pulse bg-red-500',
                    paused && 'bg-amber-500',
                    (starting || switchingDevice) && 'animate-pulse bg-muted-foreground/50',
                    shareEnded && 'bg-muted-foreground/60',
                    !statusLabel && 'bg-transparent',
                  )}
                  aria-hidden="true"
                />
                {statusLabel || t('library.recordStatusActive')}
              </span>
            </div>
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <Checkbox
                checked={includeMic}
                disabled={starting || saving || Boolean(busy) || switchingDevice || recording || paused}
                aria-label={t('library.recordMeetingIncludeMic')}
                onCheckedChange={(v) => void handleIncludeMicChange(v === true)}
              />
              <span>{t('library.recordMeetingIncludeMic')}</span>
            </label>
          </div>
          {includeMic ? (
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                <Label
                  htmlFor="meeting-record-mic-select"
                  className="flex shrink-0 cursor-default items-center p-0 font-normal"
                >
                  <Mic className={cn('size-5', appMuted)} aria-hidden />
                  <span className="sr-only">{t('library.recordMicLabel')}</span>
                </Label>
                <AppSelect
                  id="meeting-record-mic-select"
                  size="sm"
                  className="max-w-[10rem]"
                  expandMenu
                  disabled={starting || saving || Boolean(busy) || switchingDevice}
                  value={deviceId}
                  onValueChange={(v) => void handleDeviceChange(v || 'default')}
                  options={deviceOptions}
                />
              </div>
              <div className="flex shrink-0 items-center gap-1.5">{transportActions}</div>
            </div>
          ) : (
            <div className="flex justify-end">{transportActions}</div>
          )}
          <div className="flex min-h-6 flex-col items-center justify-center gap-1" aria-live="polite">
            <Badge
              variant="outline"
              className={cn(
                'h-6 max-w-full gap-1 pr-1 pl-2 font-normal',
                'border-amber-200/90 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200',
                !noTabAudio && 'pointer-events-none invisible',
              )}
            >
              <span className="max-w-[min(100%,24rem)] truncate">{t('library.recordMeetingNoTabAudio')}</span>
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                'h-6 max-w-full gap-1 pr-1 pl-2 font-normal',
                'border-red-200/90 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-300',
                !deviceRestartNote && 'pointer-events-none invisible',
              )}
            >
              <span className="max-w-[min(100%,20rem)] truncate">{t('library.recordMicChanged')}</span>
              <button
                type="button"
                aria-label={t('common.close')}
                className={cn(
                  'inline-flex shrink-0 items-center justify-center rounded-sm border-0 bg-transparent p-0',
                  'text-red-600/70 hover:text-red-800 dark:text-red-300/80 dark:hover:text-red-200',
                )}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setDeviceRestartNote(false)
                }}
              >
                <XIcon className="size-3" data-icon="inline-end" strokeWidth={2} aria-hidden />
              </button>
            </Badge>
          </div>
        </div>
      </div>
    </Modal>
  )
}