export const TRENCH_SCENE_URL = '/scene/trench/'

export async function fetchSceneFile(url: string, signal?: AbortSignal, json = true, root = TRENCH_SCENE_URL): Promise<Response> {
  const response = await fetch(root + url, {
    signal,
    headers: { Accept: json ? 'application/json' : 'application/octet-stream' },
    cache: url === 'manifest.json' ? 'no-cache' : undefined,
  })
  if (!response.ok) throw new Error(`地图资源 ${url} 读取失败（HTTP ${response.status}），请检查当前服务是否包含该文件。`)
  if (/^(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error(`地图资源 ${url} 返回了网页而非资源文件，请检查当前服务路径及静态文件配置。`)
  }
  return response
}

export async function parseSceneJson<T>(url: string, read: () => unknown): Promise<T> {
  try { return await read() as T }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error(`地图资源 ${url} 不是有效的 JSON，请检查当前服务是否返回了正确的文件。`)
  }
}

export async function readSceneJson<T>(url: string, signal?: AbortSignal, root = TRENCH_SCENE_URL): Promise<T> {
  const response = await fetchSceneFile(url, signal, true, root)
  return parseSceneJson<T>(url, () => response.json())
}
