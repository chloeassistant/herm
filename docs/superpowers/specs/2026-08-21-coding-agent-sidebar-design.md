# Coding Agent na sidebar do Herm

## Objetivo

Integrar o Coding Agent à sidebar persistente do Herm para mostrar, em tempo quase real, os Runs iniciados pela sessão Hermes atualmente visível. A primeira versão é somente leitura: acompanha estados e abre um modal central com detalhes, sem controles.

Antes da interface, o Coding Agent deve corrigir o contrato de inicialização. `start` só pode retornar sucesso depois de confirmar que cada agente iniciou no repositório correto, recebeu o prompt inicial, leu o brief e começou a processá-lo.

## Escopo

A entrega atravessa dois repositórios em três PRs dependentes:

1. `chloeassistant/hermes-coding-agent`: sentinel de início e arquivo de brief para OMP e Claude.
2. `chloeassistant/hermes-coding-agent`: CLI read-only e contrato JSON da sidebar.
3. `chloeassistant/herm`: plugin interno, seção da sidebar, polling e modal.

Cada PR exige uma issue aberta antes. Os PRs do Coding Agent usam `main`; o PR do Herm usa `dev`. Todos os commits devem ter assinatura SSH válida.

## Fora de escopo

- controles de mensagem, resposta, pause, resume, mudança de modelo ou abort no modal;
- leitura direta do SQLite pelo Herm;
- novos RPCs no core do Hermes Agent;
- servidor ou socket persistente para a sidebar;
- transcript integral ou payloads brutos na interface;
- substituição da UI nativa do OMP ou Claude no Orca;
- alteração do system prompt de OMP ou Claude.

## Arquitetura

```text
coding_agent start
  ├─ valida parent/repositório
  ├─ cria worktree e brief 0600
  ├─ inicia OMP ou Claude
  ├─ sentinel confirma processo, protocolo, prompt, leitura e atividade
  └─ retorna sucesso apenas em started

Coding Agent SQLite
  │
  ▼
python -m coding_agent.readonly
  │ JSON versionado
  ▼
plugin interno do Herm
  │ polling 4 s
  ▼
sidebar_content → lista de Runs → modal central
```

O Coding Agent permanece autoridade sobre schema, filtro de sessão, estado e seleção dos Runs. O Herm apenas executa a CLI read-only e renderiza o contrato.

## Brief compartilhado

Para cada tarefa, o Coding Agent cria:

```text
$HERMES_HOME/plugin-data/coding-agent/briefs/<session_key>.md
```

O arquivo:

- contém o objetivo, contexto, requisitos de entrega e regras de lifecycle;
- fica fora da worktree;
- usa permissão `0600`;
- possui tamanho limitado;
- tem SHA-256 registrado no descriptor;
- permanece disponível para auditoria e recuperação durante a sessão;
- não aparece integralmente no argv nem em `ps`;
- não pode ser commitado por acidente na worktree.

O descriptor registra caminho absoluto canônico, SHA-256, tamanho, nonce, worktree esperada, harness, modelo e esforço.

## Sentinel de início

### Estados

Cada tarefa percorre:

```text
placing
→ process_started
→ protocol_ready
→ prompt_applied
→ brief_read
→ started
```

O `start` do Run só retorna `ok: true` quando todas as tarefas atingirem `started`. Os sentinels de um batch podem aguardar em paralelo.

### Gate de placement

Antes de iniciar o processo:

- o `repoId` deve corresponder ao repositório do parent solicitado;
- a worktree criada deve ser filha do parent esperado;
- `git rev-parse --show-toplevel` na worktree deve corresponder ao caminho retornado pelo Orca;
- o cwd resolvido deve estar no mesmo repositório do parent;
- HEAD e base devem corresponder ao receipt de placement.

Uma worktree criada em outro repositório falha antes de iniciar o agente.

### Gate de processo

O Coding Agent confirma:

- process incarnation presente;
- PID vivo;
- `/proc/<pid>/cwd` igual à worktree esperada em Linux;
- comando compatível com o harness solicitado;
- terminal e processo pertencentes ao receipt atual.

### Gate de protocolo

- OMP: frame RPC `ready` válido.
- Claude: hook `SessionStart` válido, com descriptor e nonce correspondentes.

O provider session ID deve deixar o valor `omp-pending-*` ou `claude-pending-*`.

### Gate de prompt

O prompt inicial é curto e aponta para o arquivo:

```text
Leia integralmente o arquivo <caminho-absoluto> e execute as instruções nele.
```

O texto inclui somente a instrução curta e o caminho. O brief completo não é anexado ao system prompt.

