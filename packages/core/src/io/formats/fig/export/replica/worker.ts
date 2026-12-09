import type { FigReplicaRequest, FigReplicaResponse } from './protocol'

// The host's imports await their wasm at top level, and messages that arrive meanwhile reach no
// handler and are lost; so the handler is set first and holds them until the host is ready.
const early: FigReplicaRequest[] = []
let handle: ((request: FigReplicaRequest) => Promise<void>) | null = null
self.onmessage = (event: MessageEvent<FigReplicaRequest>) => {
  if (handle) void handle(event.data)
  else early.push(event.data)
}

const { createFigReplicaHost } = await import('./host')
handle = createFigReplicaHost((response: FigReplicaResponse) => {
  if (response.type !== 'exported') {
    self.postMessage(response)
    return
  }
  // The written file is this worker's own, so its buffer moves rather than being copied.
  const { buffer } = response.bytes
  self.postMessage(response, { transfer: buffer instanceof ArrayBuffer ? [buffer] : [] })
})
for (const request of early.splice(0)) void handle(request)
