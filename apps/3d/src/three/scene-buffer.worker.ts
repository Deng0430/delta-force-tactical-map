import { readGzip } from './SceneBuffer'

const channel = globalThis as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; url: string }>) => void) | null
  postMessage: (message: unknown, transfer?: Transferable[]) => void
}
channel.onmessage = ({ data: { id, url } }) => {
  void readGzip(url).then(buffer => channel.postMessage({ id, buffer }, [buffer]))
    .catch(error => channel.postMessage({ id, error: error instanceof Error ? error.message : String(error) }))
}
