# Herm Coding Agent Sidebar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mostrar Runs do Coding Agent da sessão Hermes atual na sidebar do Herm, com cache hit rate e modal central read-only.

**Architecture:** O Herm monta o slot `sidebar_content`; um plugin interno executa a CLI read-only do Coding Agent a cada quatro segundos e renderiza Runs agrupados. O modal reutiliza `api.ui.dialog`. A sessão Hermes atual obtém métricas de cache do `state.db` pelo serviço existente.

**Tech Stack:** Bun, TypeScript, OpenTUI React, bun:sqlite, Vitest/Bun test.

**Spec:** `docs/superpowers/specs/2026-08-21-coding-agent-sidebar-design.md` em `dev`, commits `39c20f7` e `9017584` mais a revisão de métricas imediatamente posterior.

## Global Constraints

- Depende dos dois PRs do Coding Agent instalados.
- Branch base `dev`.
- Não alterar o core do Hermes Agent.
- Herm não abre o SQLite do Coding Agent.
- CLI executada por argv, sem shell.
- Polling 4 s, uma chamada por vez, somente enquanto sidebar montada.
- UI opção A: duas linhas por Run; modal read-only.
- OpenTUI React, não React DOM.
- Issue antes do PR; commits SSH assinados.

---

### Task 1: Montar `sidebar_content`

**Files:**
- Modify: `src/components/sidebar/Sidebar.tsx`
- Test: `test/plugins.test.tsx` ou novo teste focado seguindo a suíte existente.

**Interfaces:**
- Consumes: `plugins.Slot` já existente no runtime.
- Produces: slot montado depois de MCP, antes de `flexGrow` e `ContextGauge`, props `{sid}`.

- [ ] **Step 1: RED do slot**

Criar plugin fake que registra `sidebar_content` e montar Sidebar/App. Exigir texto do plugin depois de MCP.

- [ ] **Step 2: executar RED**

Run: `bun test test/plugins.test.tsx -t sidebar_content`
Expected: FAIL porque slot não está montado.

- [ ] **Step 3: implementar montagem mínima**

Passar `sid` à Sidebar e inserir `<plugins.Slot name="sidebar_content" mode="append" sid={sid ?? ""} />`. Não importar Coding Agent na sidebar.

- [ ] **Step 4: GREEN**

Run: `bun test test/plugins.test.tsx -t sidebar_content`
Expected: PASS.

- [ ] **Step 5: commit**

```bash
git add src/components/sidebar/Sidebar.tsx test/plugins.test.tsx
git commit -S -m "feat(sidebar): mount plugin content"
```

### Task 2: Serviço CLI do Coding Agent

**Files:**
- Create: `src/service/coding-agent.ts`
- Create: `test/coding-agent-service.test.ts`

**Interfaces:**
- Produces: `runs(sid: string, signal?: AbortSignal): Promise<RunsResponse>`.
- Produces: `inspect(handle: string, signal?: AbortSignal): Promise<InspectResponse>`.
- Produces: tipos v1 para Run, Task e Usage.

- [ ] **Step 1: RED de argv, JSON e falhas**

Usar executável fake em HERMES_HOME temporário. Verificar Python/`PYTHONPATH`, nenhum shell, stdout JSON, exit não zero, JSON inválido, abort signal e timeout.

- [ ] **Step 2: executar RED**

Run: `bun test test/coding-agent-service.test.ts`
Expected: FAIL porque serviço não existe.

- [ ] **Step 3: implementar com `Bun.spawn`**

Resolver caminhos a cada chamada:

```ts
const home = process.env.HERMES_HOME ?? join(homedir(), ".hermes")
const py = join(home, "hermes-agent", "venv", "bin", "python")
const root = join(home, "plugins", "hermes-coding-agent")
```

Executar `[py, "-m", "coding_agent.readonly", ...]` com `cwd: root` e env `{...process.env, PYTHONPATH: root}`. Limitar stdout/stderr e validar `version===1 && ok===true`.

- [ ] **Step 4: GREEN**

Run: `bun test test/coding-agent-service.test.ts`
Expected: PASS.

- [ ] **Step 5: commit**

```bash
git add src/service/coding-agent.ts test/coding-agent-service.test.ts
git commit -S -m "feat: read coding agent status"
```

### Task 3: Sessão Hermes e cache hit rate

**Files:**
- Modify: `src/service/sessions-db.ts`
- Modify: `src/components/sidebar/Sidebar.tsx`
- Test: `test/sessions-db.test.ts`
- Test: teste focado da sidebar.

**Interfaces:**
- Produces: `cache(id: string): { read: number; write: number; input: number; rate: number | null } | null` ou usa `byId(id)` com helper puro `cacheRate`.

- [ ] **Step 1: RED da fórmula e sessão ativa**

Cobrir `read/(input+read)`, zero → null e sessão inexistente.

- [ ] **Step 2: executar RED**

Run: `bun test test/sessions-db.test.ts -t cache`
Expected: FAIL.

- [ ] **Step 3: implementar helper mínimo**

Reutilizar `byId`; não abrir nova conexão. Expor função pura para formato. Adicionar Row `Cache` depois de Model com `—` sem dados.

- [ ] **Step 4: GREEN**

Run: `bun test test/sessions-db.test.ts test/sidebar*.test.tsx`
Expected: PASS.

- [ ] **Step 5: commit**

