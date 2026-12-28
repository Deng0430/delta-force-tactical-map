import { fetchSceneFile, readSceneJson } from './TrenchSceneAssets'

/** Compressed parts are independent JSON requests; only the destination and
 * one decoded part live at a time. Mesh offsets refer to the joined buffer. */
export async function readCatalogGeometry(
  geometry: { url: string; additionalUrls?: string[] }, rawBytes: number,
  signal: AbortSignal, root: string,
): Promise<ArrayBuffer> {
  const urls = [geometry.url, ...(geometry.additionalUrls ?? [])]
  if (!Number.isSafeInteger(rawBytes) || rawBytes <= 0 || rawBytes > 256 * 1024 * 1024 ||
      urls.some(url => !/^[a-z0-9_-]+\.json$/i.test(url)) || new Set(urls).size !== urls.length) {
    throw new Error('地图模型分块清单无效，请刷新页面并检查场景资源版本。')
  }
  const result = urls.length > 1 ? new Uint8Array(rawBytes) : null
  let offset = 0
  for (const url of urls) {
    signal.throwIfAborted()
    const part = await readGzip(url, signal, root)
    signal.throwIfAborted()
    if (offset + part.byteLength > rawBytes || (!result && part.byteLength !== rawBytes)) {
      throw new Error(`地图模型分块 ${url} 长度异常。`)
    }
    if (!result) return part
    result.set(new Uint8Array(part), offset)
    offset += part.byteLength
  }
  if (!result || offset !== rawBytes) throw new Error('地图模型分块数据不完整。')
  return result.buffer
}

export async function readGzip(url: string, signal?: AbortSignal, root?: string): Promise<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer>
  if (url.endsWith('.json')) {
    // JSON envelopes avoid download-manager interception of background geometry.
    const payload = await readSceneJson<{ encoding: string; data: string }>(url, signal, root)
    if (payload?.encoding !== 'gzip-base64' || typeof payload.data !== 'string') throw new Error(`地图资源 ${url} 的压缩封装格式异常。`)
    const native = Uint8Array as typeof Uint8Array & { fromBase64?: (value: string) => Uint8Array<ArrayBuffer> }
    if (native.fromBase64) bytes = native.fromBase64(payload.data)
    else {
      const decoded = atob(payload.data)
      bytes = new Uint8Array(decoded.length)
      for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
    }
  } else bytes = new Uint8Array(await (await fetchSceneFile(url, signal, false, root)).arrayBuffer())
  if (!bytes.length) throw new Error('地图数据响应为空，请重新加载。')
  if (bytes[0] !== 31 || bytes[1] !== 139) return bytes.buffer
  if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器不支持地图数据解压，请使用新版 Chrome 或 Edge。')
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}
