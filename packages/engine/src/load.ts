import { Engine } from './engine'

let compiling: Promise<WebAssembly.Module> | null = null

async function readModule(url: URL): Promise<ArrayBuffer> {
  if (url.protocol !== 'file:') {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`engine.wasm failed to load from ${url}: ${response.status}`)
    return response.arrayBuffer()
  }
  const { readFile } = await import(/* @vite-ignore */ 'node:fs/promises')
  const file = await readFile(url)
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength)
}

/** A new engine store, from the module compiled once; a failed load is retried by the next call. */
export async function createEngine(): Promise<Engine> {
  if (!compiling) {
    const compile = readModule(new URL('../wasm/engine.wasm', import.meta.url)).then((bytes) =>
      WebAssembly.compile(bytes)
    )
    compiling = compile
    compile.catch(() => {
      if (compiling === compile) compiling = null
    })
  }
  return Engine.instantiate(await compiling)
}
