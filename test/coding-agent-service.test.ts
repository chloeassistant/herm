import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpHome } from "./fixture/home"
import { inspect, runs } from "../src/service/coding-agent"

type Home = { path: string }
type Invocation = {
  argv: string[]
  cwd: string
  home?: string
  pythonpath?: string
}

const root = (h: Home) => join(h.path, "plugins", "hermes-coding-agent")

function installReadonly(h: Home) {
  const py = join(h.path, "hermes-agent", "venv", "bin", "python")
  mkdirSync(join(root(h), "coding_agent"), { recursive: true })
  mkdirSync(join(h.path, "hermes-agent", "venv", "bin"), { recursive: true })
  mkdirSync(join(h.path, "invocations"), { recursive: true })
  writeFileSync(join(root(h), "coding_agent", "__init__.py"), "")
  writeFileSync(py, `#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const args = process.argv.slice(2)
const value = args.at(-1) ?? ""
const home = process.env.HERMES_HOME!
const calls = join(home, "invocations")
mkdirSync(calls, { recursive: true })
writeFileSync(join(calls, String(Date.now()) + "-" + Math.random() + ".json"), JSON.stringify({
  argv: args,
  cwd: process.cwd(),
  home,
  pythonpath: process.env.PYTHONPATH,
}))

if (value === "hang") {
  writeFileSync(join(home, "started"), "yes")
  await Bun.sleep(60_000)
}
if (value === "error") {
  process.stdout.write(JSON.stringify({ version: 1, ok: false, error: { code: "test_failure", message: "readonly denied" } }))
  process.exit(7)
}
if (value === "invalid") {
  process.stdout.write("not JSON")
  process.exit(0)
}
if (value === "wrong-version") {
  process.stdout.write(JSON.stringify({ version: 2, ok: true, result: {} }))
  process.exit(0)
}
if (value === "huge") {
  await new Promise<void>(resolve => process.stdout.write("x".repeat(2_000_000), resolve))
  process.exitCode = 0
} else if (value === "huge-stderr") {
  await new Promise<void>(resolve => process.stderr.write("x".repeat(2_000_000), resolve))
  process.exitCode = 0
} else {
  const command = args[2]
  const run = {
    handle: "run-1",
    created_at: "2026-08-21T12:00:00Z",
    updated_at: "2026-08-21T12:01:00Z",
    name: "backend-auth +2",
    state_counts: { working: 1, done: 1 },
    urgent_state: "working",
    task_count: 2,
    input_tokens: 100,
    output_tokens: 10,
    cache_read_tokens: 95,
    cache_write_tokens: 5,
    cache_hit_rate: 95 / 195,
    snapshot_hash: "snapshot-1",
  }
  process.stdout.write(JSON.stringify({
    version: 1,
    ok: true,
    result: command === "runs" ? [run] : { ...run, tasks: [] },
  }))
}
`)
  chmodSync(py, 0o755)
}

function calls(h: Home): Invocation[] {
  return [...new Bun.Glob("*.json").scanSync(join(h.path, "invocations"))]
    .map(file => JSON.parse(readFileSync(join(h.path, "invocations", file), "utf8")) as Invocation)
    .sort((a, b) => a.argv.join("\\0").localeCompare(b.argv.join("\\0")))
}

async function waitFor(path: string) {
  // Real-child integration: only the child can signal that it reached the blocking point.
  for (let i = 0; i < 50; i++) {
    if (existsSync(path)) return
    await Bun.sleep(10)
  }
  throw new Error(`timed out waiting for ${path}`)
}

describe("service/coding-agent", () => {
  test("resolves the active home for each CLI call and uses only the readonly argv", async () => {
    {
      await using h = await tmpHome()
      installReadonly(h)
      await expect(runs("session-a")).resolves.toEqual([{
        handle: "run-1",
        created_at: "2026-08-21T12:00:00Z",
        updated_at: "2026-08-21T12:01:00Z",
        name: "backend-auth +2",
        state_counts: { working: 1, done: 1 },
        urgent_state: "working",
        task_count: 2,
        input_tokens: 100,
        output_tokens: 10,
        cache_read_tokens: 95,
        cache_write_tokens: 5,
        cache_hit_rate: 95 / 195,
        snapshot_hash: "snapshot-1",
      }])
      expect(calls(h)).toEqual([{
        argv: ["-m", "coding_agent.readonly", "runs", "--session", "session-a"],
        cwd: root(h),
        home: h.path,
        pythonpath: root(h),
      }])
    }

    await using h = await tmpHome()
    installReadonly(h)
    await expect(inspect("run-b")).resolves.toEqual({
      handle: "run-1",
      created_at: "2026-08-21T12:00:00Z",
      updated_at: "2026-08-21T12:01:00Z",
      name: "backend-auth +2",
      state_counts: { working: 1, done: 1 },
      urgent_state: "working",
      task_count: 2,
      input_tokens: 100,
      output_tokens: 10,
      cache_read_tokens: 95,
      cache_write_tokens: 5,
      cache_hit_rate: 95 / 195,
      snapshot_hash: "snapshot-1",
      tasks: [],
    })

    expect(calls(h)).toEqual([{
      argv: ["-m", "coding_agent.readonly", "inspect", "--handle", "run-b"],
      cwd: root(h),
      home: h.path,
      pythonpath: root(h),
    }])
  })

  test("parses only successful version-one results", async () => {
    await using h = await tmpHome()
    installReadonly(h)

    await expect(runs("wrong-version")).rejects.toThrow(/version|protocol/i)
    await expect(runs("invalid")).rejects.toThrow(/json|parse|protocol/i)
  })

  test("surfaces structured readonly failures even when the child exits nonzero", async () => {
    await using h = await tmpHome()
    installReadonly(h)

    await expect(inspect("error")).rejects.toThrow(/test_failure|readonly denied/i)
  })

  test("kills an already-started readonly process when its caller aborts", async () => {
    await using h = await tmpHome()
    installReadonly(h)
    const controller = new AbortController()
    const pending = runs("hang", controller.signal)

    await waitFor(join(h.path, "started"))
    controller.abort()
    await expect(pending).rejects.toThrow(/abort/i)
  })

  // A real child process owns this deadline; fake timers cannot advance it.
  test("times out a readonly process that does not finish", async () => {
    await using h = await tmpHome()
    installReadonly(h)

    await expect(runs("hang")).rejects.toThrow(/timed out|timeout/i)
  }, { timeout: 8_000 })

  test("rejects child output over the one-megabyte stream limit", async () => {
    await using h = await tmpHome()
    installReadonly(h)

    await expect(runs("huge")).rejects.toThrow(/output|limit|large/i)
    await expect(runs("huge-stderr")).rejects.toThrow(/output|limit|large/i)
  })
})
