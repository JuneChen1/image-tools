import { describe, expect, it } from 'vitest'
import { blockStrayFileDrops } from './fileDrop'

/** node 環境沒有 DragEvent，用帶 dataTransfer 的一般 Event 代替 */
function dragEvent(type: 'dragover' | 'drop', types: string[]) {
  const dataTransfer = { types, dropEffect: 'copy' }
  return Object.assign(new Event(type, { cancelable: true }), { dataTransfer })
}

function setup() {
  const target = new EventTarget()
  const stop = blockStrayFileDrops(target as unknown as Window)
  return { target, stop }
}

describe('blockStrayFileDrops：上傳區外的拖放不能讓瀏覽器開啟檔案', () => {
  it('檔案拖到空白處：攔下並顯示不能放', () => {
    const { target } = setup()
    const event = dragEvent('dragover', ['Files'])
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(event.dataTransfer.dropEffect).toBe('none')
  })

  it('檔案放在空白處：攔下', () => {
    const { target } = setup()
    const event = dragEvent('drop', ['Files'])
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it('上傳區已經接手的拖曳：不改它的游標', () => {
    const { target } = setup()
    const event = dragEvent('dragover', ['Files'])
    event.preventDefault()
    target.dispatchEvent(event)
    expect(event.dataTransfer.dropEffect).toBe('copy')
  })

  it.each(['dragover', 'drop'] as const)('拖曳文字（%s）不攔', (type) => {
    const { target } = setup()
    const event = dragEvent(type, ['text/plain'])
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('解除後就不再攔', () => {
    const { target, stop } = setup()
    stop()
    const event = dragEvent('drop', ['Files'])
    target.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })
})
