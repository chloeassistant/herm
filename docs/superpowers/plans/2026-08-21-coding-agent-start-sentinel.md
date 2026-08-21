# Coding Agent Start Sentinel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fazer `coding_agent start` retornar sucesso somente após OMP ou Claude iniciar no repositório correto, receber o prompt curto, ler o brief validado e produzir atividade real.

**Architecture:** O Coding Agent publica um brief privado e um descriptor versionado, cria os recursos Orca e aguarda um sentinel comum. OMP recebe o prompt inicial pelo comando RPC `prompt`; Claude recebe o prompt curto normal e é observado pelos hooks. Falhas produzem `launch_failed`, encerram o processo incompleto e nunca ficam `unknown`.

**Tech Stack:** Python 3, SQLite, Orca CLI, OMP RPC JSONL, Claude Code hooks, pytest.

**Spec:** `chloeassistant/herm@90175844c6f2761704b8a07b7af4335314166255:docs/superpowers/specs/2026-08-21-coding-agent-sidebar-design.md`

## Global Constraints

- Não alterar o core do Hermes Agent.
- Preservar a UI nativa de OMP e Claude no Orca.
- TDD: cada mudança de produção precisa de RED observado antes.
- Briefs em `$HERMES_HOME/plugin-data/coding-agent/briefs/`, permissão `0600`, fora da worktree.
- Prompt inicial curto aponta para o brief; nenhum system prompt é alterado.
- `start` de batch só retorna sucesso quando todas as tarefas atingirem `started`.
- Falhas usam `worker_start_unconfirmed` com estágio e receipts limitados.
- Abrir issue antes do PR; base `main`; commit SSH assinado.

---

### Task 1: Contrato de brief e descriptor

**Files:**
- Modify: `coding_agent/contracts.py`
- Modify: `coding_agent/agents/claude.py`
- Modify: `coding_agent/service.py`
- Test: `tests/test_contracts.py`
- Test: `tests/test_service.py`

**Interfaces:**
- Produces: `WorkerRequest.brief_path: Path`, `WorkerRequest.brief_sha256: str`, `WorkerRequest.brief_size: int`, `WorkerRequest.launch_nonce: str`.
- Produces: descriptor v2 com `brief`, `expected`, `requested` e `controller`.

- [ ] **Step 1: escrever testes RED para os novos campos**

Adicionar testes que construam `WorkerRequest` e verifiquem os quatro campos, além de um teste de `start` que exija brief `0600`, SHA-256 correto e descriptor v2.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_contracts.py tests/test_service.py -k 'brief or descriptor'`
Expected: FAIL porque os campos e o arquivo ainda não existem.

- [ ] **Step 3: implementar publicação mínima do brief**

Criar helper em `service.py` que:

```python
def _write_brief(root: Path, session_key: str, goal: str, context: str) -> tuple[Path, str, int]:
    body = initial_task_text(goal, context).encode("utf-8")
    path = root / "briefs" / f"{session_key}.md"
    # mkdir 0700, temp same-dir, fsync, replace, chmod 0600
    return path, hashlib.sha256(body).hexdigest(), len(body)
```

Mover o texto comum de delivery/lifecycle para uma função compartilhada para que task spec e brief não diverjam.

- [ ] **Step 4: ampliar descriptor e `WorkerRequest`**

Persistir caminho canônico, hash, tamanho, nonce, harness, worktree esperada inicialmente vazia, modelo e esforço. Não colocar o conteúdo no descriptor.

- [ ] **Step 5: executar GREEN e checks**

Run: `pytest -q tests/test_contracts.py tests/test_service.py -k 'brief or descriptor'`
Expected: PASS.

Run: `python -m py_compile coding_agent/contracts.py coding_agent/agents/claude.py coding_agent/service.py`
Expected: exit 0.

- [ ] **Step 6: commit assinado**

```bash
git add coding_agent/contracts.py coding_agent/agents/claude.py coding_agent/service.py tests/test_contracts.py tests/test_service.py
git commit -S -m "feat: publish coding agent briefs"
```

### Task 2: Validação de placement e processo

**Files:**
- Modify: `coding_agent/workspaces/orca.py`
- Modify: `coding_agent/contracts.py`
- Test: `tests/test_orca_workspace.py`

**Interfaces:**
- Produces: `StartEvidence` ou record JSON com `stage`, `session_key`, `worktree`, `terminal`, `process_incarnation`.
- Consumes: campos de brief/expected do Task 1.

- [ ] **Step 1: testes RED de repositório errado e processo divergente**

Cobrir:
- `repoId` diferente do parent;
- `worktree.path` fora do repo esperado;
- `git rev-parse --show-toplevel` divergente;
- process incarnation ausente;
- PID/cwd/comando divergentes no inspect/recovery receipt.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_orca_workspace.py -k 'placement or process or repository'`
Expected: FAIL porque placement atualmente é aceito após dispatch.

