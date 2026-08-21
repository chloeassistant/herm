# Coding Agent Read-only CLI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expor Runs e tarefas do Coding Agent por uma CLI JSON read-only, filtrada pela sessão Hermes originadora e pronta para a sidebar do Herm.

**Architecture:** Um módulo `coding_agent.readonly` abre o ledger do perfil ativo e reutiliza a classificação compacta. A CLI seleciona ativos + três terminais recentes, normaliza métricas de cache e emite somente JSON versionado.

**Tech Stack:** Python 3, argparse, SQLite, pytest.

**Spec:** `chloeassistant/herm@90175844c6f2761704b8a07b7af4335314166255:docs/superpowers/specs/2026-08-21-coding-agent-sidebar-design.md` mais commit posterior de métricas na mesma branch `dev`.

## Global Constraints

- Depende do merge e instalação do plano de start sentinel.
- CLI somente leitura; sem leases, controles, processos ou worktrees.
- stdout contém um único JSON; diagnósticos vão para stderr.
- Contrato `version: 1`.
- Filtragem exata por `origin_hermes_session_id` e perfil ativo.
- Taxa de cache: `read / (input + read)`; `cache_write` separado.
- Issue antes do PR, base `main`, commit SSH assinado.

---

### Task 1: API de consulta read-only no Ledger

**Files:**
- Modify: `coding_agent/ledger.py`
- Test: `tests/test_ledger.py`

**Interfaces:**
- Produces: `Ledger.sidebar_runs(origin_session_id: str, terminal_limit: int = 3) -> list[JSONRecord]`.
- Produces: `Ledger.sidebar_run(handle: str) -> JSONRecord`.

- [ ] **Step 1: RED para filtro e seleção**

Criar fixtures com duas sessões Hermes, Runs ativos e cinco terminais. Exigir somente a sessão pedida, todos os ativos e três terminais mais recentes.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_ledger.py -k 'sidebar'`
Expected: FAIL porque métodos não existem.

- [ ] **Step 3: implementar consultas cursor-first**

Usar `runs` + `agent_sessions` e `compact_run_status`; não fazer scan de payloads. Ordenar ativos e terminais separadamente.

- [ ] **Step 4: nome e contagens**

Nome: primeira tarefa +N, objetivo curto, ou `run <6 chars>`. Contagens seguem a ordem normativa do spec.

- [ ] **Step 5: GREEN**

Run: `pytest -q tests/test_ledger.py -k 'sidebar'`
Expected: PASS.

- [ ] **Step 6: commit**

```bash
git add coding_agent/ledger.py tests/test_ledger.py
git commit -S -m "feat: query session coding runs"
```

### Task 2: Métricas de uso e cache

**Files:**
- Modify: `coding_agent/ledger.py`
- Test: `tests/test_ledger.py`

**Interfaces:**
- Produces em tarefa e Run: `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cache_hit_rate`.

- [ ] **Step 1: RED de métricas**

Cobrir OMP e Claude normalizados pelo PR anterior, ausência de dados e agregação ponderada do Run. Incluir números em múltiplas tarefas para provar que não há média simples de porcentagens.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_ledger.py -k 'cache or usage'`
Expected: FAIL.

- [ ] **Step 3: implementar projeção**

Usar somente os eventos canônicos/projeções persistidas pelo sentinel. Calcular taxa com denominador válido; retornar `None` se zero.

- [ ] **Step 4: GREEN**

Run: `pytest -q tests/test_ledger.py -k 'cache or usage'`
Expected: PASS.

- [ ] **Step 5: commit**

```bash
git add coding_agent/ledger.py tests/test_ledger.py
git commit -S -m "feat: expose coding cache metrics"
```

### Task 3: CLI JSON versionada

**Files:**
- Create: `coding_agent/readonly.py`
- Create: `tests/test_readonly_cli.py`

**Interfaces:**
- `python -m coding_agent.readonly runs --session <sid>`.
- `python -m coding_agent.readonly inspect --handle <run>`.

- [ ] **Step 1: RED da CLI**

Executar módulo com banco temporário e exigir:
- sucesso `{version:1, ok:true, result:...}`;
- erro JSON + exit code não zero;
- nenhuma saída adicional;
- argumentos inválidos;
- banco ausente;
- Run inexistente.

- [ ] **Step 2: executar RED**

Run: `pytest -q tests/test_readonly_cli.py`
Expected: FAIL porque módulo não existe.

- [ ] **Step 3: implementar `argparse` mínimo**

Resolver `HERMES_HOME`, construir `Database`, `PayloadStore`, `Ledger`; chamar os métodos do Task 1. Limitar IDs/textos e usar `json.dumps(..., separators=(",", ":"))`.

- [ ] **Step 4: GREEN**

Run: `pytest -q tests/test_readonly_cli.py`
Expected: PASS.

- [ ] **Step 5: smoke real read-only**

Run: `PYTHONPATH=. python -m coding_agent.readonly runs --session <uma-sessão-real>`
Expected: JSON v1, sem mutação do banco. Comparar `PRAGMA data_version` e contagem de eventos antes/depois.

- [ ] **Step 6: commit**

```bash
git add coding_agent/readonly.py tests/test_readonly_cli.py
git commit -S -m "feat: add coding agent read-only CLI"
```

### Task 4: Documentação, PR e instalação

**Files:**
- Modify: `CHANGELOG.md`
- Modify: `README.md` somente se já houver seção de operação/CLI adequada; caso contrário, documentar apenas no changelog e `coding_agent/readonly.py --help`.

- [ ] **Step 1: suite relevante**

Run: `pytest -q tests/test_readonly_cli.py tests/test_ledger.py tests/test_service.py`
Expected: PASS.

Run: `python -m py_compile coding_agent/readonly.py coding_agent/ledger.py && git diff --check`
Expected: exit 0.

- [ ] **Step 2: changelog curto e commit**

```bash
git add CHANGELOG.md README.md
git commit -S -m "docs: document coding status CLI"
```

Adicionar somente arquivos que realmente mudaram.

- [ ] **Step 3: issue, push e PR**

Issue descreve necessidade da sidebar e fronteira sem SQLite direto. PR contra `main`, dependência explícita do PR sentinel.

- [ ] **Step 4: merge e instalação**

Após checks do SHA atual, merge e fast-forward da instalação ativa. Confirmar assinatura do merge. Não reiniciar gateway: a CLI é processo novo e o Herm a executará diretamente.

## Self-review

- CLI não possui mutações.
- Seleção ativos + três terminais e filtro de sessão estão cobertos.
- Métricas não duplicam eventos e agregam contadores.
- JSON v1 e erros são determinísticos.
- Não há placeholders.

## Execution handoff

Executar somente após o PR sentinel estar instalado. O PR do Herm começa após merge desta CLI.