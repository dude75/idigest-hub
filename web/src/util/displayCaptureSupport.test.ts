import { describe, expect, it } from 'vitest'
import {
  detectDisplayAudioCaptureSupport,
  meetingRecordHintKey,
  type DisplayAudioCaptureEnv,
} from './displayCaptureSupport'

const getDisplayMedia = () => Promise.resolve({} as MediaStream)

function env(partial: DisplayAudioCaptureEnv): DisplayAudioCaptureEnv {
  return { getDisplayMedia, ...partial }
}

describe('detectDisplayAudioCaptureSupport', () => {
  it('returns unavailable without getDisplayMedia', () => {
    expect(detectDisplayAudioCaptureSupport({ userAgent: 'Chrome/141.0.0.0' })).toBe('unavailable')
  })

  it('treats desktop Chrome as likely', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
          userAgentData: {
            brands: [
              { brand: 'Chromium', version: '141' },
              { brand: 'Google Chrome', version: '141' },
            ],
            mobile: false,
          },
          platform: 'MacIntel',
          maxTouchPoints: 0,
        }),
      ),
    ).toBe('likely')
  })

  it('treats desktop Edge as likely from UA fallback', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
          platform: 'Win32',
          maxTouchPoints: 0,
        }),
      ),
    ).toBe('likely')
  })

  it('treats Firefox desktop as unlikely', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
          platform: 'MacIntel',
          maxTouchPoints: 0,
        }),
      ),
    ).toBe('unlikely')
  })

  it('treats Safari desktop as unlikely', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
          platform: 'MacIntel',
          maxTouchPoints: 0,
        }),
      ),
    ).toBe('unlikely')
  })

  it('treats Chrome Android as unlikely', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent:
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
          userAgentData: {
            brands: [{ brand: 'Chromium', version: '141' }],
            mobile: true,
          },
        }),
      ),
    ).toBe('unlikely')
  })

  it('treats iPadOS desktop UA as unlikely', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
          platform: 'MacIntel',
          maxTouchPoints: 5,
        }),
      ),
    ).toBe('unlikely')
  })

  it('treats Chrome on iOS as unlikely', () => {
    expect(
      detectDisplayAudioCaptureSupport(
        env({
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1',
          platform: 'iPhone',
          maxTouchPoints: 5,
        }),
      ),
    ).toBe('unlikely')
  })
})

describe('meetingRecordHintKey', () => {
  it('uses the limited hint unless capture is likely', () => {
    expect(meetingRecordHintKey('likely')).toBe('library.recordMeeting')
    expect(meetingRecordHintKey('unlikely')).toBe('library.recordMeetingLimited')
    expect(meetingRecordHintKey('unavailable')).toBe('library.recordMeetingLimited')
  })
})
