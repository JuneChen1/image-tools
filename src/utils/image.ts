import { MAX_PIXELS } from './limits'

export type Format = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif'

export const FORMAT_LABEL: Record<Format, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/avif': 'AVIF',
}

export const FORMAT_EXT: Record<Format, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

/** 'keep' 代表「維持原格式」 */
export type FormatChoice = Format | 'keep'

/**
 * 壓縮：重新編碼後的檔案不比原檔小，而且輸出格式與原檔相同、也沒縮小尺寸時，
 * 就直接用原檔（例如已經優化過的 PNG，瀏覽器的編碼器壓不過它）。
 * 使用者指定了別的格式或限制了最長邊（maxEdge 不是 0），就照他要的輸出，不能偷換成原檔
 */
export function shouldKeepOriginal(
  file: Pick<File, 'type' | 'size'>,
  output: Pick<Blob, 'size'>,
  format: Format,
  maxEdge: number,
): boolean {
  return maxEdge === 0 && format === file.type && output.size >= file.size
}

/**
 * 決定輸出格式。「維持原格式」時：PNG、WebP、AVIF 維持；
 * 其他（JPEG、HEIC、瀏覽器沒回報類型的檔案）一律輸出 JPEG
 */
export function resolveOutputFormat(fileType: string, choice: FormatChoice): Format {
  if (choice !== 'keep') return choice
  const keepable: string[] = ['image/png', 'image/webp', 'image/avif']
  return keepable.includes(fileType) ? (fileType as Format) : 'image/jpeg'
}

export type ImageErrorCode =
  | 'canvasTooLarge'
  | 'encodeFailed'
  | 'fileUnreadable'
  | 'formatUnsupported'
  | 'readFailed'
  | 'tooNarrow'
  | 'tooLarge'
  | 'webpTooLarge'

/** 錯誤只帶代碼與參數，顯示文字交給 i18n，這樣切換語言時訊息會跟著變 */
export class ImageError extends Error {
  code: ImageErrorCode
  detail?: string | number

  constructor(code: ImageErrorCode, detail?: string | number) {
    super(code)
    this.code = code
    this.detail = detail
  }
}

export interface Crop {
  x: number
  y: number
  w: number
  h: number
}

export interface RenderOptions {
  crop?: Crop
  maxEdge?: number
  format: Format
  /** 0–1，PNG 會忽略 */
  quality: number
  /** 輸出 JPEG 時用來填滿透明區域 */
  background: string
}

export interface RenderResult {
  blob: Blob
  width: number
  height: number
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

interface Surface {
  ctx: Context2D | null
  toBlob: (type: string, quality: number) => Promise<Blob | null>
}

/** 優先用 OffscreenCanvas（Worker 裡只能用它），不支援時退回一般 canvas */
function createSurface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const canvas = new OffscreenCanvas(width, height)
      return {
        ctx: canvas.getContext('2d'),
        toBlob: (type, quality) => canvas.convertToBlob({ type, quality }),
      }
    } catch {
      return { ctx: null, toBlob: async () => null }
    }
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return {
    ctx: canvas.getContext('2d'),
    toBlob: (type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality)),
  }
}

/** WebP 格式本身的單邊上限 */
const MAX_WEBP_EDGE = 16383

/**
 * 輸出格式裝不下這個尺寸就丟 ImageError。超過上限的 WebP，Chrome 不會回報失敗，
 * 而是默默裁掉超出的部分，所以要自己擋
 */
function assertFormatFits(width: number, height: number, format: Format) {
  if (format === 'image/webp' && Math.max(width, height) > MAX_WEBP_EDGE) {
    throw new ImageError('webpTooLarge', MAX_WEBP_EDGE)
  }
}

/** 這個函式不使用 document，主執行緒與 Web Worker 都能呼叫 */
export async function renderBlob(
  bitmap: ImageBitmap,
  options: RenderOptions,
): Promise<RenderResult> {
  const crop = options.crop ?? { x: 0, y: 0, w: bitmap.width, h: bitmap.height }
  const longEdge = Math.max(crop.w, crop.h)
  const scale =
    options.maxEdge && longEdge > options.maxEdge ? options.maxEdge / longEdge : 1
  const width = Math.max(1, Math.round(crop.w * scale))
  const height = Math.max(1, Math.round(crop.h * scale))
  assertFormatFits(width, height, options.format)

  const surface = createSurface(width, height)
  const { ctx } = surface
  if (!ctx) throw new ImageError('canvasTooLarge')

  if (options.format === 'image/jpeg') {
    ctx.fillStyle = options.background
    ctx.fillRect(0, 0, width, height)
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, crop.x, crop.y, crop.w, crop.h, 0, 0, width, height)

  return encodeSurface({ ctx, toBlob: surface.toBlob }, width, height, options)
}

/** 把畫好的 Surface 編碼成指定格式 */
async function encodeSurface(
  { ctx, toBlob }: { ctx: Context2D; toBlob: Surface['toBlob'] },
  width: number,
  height: number,
  options: Pick<RenderOptions, 'format' | 'quality'>,
): Promise<RenderResult> {
  // Canvas 不能輸出 AVIF，改走 WebAssembly 編碼器（保留透明）
  if (options.format === 'image/avif') {
    try {
      const { encodeAvif } = await import('./avif')
      const image = ctx.getImageData(0, 0, width, height)
      const blob = await encodeAvif(image, Math.round(options.quality * 100))
      return { blob, width, height }
    } catch (e) {
      console.error('AVIF encode failed', e)
      throw new ImageError('encodeFailed')
    }
  }

  const blob = await toBlob(options.format, options.quality).catch(() => null)
  if (!blob) throw new ImageError('encodeFailed')
  // 不支援的格式會被瀏覽器悄悄換成 PNG，這裡要擋下來
  if (blob.type !== options.format) {
    throw new ImageError('formatUnsupported', options.format)
  }
  return { blob, width, height }
}

