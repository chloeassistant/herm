import { useEffect, useRef, useState } from "react"
import type { HermPlugin, HermPluginApi } from "../types"
import { openCoding } from "../../dialogs/coding-agent"
import { runs, type Run } from "../../service/coding-agent"

const STATES = ["error", "waiting", "working", "paused", "idle", "done"] as const

const counts = (run: Run) => {
  const parts: string[] = []
  for (const state of STATES) {
    const count = run.state_counts[state] ?? 0
    if (count > 0) parts.push(`${count} ${state}`)
  }
  return parts.join(" · ")
}

const rate = (value: number | null) => {
  if (value == null) return ""
  return ` · cache ${value.toLocaleString("pt-BR", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}`
}

const active = (run: Run) => {
  for (const state of STATES) {
    if (state === "done") return false
    if ((run.state_counts[state] ?? 0) > 0) return true
  }
  return false
}

type Snapshot = {
  readonly sid: string
  readonly rows: readonly Run[] | null
  readonly stale: boolean
}

const color = (state: string | null, api: HermPluginApi) => {
  const theme = api.theme.current
  if (state === "error") return theme.error
  if (state === "waiting" || state === "paused") return theme.warning
  if (state === "working") return theme.primary
  if (state === "done") return theme.success
  return theme.textMuted
}

function CodingSidebar(props: {
  readonly api: HermPluginApi
  readonly sid: string
  readonly setRuns: (runs: readonly Run[]) => void
}) {
  const saved = props.api.kv.get<unknown>("section-open", null)
  const manual = useRef(typeof saved === "boolean")
  const [open, setOpen] = useState(() => typeof saved === "boolean" ? saved : false)
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({ sid: props.sid, rows: null, stale: false }))
  const gen = useRef(0)
  const wasActive = useRef(false)
  const visible = snapshot.sid === props.sid ? snapshot : { sid: props.sid, rows: null, stale: false }
  const rows = visible.rows
  const expanded = open && !!rows?.length

  useEffect(() => {
    let dead = false
    let busy = false
    let ctrl: AbortController | null = null
    const current = ++gen.current
    const signal = props.api.lifecycle.signal
    wasActive.current = false
    props.setRuns([])
    setSnapshot({ sid: props.sid, rows: null, stale: false })
    if (signal.aborted) return

    const load = () => {
      if (dead || busy || !props.sid) return
      busy = true
      const next = new AbortController()
      ctrl = next
      void runs(props.sid, next.signal)
        .then(rows => {
          if (dead || gen.current !== current) return
          props.setRuns(rows)
          setSnapshot({ sid: props.sid, rows, stale: false })
        })
        .catch(() => {
          if (dead || gen.current !== current) return
          setSnapshot(old => old.sid === props.sid && old.rows !== null
            ? { ...old, stale: true }
            : { sid: props.sid, rows: null, stale: true })
        })
        .finally(() => {
          if (ctrl === next) ctrl = null
          if (!dead && gen.current === current) busy = false
        })
    }

    const timer = setInterval(load, 4_000)
    const stop = () => {
      dead = true
      if (gen.current === current) gen.current++
      ctrl?.abort()
      clearInterval(timer)
    }
    signal.addEventListener("abort", stop, { once: true })
    load()
    return () => {
      signal.removeEventListener("abort", stop)
      props.setRuns([])
      stop()
    }
  }, [props.api.lifecycle.signal, props.sid, props.setRuns])

  useEffect(() => {
    const now = rows?.some(active) ?? false
    if (now && !wasActive.current && !manual.current) setOpen(true)
    wasActive.current = now
  }, [rows])

  const toggle = () => {
    const next = !open
    manual.current = true
    props.api.kv.set("section-open", next)
    setOpen(next)
  }

  if (rows === null) return (
    <box height={1} onMouseDown={toggle}>
      <text>
        <span fg={props.api.theme.current.textMuted}>▸ </span>
        <span fg={props.api.theme.current.text}><strong>Coding Agent</strong></span>
        <span fg={props.api.theme.current.textMuted}>  indisponível</span>
      </text>
    </box>
  )

  if (rows.length === 0) return (
    <box height={1} onMouseDown={toggle}>
      <text>
        <span fg={props.api.theme.current.textMuted}>▸ </span>
        <span fg={props.api.theme.current.text}><strong>Coding Agent</strong></span>
        <span fg={props.api.theme.current.textMuted}>{`  nenhum trabalho${visible.stale ? " · atrasado" : ""}`}</span>
      </text>
    </box>
  )

  return (
    <box flexDirection="column" marginBottom={expanded ? 1 : 0}>
      <box height={1} onMouseDown={toggle}>
        <text>
          <span fg={props.api.theme.current.textMuted}>{expanded ? "▾ " : "▸ "}</span>
          <span fg={props.api.theme.current.text}><strong>Coding Agent</strong></span>
          {visible.stale ? <span fg={props.api.theme.current.warning}>  atrasado</span> : null}
        </text>
      </box>
      {expanded ? (
        <scrollbox scrollY height={Math.min(rows.length * 3, 8)} maxHeight={8} flexShrink={0} contentOptions={{ flexDirection: "column" }}>
          <box flexDirection="column" width="100%">
            {rows.map(run => (
              <box key={run.handle} flexDirection="column" minHeight={2} flexShrink={0} marginBottom={1} onMouseDown={() => openCoding(props.api, run)}>
                <box height={1}>
                  <text>
                    <span fg={color(run.urgent_state, props.api)}>● </span>
                    <span fg={props.api.theme.current.text}><strong>{run.name}</strong></span>
                  </text>
                </box>
                <box height={1}>
                  <text fg={props.api.theme.current.textMuted}>{counts(run)}{rate(run.cache_hit_rate)}</text>
                </box>
              </box>
            ))}
          </box>
        </scrollbox>
      ) : null}
    </box>
  )
}

const plugin: HermPlugin = {
  id: "internal.coding-agent",
  enabled: true,
  tui(api) {
    let rows: readonly Run[] = []
    let cancel: (() => void) | undefined
    const publish = (next: readonly Run[]) => { rows = next }
    const open = () => {
      const current = rows
      if (current.length === 1) return openCoding(api, current[0]!)
      if (current.length < 2) return
      cancel?.()
      const timer = setTimeout(() => {
        cancel = undefined
        void api.ui.select({
          title: "Coding Agent",
          options: current.map(run => ({ title: run.name, value: run.handle })),
        }).then(selected => {
          const run = current.find(candidate => candidate.handle === selected?.value)
          if (run) openCoding(api, run)
        })
      }, 0)
      cancel = () => { clearTimeout(timer) }
    }
    api.lifecycle.onDispose(() => {
      cancel?.()
      cancel = undefined
    })

    api.slots.register({
      slots: {
        sidebar_content: (_ctx, { sid }) => <CodingSidebar api={api} sid={sid} setRuns={publish} />,
      },
    })
    api.command.register([{
      title: "Coding Agent: abrir",
      value: "coding-agent.open",
      category: "Plugin",
      onSelect: open,
    }])
  },
}

export default plugin
