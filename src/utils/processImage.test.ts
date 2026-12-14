import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageError } from './image'
import { explainFailure } from './processImage'

const readable = new File(['x'], 'a.jpg')
// 模擬原始檔已被刪除：File 物件還在，但讀內容時失敗
const gone = {
  slice: () => ({ arrayBuffer: () => Promise.reject(new DOMException('', 'NotFoundError')) }),
} as unknown as File

describe('explainFailure', () => {
  it('原始檔讀不到：讀取失敗改報 fileUnreadable', async () => {
    const error = await explainFailure(new ImageError('readFailed'), [readable, gone])
    expect((error as ImageError).code).toBe('fileUnreadable')
  })

  it('原始檔讀得到：維持讀取失敗', async () => {
    const original = new ImageError('readFailed')
    expect(await explainFailure(original, [readable])).toBe(original)
  })

  it('其他錯誤原樣回傳', async () => {
    const original = new ImageError('tooLarge', 64)
    expect(await explainFailure(original, [gone])).toBe(original)
  })
})

describe('Worker 出錯時的判斷', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  /** 假的 Worker：收到第一個工作就崩潰；loads 表示出事前有沒有回報載入完成 */
  async function crashOnFirstJob(loads: boolean) {
    class FakeWorker {
      onmessage: ((event: { data: unknown }) => void) | null = null
      onerror: ((event: { preventDefault: () => void }) => void) | null = null
      postMessage() {
        queueMicrotask(() => {
          if (loads) this.onmessage?.({ data: { type: 'ready' } })
          this.onerror?.({ preventDefault: () => {} })
        })
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', FakeWorker)
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        convertToBlob() {}
      },
    )
    // 主執行緒的備案一解碼就失敗，用來看有沒有走到它
    const decode = vi.fn().mockRejectedValue(new Error('main thread'))
    vi.stubGlobal('createImageBitmap', decode)
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 每個情境要一份全新的模組狀態
    vi.resetModules()
    const { processImage } = await import('./processImage')
    const job = { format: 'image/png', quality: 1, background: '#ffffff' } as const
    const error = await processImage(readable, [job]).catch((e: unknown) => e)
    return { error: error as ImageError, decode }
  }

  it('載入後第一個工作就崩潰：回報圖片太大，不在主執行緒重跑', async () => {
    const { error, decode } = await crashOnFirstJob(true)
    expect(error.code).toBe('canvasTooLarge')
    expect(decode).not.toHaveBeenCalled()
  })

  it('還沒載入完成就出錯：改用主執行緒', async () => {
    const { decode } = await crashOnFirstJob(false)
    expect(decode).toHaveBeenCalledOnce()
  })
})
