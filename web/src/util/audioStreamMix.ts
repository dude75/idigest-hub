import { mediaStreamStopTracks } from './microphoneRecord'

export type AudioMixSession = {
  stream: MediaStream
  context: AudioContext
  inputs: MediaStream[]
}

export function mixMediaStreamAudio(sources: MediaStream[]): AudioMixSession {
  const inputs = sources.filter((s) => s.getAudioTracks().length > 0)
  const context = new AudioContext()
  const destination = context.createMediaStreamDestination()

  for (const stream of inputs) {
    const source = context.createMediaStreamSource(stream)
    source.connect(destination)
  }

  return { stream: destination.stream, context, inputs }
}

export function releaseAudioMixSession(session: AudioMixSession | null): void {
  if (!session) return
  for (const stream of session.inputs) {
    mediaStreamStopTracks(stream)
  }
  mediaStreamStopTracks(session.stream)
  void session.context.close()
}

export function stopDisplayVideoTracks(stream: MediaStream): void {
  for (const track of stream.getVideoTracks()) {
    track.stop()
    stream.removeTrack(track)
  }
}

export async function requestDisplayMediaWithAudio(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('display_media_unsupported')
  }
  return navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: true,
  })
}