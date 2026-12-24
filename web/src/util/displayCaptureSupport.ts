export type DisplayAudioCaptureSupport = 'likely' | 'unlikely' | 'unavailable'

export type DisplayAudioCaptureEnv = {
  getDisplayMedia?: unknown
  userAgent?: string
  userAgentData?: {
    brands?: { brand: string; version?: string }[]
    mobile?: boolean
  }
  maxTouchPoints?: number
  platform?: string
}

type NavigatorWithUaData = Navigator & {
  userAgentData?: DisplayAudioCaptureEnv['userAgentData']
}

export function readDisplayAudioCaptureEnv(
  nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator,
): DisplayAudioCaptureEnv {
  if (!nav) return {}
  const uaNav = nav as NavigatorWithUaData
  return {
    getDisplayMedia: nav.mediaDevices?.getDisplayMedia,
    userAgent: nav.userAgent,
    userAgentData: uaNav.userAgentData,
    maxTouchPoints: nav.maxTouchPoints,
    platform: nav.platform,
  }
}

function isMobileCaptureEnv(env: DisplayAudioCaptureEnv): boolean {
  if (env.userAgentData?.mobile) return true
  const ua = env.userAgent ?? ''
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true
  const platform = env.platform ?? ''
  const touchPoints = env.maxTouchPoints ?? 0
  if ((platform === 'MacIntel' || /Macintosh/i.test(ua)) && touchPoints > 1) return true
  return false
}

function brandLooksChromium(brand: string): boolean {
  const value = brand.trim().toLowerCase()
  return (
    value === 'chromium' ||
    value === 'google chrome' ||
    value === 'microsoft edge' ||
    value === 'opera' ||
    value === 'brave' ||
    value === 'vivaldi'
  )
}

function isChromiumCaptureEnv(env: DisplayAudioCaptureEnv): boolean {
  const brands = env.userAgentData?.brands
  if (brands && brands.length > 0) {
    return brands.some((entry) => brandLooksChromium(entry.brand))
  }

  const ua = env.userAgent ?? ''
  if (/Firefox\/|FxiOS|Focus\//i.test(ua)) return false
  if (/CriOS|EdgiOS|OPiOS|FxiOS/i.test(ua)) return false
  if (/Chrome\/|Chromium\/|Edg\/|OPR\//i.test(ua)) return true
  return false
}

/** Heuristic: Chromium desktop is the only engine that currently returns display audio. */
export function detectDisplayAudioCaptureSupport(
  env: DisplayAudioCaptureEnv = readDisplayAudioCaptureEnv(),
): DisplayAudioCaptureSupport {
  if (typeof env.getDisplayMedia !== 'function') return 'unavailable'
  if (isMobileCaptureEnv(env)) return 'unlikely'
  if (isChromiumCaptureEnv(env)) return 'likely'
  return 'unlikely'
}

export function meetingRecordHintKey(
  support: DisplayAudioCaptureSupport = detectDisplayAudioCaptureSupport(),
): 'library.recordMeeting' | 'library.recordMeetingLimited' {
  return support === 'likely' ? 'library.recordMeeting' : 'library.recordMeetingLimited'
}
