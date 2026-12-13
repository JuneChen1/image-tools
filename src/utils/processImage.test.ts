import { describe, expect, it } from 'vitest'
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
