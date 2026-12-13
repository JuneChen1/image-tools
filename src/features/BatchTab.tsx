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
  resolveOutputFormat,
  shouldKeepOriginal,
  type Format,
  type FormatChoice,
} from '../utils/image'
import { processImage } from '../utils/processImage'
import { createOnce, trackError, trackFilesAdded, trackSaveResult } from '../analyticsEvents'

type Mode = 'compress' | 'convert'

interface Result {
  file: File
  name: string
  blob?: Blob
  url?: string
  width?: number
  height?: number
  error?: ImageError
  /** 壓縮後沒有變小，輸出的是原檔 */
  unchanged?: boolean
  /** 產生這筆結果時的輸出設定（settingsKey）；相同就能沿用，不用重做 */
  settings: string
}

/** 按下按鈕當下的清單與設定；之後再改設定或加檔案，都要等使用者再按一次才會套用 */
interface Run {
  files: File[]
  choice: FormatChoice
  quality: number
  maxEdge: number
  background: string
}

/** 會影響輸出內容的設定 */
const settingsKey = ({ choice, quality, maxEdge, background }: Run) =>
  `${choice}|${quality}|${maxEdge}|${background}`

/** 0 代表不限制 */
const MAX_EDGE_CHOICES = [0, 4096, 2048, 1920, 1280]

/**
 * 清單內最多幾張。改設定後按下按鈕會把清單全部重做，AVIF 又很慢（約 5–12 秒一張），
 * 結果也全留在記憶體裡，張數太多等待太久、手機也容易記憶體不足
 */
const MAX_FILES = 10

// 檔名與 ZIP 名稱固定用英文，不隨介面語言變動
const OUTPUT = {
  compress: { zipName: 'compressed.zip', suffix: '_compressed' },
  convert: { zipName: 'converted.zip', suffix: '' },
}