### Gate de leitura

- OMP: evento de ferramenta `read` com o caminho exato do brief.
- Claude: hook `PreToolUse` com ferramenta `Read` e o caminho exato do brief.

O caminho observado deve corresponder ao caminho canônico do descriptor. A leitura de outro arquivo não satisfaz o gate.

### Gate de atividade

Depois da leitura, deve existir ao menos um evento posterior que demonstre processamento: resposta de modelo, chamada de ferramenta, mudança de estado ativa ou evento equivalente validado pelo adapter.

Ao concluir, o Coding Agent grava `launch_started` e o estado compacto deixa de ser pending.

## Comparação de OMP e Claude

| Aspecto | OMP | Claude |
|---|---|---|
| Harness | OMP em modo RPC | Claude Code TUI nativo |
| Worktree | Criada pelo Orca | Criada pelo Orca |
| Brief completo | Arquivo `0600` fora da worktree | Mesmo arquivo `0600` fora da worktree |
| Prompt inicial | Comando RPC `prompt` curto apontando para o arquivo | Argumento curto da CLI apontando para o arquivo |
| System prompt | Não alterado | Não alterado |
| Brief no argv | Não | Não; somente caminho e instrução curta |
| Paste na TUI | Não | Não |
| Prova de processo | PID, comando e cwd | PID, comando e cwd |
| Prova de protocolo | RPC `ready` | `SessionStart` |
| Identidade real | `sessionId` do RPC | Session ID do hook |
| Prova do prompt | resposta RPC `prompt`, `success: true` | `UserPromptSubmit` com texto esperado |
| Prova de leitura | evento `read` no arquivo exato | `PreToolUse`/`Read` no arquivo exato |
| Prova de execução | primeiro evento posterior à leitura | primeiro evento posterior à leitura |
| Evento comum | `launch_started` | `launch_started` |
| Resume | sessão OMP preservada e novo prompt curto quando necessário | `--resume` + `--fork-session` e novo prompt curto |
| UI | UI OMP preservada no Orca | UI Claude preservada no Orca |

### OMP

O modo RPC atual não aceita `@arquivo` na linha de comando. O adapter inicia o OMP sem mensagem e, após `ready`, envia:

```json
{
  "type": "prompt",
  "message": "Leia integralmente o arquivo /caminho/brief.md e execute as instruções nele."
}
```

A resposta correlacionada deve ser:

```json
{
  "type": "response",
  "command": "prompt",
  "success": true
}
```

O comando `prompt` é usado porque representa a mensagem inicial normal. `steer` permanece reservado para orientação durante execução.

### Claude

O Claude é iniciado com o prompt curto normal:

```text
claude ... "Leia integralmente o arquivo /caminho/brief.md e execute as instruções nele."
```

O hook `UserPromptSubmit` confirma o texto e o caminho esperados. O hook não injeta o brief por `additionalContext` e não altera o system prompt.

## Falha de inicialização

Se qualquer gate falhar, o retorno usa:

```json
{
  "ok": false,
  "error": {
    "code": "worker_start_unconfirmed",
    "details": {
      "stage": "brief_read",
      "session_key": "…",
      "worktree": "…",
      "terminal": "…"
    }
  }
}
```

Regras:

- registrar `launch_failed` com estágio e detalhes limitados;
- estado compacto `failed`, nunca `unknown`;
- encerrar processo incompleto;
- preservar receipts para diagnóstico;
- não apagar a worktree automaticamente;
- retornar detalhes por tarefa em batch;
- uma tarefa falha torna o `start` do Run uma falha honesta.

## CLI read-only do Coding Agent

Adicionar um módulo executável ao pacote existente:

```bash
python -m coding_agent.readonly runs --session <sid>
python -m coding_agent.readonly inspect --handle <run>
```

Regras:

- usar `argparse`;
- usar `$HERMES_HOME/plugin-data/coding-agent/coding-agent.sqlite3`;
- emitir um único objeto JSON UTF-8 em stdout;
- não imprimir logs em stdout;
- erros também usam JSON e exit code diferente de zero;
- não criar lease, controle, terminal, worktree ou processo;
- reutilizar `Ledger.compact_run_status` e classificações existentes;
- não retornar payloads brutos, transcript integral ou segredos.

## Contrato JSON versionado

Toda resposta inclui:

```json
{"version": 1, "ok": true}
```

### `runs`

Recebe `--session <sid>` e retorna apenas Runs cujo `origin_hermes_session_id` corresponde exatamente ao ID recebido no perfil ativo.

Inclui:

