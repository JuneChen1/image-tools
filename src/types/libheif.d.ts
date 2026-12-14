// libheif-js 沒有附型別；這裡只宣告我們用到的部分
declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  interface HeifTarget {
    data: Uint8ClampedArray<ArrayBuffer>
    width: number
    height: number
  }

  interface HeifImage {
    get_width(): number
    get_height(): number
    /** 把影像解成 RGBA 寫進 target；解碼失敗時 callback 收到 null */
    display(target: HeifTarget, callback: (result: HeifTarget | null) => void): void
    /** 釋放這張影像占用的 WebAssembly 記憶體 */
    free(): void
  }

  interface Libheif {
    HeifDecoder: new () => {
      decode(data: Uint8Array): HeifImage[]
      /** decode() 配置的 context 指標，不用之後要自己交給 heif_context_free */
      decoder: number | null
    }
    heif_context_free(context: number): void
  }

  /** wasm 已內嵌在 JS 裡，不需要另外處理 .wasm 檔 */
  const createLibheif: () => Libheif | Promise<Libheif>
  export default createLibheif
}
