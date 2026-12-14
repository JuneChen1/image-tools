/**
 * 檔案拖到上傳區以外的地方時，瀏覽器預設會直接開啟那個檔案、離開目前頁面，
 * 已加入的圖片和結果就全部消失。在整個視窗攔下檔案的拖放；上傳區自己的處理不受影響
 */
export function blockStrayFileDrops(target: Pick<Window, 'addEventListener' | 'removeEventListener'>) {
  // 只攔檔案，拖曳文字到輸入框這類操作照舊
  const isFileDrag = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false

  const onDragOver = (event: DragEvent) => {
    // defaultPrevented 代表上傳區已經接手（它的事件比 window 先跑到）
    if (event.defaultPrevented || !isFileDrag(event)) return
    event.preventDefault()
    // 游標顯示「不能放在這裡」
    event.dataTransfer!.dropEffect = 'none'
  }
  const onDrop = (event: DragEvent) => {
    if (isFileDrag(event)) event.preventDefault()
  }

  target.addEventListener('dragover', onDragOver)
  target.addEventListener('drop', onDrop)
  return () => {
    target.removeEventListener('dragover', onDragOver)
    target.removeEventListener('drop', onDrop)
  }
}
