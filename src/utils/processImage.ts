import type { OkResponse, ReadyMessage, WorkerRequest, WorkerResponse } from '../workers/protocol'
import { decodeImage, probeImageFile, type ProbeResult } from './decode'
import {
  ImageError,
  combineBlobs,
  renderBlob,
  type CombineOptions,
  type RenderOptions,
  type RenderResult,
} from './image'

export type { ProbeResult }

/** 呼叫端中途取消（例如使用者又改了設定），結果不需要了 */
export class AbortedError extends Error {
  constructor() {
    super('aborted')
  }
}

/** Worker 本身用不了（建立或載入失敗）：之後都改用主執行緒 */
class WorkerUnavailableError extends Error {
  constructor() {
    super('worker unavailable')
  }
}

interface Pending {
  resolve: (response: OkResponse) => void
  reject: (error: Error) => void
}

let worker: Worker | null = null
let workerBroken = false
/** Worker 回報過載入完成，代表程式碼載得進來；之後再出事就是處理途中崩潰，不是用不了 */
let workerLoaded = false
let nextId = 0
const pending = new Map<number, Pending>()

function workerSupported(): boolean {
  return (
    !workerBroken &&
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof OffscreenCanvas.prototype.convertToBlob === 'function'
  )
}

function failAll(error: Error) {
  for (const entry of pending.values()) entry.reject(error)
  pending.clear()
}

function getWorker(): Worker {
  if (worker) return worker
  const created = new Worker(new URL('../workers/image.worker.ts', import.meta.url), {
    type: 'module',
  })

  created.onmessage = (event: MessageEvent<WorkerResponse | ReadyMessage>) => {
    const response = event.data
    if ('type' in response) {
      workerLoaded = true
      return
    }
    const entry = pending.get(response.id)
    if (!entry) return // 已被取消的工作，結果直接丟掉
    pending.delete(response.id)

    if (response.ok) entry.resolve(response)
    else if ('cancelled' in response) entry.reject(new AbortedError())
    else if ('code' in response) entry.reject(new ImageError(response.code, response.detail))
    else entry.reject(new Error(response.message))
  }

  // Worker 載入或執行失敗：通知所有等待中的工作，並丟掉這個 Worker（下次會建新的）。
  // 還沒回報載入完成就出錯是載入失敗，之後改用主執行緒；載入後才出錯多半是大圖把記憶體用光，
  // 這時在主執行緒重跑只會讓整個分頁一起當掉，所以直接回報「圖片太大」
  created.onerror = (event) => {
    event.preventDefault()
    created.terminate()
    if (worker === created) worker = null
    failAll(workerLoaded ? new ImageError('canvasTooLarge') : new WorkerUnavailableError())
  }

  worker = created
  return created
}

/** 送一個工作給 Worker，等它回覆；signal 被取消時會通知 Worker 並丟掉結果 */
function dispatch(
  build: (id: number) => WorkerRequest,
  signal?: AbortSignal,
): Promise<OkResponse> {
  if (signal?.aborted) return Promise.reject(new AbortedError())

  let target: Worker
  try {
    target = getWorker()
  } catch {
    throw new WorkerUnavailableError() // 例如瀏覽器不支援 module Worker
  }
  const id = nextId++

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      if (!pending.delete(id)) return
      target.postMessage({ type: 'cancel', id } satisfies WorkerRequest)
      reject(new AbortedError())
    }

    pending.set(id, {
      resolve: (response) => {
        signal?.removeEventListener('abort', onAbort)
        resolve(response)
      },
      reject: (error) => {
        signal?.removeEventListener('abort', onAbort)
        reject(error)
      },
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    target.postMessage(build(id))
  })
}

/** Worker 不能用時的備案：在主執行緒處理，功能一樣但處理期間畫面會卡住 */
async function renderOnMainThread(
  file: File,
  jobs: RenderOptions[],
  signal?: AbortSignal,
): Promise<RenderResult[]> {
  let bitmap: ImageBitmap
  try {
    bitmap = await decodeImage(file)
  } catch (error) {
    throw error instanceof ImageError ? error : new ImageError('readFailed')
  }
  try {
    const results: RenderResult[] = []
    for (const job of jobs) {
      if (signal?.aborted) throw new AbortedError()
      results.push(await renderBlob(bitmap, job))
    }
    return results
  } finally {
    bitmap.close()
  }
}