export default function BatchTab({ mode }: { mode: Mode }) {
  const { m } = useI18n()
  const [files, setFiles] = useState<File[]>([])
  // 轉檔預設 JPEG：最常用，所有裝置（含 iPhone Safari，它不能輸出 WebP）都能用
  const [choice, setChoice] = useState<FormatChoice>(mode === 'compress' ? 'keep' : 'image/jpeg')
  const [quality, setQuality] = useState(80)
  const [maxEdge, setMaxEdge] = useState(0)
  const [background, setBackground] = useState('#ffffff')
  const [results, setResults] = useState<Result[]>([])
  const [busy, setBusy] = useState(false)
  // 使用者按下按鈕才會設定；null 代表還沒處理過
  const [run, setRun] = useState<Run | null>(null)
  // 目前畫面上顯示的結果；下次處理時沿用，被換掉的要等新結果出來才釋放縮圖網址，處理期間舊縮圖不會變成破圖
  const shownRef = useRef<Result[]>([])
  const reportOnce = useRef(createOnce())

  const { zipName, suffix } = OUTPUT[mode]

  useEffect(() => () => shownRef.current.forEach((r) => r.url && URL.revokeObjectURL(r.url)), [])

  useEffect(() => {
    if (!run) return
    const { files, choice, quality, maxEdge, background } = run
    const controller = new AbortController()
    const { signal } = controller
    const urls: string[] = []

    void (async () => {
      setBusy(true)
      const next: Result[] = []
      const settings = settingsKey(run)
      for (const file of files) {
        // 同一個檔案、同樣設定已經成功處理過：直接沿用，不重新讀原始檔（原始檔之後可能被移走或改掉）。
        // 上次失敗的會再試一次
        const reused = shownRef.current.find(
          (r) => r.file === file && r.settings === settings && r.blob,
        )
        if (reused) {
          next.push(reused)
          continue
        }
        const format = resolveOutputFormat(file.type, choice)
        const name = `${baseName(file.name)}${suffix}.${FORMAT_EXT[format]}`
        try {
          const [{ blob, width, height }] = await processImage(
            file,
            [{ maxEdge: maxEdge || undefined, format, quality: quality / 100, background }],
            signal,
          )
          // 壓縮後反而比原檔大（例如原檔已經優化過的 PNG）：同格式、沒縮小尺寸時，直接留原檔
          const keepOriginal = mode === 'compress' && shouldKeepOriginal(file, blob, format, maxEdge)
          const finalBlob = keepOriginal ? file : blob
          const url = URL.createObjectURL(finalBlob)
          urls.push(url)
          next.push({
            file,
            name,
            blob: finalBlob,
            url,
            width,
            height,
            unchanged: keepOriginal,
            settings,
          })
        } catch (e) {
          if (signal.aborted) return
          const failure = e instanceof ImageError ? e : new ImageError('readFailed')
          next.push({ file, name, error: failure, settings })
          // 失敗的檔案每次處理都會重試，同一個檔案的同一個錯誤只回報一次
          if (reportOnce.current(`${file.name}|${file.size}|${file.lastModified}|${failure.code}|${format}`)) {
            trackError(mode, failure, format)
          }
        }
      }
      // 新結果接手顯示後，才釋放沒沿用到的舊縮圖網址
      const previous = shownRef.current
      shownRef.current = next
      urls.length = 0
      previous.forEach((r) => r.url && !next.includes(r) && URL.revokeObjectURL(r.url))
      setResults(next)
      setBusy(false)
    })()

    return () => {
      controller.abort()
      urls.forEach((u) => URL.revokeObjectURL(u))
    }
  }, [run, suffix, mode])

  // 檔案或設定和上次處理時不同：畫面上的結果（若有）不是目前這組條件的
  const stale =
    files.length > 0 &&
    (!run ||
      run.files !== files ||
      run.choice !== choice ||
      run.quality !== quality ||
      run.maxEdge !== maxEdge ||
      run.background !== background)

  const done = results.filter((r) => r.blob)
  const totalBefore = done.reduce((sum, r) => sum + r.file.size, 0)
  const totalAfter = done.reduce((sum, r) => sum + (r.blob?.size ?? 0), 0)
  const isPng = choice === 'image/png'
  const showQuality = choice === 'keep' ? true : !isPng
  const showBackground = mode === 'convert' && choice === 'image/jpeg'
  const totalPercent = totalBefore > 0 ? Math.abs(Math.round((1 - totalAfter / totalBefore) * 100)) : 0

  // 要穩定的參考，下游的分享按鈕才不用每次 render 都重建 File
  const doneItems = useMemo(
    () => results.filter((r) => r.blob).map((r) => ({ name: r.name, blob: r.blob! })),
    [results],
  )

  return (
    <div className="panel">
      <Dropzone
        tool={mode}
        multiple
        maxFiles={MAX_FILES}
        currentCount={files.length}
        existing={files}
        label={
          mode === 'compress'
            ? m.batch.compressDropLabel(MAX_FILES)
            : m.batch.convertDropLabel(MAX_FILES)
        }
        onFiles={(added) => {
          trackFilesAdded(mode, added)
          setFiles((old) => [...old, ...added])
        }}
      />

      {files.length > 0 && (
        <section className="card">
          <div className="card-head">
            <h2>{m.batch.settingsTitle}</h2>
            <button
              onClick={() => {
                shownRef.current.forEach((r) => r.url && URL.revokeObjectURL(r.url))
                shownRef.current = []
                setRun(null)
                setFiles([])
                setResults([])
                setBusy(false)
              }}
            >
              {m.common.clearAll}
            </button>
          </div>
          <div className="options">
            <label>
              {m.common.outputFormat}
              <select value={choice} onChange={(e) => setChoice(e.target.value as FormatChoice)}>
                {mode === 'compress' && <option value="keep">{m.batch.keepFormat}</option>}
                {(Object.keys(FORMAT_LABEL) as Format[]).map((f) => (
                  <option key={f} value={f}>
                    {FORMAT_LABEL[f]}
                  </option>
                ))}
              </select>
            </label>
            {showQuality && (
              <label>
                {m.common.quality} <span className="num">{quality}</span>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={quality}
                  onChange={(e) => setQuality(Number(e.target.value))}
                />
              </label>
            )}
            {mode === 'compress' && (
              <label>
                {m.batch.maxEdgeLabel}
                <select value={maxEdge} onChange={(e) => setMaxEdge(Number(e.target.value))}>
                  {MAX_EDGE_CHOICES.map((value) => (
                    <option key={value} value={value}>
                      {value === 0 ? m.batch.unlimited : `${value} px`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {showBackground && (
              <label>
                {m.batch.backgroundLabel}
                <input
                  type="color"
                  value={background}
                  onChange={(e) => setBackground(e.target.value)}
                />
              </label>
            )}
          </div>
          {mode === 'compress' && (choice === 'image/png' || choice === 'keep') && (
            <p className="hint">{m.batch.compressPngNote}</p>
          )}
          {mode === 'convert' && choice === 'image/jpeg' && (
            <p className="hint">{m.batch.convertJpegNote}</p>
          )}
          {choice === 'image/avif' && <p className="hint">{m.common.avifSlowNote}</p>}
          {/* 第一輪結果出來前還沒有結果區，處理中的提示要放在這裡才看得到 */}
          {busy && results.length === 0 && <p className="hint">{m.common.processing}</p>}
          <div className="card-actions-row">
            <button
              type="button"
              className="primary"
              disabled={busy || !stale}
              onClick={() => setRun({ files, choice, quality, maxEdge, background })}
            >
              {mode === 'compress' ? m.batch.compressAction : m.batch.convertAction}
            </button>
          </div>
        </section>
      )}

      {results.length > 0 && (
        <section className="card">
          <div className="card-head">
            <div className="card-head-text">
              <h2>
                {m.batch.resultsTitle} {busy && <small>{m.common.processing}</small>}
              </h2>
              {done.length > 0 && <ShareHint items={doneItems} />}
            </div>
            {done.length > 0 && (
              <ResultActions tool={mode} items={doneItems} zipName={zipName} disabled={busy} />
            )}
          </div>

          {mode === 'compress' && done.length > 0 && (
            <p className="summary">
              {m.batch.total(formatSize(totalBefore), formatSize(totalAfter))}
              {totalBefore > 0 && (
                <strong className={totalAfter <= totalBefore ? 'good' : 'bad'}>
                  {' '}
                  ({totalAfter <= totalBefore ? m.batch.saved(totalPercent) : m.batch.grew(totalPercent)})
                </strong>
              )}
            </p>
          )}

          <ul className="result-list">
            {results.map((r, i) => {
              const delta = r.blob ? Math.round((1 - r.blob.size / r.file.size) * 100) : 0
              return (
                <li key={`${r.file.name}-${i}`}>
                  {r.url ? <img src={r.url} alt="" /> : <div className="thumb-fail">!</div>}
                  <div className="result-info">
                    <strong>{r.name}</strong>
                    {r.blob ? (
                      <span>
                        <span className="nowrap">
                          {r.width} × {r.height}
                        </span>
                        <span className="nowrap">・{formatSize(r.file.size)}</span>{' '}
                        <span className="nowrap">→ {formatSize(r.blob.size)}</span>
                        {mode === 'compress' && r.unchanged && (
                          <em className="good"> {m.batch.unchanged}</em>
                        )}
                        {mode === 'compress' && !r.unchanged && (
                          <em className={delta >= 0 ? 'good' : 'bad'}>
                            {' '}
                            {delta >= 0 ? `-${delta}%` : `+${-delta}%`}
                          </em>
                        )}
                      </span>
                    ) : (
                      <span className="error">{describeError(r.error, m)}</span>
                    )}
                  </div>
                  {r.blob && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        trackSaveResult({ tool: mode, method: 'single', blobs: [r.blob!] })
                        downloadBlob(r.blob!, r.name)
                      }}
                    >
                      {m.common.download}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}
