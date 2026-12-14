import { decodeImage, probeImageFile } from '../utils/decode'
import { ImageError, combineBlobs, renderBlob, type RenderResult } from '../utils/image'
import type {
  CombineRequest,
  ReadyMessage,
  RenderRequest,
  WorkerRequest,
  WorkerResponse,
} from './protocol'

// 不引入 WebWorker 型別庫（會與 DOM 型別衝突），只宣告用得到的部分
interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null
  postMessage: (message: WorkerResponse | ReadyMessage) => void
}

const scope = self as unknown as WorkerScope
/** 正在處理的工作；取消訊息晚於工作完成時，不能把 id 留在 cancelled 裡沒人清 */
const active = new Set<number>()
const cancelled = new Set<number>()

/** 讓出事件迴圈，這樣處理中也能收到取消訊息 */
const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function render({ id, file, jobs }: RenderRequest): Promise<WorkerResponse> {
  let bitmap: ImageBitmap
  try {
    bitmap = await decodeImage(file)
  } catch (error) {
    // 「太大」要保留原本的錯誤，其他解碼失敗才統一視為讀取失敗
    throw error instanceof ImageError ? error : new ImageError('readFailed')
  }

  try {
    const results: RenderResult[] = []
    for (const job of jobs) {
      if (cancelled.has(id)) return { id, ok: false, cancelled: true }
      results.push(await renderBlob(bitmap, job))
      await yieldToEventLoop()
    }
    if (cancelled.has(id)) return { id, ok: false, cancelled: true }
    return { id, ok: true, results }
  } finally {
    bitmap.close()
  }
}

async function combine({ id, files, options }: CombineRequest): Promise<WorkerResponse> {
  const bitmaps: ImageBitmap[] = []
  try {
    for (const file of files) {
      try {
        bitmaps.push(await decodeImage(file))
      } catch (error) {
        throw error instanceof ImageError ? error : new ImageError('readFailed')
      }
      if (cancelled.has(id)) return { id, ok: false, cancelled: true }
    }
    const result = await combineBlobs(bitmaps, options)
    if (cancelled.has(id)) return { id, ok: false, cancelled: true }
    return { id, ok: true, results: [result] }
  } finally {
    bitmaps.forEach((bitmap) => bitmap.close())
  }
}

scope.onmessage = async (event) => {
  const request = event.data

  if (request.type === 'cancel') {
    if (active.has(request.id)) cancelled.add(request.id)
    return
  }

  const { id } = request
  active.add(id)
  try {
    if (request.type === 'probe') {
      let probe
      try {
        probe = await probeImageFile(request.file)
      } catch (error) {
        if (error instanceof ImageError) throw error
        throw new ImageError('readFailed')
      }
      scope.postMessage(
        cancelled.has(id) ? { id, ok: false, cancelled: true } : { id, ok: true, probe },
      )
    } else if (request.type === 'combine') {
      scope.postMessage(await combine(request))
    } else {
      scope.postMessage(await render(request))
    }
  } catch (error) {
    if (error instanceof ImageError) {
      scope.postMessage({ id, ok: false, code: error.code, detail: error.detail })
    } else {
      scope.postMessage({
        id,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  } finally {
    active.delete(id)
    cancelled.delete(id)
  }
}

scope.postMessage({ type: 'ready' })
