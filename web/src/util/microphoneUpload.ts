import type { NavigateFunction } from 'react-router-dom'
import { api, apiUpload } from '../api'
import {
  beginPipelineRun,
  endPipelineRun,
  pipelineNavState,
  pipelineShouldTranscribe,
  transcribeRequest,
} from '../pipeline'
import { TAB_CAPTURE_TAG } from '../constants/userTags'
import { appendIngestUserTagsToForm } from '../ingestUserTagsForm'
import { libraryPath } from '../routes'
import type { Audio, Me, Task } from '../types'

export type MicrophoneUploadProgress = {
  name: string
  percent: number
  phase: 'uploading' | 'processing'
}

type UploadMicOptions = {
  onProgress?: (progress: MicrophoneUploadProgress) => void
  afterUpload?: (item: Audio) => void | Promise<void>
  /** Clears persisted extra tags for this mic ingest slot after a successful upload. */
  clearExtraTags?: () => void
  /** Browser tab/window capture (getDisplayMedia); server tags `tab-rec` instead of `mic`. */
  tabCapture?: boolean
}

export async function uploadMicrophoneRecording(
  file: File,
  navigate: NavigateFunction,
  options?: UploadMicOptions,
  me?: Me | null,
  extraTags: string[] = [],
): Promise<Audio> {
  const pipeline = beginPipelineRun()
  const body = new FormData()
  body.append('file', file)
  const tabCapture = Boolean(options?.tabCapture)
  body.append('from_microphone', 'true')
  if (tabCapture) {
    body.append('from_tab_capture', 'true')
    body.append('ingest_source', TAB_CAPTURE_TAG)
  }
  appendIngestUserTagsToForm(body, extraTags)

  const item = await apiUpload<Audio>('/audios', body, (loaded, total) => {
    if (!options?.onProgress) return
    const percent = total ? Math.round((loaded / total) * 100) : 0
    options.onProgress({
      name: file.name,
      percent,
      phase: percent >= 100 ? 'processing' : 'uploading',
    })
  })

  if (pipelineShouldTranscribe(pipeline)) {
    const task = await api<Task>('/tasks/transcribe', {
      method: 'POST',
      body: JSON.stringify(transcribeRequest(item.id, pipeline, me)),
    })
    options?.clearExtraTags?.()
    navigate(`/app/task/${task.task_id}`, { state: pipelineNavState(pipeline, task) })
    return item
  }

  endPipelineRun()
  options?.clearExtraTags?.()
  navigate(libraryPath('audio'))
  await options?.afterUpload?.(item)
  return item
}