/** 合併時分隔線的粗細占寬度的比例，最少 2px */
const DIVIDER_RATIO = 0.008
/** 瀏覽器單邊的 Canvas 上限（保守值，Chrome 與 Safari 的共同下限約在這裡） */
const MAX_CANVAS_EDGE = 32767

export interface CombineLayout {
  width: number
  height: number
  /** 每張圖在合併結果裡的位置與縮放後的大小，順序同輸入 */
  tiles: { x: number; y: number; w: number; h: number }[]
  /** 分隔線粗細：圖與圖之間以及最外圍都是這個寬度，沒有分隔線時是 0 */
  gap: number
}

/**
 * 由上到下排列：全部縮放到同樣的寬度（取最寬的那張，不縮小任何一張）。
 * 有分隔線時，圖與圖之間以及整張圖的外圍都留一圈白線
 */
export function combineLayout(sizes: { width: number; height: number }[], divider: boolean): CombineLayout {
  const contentWidth = Math.max(...sizes.map((s) => s.width))
  const gap = divider ? Math.max(2, Math.round(contentWidth * DIVIDER_RATIO)) : 0
  let y = gap
  const tiles = sizes.map((s) => {
    const h = Math.max(1, Math.round((s.height * contentWidth) / s.width))
    const tile = { x: gap, y, w: contentWidth, h }
    y += h + gap
    return tile
  })
  return { width: contentWidth + gap * 2, height: y, tiles, gap }
}

export interface CombineOptions {
  format: Format
  quality: number
  /** 是否加分隔線（圖與圖之間與外圍） */
  divider: boolean
  /** 分隔線顏色 */
  dividerColor: string
}

/**
 * 合併後的尺寸是否在上限內，超過就丟 ImageError。只需要各張的寬高，
 * 所以呼叫端可以在解碼之前先檢查，不用等所有圖都解碼完才發現太大
 */
export function assertCombineFits(
  sizes: { width: number; height: number }[],
  divider: boolean,
): CombineLayout {
  const layout = combineLayout(sizes, divider)
  if (layout.width * layout.height > MAX_PIXELS) throw new ImageError('tooLarge', MAX_PIXELS / 1_000_000)
  if (layout.width > MAX_CANVAS_EDGE || layout.height > MAX_CANVAS_EDGE) throw new ImageError('canvasTooLarge')
  return layout
}

/** 把多張圖由上到下合併成一張。主執行緒與 Web Worker 都能呼叫 */
export async function combineBlobs(
  bitmaps: ImageBitmap[],
  options: CombineOptions,
): Promise<RenderResult> {
  const layout = assertCombineFits(bitmaps, options.divider)
  const { width, height } = layout
  assertFormatFits(width, height, options.format)

  const surface = createSurface(width, height)
  const { ctx } = surface
  if (!ctx) throw new ImageError('canvasTooLarge')

  // JPEG 沒有透明所以整張鋪底色；有分隔線時底色就是分隔線，不論格式都要鋪
  if (options.format === 'image/jpeg' || layout.gap > 0) {
    ctx.fillStyle = layout.gap > 0 ? options.dividerColor : '#ffffff'
    ctx.fillRect(0, 0, width, height)
  }
  ctx.imageSmoothingQuality = 'high'
  bitmaps.forEach((bitmap, i) => {
    const { x, y, w, h } = layout.tiles[i]
    ctx.drawImage(bitmap, x, y, w, h)
  })

  return encodeSurface({ ctx, toBlob: surface.toBlob }, width, height, options)
}

/** 把寬度切成 n 等份的邊界，餘數像素自然分攤，不會有縫隙 */
export function splitBounds(width: number, parts: number): number[] {
  return Array.from({ length: parts + 1 }, (_, i) => Math.round((i * width) / parts))
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

export function baseName(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot > 0 ? filename.slice(0, dot) : filename
}

/**
 * 同名檔案加上 (2)、(3)，避免 ZIP 內互相覆蓋。只有大小寫不同也算同名，
 * 因為 Windows 與 macOS 解壓縮時不分大小寫。
 * 新產生的名字也會檢查有沒有被用過（例如輸入裡本來就有 "a (2).jpg"）
 */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>()
  const lastCount = new Map<string, number>()
  return names.map((name) => {
    const dot = name.lastIndexOf('.')
    const withCount = (count: number) =>
      dot > 0 ? `${name.slice(0, dot)} (${count})${name.slice(dot)}` : `${name} (${count})`

    const key = name.toLowerCase()
    let count = lastCount.get(key) ?? 1
    let candidate = name
    while (used.has(candidate.toLowerCase())) candidate = withCount(++count)
    lastCount.set(key, count)
    used.add(candidate.toLowerCase())
    return candidate
  })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function downloadZip(
  files: { name: string; blob: Blob }[],
  zipName: string,
) {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const names = uniqueNames(files.map((f) => f.name))
  files.forEach((f, i) => zip.file(names[i], f.blob))
  downloadBlob(await zip.generateAsync({ type: 'blob' }), zipName)
}