- todos os Runs não terminais;
- os três Runs terminais mais recentes;
- ativos antes dos terminais;
- ordenação descendente por `updated_at` em cada grupo;
- handle, criação e atualização;
- nome calculado;
- contagem por estado;
- estado mais urgente;
- total de tarefas;
- hash estável do snapshot;
- métricas agregadas de uso e cache do Run.

O nome usa o nome da primeira tarefa e acrescenta ` +N` para tarefas adicionais. Sem nome, usa objetivo curto. Sem ambos, usa `run <handle-curto>`.

### `inspect`

Recebe `--handle <run>` e retorna os metadados do Run e as tarefas internas:

- `session_key`;
- nome e objetivo limitados;
- estado normalizado;
- `agent_type`;
- modelo e esforço solicitados e efetivos;
- última atividade;
- worktree do placement;
- pergunta pendente resumida;
- erro resumido;
- métricas normalizadas de uso e cache;
- hash estável do snapshot.

### Métricas de cache

O Coding Agent normaliza as métricas numéricas antes da sanitização do payload, para que nomes legítimos como `input_tokens` não sejam confundidos com segredos. A fonte canônica por harness é:

- OMP: eventos `omp_turn_end`; não somar `omp_message_end`, que repete a mesma usage;
- Claude: eventos `claude_assistant`; projetar `input_tokens`, `output_tokens`, `cache_read_input_tokens` e `cache_creation_input_tokens` para campos internos seguros antes de sanitizar.

Cada tarefa retorna:

- `input_tokens`;
- `output_tokens`;
- `cache_read_tokens`;
- `cache_write_tokens`;
- `cache_hit_rate` ou `null` quando não houver denominador válido.

A fórmula é:

```text
cache_hit_rate = cache_read_tokens / (input_tokens + cache_read_tokens)
```

`cache_write_tokens` não entra no denominador. O Run agrega os contadores das tarefas e calcula a taxa sobre os totais; não faz média simples das porcentagens.

A sessão Hermes atual usa os campos já persistidos em `state.db`: `input_tokens`, `cache_read_tokens` e `cache_write_tokens`, com a mesma fórmula. O Herm mostra `—` quando a taxa for `null`.

## Agregação de estados

A segunda linha da sidebar usa contagens não nulas:

```text
1 error · 1 waiting · 2 working · 3 done
```

Ordem:

1. `error`, incluindo falha e timeout;
2. `waiting`, incluindo interação pendente;
3. `working`;
4. `paused`;
5. `idle`;
6. `done`.

`unknown` só aparece quando o Coding Agent não possui evidência suficiente. Uma falha de sentinel nunca vira `unknown`.

## Integração no Herm

### Fronteira

O Herm não abre o SQLite. Ele executa a CLI via `Bun.spawn` com array de argumentos e sem shell.

A resolução usa o `HERMES_HOME` ativo a cada execução:

- Python: `$HERMES_HOME/hermes-agent/venv/bin/python`;
- pacote: `$HERMES_HOME/plugins/hermes-coding-agent` via `PYTHONPATH` controlado.

A troca de perfil atualiza `HERMES_HOME`; a próxima montagem resolve os novos caminhos.

### Plugin e slot

Montar o slot declarado `sidebar_content` dentro de `Sidebar.tsx`, depois da seção MCP e antes do espaço flexível/context gauge, com composição `append`.

Criar plugin interno `coding-agent` e registrá-lo em `src/plugins/internal.ts`. A sidebar não importa módulos específicos do Coding Agent.

## Polling e concorrência

- intervalo de quatro segundos;
- leitura imediata ao montar e trocar `sid`;
- somente uma consulta em voo;
- sequência crescente invalida respostas atrasadas;
- troca de sessão invalida snapshot anterior;
- unmount e desativação cancelam timers e processos;
- polling não existe quando a sidebar está oculta;
- falha transitória mantém último snapshot e marca `atrasado`;
- ausência de snapshot mostra `indisponível`.

## Sidebar

A seção aparece depois de MCP.

Estado vazio recolhido:

```text
▸ Coding Agent  nenhum trabalho
```

Quando o primeiro Run ativo surge na sessão, a seção abre automaticamente. Depois, a escolha manual prevalece e é armazenada no KV namespaced do plugin.

Cada Run usa duas linhas:

```text
backend-auth +2
1 working · 1 waiting · 1 done
```

Regras:

- primeira linha em destaque;
- segunda linha com contagens;
- indicador usa estado mais urgente;
- todos os ativos e três terminais recentes;
- `scrollbox` próprio;
- context gauge fixo no rodapé;
- clique abre modal central;
- a segunda linha acrescenta ` · cache 95,3%` quando a taxa estiver disponível.

