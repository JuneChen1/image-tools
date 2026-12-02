// GitHub Pages 沒有 SPA fallback，直接開 /zh/、/en/、/ja/ 會 404。
// 建置後為每個語言複製一份 index.html，並換上對應的 lang 與標題。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

// 網站網址，需與 vite.config.ts 的 base 對應（結尾要有 /）
const SITE = 'https://imagetools.junenaga.com/'

// 標題需與 src/i18n 內的 siteTitle、htmlLang 保持一致
const LANGS = {
  zh: {
    htmlLang: 'zh-Hant',
    title: '圖片工具箱',
    description:
      '免費線上圖片工具：圖片分割、合併、壓縮與格式轉換，支援 JPEG、PNG、WebP、AVIF、HEIC。',
  },
  en: {
    htmlLang: 'en',
    title: 'Image Toolbox',
    description:
      'Free online image tools: split, combine, compress and convert images. Supports JPEG, PNG, WebP, AVIF and HEIC.',
  },
  ja: {
    htmlLang: 'ja',
    title: '画像ツールボックス',
    description:
      '無料のオンライン画像ツール。画像の分割・結合・圧縮・フォーマット変換に対応（JPEG、PNG、WebP、AVIF、HEIC）。',
  },
}

const urlOf = (code) => `${SITE}${code}/`

// 預先寫進 HTML 的靜態內容。原始 HTML 的 #root 是空的，Google 只看得到標題；
// 三個語言頁和首頁看起來幾乎一樣，才會被當成重複網頁。
// 這些文字在 React 掛載後會被整個取代，使用者看到的畫面不變。
const CONTENT = {
  zh: {
    intro: '免費的線上圖片工具，圖片都在你的瀏覽器裡處理，不會上傳到伺服器。',
    toolsTitle: '功能',
    tools: [
      ['圖片分割', '把一張圖片切成 2～10 張等寬直條，方便在 X 上拼成一張滿版大圖，切完拼回與原圖逐像素一致。'],
      ['圖片合併', '把多張圖片由上到下合併成一張長圖，可調整順序、加分隔線。'],
      ['圖片壓縮', '批次壓縮圖片，可調整品質與最長邊，並顯示省下的檔案大小。'],
      ['圖片轉檔', '批次轉換圖片格式，支援 WebP、JPEG、PNG、AVIF，轉成 JPEG 時可自訂背景色。'],
    ],
    formats: '支援格式：JPEG、PNG、WebP、AVIF、HEIC。',
    langTitle: '其他語言',
    sep: '：',
  },
  en: {
    intro: 'Free online image tools. Your images are processed in your browser and never uploaded to a server.',
    toolsTitle: 'Tools',
    tools: [
      ['Split', 'Cut one image into 2–10 equal vertical strips so you can post it on X as one seamless large image. Putting the strips back together matches the original pixel for pixel.'],
      ['Combine', 'Stack several images from top to bottom into one tall image. Reorder them and add a divider line if you like.'],
      ['Compress', 'Compress images in batches. Adjust the quality and the longest edge, and see how much file size you save.'],
      ['Convert', 'Convert images in batches to WebP, JPEG, PNG or AVIF. Pick a background color when converting transparent images to JPEG.'],
    ],
    formats: 'Supported formats: JPEG, PNG, WebP, AVIF and HEIC.',
    langTitle: 'Other languages',
    sep: ': ',
  },
  ja: {
    intro: '無料のオンライン画像ツールです。画像はブラウザ内で処理され、サーバーにアップロードされることはありません。',
    toolsTitle: '機能',
    tools: [
      ['画像分割', '1枚の画像を2〜10枚の等幅の縦長に分割します。Xで1枚の大きな画像としてつなげて投稿でき、つなぎ直すと元の画像とピクセル単位で一致します。'],
      ['画像結合', '複数の画像を上から下へ1枚の縦長画像に結合します。順番の入れ替えや区切り線の追加ができます。'],
      ['画像圧縮', '画像をまとめて圧縮します。品質や長辺を調整でき、削減できたファイルサイズも確認できます。'],
      ['画像変換', '画像をまとめて WebP・JPEG・PNG・AVIF に変換します。透過画像を JPEG にするときは背景色を選べます。'],
    ],
    formats: '対応フォーマット：JPEG、PNG、WebP、AVIF、HEIC。',
    langTitle: '他の言語',
    sep: '：',
  },
}

