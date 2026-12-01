# Objetivos de Nível de Serviço

O seraph é um painel de status estático: um coletor publica `state.json` e o
GitHub Pages o serve. Seus objetivos de nível de serviço descrevem **o quão
fresco e disponível o painel está**, não se os fornecedores monitorados estão
no ar.

Não existe SLA. O seraph não tem consumidores contratuais nem créditos; as metas
abaixo são alvos internos de serviço usados para praticar disciplina de SRE.

## Indicadores de nível de serviço

| SLI | Definição | Fonte |
| --- | --- | --- |
| Frescor | `now - generated_at` no momento da leitura do snapshot. | `state.json` |
| Coleta | `sources.ok / (sources.ok + sources.failed)` de um snapshot publicado. | `state.json` |
| Disponibilidade | Sondagens bem-sucedidas divididas por sondagens. Uma sondagem tem sucesso quando `/data/state.json` retorna HTTP 200 com JSON válido, `schema_version` 1 e idade `<= 60 min`. | Monitor externo |
| Validade do schema | Snapshots publicados que passam na validação divididos pelos publicados. | `seraph sync` |
| Deploy | Taxa de sucesso do workflow Dashboard e p95 do tempo entre commit e Pages. | GitHub Actions |

A disponibilidade não pode ser derivada do snapshot: um site fora do ar não
consegue servi-lo. Use um monitor externo (UptimeRobot, Cloudflare Health
Checks ou similar) a cada 1-5 minutos contra `/data/state.json`.

## Objetivos (janela móvel de 30 dias)

| SLO | Meta | Notas |
| --- | --- | --- |
| Frescor | 99% do tempo com idade `<= 30 min` | p95 da idade `<= 20 min`; o cron da Cloudflare roda a cada 5 minutos e uma coleta leva alguns minutos. |
| Coleta | `>= 98%` das fontes por dia | Fail-soft: uma fonte quebrada vira `unknown` e nunca aborta a execução. |
| Disponibilidade | `>= 99.5%` das sondagens | Meta stretch: 99,9%. |
| Validade do schema | 100% dos snapshots publicados | Gate obrigatório antes de publicar. |
| Deploy | p95 `<= 5 min`; `>= 99%` das execuções com sucesso | Workflow Dashboard. |

O painel mostra o SLI atual ao lado do alcance móvel de 30 dias e de uma série
diária de barras. Ele declara uma meta atingida após pelo menos 7 dias com
dados; antes disso, mostra o selo "coletando".

Orçamentos de erro para referência:

| Meta | Permitido por 30 dias |
| --- | --- |
| 99% | 7h12m |
| 99,5% | 3h36m |
| 99,9% | 43m |

## Conferindo o snapshot

```bash
seraph slo                              # lê <out_dir>/state.json
seraph slo --state path/to/state.json
seraph slo --json                       # relatório para máquinas
```

O relatório cobre frescor, coleta e o alcance móvel quando há histórico. A
linha de uptime de 24h é informativa: ela resume os serviços monitorados, não a
disponibilidade do próprio seraph.

## Histórico e alcance

O `seraph sync` mescla um pequeno histórico diário no `state.json`
(`slo_history`). O snapshot guarda 30 dias UTC; dias mais antigos são
descartados.

- **O frescor é ponderado por tempo.** Cada intervalo desde o snapshot anterior
  é atribuído aos dias que ele cobre. Os primeiros 30 minutos do intervalo
  estão dentro da meta e o restante é atraso, então o alcance é `segundos que
  passaram / segundos totais`.
- **A coleta é ponderada por fonte.** Cada execução soma `sources.ok` e
  `sources.failed` ao dia atual, então o alcance é `fontes com sucesso /
  fontes tentadas`.
- **A atestação começa em 7 dias.** O painel e o `seraph slo` só declaram a meta
  atingida após pelo menos 7 dias com dados de coleta.

O histórico começa na primeira coleta após este recurso ser publicado; não há
backfill confiável. Se uma execução não conseguir ler o snapshot anterior, o
histórico começa do zero.

## Política de orçamento de erro

- Queimar mais de 75% do orçamento mensal: pausar features e corrigir a
  confiabilidade antes de adicionar escopo.
- Queimar 100%: escrever um postmortem curto (causa, impacto, uma ação) e
  revisar a meta.
- Revisar o relatório semanalmente (5 minutos) e revisitar as metas todo mês.
  Uma meta trivialmente cumprida é sinal para apertá-la; uma meta nunca cumprida
  exige mudança de desenho, não uma barra menor.
- Falhas de fonte contam no SLI de coleta, nunca no de disponibilidade: o
  fail-soft é intencional.

Veja [OPERATIONS.pt-br.md](OPERATIONS.pt-br.md) para implantação e
[ARCHITECTURE.pt-br.md](ARCHITECTURE.pt-br.md) para o fluxo de dados.
