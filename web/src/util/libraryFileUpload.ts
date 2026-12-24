import type { NavigateFunction } from 'react-router-dom'
import { api, apiUpload } from '../api'
import {
  beginPipelineRun,
  endPipelineRun,
  pipelineNavState,
  pipelineShouldTranscribe,
  transcribeRequest,
} from '../pipeline'
import { appendIngestUserTagsToForm } from '../ingestUserTagsForm'
import { libraryPath } from '../routes'
import type { Audio, Me, Task } from '../types'

export type LibraryFileUploadProgress = {
  name: string
  percent: number
  phase: 'uploading' | 'processing'
}

type Options = {
  onProgress?: (progress: LibraryFileUploadProgress) => void
  clearExtraTags?: () => void
}

export async function uploadLibraryFile(
  file: File,
  navigate: NavigateFunction,
  options?: Options,
  me?: Me | null,
  extraTags: string[] = [],
): Promise<Audio> {
  const pipeline = beginPipelineRun()
  const body = new FormData()
  body.append('file', file)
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
  return item
}