A identidade fixa da sidebar também mostra uma linha `Cache` logo depois de `Model`. Essa linha representa a sessão Hermes atual, não o Run selecionado. O Herm calcula a taxa com os contadores da sessão ativa em `state.db` e mostra `—` sem denominador válido.

## Modal central read-only

O modal reutiliza `api.ui.dialog`. Clique e command palette abrem o mesmo componente. Havendo vários Runs, a palette abre um seletor.

Conteúdo:

- nome calculado;
- handle curto;
- criação e atualização;
- contagens por estado;
- tarefas internas;
- nome, objetivo, estado, harness, modelo, esforço, atividade e worktree;
- pergunta pendente ou erro destacado;
- cache hit rate por tarefa;
- tokens de cache lidos e escritos por tarefa;
- cache hit rate agregado do Run.

O modal atualiza a cada quatro segundos, fecha com `Esc` e não possui controles na v1. Run removido mostra `Run indisponível` sem fechar o Herm.

## Tratamento de falhas

- CLI ausente: `Coding Agent  indisponível`;
- banco ocupado ou timeout: snapshot anterior com `atrasado`;
- JSON inválido: ignorar resposta;
- resposta atrasada: descartar;
- troca de perfil: resolver novos caminhos;
- exceção de UI: error boundary do slot;
- nunca inventar Runs, tarefas ou estados.

## Segurança

- CLI e interface somente leitura;
- nenhum shell;
- argumentos validados;
- `HERMES_HOME` define pacote e banco;
- stdout limitado a JSON;
- textos limitados;
- sem conteúdo bruto de ferramentas;
- brief validado por caminho, permissão, tamanho e SHA-256;
- brief fora da worktree;
- sentinel exige leitura do arquivo exato.

## Testes

### PR 1 — sentinel e brief

- RED antes da implementação;
- worktree em repositório errado;
- PID/cwd/comando divergentes;
- OMP sem `ready`;
- Claude sem `SessionStart`;
- provider ID ainda pending;
- prompt rejeitado;
- arquivo ausente, alterado, permissões erradas ou hash divergente;
- ferramenta lê caminho diferente;
- nenhuma atividade após leitura;
- batch parcial falha com detalhes por tarefa;
- falha vira `failed`, não `unknown`;
- processo incompleto é encerrado;
- receipts permanecem;
- E2E OMP e Claude com prompt curto e leitura real;
- projeção numérica das métricas Claude antes da sanitização;
- `omp_turn_end` é a única fonte OMP contabilizada;
- `omp_message_end` não duplica uso;
- cache hit rate usa `read / (input + read)` e retorna `null` sem denominador.

### PR 2 — CLI read-only

- filtro exato de sessão;
- sessão diferente não aparece;
- agrupamento por Run;
- nome `primeira-tarefa +N` e fallbacks;
- contagens e prioridade;
- ativos antes de três terminais;
- inspect sem payloads brutos;
- contrato v1 e erros;
- métricas por tarefa e agregação ponderada do Run;
- cache write separado e fora do denominador;
- `py_compile` e `git diff --check`.

### PR 3 — Herm

- slot montado depois de MCP;
- plugin registrado;
- vazio recolhido;
- abertura automática;
- duas linhas por Run;
- rolagem e gauge;
- polling sem sobreposição;
- cancelamento em unmount/troca;
- resposta antiga descartada;
- snapshot preservado em falha;
- clique e palette abrem modal;
- `Esc` fecha;
- taxa da sessão Hermes usa a sessão ativa de `state.db`;
- taxa do Run aparece na sidebar e por tarefa no modal;
- ausência de métricas renderiza `—`;
- `bun test` focado e relevante;
- `bunx tsc --noEmit`.

## E2E após os merges

1. instalar Coding Agent e Herm atualizados;
2. iniciar Run OMP real nesta sessão Herm;
3. confirmar sentinel e aparição na sidebar;
4. iniciar Run Claude real e confirmar mesmo contrato;
5. observar transições em até um ciclo;
6. abrir modal e verificar tarefas;
7. concluir Runs;
8. confirmar retenção entre os três recentes;
9. confirmar isolamento de outra sessão Herm.

## Entrega

Sequência obrigatória:

1. issue e PR do sentinel/brief no Coding Agent;
2. merge e instalação local;
3. issue e PR da CLI read-only no Coding Agent;
4. merge e instalação local;
5. issue e PR da integração no Herm;
6. merge e instalação local;
7. E2E conjunto.

A implementação só começa após revisão e aprovação desta especificação versionada.