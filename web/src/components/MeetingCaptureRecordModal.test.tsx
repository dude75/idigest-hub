import { cleanup, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithI18n } from '@/test/renderWithI18n'
import { MeetingCaptureRecordModal } from './MeetingCaptureRecordModal'
import { detectDisplayAudioCaptureSupport } from '../util/displayCaptureSupport'

vi.mock('../util/displayCaptureSupport', () => ({
  detectDisplayAudioCaptureSupport: vi.fn(() => 'likely'),
}))

const detectSupport = vi.mocked(detectDisplayAudioCaptureSupport)

describe('MeetingCaptureRecordModal', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    detectSupport.mockReturnValue('likely')
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getDisplayMedia: vi.fn(),
        getUserMedia: vi.fn(async () => {
          throw new Error('mic denied in test')
        }),
        enumerateDevices: vi.fn(async () => []),
      },
    })
  })

  it('keeps the Chromium share hint when tab audio is likely', async () => {
    await renderWithI18n(<MeetingCaptureRecordModal onClose={() => undefined} onSave={() => undefined} />)
    expect(screen.getByText(/Share tab audio/i)).toBeInTheDocument()
    expect(screen.queryByText(/usually cannot capture tab or system audio/i)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose window or tab' })).toBeInTheDocument()
  })

  it('warns when the browser is unlikely to return tab audio', async () => {
    detectSupport.mockReturnValue('unlikely')
    await renderWithI18n(<MeetingCaptureRecordModal onClose={() => undefined} onSave={() => undefined} />)
    expect(screen.getByText(/usually cannot capture tab or system audio/i)).toBeInTheDocument()
    expect(screen.getByText(/For meeting sound, use Chrome or Edge on a computer/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose window or tab' })).toBeInTheDocument()
  })

  it('hides the share button when display capture is unavailable', async () => {
    detectSupport.mockReturnValue('unavailable')
    await renderWithI18n(<MeetingCaptureRecordModal onClose={() => undefined} onSave={() => undefined} />)
    expect(screen.getByText(/Tab\/window capture is not supported/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Choose window or tab' })).not.toBeInTheDocument()
  })
})