- [ ] **Step 3: implementar gates antes e depois do terminal create**

Reutilizar `_parent_worktree`, receipts existentes e `inspect_worker`. Não criar nova abstração de provider. Registrar `launch_placing` e `launch_process_started` no ledger.

- [ ] **Step 4: falha e limpeza mínima**

Em divergência, registrar `launch_failed`, tentar `stop_worker` no terminal/processo criado e preservar worktree/receipts. Não remover worktree automaticamente.

- [ ] **Step 5: GREEN**

Run: `pytest -q tests/test_orca_workspace.py -k 'placement or process or repository'`
Expected: PASS.

- [ ] **Step 6: commit assinado**

```bash
git add coding_agent/workspaces/orca.py coding_agent/contracts.py tests/test_orca_workspace.py
git commit -S -m "fix: verify coding agent placement"
```

### Task 3: Sentinel OMP com RPC `prompt`

**Files:**
- Modify: `coding_agent/omp_adapter.py`
- Modify: `coding_agent/agents/omp.py`
- Modify: `coding_agent/workspaces/orca.py`
- Test: `tests/test_omp_adapter.py`
- Test: `tests/test_orca_workspace.py`

**Interfaces:**
- Consumes: brief path/hash/size do Task 1.
- Produces events: `launch_protocol_ready`, `launch_prompt_applied`, `launch_brief_read`, `launch_started`, `launch_failed`.

- [ ] **Step 1: RED para comando `prompt` e leitura do brief**

Testar que `omp_adapter`:
- recebe `--brief-file`, `--brief-sha256`, `--brief-size`;
- valida modo, tamanho e SHA;
- após `ready`, envia `{"type":"prompt","message":"Leia integralmente ..."}`;
- não usa `steer` para a mensagem inicial;
- rejeita resposta `success:false`;
- exige evento `read` do caminho canônico e atividade posterior.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_omp_adapter.py -k 'brief or initial or launch'`
Expected: FAIL.

- [ ] **Step 3: implementar o fluxo mínimo**

Substituir `initial_steering` por `initial_prompt(path)`. Usar `transport.request` com `type=prompt`. Ingerir eventos e manter deadline monotônico até `read` + evento posterior.

- [ ] **Step 4: persistir uso/cache OMP sem duplicação**

No evento `omp_turn_end`, projetar usage numérica para:

```python
{"usage": {"input": n, "output": n, "cache_read": n, "cache_write": n}}
```

Não somar `omp_message_end` na agregação. Adicionar teste com ambos os eventos provando uma única contabilização.

- [ ] **Step 5: GREEN e regressão**

Run: `pytest -q tests/test_omp_adapter.py tests/test_orca_workspace.py`
Expected: PASS.

- [ ] **Step 6: commit assinado**

```bash
git add coding_agent/omp_adapter.py coding_agent/agents/omp.py coding_agent/workspaces/orca.py tests/test_omp_adapter.py tests/test_orca_workspace.py
git commit -S -m "feat: confirm OMP startup"
```

### Task 4: Sentinel Claude com prompt curto e hooks

**Files:**
- Modify: `coding_agent/workspaces/orca.py`
- Modify: `coding_agent/claude_hook.py`
- Modify: `coding_agent/agents/claude.py`
- Test: `tests/test_claude_adapter.py`
- Test: `tests/test_orca_workspace.py`

**Interfaces:**
- Consumes: descriptor v2 e brief do Task 1.
- Produces os mesmos eventos comuns do Task 3.

- [ ] **Step 1: RED para prompt curto**

Testar que o comando Claude contém somente a instrução curta com o caminho, mantém `--dangerously-skip-permissions`, modelo/esforço e plugin dir, e não contém goal/context completos.

- [ ] **Step 2: RED para hooks do sentinel**

Cobrir:
- `SessionStart` valida nonce, cwd, modelo e identidade;
- `UserPromptSubmit` valida texto curto e caminho;
- `PreToolUse`/`Read` valida o caminho exato;
- atividade posterior produz `launch_started`;
- brief/hash/cwd divergentes produzem `launch_failed`.

- [ ] **Step 3: executar RED**

Run: `pytest -q tests/test_claude_adapter.py tests/test_orca_workspace.py -k 'launch or brief or prompt'`
Expected: FAIL.

- [ ] **Step 4: implementar hooks e comando mínimo**

Não usar `additionalContext`. O hook apenas observa e valida. O prompt inicial normal manda Claude ler o arquivo.

- [ ] **Step 5: projetar métricas Claude antes da sanitização**

Para `claude_assistant`, extrair números de `message.usage` para chaves seguras:

```python
{"usage": {"input": n, "output": n, "cache_read": n, "cache_write": n}}
```

Persistir a projeção ao lado do payload sanitizado. Testar que valores numéricos sobrevivem e campos secretos continuam redigidos.

- [ ] **Step 6: GREEN e regressão**

Run: `pytest -q tests/test_claude_adapter.py tests/test_orca_workspace.py`
Expected: PASS.

- [ ] **Step 7: commit assinado**

```bash
git add coding_agent/workspaces/orca.py coding_agent/claude_hook.py coding_agent/agents/claude.py tests/test_claude_adapter.py tests/test_orca_workspace.py
git commit -S -m "feat: confirm Claude startup"
```

### Task 5: Barreira comum de `start`

**Files:**
- Modify: `coding_agent/service.py`
- Modify: `coding_agent/ledger.py`
- Modify: `coding_agent/contracts.py`
- Test: `tests/test_service.py`
- Test: `tests/test_ledger.py`

**Interfaces:**
- Consumes eventos comuns dos Tasks 3–4.
- Produces `start` success somente após todas as sessões em `started`.

- [ ] **Step 1: RED do batch**

Testar uma tarefa OMP iniciada e uma Claude falha; resultado deve ser `worker_start_unconfirmed` com detalhes por sessão. Testar timeout sem evento e estado compacto `failed`, nunca `unknown`.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_service.py tests/test_ledger.py -k 'start or launch'`
Expected: FAIL.

