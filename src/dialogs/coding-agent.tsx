import { useEffect, useRef, useState } from "react"
import { useTheme } from "../theme"
import type { HermPluginApi } from "../plugins/types"
import { inspect, type InspectResponse, type Run, type Task } from "../service/coding-agent"

type Detail = {
  readonly run: InspectResponse | null
  readonly stale: boolean
  readonly unavailable: boolean
}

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
  if (value == null) return "—"
  return value.toLocaleString("pt-BR", {
    style: "percent",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

const safe = (value: unknown) => {
  if (typeof value !== "string" || !value) return undefined
  return value.replace(/\s+/g, " ").slice(0, 160)
}

const Line = (props: { label: string; value: string }) => {
  const { label, value } = props
  return (
    <box height={1} flexDirection="row">
      <box width={17} flexShrink={0}><text>{label}</text></box>
      <box flexGrow={1} minWidth={0} height={1} overflow="hidden"><text>{value}</text></box>
    </box>
  )
}

const Usage = (props: { value: Run | Task }) => {
  const { value } = props
  const input = value.input_tokens.toLocaleString("pt-BR")
  const output = value.output_tokens.toLocaleString("pt-BR")
  const read = value.cache_read_tokens.toLocaleString("pt-BR")
  const write = value.cache_write_tokens.toLocaleString("pt-BR")
  return (
    <>
      <Line label="Tokens" value={`${input} entrada · ${output} saída`} />
      <Line label="Cache" value={`${read} lidos · ${write} escritos · ${rate(value.cache_hit_rate)}`} />
    </>
  )
}

const TaskDetail = (props: { task: Task }) => {
  const { task } = props
  const name = safe(task.name) ?? safe(task.session_key) ?? "—"
  const goal = safe(task.goal) ?? "—"
  const state = safe(task.state) ?? "—"
  const harness = safe(task.agent_type) ?? "—"
  const requested = [safe(task.requested_model), safe(task.requested_effort)]
    .filter((value): value is string => value !== undefined)
    .join(" · ")
  const effective = [safe(task.model), safe(task.effort)]
    .filter((value): value is string => value !== undefined)
    .join(" · ")
  const event = safe(task.latest_event)
  const activity = safe(task.activity)
  const tokens = `${task.input_tokens.toLocaleString("pt-BR")} entrada · ${task.output_tokens.toLocaleString("pt-BR")} saída`
  const cache = `${task.cache_read_tokens.toLocaleString("pt-BR")} lidos · ${task.cache_write_tokens.toLocaleString("pt-BR")} escritos · ${rate(task.cache_hit_rate)}`

  return (
    <box flexDirection="column" marginBottom={1}>
      <text wrapMode="word"><strong>{name}</strong>{` · ${state} · ${harness}`}</text>
      <text wrapMode="word">{`Sessão: ${safe(task.session_key) ?? "—"} · Objetivo: ${goal}`}</text>
      {requested || effective ? <text wrapMode="word">{[requested && `solicitado: ${requested}`, effective && `efetivo: ${effective}`].filter(Boolean).join(" · ")}</text> : null}
      {event || activity ? <text wrapMode="word">{[event && `evento: ${event}`, activity && `atividade: ${activity}`].filter(Boolean).join(" · ")}</text> : null}
      <text>{`Tokens: ${tokens}`}</text>
      <text>{`Cache: ${cache}`}</text>
    </box>
  )
}

const CodingDialog = (props: { api: HermPluginApi; run: Run }) => {
  const [detail, setDetail] = useState<Detail>({ run: null, stale: false, unavailable: false })
  const gen = useRef(0)
  const theme = useTheme().theme

  useEffect(() => {
    let dead = false
    let busy = false
    let ctrl: AbortController | null = null
    const current = ++gen.current
    const signal = props.api.lifecycle.signal
    setDetail({ run: null, stale: false, unavailable: false })
    if (signal.aborted) return

    const load = () => {
      if (dead || busy) return
      busy = true
      const next = new AbortController()
      ctrl = next
      void inspect(props.run.handle, next.signal)
        .then(run => {
          if (dead || gen.current !== current) return
          setDetail({ run, stale: false, unavailable: false })
        })
        .catch(() => {
          if (dead || gen.current !== current) return
          setDetail(old => old.run === null
            ? { run: null, stale: false, unavailable: true }
            : { run: old.run, stale: true, unavailable: false })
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
      stop()
    }
  }, [props.api.lifecycle.signal, props.run.handle])

  const run = detail.run
  return (
    <box flexDirection="column" width={96} height={30}>
      <box height={1} flexDirection="row">
        <box flexGrow={1}><text fg={theme.primary}><strong>Coding Agent</strong></text></box>
        <text fg={detail.stale ? theme.warning : theme.textMuted}>{detail.stale ? "atrasado" : "Esc fecha"}</text>
      </box>
      <box height={1} />
      {!run ? (
        <box height={1}><text fg={theme.textMuted}>{detail.unavailable ? "Run indisponível" : "carregando…"}</text></box>
      ) : (
        <>
          <text><strong>{safe(run.name) ?? "—"}</strong></text>
          <Line label="Handle" value={safe(run.handle) ?? "—"} />
          <Line label="Criado" value={safe(run.created_at) ?? "—"} />
          <Line label="Atualizado" value={safe(run.updated_at) ?? "—"} />
          <Line label="Snapshot" value={safe(run.snapshot_hash) ?? "—"} />
          <Line label="Tarefas" value={String(run.task_count)} />
          <Line label="Estados" value={counts(run) || "—"} />
          <Usage value={run} />
          <box height={1} />
          <scrollbox scrollY flexGrow={1} contentOptions={{ flexDirection: "column" }}>
            {run.tasks.map(task => <TaskDetail key={task.session_key} task={task} />)}
          </scrollbox>
        </>
      )}
    </box>
  )
}

export function openCoding(api: HermPluginApi, run: Run) {
  api.ui.dialog.replace(<CodingDialog api={api} run={run} />)
}
