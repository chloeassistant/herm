import { homedir } from "node:os"
import { join } from "node:path"

export type Usage = {
  readonly input_tokens: number
  readonly output_tokens: number
  readonly cache_read_tokens: number
  readonly cache_write_tokens: number
  readonly cache_hit_rate: number | null
}

export type Run = Usage & {
  readonly handle: string
  readonly created_at: string
  readonly updated_at: string
  readonly name: string
  readonly state_counts: Readonly<Record<string, number>>
  readonly urgent_state: string | null
  readonly task_count: number
  readonly snapshot_hash: string
}

export type Task = Usage & {
  readonly session_key: string
  readonly name: string | null
  readonly goal: string | null
  readonly state: string
  readonly agent_type: string
  readonly latest_event: unknown
  readonly pending_interactions: unknown
  readonly interactions: unknown
  readonly active_control: unknown
  readonly activity: unknown
  readonly requested_model?: string | null
  readonly requested_effort?: string | null
  readonly model?: string | null
  readonly effort?: string | null
}

export type RunsResponse = readonly Run[]
export type InspectResponse = Run & { readonly tasks: readonly Task[] }

const LIMIT = 1024 * 1024
const TIMEOUT = 5_000

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isRun = (value: unknown): value is Run => object(value)
const isTask = (value: unknown): value is Task => object(value)
const isRuns = (value: unknown): value is RunsResponse =>
  Array.isArray(value) && value.every(isRun)
const isInspect = (value: unknown): value is InspectResponse =>
  object(value) && Array.isArray(value.tasks) && value.tasks.every(isTask)

async function read(stream: ReadableStream<Uint8Array>, stop: () => void): Promise<string> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0

  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.byteLength
      if (size > LIMIT) {
        stop()
        throw new Error("readonly output exceeds the 1 MiB limit")
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

const error = (value: unknown, fallback: string): string =>
  typeof value === "string" && value ? value.slice(0, 500) : fallback

function response<T>(out: string, err: string, code: number, valid: (value: unknown) => value is T): T {
  let value: unknown
  try {
    value = JSON.parse(out)
  } catch {
    throw new Error("readonly JSON parse error")
  }

  if (!object(value)) throw new Error("readonly protocol error: envelope must be an object")
  if (value.version !== 1) throw new Error("readonly protocol error: unsupported version")
  if (value.ok === false) {
    const detail = object(value.error) ? value.error : {}
    throw new Error(`readonly ${error(detail.code, "error")}: ${error(detail.message, "request failed")}`)
  }
  if (value.ok !== true || !Object.hasOwn(value, "result"))
    throw new Error("readonly protocol error: expected a successful result")
  if (code !== 0)
    throw new Error(`readonly child exited ${code}: ${error(err.trim(), "no error details")}`)
  if (!valid(value.result)) throw new Error("readonly protocol error: invalid result")
  return value.result
}

function failure(value: unknown): Error {
  return value instanceof Error ? value : new Error("readonly request failed")
}

function call<T>(args: string[], valid: (value: unknown) => value is T, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Error("readonly request aborted"))

  const home = process.env.HERMES_HOME ?? join(homedir(), ".hermes")
  const root = join(home, "plugins", "hermes-coding-agent")
  const py = join(home, "hermes-agent", "venv", "bin", "python")
  try {
    const child = Bun.spawn([py, "-m", "coding_agent.readonly", ...args], {
      cwd: root,
      env: { ...process.env, PYTHONPATH: root },
      stdout: "pipe",
      stderr: "pipe",
    })
    const stop = () => {
      try {
        child.kill()
      } catch {}
    }
    const out = read(child.stdout, stop)
    const err = read(child.stderr, stop)

    return new Promise<T>((resolve, reject) => {
      let done = false
      function abort() {
        fail(new Error("readonly request aborted"))
      }
      const timer = setTimeout(() => fail(new Error("readonly request timed out")), TIMEOUT)
      function clear() {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
      }
      function end() {
        if (done) return false
        done = true
        clear()
        return true
      }
      function fail(value: Error) {
        stop()
        if (end()) reject(value)
      }
      function pass(value: T) {
        if (end()) resolve(value)
      }

      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()

      void Promise.all([out, err, child.exited])
        .then(([stdout, stderr, code]) => {
          try {
            pass(response(stdout, stderr, code, valid))
          } catch (value) {
            fail(failure(value))
          }
        })
        .catch(value => fail(failure(value)))
    })
  } catch (value) {
    return Promise.reject(new Error(`failed to start readonly CLI: ${failure(value).message}`))
  }
}

export const runs = (sid: string, signal?: AbortSignal): Promise<RunsResponse> =>
  call(["runs", "--session", sid], isRuns, signal)

export const inspect = (handle: string, signal?: AbortSignal): Promise<InspectResponse> =>
  call(["inspect", "--handle", handle], isInspect, signal)

export * as codingAgent from "./coding-agent"