async function combineOnMainThread(
  files: File[],
  options: CombineOptions,
  signal?: AbortSignal,
): Promise<RenderResult> {
  const bitmaps: ImageBitmap[] = []
  try {
    for (const file of files) {
      if (signal?.aborted) throw new AbortedError()
      try {
        bitmaps.push(await decodeImage(file))
      } catch (error) {
        throw error instanceof ImageError ? error : new ImageError('readFailed')
      }
    }
    if (signal?.aborted) throw new AbortedError()
    return await combineBlobs(bitmaps, options)
  } finally {
    bitmaps.forEach((bitmap) => bitmap.close())
  }
}

async function probeOnMainThread(file: File): Promise<ProbeResult> {
  try {
    return await probeImageFile(file)
  } catch (error) {
    throw error instanceof ImageError ? error : new ImageError('readFailed')
  }
}

/**
 * 解碼失敗時再確認原始檔還讀不讀得到。加入之後檔案被移走、刪除或改過，瀏覽器就讀不到內容，
 * 這時要請使用者重新加入，不能說成格式有問題
 */
export async function explainFailure(error: unknown, files: File[]): Promise<unknown> {
  if (!(error instanceof ImageError) || error.code !== 'readFailed') return error
  try {
    await Promise.all(files.map((file) => file.slice(0, 1).arrayBuffer()))
    return error
  } catch {
    return new ImageError('fileUnreadable')
  }
}

/**
 * 先試 Worker；只有 Worker 本身用不了（建立或載入失敗）才改用主執行緒，之後也都走主執行緒。
 * 處理途中出的錯（圖片問題、崩潰）照實回報，不在主執行緒重跑
 */
async function withFallback<T>(
  files: File[],
  inWorker: () => Promise<T>,
  onMainThread: () => Promise<T>,
): Promise<T> {
  try {
    if (workerSupported()) {
      try {
        return await inWorker()
      } catch (error) {
        if (!(error instanceof WorkerUnavailableError)) throw error
        console.warn('Image worker unavailable, falling back to main thread', error)
        workerBroken = true
      }
    }
    return await onMainThread()
  } catch (error) {
    throw await explainFailure(error, files)
  }
}

/**
 * 處理一張圖，輸出 jobs 指定的多個結果（順序與 jobs 相同）。
 * 預設在 Web Worker 內處理，畫面不會被大圖或 AVIF 編碼卡住。
 */
export function processImage(
  file: File,
  jobs: RenderOptions[],
  signal?: AbortSignal,
): Promise<RenderResult[]> {
  return withFallback(
    [file],
    async () => {
      const response = await dispatch((id) => ({ type: 'render', id, file, jobs }), signal)
      if (!('results' in response)) throw new Error('unexpected worker response')
      return response.results
    },
    () => renderOnMainThread(file, jobs, signal),
  )
}

/** 把多張圖由上到下合併成一張（解碼、合成、編碼都在 Worker 內） */
export function combineImages(
  files: File[],
  options: CombineOptions,
  signal?: AbortSignal,
): Promise<RenderResult> {
  return withFallback(
    files,
    async () => {
      const response = await dispatch((id) => ({ type: 'combine', id, files, options }), signal)
      if (!('results' in response)) throw new Error('unexpected worker response')
      return response.results[0]
    },
    () => combineOnMainThread(files, options, signal),
  )
}

/** 取得圖片尺寸；HEIC 等瀏覽器無法直接顯示的格式另外附上預覽圖 */
export function probeImage(file: File, signal?: AbortSignal): Promise<ProbeResult> {
  return withFallback(
    [file],
    async () => {
      const response = await dispatch((id) => ({ type: 'probe', id, file }), signal)
      if (!('probe' in response)) throw new Error('unexpected worker response')
      return response.probe
    },
    () => probeOnMainThread(file),
  )
}