```bash
git add src/service/sessions-db.ts src/components/sidebar/Sidebar.tsx test/sessions-db.test.ts test/sidebar*.test.tsx
git commit -S -m "feat(sidebar): show session cache rate"
```

### Task 4: Plugin de lista e polling

**Files:**
- Create: `src/plugins/bundled/coding-agent.tsx`
- Modify: `src/plugins/internal.ts`
- Create: `test/coding-agent-plugin.test.tsx`

**Interfaces:**
- Consumes `runs` do Task 2.
- Produces slot `sidebar_content` e command `coding-agent.open`.

- [ ] **Step 1: RED do estado vazio e duas linhas**

Cobrir vazio recolhido, Run `backend-auth +2`, contagens e `cache 95,3%`.

- [ ] **Step 2: RED de polling**

Fake timers: leitura imediata, intervalo 4 s, nenhuma sobreposição, stale response descartada, unmount cancela, sid novo invalida snapshot.

- [ ] **Step 3: executar RED**

Run: `bun test test/coding-agent-plugin.test.tsx`
Expected: FAIL.

- [ ] **Step 4: implementar componente**

Usar `Section` equivalente local ou um componente pequeno no plugin, `<scrollbox scrollY>`, duas linhas por Run e `api.kv` para preferência. Auto-abrir no primeiro Run ativo por sid.

- [ ] **Step 5: implementar falhas honestas**

Sem snapshot: indisponível. Com snapshot: mantém e marca atrasado. Limitar altura para preservar gauge.

- [ ] **Step 6: GREEN**

Run: `bun test test/coding-agent-plugin.test.tsx`
Expected: PASS.

- [ ] **Step 7: commit**

```bash
git add src/plugins/bundled/coding-agent.tsx src/plugins/internal.ts test/coding-agent-plugin.test.tsx
git commit -S -m "feat(sidebar): list coding runs"
```

### Task 5: Modal central read-only

**Files:**
- Create: `src/dialogs/coding-agent.tsx`
- Modify: `src/plugins/bundled/coding-agent.tsx`
- Modify: `test/coding-agent-plugin.test.tsx`

**Interfaces:**
- Produces: `openCoding(api, run)`.
- Consumes: `inspect(handle)` e tipos do serviço.

- [ ] **Step 1: RED do modal**

Clique e palette abrem o mesmo conteúdo. Verificar handle, horários, tarefas, estado, harness, modelo, esforço, worktree, pergunta/erro, cache rate, cache read/write e `Esc`.

- [ ] **Step 2: RED de atualização/falha**

Polling 4 s no modal; Run removido → indisponível; erro após sucesso mantém snapshot atrasado.

- [ ] **Step 3: executar RED**

Run: `bun test test/coding-agent-plugin.test.tsx -t modal`
Expected: FAIL.

- [ ] **Step 4: implementar modal**

Reutilizar `api.ui.dialog.replace`; `<scrollbox scrollY>` para tarefas; sem controles. Palette usa `api.ui.select` quando mais de um Run.

- [ ] **Step 5: GREEN**

Run: `bun test test/coding-agent-plugin.test.tsx`
Expected: PASS.

- [ ] **Step 6: commit**

```bash
git add src/dialogs/coding-agent.tsx src/plugins/bundled/coding-agent.tsx test/coding-agent-plugin.test.tsx
git commit -S -m "feat: inspect coding runs"
```

### Task 6: Verificação, PR e instalação

**Files:**
- Modify: `CHANGELOG.md` se o repo exigir entrada para feature.

- [ ] **Step 1: suíte focada e typecheck**

Run: `bun test test/plugins.test.tsx test/coding-agent-service.test.ts test/sessions-db.test.ts test/coding-agent-plugin.test.tsx`
Expected: PASS.

Run: `bunx tsc --noEmit`
Expected: exit 0.

Run: `git diff --check`
Expected: exit 0.

- [ ] **Step 2: teste visual headless**

Montar App/Sidebar com fake CLI e largura ≥120; verificar texto A, posição após MCP, rolagem e modal. Registrar frame no resultado do teste, não snapshot manual frágil.

- [ ] **Step 3: commit final**

```bash
git add CHANGELOG.md
git commit -S -m "docs: note coding agent sidebar"
```

Adicionar somente se alterado.

- [ ] **Step 4: issue, push e PR**

Abrir issue, push e PR contra `dev`, dependente dos dois PRs do Coding Agent. Verificar assinatura e checks do SHA atual.

- [ ] **Step 5: merge e instalação local**

Merge após checks. Atualizar `/home/hermes/node_modules/herm-tui`/instalação do package pela forma já usada no repo; confirmar `herm --version` e commit instalado.

- [ ] **Step 6: E2E conjunto**

Reiniciar Herm em nova sessão. Iniciar Runs OMP e Claude pelo Coding Agent; verificar sentinel, sidebar, cache da sessão, cache dos Runs/tarefas, modal, conclusão, retenção e isolamento de outra sessão.

## Self-review

- Slot, plugin e modal preservam a sidebar genérica.
- Polling é limitado à montagem e não sobrepõe chamadas.
- Cache da sessão vem de state.db; cache dos agentes vem da CLI.
- Nenhum controle aparece na v1.
- Não há placeholders.

## Execution handoff

Executar somente após os dois PRs do Coding Agent estarem instalados e o gateway ter sido reiniciado externamente para o sentinel.