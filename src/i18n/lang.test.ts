import { describe, expect, it } from 'vitest'
import { LANG_CODES, isLang, langFromBrowser, langUrl } from './lang'

describe('isLang', () => {
  it.each(LANG_CODES)('%s 是支援的語言', (code) => {
    expect(isLang(code)).toBe(true)
  })

  it.each(['', 'fr', 'ZH', 'zh-Hant', 'ja-JP', null, undefined, 3])('%s 不是支援的語言', (value) => {
    expect(isLang(value)).toBe(false)
  })
})

describe('langFromBrowser：依瀏覽器語言挑介面語言', () => {
  it.each([
    ['zh-TW', 'zh'],
    ['zh-Hant-TW', 'zh'],
    ['zh', 'zh'],
    ['ZH-cn', 'zh'],
    ['ja', 'ja'],
    ['ja-JP', 'ja'],
    ['JA-jp', 'ja'],
    ['en-US', 'en'],
    ['en', 'en'],
  ])('%s → %s', (tag, expected) => {
    expect(langFromBrowser(tag)).toBe(expected)
  })

  it.each(['fr-FR', 'ko-KR', 'jar', 'zhx', ''])('沒有對應的語言（%s）用英文', (tag) => {
    expect(langFromBrowser(tag)).toBe('en')
  })
})

describe('langUrl：切到語言路徑時不能丟掉網址參數', () => {
  it('沒有參數', () => {
    expect(langUrl('/', 'zh', { search: '', hash: '' })).toBe('/zh/')
  })

  it('保留查詢參數與 #', () => {
    expect(langUrl('/', 'en', { search: '?utm_source=x', hash: '#top' })).toBe('/en/?utm_source=x#top')
  })
})
