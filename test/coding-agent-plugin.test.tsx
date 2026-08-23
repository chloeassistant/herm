import { describe, expect, test } from "bun:test"
import { act, createRef, forwardRef, useImperativeHandle, useState } from "react"
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { mount, mountNode, until, MockGateway, type Harness } from "./harness"
import { tmpHome } from "./fixture/home"
import { Sidebar } from "../src/components/sidebar/Sidebar"
import codingAgent from "../src/plugins/bundled/coding-agent"

type TempHome = { path: string; [Symbol.asyncDispose]: () => Promise<void> }
type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cache_hit_rate: number | null
}
type Run = Usage & {
  handle: string
  created_at: string
  updated_at: string
  name: string
  state_counts: Record<string, number>
  urgent_state: string | null
  task_count: number
  snapshot_hash: string
}
type Task = Usage & {
  session_key: string
  name: string
  goal: string
  state: string
  agent_type: string
  latest_event: string | null
  pending_interactions: number
  interactions: unknown[]
  active_control: unknown | null
  activity: string | null
  requested_model?: string | null
  requested_effort?: string | null
  model?: string | null
  effort?: string | null
}
type Inspection = Run & { tasks: Task[] }


const FAKE_CLI = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const home = process.env.HERMES_HOME
if (!home) process.exit(97)
const root = join(home, "plugin-data", "coding-agent", "fake-cli")
const args = Bun.argv.slice(2)
const op = args.includes("inspect") ? "inspect" : "runs"
const flag = op === "inspect" ? "--handle" : "--session"
const at = args.indexOf(flag)
const id = at < 0 ? "" : (args[at + 1] ?? "")
const safe = encodeURIComponent(id)
const log = join(root, "calls.log")
appendFileSync(log, "start:" + op + ":" + id + "\\n")
const ignoreAbort = existsSync(join(root, "ignore-abort-" + op + "-" + safe))
const abort = () => {
  appendFileSync(log, "abort:" + op + ":" + id + "\\n")
  if (!ignoreAbort) process.exit(143)
}
process.on("SIGTERM", abort)
process.on("SIGINT", abort)
const hold = join(root, "hold-" + op + "-" + safe)
while (existsSync(hold)) await Bun.sleep(5)
const scoped = join(root, op + "-" + safe + ".json")
const fallback = join(root, op + ".json")
const fixture = JSON.parse(readFileSync(existsSync(scoped) ? scoped : fallback, "utf8"))
if (fixture.exit) {
  process.stderr.write(fixture.stderr ?? "fixture failed")
  process.exit(fixture.exit)
}
appendFileSync(log, "finish:" + op + ":" + id + "\\n")
process.stdout.write(JSON.stringify(fixture))
`

const envelope = <T,>(result: T) => ({ version: 1, ok: true, result })

function installFakeCli(home: TempHome) {
  const root = join(home.path, "plugin-data", "coding-agent", "fake-cli")
  const python = join(home.path, "hermes-agent", "venv", "bin", "python")
  mkdirSync(root, { recursive: true })
  mkdirSync(join(home.path, "plugins", "hermes-coding-agent"), { recursive: true })
  mkdirSync(join(home.path, "hermes-agent", "venv", "bin"), { recursive: true })
  writeFileSync(python, FAKE_CLI)
  chmodSync(python, 0o755)
  writeFileSync(join(root, "runs.json"), JSON.stringify(envelope([])))

  const fixture = (op: "runs" | "inspect", id: string) => join(root, `${op}-${encodeURIComponent(id)}.json`)
  const hold = (op: "runs" | "inspect", id: string) => join(root, `hold-${op}-${encodeURIComponent(id)}`)
  const ignoreAbort = (op: "runs" | "inspect", id: string) => join(root, `ignore-abort-${op}-${encodeURIComponent(id)}`)
  const log = join(root, "calls.log")
  const events = () => existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter(Boolean)
    : []
  const count = (kind: "start" | "finish" | "abort", op: "runs" | "inspect", id: string) =>
    events().filter(event => event === `${kind}:${op}:${id}`).length

  return {
    runs: (sid: string, runs: readonly Run[]) =>
      writeFileSync(fixture("runs", sid), JSON.stringify(envelope(runs))),
    inspect: (handle: string, result: Inspection) =>
      writeFileSync(fixture("inspect", handle), JSON.stringify(envelope(result))),
    fail: (op: "runs" | "inspect", id: string, stderr = "fixture unavailable") =>
      writeFileSync(fixture(op, id), JSON.stringify({ exit: 1, stderr })),
    hold: (op: "runs" | "inspect", id: string) => writeFileSync(hold(op, id), ""),
    ignoreAbort: (op: "runs" | "inspect", id: string) => writeFileSync(ignoreAbort(op, id), ""),
    release: (op: "runs" | "inspect", id: string) => rmSync(hold(op, id), { force: true }),
    starts: (op: "runs" | "inspect", id: string) => count("start", op, id),
    finishes: (op: "runs" | "inspect", id: string) => count("finish", op, id),
    aborts: (op: "runs" | "inspect", id: string) => count("abort", op, id),
  }
}

async function fakeHome() {
  const home = await tmpHome()
  return { cli: installFakeCli(home), dispose: () => home[Symbol.asyncDispose]() }
}

const usage = (over: Partial<Usage> = {}): Usage => ({
  input_tokens: 47,
  output_tokens: 10,
  cache_read_tokens: 953,
  cache_write_tokens: 5,
  cache_hit_rate: 0.953,
  ...over,
})

const run = (over: Partial<Run> = {}): Run => ({
  handle: "run-1",
  created_at: "2032-02-02T12:00:00Z",
  updated_at: "2032-02-03T12:00:00Z",
  name: "backend-auth +2",
  state_counts: { working: 1, waiting: 1, done: 1 },
  urgent_state: "working",
  task_count: 3,
  snapshot_hash: "snapshot-1",
  ...usage(),
  ...over,
})

const task = (over: Partial<Task> = {}): Task => ({
  session_key: "task-session-1",
  name: "backend-auth",
  goal: "Add login migration",
  state: "working",
  agent_type: "OMP",
  latest_event: "omp_turn_end",
  pending_interactions: 0,
  interactions: [],
  active_control: null,
  activity: "2032-02-03T12:05:00Z",
  requested_model: "gpt-5.6",
  requested_effort: "high",
  model: "gpt-5.6-live",
  effort: "medium",
  ...usage(),
  ...over,
})
const inspection = (over: Partial<Inspection> = {}): Inspection => ({
  ...run(),
  tasks: [
    task(),
    task({
      session_key: "task-session-2",
      name: "deployment",
      goal: "Deploy the migration",
      state: "error",
      latest_event: "worker_failed",
      pending_interactions: 0,
      interactions: [],
      activity: "2032-02-03T12:06:00Z",
    }),
  ],
  ...over,
})

const INFO = {
  model: "sidebar-test-model",
  cwd: "/work/herm",
  tools: {},
  skills: {},
  mcp_servers: [{ name: "linear", connected: true, transport: "stdio", tools: 5 }],
}

const SidebarFor = ({ sid }: { sid: string }) => (
  <box height="100%"><Sidebar sid={sid} agentState="idle" info={INFO} /></box>
)

function pointFor(t: Harness, value: string) {
  const lines = t.frame().split("\n")
  const y = lines.findIndex(line => line.includes(value))
  if (y < 0) throw new Error(`missing ${value} in frame`)
  const x = lines[y]!.indexOf(value)
  if (x < 0) throw new Error(`missing ${value} x coordinate`)
  return { x, y }
}

async function clickText(t: Harness, value: string) {
  const { x, y } = pointFor(t, value)
  await act(async () => { await t.mouse.pressDown(x, y) })
}

async function selectCodingAgentCommand(t: Harness) {
  act(() => t.keys.pressKey("k", { ctrl: true }))
  await until(t, () => t.frame().includes("Command Palette"))
  await act(async () => { await t.keys.typeText("coding") })
  await t.settle()
  act(() => t.keys.pressEnter())
}

async function waitFor(fn: () => boolean, label: string) {
  const deadline = Date.now() + 1_000
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await Bun.sleep(5)
  }
}

function fakeIntervals() {
  type Timer = { callback: () => void; ms: number; cleared: boolean }
  const set = globalThis.setInterval
  const clear = globalThis.clearInterval
  const timers: Timer[] = []

  globalThis.setInterval = ((handler: TimerHandler, ms?: number) => {
    if (typeof handler !== "function") throw new Error("interval callback must be a function")
    const timer: Timer = { callback: handler as () => void, ms: Number(ms ?? 0), cleared: false }
    timers.push(timer)
    return timer
  }) as unknown as typeof setInterval
  globalThis.clearInterval = ((id: unknown) => {
    const timer = timers.find(candidate => candidate === (id as unknown))
    if (timer) timer.cleared = true
  }) as unknown as typeof clearInterval

  return {
    timers,
    tick: (ms: number) => {
      for (const timer of timers) if (!timer.cleared && timer.ms === ms) timer.callback()
    },
    restore: () => {
      globalThis.setInterval = set
      globalThis.clearInterval = clear
    },
  }
}

type SidHandle = { switchTo: (sid: string) => void }
const SessionSidebar = forwardRef<SidHandle>((_, ref) => {
  const [sid, setSid] = useState("sid-a")
  useImperativeHandle(ref, () => ({ switchTo: setSid }), [])
  return <SidebarFor sid={sid} />
})

function expectReadonlyDetail(t: Harness) {
  const frame = t.frame()
  for (const text of [
    "run-1",
    "backend-auth +2",
    "Add login migration",
    "omp_turn_end",
    "backend-auth",
    "worker_failed",
    "deployment",
    "OMP",
    "gpt-5.6",
    "gpt-5.6-live",
    "high",
    "medium",
    "953",
    "5",
    "2032",
  ]) expect(frame).toContain(text)
  expect(frame).not.toMatch(/\b(?:Pause|Resume|Abort)\b/)
}

describe("Coding Agent sidebar plugin", () => {
  test("empty session snapshot stays collapsed instead of inventing a run", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [])
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => fixture.cli.finishes("runs", "sid-a") === 1 && t!.frame().includes("nenhum trabalho"))

      expect(t.frame()).toContain("▸ Coding Agent  nenhum trabalho")
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("active run presents its name and ordered state counts on two lines with cache rate", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [run({
        urgent_state: "error",
        state_counts: { error: 1, waiting: 1, working: 2, done: 3 },
      })])
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => t!.frame().includes("backend-auth +2"))

      expect(t.frame()).toContain("▾ Coding Agent")
      expect(t.frame()).toContain("backend-auth +2")
      expect(t.frame()).toContain("1 error · 1 waiting · 2 working · 3 done · cache 95,3%")
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("starts immediately, schedules four-second polls, and never overlaps an in-flight list request", async () => {
    const clock = fakeIntervals()
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [])
      fixture.cli.hold("runs", "sid-a")
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => fixture.cli.starts("runs", "sid-a") === 1)

      expect(clock.timers.filter(timer => timer.ms === 4_000)).toHaveLength(1)
      act(() => clock.tick(4_000))
      await t.settle()
      expect(fixture.cli.starts("runs", "sid-a")).toBe(1)

      fixture.cli.release("runs", "sid-a")
      await until(t, () => fixture.cli.finishes("runs", "sid-a") === 1 && t!.frame().includes("nenhum trabalho"))
      act(() => clock.tick(4_000))
      await until(t, () => fixture.cli.starts("runs", "sid-a") === 2)
    } finally {
      fixture.cli.release("runs", "sid-a")
      t?.destroy()
      clock.restore()
      await fixture.dispose()
    }
  })

  test("a response from a replaced session cannot repopulate the new session", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [run({ name: "obsolete-run" })])
      fixture.cli.runs("sid-b", [run({ handle: "run-b", name: "fresh-run", snapshot_hash: "snapshot-b" })])
      fixture.cli.ignoreAbort("runs", "sid-a")
      fixture.cli.hold("runs", "sid-a")
      fixture.cli.hold("runs", "sid-b")
      const ref = createRef<SidHandle>()
      t = await mountNode(<SessionSidebar ref={ref} />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => fixture.cli.starts("runs", "sid-a") === 1)

      act(() => ref.current!.switchTo("sid-b"))
      fixture.cli.release("runs", "sid-a")
      await waitFor(() => fixture.cli.aborts("runs", "sid-a") === 1, "CLI abort on session change")
      await waitFor(() => fixture.cli.finishes("runs", "sid-a") === 1, "obsolete CLI response")
      await t.settle()
      expect(t.frame()).not.toContain("obsolete-run")

      await until(t, () => fixture.cli.starts("runs", "sid-b") === 1)
      fixture.cli.release("runs", "sid-b")
      await until(t, () => t!.frame().includes("fresh-run"))
      expect(t.frame()).not.toContain("obsolete-run")
    } finally {
      fixture.cli.release("runs", "sid-a")
      fixture.cli.release("runs", "sid-b")
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("unmount aborts a pending real CLI list process", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [])
      fixture.cli.hold("runs", "sid-a")
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => fixture.cli.starts("runs", "sid-a") === 1)

      t.destroy()
      t = undefined
      await waitFor(() => fixture.cli.aborts("runs", "sid-a") === 1, "CLI abort on unmount")
    } finally {
      fixture.cli.release("runs", "sid-a")
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("shows unavailable before the first failed list snapshot", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.fail("runs", "sid-a")
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => fixture.cli.starts("runs", "sid-a") === 1 && t!.frame().includes("indisponível"))

      expect(t.frame()).toContain("Coding Agent  indisponível")
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("keeps the last list snapshot and marks it stale after a polling failure", async () => {
    const clock = fakeIntervals()
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [run()])
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => t!.frame().includes("backend-auth +2"))

      fixture.cli.fail("runs", "sid-a")
      act(() => clock.tick(4_000))
      await until(t, () => t!.frame().includes("atrasado"))
      expect(t.frame()).toContain("backend-auth +2")
    } finally {
      t?.destroy()
      clock.restore()
      await fixture.dispose()
    }
  })

  test("click and command palette open the same read-only detail, and Escape closes it", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [run()])
      fixture.cli.inspect("run-1", inspection())
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => t!.frame().includes("backend-auth +2"))

      await clickText(t, "backend-auth +2")
      await until(t, () => fixture.cli.finishes("inspect", "run-1") === 1 && t!.frame().includes("gpt-5.6-live"))
      expectReadonlyDetail(t)
      act(() => t!.keys.pressEscape())
      await until(t, () => !t!.frame().includes("gpt-5.6-live"))

      await selectCodingAgentCommand(t)
      await until(t, () => fixture.cli.finishes("inspect", "run-1") === 2 && t!.frame().includes("gpt-5.6-live"))
      expectReadonlyDetail(t)
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("palette offers a selector for multiple runs and inspects only the chosen run", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      const first = run({ handle: "run-a", name: "first-run", snapshot_hash: "snapshot-a" })
      const second = run({ handle: "run-b", name: "second-run", snapshot_hash: "snapshot-b" })
      fixture.cli.runs("sid-a", [first, second])
      fixture.cli.inspect("run-a", inspection({
        handle: "run-a",
        name: "first-run",
        tasks: [task({ model: "first-run-model" })],
      }))
      fixture.cli.inspect("run-b", inspection({
        handle: "run-b",
        name: "second-run",
        tasks: [task({ model: "second-run-model" })],
      }))
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => t!.frame().includes("first-run") && t!.frame().includes("second-run"))

      await selectCodingAgentCommand(t)
      await t.settle()
      expect(fixture.cli.starts("inspect", "run-b")).toBe(0)

      act(() => t!.keys.pressArrow("down"))
      act(() => t!.keys.pressEnter())
      await until(t, () => t!.frame().includes("second-run-model"))
      expect(fixture.cli.starts("inspect", "run-a")).toBe(0)
      expect(fixture.cli.starts("inspect", "run-b")).toBe(1)
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("a removed run leaves the dialog open with an unavailable state", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [run()])
      fixture.cli.fail("inspect", "run-1", "run no longer exists")
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => t!.frame().includes("backend-auth +2"))

      await clickText(t, "backend-auth +2")
      await until(t, () => t!.frame().includes("Run indisponível"))
      expect(t.frame()).toContain("Coding Agent")
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })

  test("modal refresh preserves its successful detail and marks it stale after inspect failure", async () => {
    const clock = fakeIntervals()
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      fixture.cli.runs("sid-a", [run()])
      fixture.cli.inspect("run-1", inspection())
      t = await mountNode(<SidebarFor sid="sid-a" />, { plugins: [codingAgent], width: 160, height: 48 })
      await until(t, () => t!.frame().includes("backend-auth +2"))
      await clickText(t, "backend-auth +2")
      await until(t, () => t!.frame().includes("gpt-5.6-live"))

      fixture.cli.fail("inspect", "run-1")
      act(() => clock.tick(4_000))
      await until(t, () => fixture.cli.starts("inspect", "run-1") === 2 && t!.frame().includes("atrasado"))
      expect(t.frame()).toContain("gpt-5.6-live")
    } finally {
      t?.destroy()
      clock.restore()
      await fixture.dispose()
    }
  })

  test("a 120-column shell keeps the context gauge fixed while coding runs scroll", async () => {
    const fixture = await fakeHome()
    let t: Harness | undefined
    try {
      const runs = Array.from({ length: 12 }, (_, i) => run({
        handle: `run-${i}`,
        name: `scroll-run-${String(i).padStart(2, "0")}`,
        snapshot_hash: `snapshot-${i}`,
      }))
      fixture.cli.runs("test-sid", runs)
      const info = {
        ...INFO,
        model: "wide-model",
        session_id: "test-sid",
        desktop_contract: 4,
        usage: { input: 0, output: 0, total: 0, context_used: 258_000, context_max: 1_000_000 },
      }
      const gw = new MockGateway({
        "session.create": () => ({ session_id: "test-sid", info }),
      })
      t = await mount({ gw, width: 120, height: 48, launch: { mode: "new", splash: false } })
      await until(t, () => t!.frame().includes("scroll-run-00") && t!.frame().includes("258K / 1M"))

      expect(t.frame().split("\n")[0]!.length).toBeGreaterThanOrEqual(120)
      expect(t.frame()).not.toContain("scroll-run-11")
      const { x, y } = pointFor(t, "scroll-run-00")
      for (let i = 0; i < 36; i++) {
        await act(async () => { await t!.mouse.scroll(x, y, "down") })
        await t.settle()
      }
      await until(t, () => t!.frame().includes("scroll-run-11"))
      expect(t.frame()).toContain("258K / 1M")
      expect(t.frame()).toContain("26%")
    } finally {
      t?.destroy()
      await fixture.dispose()
    }
  })
})