- [ ] **Step 3: implementar espera monotônica paralela**

Após `start_batch`, aguardar no ledger os eventos de cada sessão com deadline único configurado. Não fazer polling serial por tarefa. Em sucesso, retornar handle/sessions/dispatches; em falha, retornar erro e tentar stop dos incompletos.

- [ ] **Step 4: derivação compacta**

`launch_failed` deriva `failed`; `launch_started` deriva `working` ou `idle` conforme evento posterior. Pending sem evidência não é sucesso.

- [ ] **Step 5: GREEN**

Run: `pytest -q tests/test_service.py tests/test_ledger.py -k 'start or launch'`
Expected: PASS.

- [ ] **Step 6: commit assinado**

```bash
git add coding_agent/service.py coding_agent/ledger.py coding_agent/contracts.py tests/test_service.py tests/test_ledger.py
git commit -S -m "fix: confirm coding agent startup"
```

### Task 6: E2E OMP e Claude, PR e instalação

**Files:**
- Modify: `tests/e2e/test_native_coding_agent.py`
- Modify: `CHANGELOG.md`

- [ ] **Step 1: ampliar E2E**

Criar casos reais que comprovem worktree correta, pending substituído, prompt curto, leitura exata do brief, `launch_started` e start honestamente falho em uma fixture sem `ready`/`SessionStart`.

- [ ] **Step 2: executar E2E e suíte relevante**

Run: `pytest -q tests/e2e/test_native_coding_agent.py`
Expected: PASS.

Run: `pytest -q tests/test_omp_adapter.py tests/test_claude_adapter.py tests/test_orca_workspace.py tests/test_service.py tests/test_ledger.py`
Expected: PASS.

Run: `python -m py_compile coding_agent/*.py coding_agent/agents/*.py coding_agent/workspaces/*.py && git diff --check`
Expected: exit 0.

- [ ] **Step 3: changelog curto e commit**

```bash
git add tests/e2e/test_native_coding_agent.py CHANGELOG.md
git commit -S -m "test: cover coding agent startup sentinel"
```

- [ ] **Step 4: issue, push e PR**

Abrir issue descrevendo falso positivo de start; push da branch; PR contra `main` com RED/GREEN e E2E. Verificar assinatura e checks do SHA atual.

- [ ] **Step 5: merge e instalação**

Após checks limpos, merge. Atualizar `/home/hermes/.hermes/plugins/hermes-coding-agent` por fast-forward. Não reiniciar gateway durante um turno ativo; solicitar restart externo antes dos testes nativos da próxima entrega.

## Self-review

- Todos os gates de placement, processo, protocolo, prompt, leitura e atividade estão cobertos.
- OMP usa RPC `prompt`; Claude usa prompt inicial normal. Nenhum system prompt é alterado.
- Métricas de cache são projetadas antes da sanitização e não são duplicadas.
- Batch aguarda todas as tarefas e falha honestamente.
- Não há placeholders.

## Execution handoff

Executar este plano primeiro. Só iniciar o plano da CLI read-only após merge, instalação e restart externo do gateway.