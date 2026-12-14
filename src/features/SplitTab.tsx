import { useEffect, useMemo, useRef, useState } from 'react'
import Dropzone from '../components/Dropzone'
import ResultActions from '../components/ResultActions'
import ShareHint from '../components/ShareHint'
import { describeError, useI18n } from '../i18n'
import {
  FORMAT_EXT,
  FORMAT_LABEL,
  ImageError,
  baseName,
  downloadBlob,
  formatSize,
  splitBounds,
  type Format,
} from '../utils/image'
import { probeImage, processImage } from '../utils/processImage'
import { createOnce, trackError, trackFilesAdded, trackSaveResult } from '../analyticsEvents'

/** 最多切成幾張（X 一則貼文現在最多 20 張圖，這裡限制在 10 張） */
const MAX_PARTS = 10
const COUNT_CHOICES = Array.from({ length: MAX_PARTS - 1 }, (_, i) => i + 2)
/** 結果縮圖每列最多幾欄，超過就換行 */
const MAX_RESULT_COLUMNS = 5

interface Source {
  file: File
  width: number
  height: number
  url: string
}

interface Part {
  name: string
  blob: Blob
  url: string
  width: number
  height: number
}

export default function SplitTab() {
  const { m } = useI18n()
  const [source, setSource] = useState<Source | null>(null)
  const [count, setCount] = useState(3)
  // 使用者拖過分割線後的各條邊界（像素，含頭尾）；null 表示平均分割
  const [customBounds, setCustomBounds] = useState<number[] | null>(null)
  const [format, setFormat] = useState<Format>('image/png')
  const [quality, setQuality] = useState(92)
  const [parts, setParts] = useState<Part[]>([])
  // parts 是從哪個檔案切出來的；換了來源圖，新結果出來前不顯示舊圖的切片
  const [partsFile, setPartsFile] = useState<File | null>(null)
  const [error, setError] = useState<unknown>(null)
  // 新選的檔案讀不了的原因；和切圖處理的錯誤分開，下一次選檔時才能只清掉這個
  const [loadError, setLoadError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  // 正在讀取新選的圖；大張 HEIC 要好幾秒
  const [reading, setReading] = useState(false)
  const sourceRef = useRef<Source | null>(null)
  // 目前畫面上顯示的結果縮圖網址；新結果出來後才釋放，處理期間舊縮圖不會變成破圖
  const partUrlsRef = useRef<string[]>([])
  const reportOnce = useRef(createOnce())

  async function handleFiles(files: File[]) {
    trackFilesAdded('split', files)
    setReading(true)
    try {
      // 取得寬高；HEIC 等瀏覽器無法直接顯示的格式會另外附上預覽圖。解碼在 Worker 內進行
      const info = await probeImage(files[0])
      const next = {
        file: files[0],
        width: info.width,
        height: info.height,
        url: URL.createObjectURL(info.preview ?? files[0]),
      }
      if (sourceRef.current) URL.revokeObjectURL(sourceRef.current.url)
      sourceRef.current = next
      setSource(next)
      setCustomBounds(null)
      setError(null)
      setLoadError(null)
    } catch (e) {
      const failure = e instanceof ImageError ? e : new ImageError('readFailed')
      setLoadError(failure)
      trackError('split', failure, '')
    }
    setReading(false)
  }

  useEffect(
    () => () => {
      if (sourceRef.current) URL.revokeObjectURL(sourceRef.current.url)
      partUrlsRef.current.forEach((u) => URL.revokeObjectURL(u))
    },
    [],
  )

  // 目前實際使用的邊界：拖過就用自訂的，否則平均分割
  const bounds = useMemo(
    () => (source && source.width >= count ? (customBounds ?? splitBounds(source.width, count)) : null),
    [source, count, customBounds],
  )

  /** 移動第 index 條分割線（1 ～ count-1）到 x 像素，不能越過左右相鄰的線 */
  function moveLine(index: number, x: number) {
    if (!source || !bounds) return
    const clamped = Math.min(Math.max(Math.round(x), bounds[index - 1] + 1), bounds[index + 1] - 1)
    if (clamped === bounds[index]) return
    const next = [...bounds]
    next[index] = clamped
    setCustomBounds(next)
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>, index: number) {
    if (!source || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const box = e.currentTarget.parentElement!.getBoundingClientRect()
    if (box.width === 0) return
    moveLine(index, ((e.clientX - box.left) / box.width) * source.width)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>, index: number) {
    if (!source || !bounds) return
    const step = e.shiftKey ? Math.max(1, Math.round(source.width / 100)) : 1
    if (e.key === 'ArrowLeft') moveLine(index, bounds[index] - step)
    else if (e.key === 'ArrowRight') moveLine(index, bounds[index] + step)
    else return
    e.preventDefault()
  }

  useEffect(() => {
    if (!source) return
    const { file, height } = source
    const controller = new AbortController()
    const urls: string[] = []

    // 拖動品質滑桿時每一格都會觸發，等設定停下來再處理，避免 Worker 堆積重複的解碼工作
    const timer = setTimeout(async () => {
      setBusy(true)
      try {
        if (!bounds) throw new ImageError('tooNarrow', count)
        const results = await processImage(
          file,
          Array.from({ length: count }, (_, i) => ({
            crop: { x: bounds[i], y: 0, w: bounds[i + 1] - bounds[i], h: height },
            format,
            quality: quality / 100,
            background: '#ffffff',
          })),
          controller.signal,
        )
        const base = baseName(file.name)
        const next: Part[] = results.map((r, i) => {
          const url = URL.createObjectURL(r.blob)
          urls.push(url)
          return {
            name: `${base}_${i + 1}.${FORMAT_EXT[format]}`,
            blob: r.blob,
            url,
            width: r.width,
            height: r.height,
          }
        })
        // 新結果接手顯示後，才釋放舊的縮圖網址
        const previous = partUrlsRef.current
        partUrlsRef.current = [...urls]
        urls.length = 0
        previous.forEach((u) => URL.revokeObjectURL(u))
        setParts(next)
        setPartsFile(file)
        setError(null)
        setBusy(false)
      } catch (e) {
        if (controller.signal.aborted) return
        // 這組設定失敗了，就不要再顯示上一組設定的切片，免得下載到不是目前設定的檔案
        partUrlsRef.current.forEach((u) => URL.revokeObjectURL(u))
        partUrlsRef.current = []
        setParts([])
        setPartsFile(null)
        setError(e)
        setBusy(false)
        // 改設定會重新處理，同一個檔案的同一個錯誤只回報一次
        const code = e instanceof ImageError ? e.code : 'unknown'
        if (reportOnce.current(`${file.name}|${file.size}|${file.lastModified}|${code}|${format}|${count}`)) {
          trackError('split', e, format)
        }
      }
    }, 250)

    return () => {
      controller.abort()
      clearTimeout(timer)
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [source, count, bounds, format, quality])

  // 要穩定的參考，下游的分享按鈕才不用每次 render 都重建 File
  const partItems = useMemo(() => parts.map((p) => ({ name: p.name, blob: p.blob })), [parts])

  // 結果縮圖分成幾列（每列最多 MAX_RESULT_COLUMNS 張），各列張數盡量平均
  const partRows = useMemo(() => {
    const rowCount = Math.ceil(parts.length / MAX_RESULT_COLUMNS)
    const perRow = Math.ceil(parts.length / rowCount)
    return Array.from({ length: rowCount }, (_, r) => parts.slice(r * perRow, (r + 1) * perRow))
  }, [parts])

  return (
    <div className="panel">
      <Dropzone
        tool="split"
        label={m.split.dropLabel}
        disabled={reading}
        onFiles={handleFiles}
        onPick={() => setLoadError(null)}
      />
      {reading && <p className="hint" role="status">{m.common.reading}</p>}
      {/* 選檔讀不了的錯誤放在上傳區旁；切圖處理失敗的錯誤放在設定區（見下方），使用者改設定時才看得到 */}
      {loadError != null && <p className="error">{describeError(loadError, m)}</p>}

      {source && (
        <>
          <section className="card">
            <h2>{m.split.previewTitle}</h2>
            <div className="split-preview">
              <img src={source.url} alt={m.split.originalAlt} />
              {bounds &&
                Array.from({ length: count - 1 }, (_, i) => (
                  <div
                    key={i}
                    className="split-handle"
                    role="slider"
                    tabIndex={0}
                    aria-label={m.split.handleLabel(i + 1)}
                    aria-valuemin={bounds[i] + 1}
                    aria-valuemax={bounds[i + 2] - 1}
                    aria-valuenow={bounds[i + 1]}
                    style={{ left: `${(bounds[i + 1] / source.width) * 100}%` }}
                    onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                    onPointerMove={(e) => handlePointerMove(e, i + 1)}
                    onKeyDown={(e) => handleKeyDown(e, i + 1)}
                  />
                ))}
            </div>
            <p className="hint num">
              {source.file.name}・{source.width} × {source.height}・
              {formatSize(source.file.size)}
            </p>
            <p className="hint">
              {m.split.dragHint}
              {customBounds && (
                <>
                  {' '}
                  <button type="button" onClick={() => setCustomBounds(null)}>
                    {m.split.resetLines}
                  </button>
                </>
              )}
            </p>
          </section>

          <section className="card">
            <h2>{m.split.settingsTitle}</h2>
            <div className="options">
              <label>
                {m.split.countLabel}
                <select
                  value={count}
                  onChange={(e) => {
                    setCount(Number(e.target.value))
                    // 張數變了，分割線回到平均分割
                    setCustomBounds(null)
                  }}
                >
                  {COUNT_CHOICES.map((n) => (
                    <option key={n} value={n}>
                      {m.split.countOption(n)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {m.common.outputFormat}
                <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
                  {(Object.keys(FORMAT_LABEL) as Format[]).map((f) => (
                    <option key={f} value={f}>
                      {FORMAT_LABEL[f]}
                      {f === 'image/png' ? m.split.pngRecommended : ''}
                    </option>
                  ))}
                </select>
              </label>
              {format !== 'image/png' && (
                <label>
                  {m.common.quality} <span className="num">{quality}</span>
                  <input
                    type="range"
                    min={50}
                    max={100}
                    value={quality}
                    onChange={(e) => setQuality(Number(e.target.value))}
                  />
                </label>
              )}
            </div>
            {error != null && <p className="error">{describeError(error, m)}</p>}
            {format === 'image/avif' && <p className="hint">{m.common.avifSlowNote}</p>}
            {busy && <p className="hint">{m.common.processing}</p>}
          </section>

          {parts.length === count && partsFile === source.file && (
            <section className="card">
              <div className="card-head">
                <div className="card-head-text">
                  <h2>{m.split.resultTitle}</h2>
                  <ShareHint items={partItems} />
                </div>
                <ResultActions
                  tool="split"
                  splitParts={count}
                  items={partItems}
                  zipName={`${baseName(source.file.name)}_split.zip`}
                  disabled={busy}
                />
              </div>
              {partRows.map((row, r) => (
              <div
                key={r}
                className="parts-row"
                // 欄寬照各張的寬度比例分配，每張縮圖的高度才會一致（分割線可能被拖成不等寬）
                style={{ gridTemplateColumns: row.map((p) => `minmax(0,${p.width}fr)`).join(' ') }}
              >
                {row.map((p) => (
                  <figure key={p.name}>
                    <img src={p.url} alt={p.name} />
                    <figcaption>
                      <span className="part-info">
                        {p.width} × {p.height}・{formatSize(p.blob.size)}
                      </span>
                      <button
                        disabled={busy}
                        aria-label={m.common.download}
                        onClick={() => {
                          trackSaveResult({ tool: 'split', method: 'single', blobs: [p.blob], splitParts: count })
                          downloadBlob(p.blob, p.name)
                        }}
                      >
                        <span className="dl-text">{m.common.download}</span>
                        <span className="dl-icon" aria-hidden="true">↓</span>
                      </button>
                    </figcaption>
                  </figure>
                ))}
              </div>
              ))}
              <p className="hint">{m.split.numbering(count)}</p>
            </section>
          )}
        </>
      )}
    </div>
  )
}
