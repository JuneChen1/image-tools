import { useRef, useState } from 'react'
import { trackRejections, type Tool } from '../analyticsEvents'
import { useI18n } from '../i18n'
import { MAX_FILE_MB } from '../utils/limits'
import { ACCEPT_ATTR, selectFiles } from '../utils/selectFiles'

interface Props {
  /** 哪個工具的上傳區，回報統計用 */
  tool: Tool
  multiple?: boolean
  /** 多選時的總張數上限（含已加入的），不設就不限制 */
  maxFiles?: number
  /** 目前已加入幾張，用來算還剩多少名額 */
  currentCount?: number
  /** 清單裡已經有的檔案；再選到同一個檔案時略過並提示，不重複加入 */
  existing?: File[]
  label: string
  /** 上一批檔案還在讀取時停用：不能點選，拖放進來的也不收 */
  disabled?: boolean
  onFiles: (files: File[]) => void
  /** 每次選檔或拖放都會先呼叫，包含檔案全被略過、不會呼叫 onFiles 的情況；讓上層清掉上一次選檔留下的訊息 */
  onPick?: () => void
}

export default function Dropzone({
  tool,
  multiple = false,
  maxFiles,
  currentCount = 0,
  existing,
  label,
  disabled = false,
  onFiles,
  onPick,
}: Props) {
  const { m } = useI18n()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [rejected, setRejected] = useState<string[]>([])
  const [oversized, setOversized] = useState<string[]>([])
  const [duplicates, setDuplicates] = useState<string[]>([])
  const [tooMany, setTooMany] = useState(false)
  const [skipped, setSkipped] = useState(0)

  function pick(list: FileList | null) {
    // 檔案選擇視窗開著時上傳區才變成停用，選回來的也要擋
    if (disabled) return
    onPick?.()
    const dropped = Array.from(list ?? [])
    const result = selectFiles(dropped, { multiple, maxFiles, currentCount, existing })
    trackRejections(tool, result, dropped.length)
    setRejected(result.unsupported)
    setDuplicates(result.duplicates)
    setOversized(result.oversized)
    setTooMany(result.tooMany)
    setSkipped(result.skipped)
    if (result.taken.length > 0) onFiles(result.taken)
  }

  return (
    <div>
      <div
        className={`dropzone${dragging ? ' dragging' : ''}${disabled ? ' disabled' : ''}`}
        role="button"
        tabIndex={0}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) inputRef.current?.click()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            if (!disabled) inputRef.current?.click()
          }
        }}
        onDragOver={(e) => {
          // 停用時也要攔下，瀏覽器才不會直接開啟檔案
          e.preventDefault()
          if (disabled) e.dataTransfer.dropEffect = 'none'
          else setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          pick(e.dataTransfer.files)
        }}
      >
        <svg
          className="dropzone-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 16V4" />
          <path d="m7 9 5-5 5 5" />
          <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
        </svg>
        <p>{label}</p>
        <span>{m.dropzone.hint}</span>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT_ATTR}
          multiple={multiple}
          hidden
          onChange={(e) => {
            pick(e.target.files)
            e.target.value = ''
          }}
        />
      </div>
      {tooMany && <p className="error rejected">{m.dropzone.singleOnly}</p>}
      {/* 清單清空後（名額又有了），過期的超量提示就不再顯示 */}
      {maxFiles !== undefined && skipped > 0 && currentCount >= maxFiles && (
        <p className="error rejected">{m.dropzone.limit(maxFiles, skipped)}</p>
      )}
      {oversized.length > 0 && (
        <p className="error rejected">
          {m.dropzone.tooBig(oversized.length, MAX_FILE_MB, oversized.join(m.listSep))}
        </p>
      )}
      {duplicates.length > 0 && (
        <p className="error rejected">
          {m.dropzone.duplicate(duplicates.length, duplicates.join(m.listSep))}
        </p>
      )}
      {rejected.length > 0 && (
        <p className="error rejected">
          {m.dropzone.rejected(rejected.length, rejected.join(m.listSep))}
        </p>
      )}
    </div>
  )
}