// 各語言的名稱，用在語言連結上（用該語言自己的寫法）
const LANG_NAMES = { zh: '繁體中文', en: 'English', ja: '日本語' }

const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// 回傳放進 #root 的靜態內容；語言連結用真正的 <a href>，讓搜尋引擎能順著連到其他語言頁
function staticContent(code) {
  const { title } = LANGS[code]
  const { intro, toolsTitle, tools, formats, langTitle, sep } = CONTENT[code]
  const toolItems = tools
    .map(([name, text]) => `<li><strong>${escapeHtml(name)}</strong>${sep}${escapeHtml(text)}</li>`)
    .join('')
  const langLinks = Object.keys(LANGS)
    .filter((other) => other !== code)
    .map((other) => `<a href="${urlOf(other)}" hreflang="${LANGS[other].htmlLang}">${LANG_NAMES[other]}</a>`)
    .join(' / ')
  return `<main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(intro)}</p><h2>${escapeHtml(toolsTitle)}</h2><ul>${toolItems}</ul><p>${escapeHtml(formats)}</p><nav aria-label="${escapeHtml(langTitle)}">${escapeHtml(langTitle)}${sep}${langLinks}</nav></main>`
}

const withContent = (page, code) =>
  page.replace('<div id="root"></div>', `<div id="root">${staticContent(code)}</div>`)

// 各語言版本互相指向，x-default 指向首頁（會依使用者偏好導向語言）
const alternates = [
  ...Object.entries(LANGS).map(
    ([code, { htmlLang }]) => `<link rel="alternate" hreflang="${htmlLang}" href="${urlOf(code)}" />`,
  ),
  `<link rel="alternate" hreflang="x-default" href="${SITE}" />`,
]

const withHead = (page, tags) => page.replace(/\s*<\/head>/, `\n    ${tags.join('\n    ')}\n  </head>`)

const html = readFileSync('dist/index.html', 'utf8')

// 首頁沒有語言路徑，內容為預設語言（zh）；不設 canonical，避免和 /zh/ 搶正規網址
writeFileSync(
  'dist/index.html',
  withHead(withContent(html, 'zh'), [
    `<meta name="description" content="${LANGS.zh.description}" />`,
    ...alternates,
  ]),
)

for (const [code, { htmlLang, title, description }] of Object.entries(LANGS)) {
  const out = withHead(
    withContent(html, code)
      .replace(/<html lang="[^"]*"/, `<html lang="${htmlLang}"`)
      .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`),
    [
      `<meta name="description" content="${description}" />`,
      `<link rel="canonical" href="${urlOf(code)}" />`,
      ...alternates,
    ],
  )
  mkdirSync(`dist/${code}`, { recursive: true })
  writeFileSync(`dist/${code}/index.html`, out)
}

// 不存在的路徑會落到 404.html，內容同首頁，由前端導向使用者偏好的語言
writeFileSync('dist/404.html', withContent(html, 'zh'))

// sitemap 只列各語言頁；每一頁都標出其他語言版本
const xhtmlLinks = [
  ...Object.entries(LANGS).map(
    ([code, { htmlLang }]) =>
      `    <xhtml:link rel="alternate" hreflang="${htmlLang}" href="${urlOf(code)}" />`,
  ),
  `    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}" />`,
].join('\n')

const urls = Object.keys(LANGS)
  .map((code) => `  <url>\n    <loc>${urlOf(code)}</loc>\n${xhtmlLinks}\n  </url>`)
  .join('\n')

writeFileSync(
  'dist/sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls}\n</urlset>\n`,
)

console.log(
  `postbuild: generated ${Object.keys(LANGS).join(', ')} pages, 404.html and sitemap.xml`,
)
