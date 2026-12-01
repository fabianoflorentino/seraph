# Architecture

[English](ARCHITECTURE.md) | Português

## Objetivos

O seraph é um painel de status barato e confiável. Ele responde uma pergunta —
"o serviço de que eu dependo está no ar agora?" — usando fontes oficiais em vez
de scraping de agregadores, e custa zero para operar.

Restrições de projeto:

- **Zero infraestrutura.** JSON estático no GitHub Pages, sem servidor ou banco.
- **Frescor real.** Um snapshot a cada 5–20 minutos, com cron confiável.
- **Favoritos ilimitados.** Guardados no navegador; sem contas, sem rastreio.
- **Fontes oficiais primeiro.** Apenas status pages e feeds oficiais.
- **Operação entediante.** Se o GitHub cair, o último snapshot continua servindo.

## Componentes

```
┌─────────────────────────┐        ┌──────────────────────────┐
│ Cron Cloudflare Worker  │──────▶ │ GitHub Actions           │
│ seraph-dispatch */5 * * │       │ workflow_dispatch        │
└─────────────────────────┘        └────────────┬─────────────┘
                                                │
                 ┌──────────────────────────────▼────────────────┐
                 │ CLI seraph                                    │
                 │ catalog.Load → coleta → state.WriteAtomic     │
                 └──────────────────────────────┬────────────────┘
                                                │ site/static/data/state.json
                                                ▼
                                      ┌───────────────────┐
                                      │ GitHub Pages      │
                                      │ painel estático   │
                                      └───────────────────┘
```

| Componente   | Local                        | Responsabilidade                                  |
| ------------ | ---------------------------- | ------------------------------------------------- |
| CLI          | `cmd/seraph`, `internal/cmd` | Árvore de comandos, config, logs.                 |
| Catálogo     | `internal/catalog`           | Carregar, validar e mesclar packs YAML.           |
| Estado       | `internal/state`             | Schema do snapshot, escrita atômica, leitura.     |
| SLO          | `internal/slo`               | Objetivos atuais e móveis de frescor e coleta.    |
| Config       | `internal/config`            | Arquivo + ambiente `SERAPH_*` + flags.            |
| Coletores    | `internal/collector`         | Observações de status page, status.io, JSON, RSS e probe. |
| Site         | `site/`                      | Site Hugo: painel, i18n, favoritos.               |
| Dispatcher   | `cloudflare/`                | Cron de cinco minutos → `workflow_dispatch`.      |
| CI/CD        | `.github/workflows/`          | Lint, testes, cobertura, build, deploy do Pages.  |

## Fluxo de dados

1. O Worker da Cloudflare dispara a cada cinco minutos e chama a API do GitHub
   para executar `dashboard.yml` (também manual ou em push).
2. O workflow compila a CLI, valida o catálogo e roda `seraph sync`.
3. O `sync` carrega todos os packs em `catalog/packs`, resolve a fonte de cada
   serviço, coleta observações e monta um snapshot.
4. O snapshot é gravado atomicamente em `site/static/data/state.json`.
5. O Hugo renderiza `site/` em `site/public`, enviado como artefato e
   publicado no Pages.
6. O navegador busca `data/state.json` com cache-busting, cruza com os favoritos
   locais e renderiza o painel em inglês ou português.

## Mapa de pacotes

| Caminho              | Propósito                                                    |
| -------------------- | ------------------------------------------------------------ |
| `cmd/seraph`         | Ponto de entrada; imprime erros e define o código de saída.  |
| `internal/cmd`       | `version`, `sync`, `validate`, `slo`; helpers de config e logger. |
| `internal/config`    | Configuração tipada com validação e overrides de ambiente.   |
| `internal/catalog`   | Tipos do catálogo, regras de validação, carregamento de packs. |
| `internal/collector` | Cliente Statuspage, retentativas, concorrência, mapeamento.   |
| `internal/slo`       | Frescor, coleta e alcance móvel de SLO.                      |
| `internal/state`     | Tipos do snapshot, persistência atômica, versão de schema.   |
| `internal/version`   | Metadados de build via `-ldflags`.                           |
| `catalog/packs`      | Definições YAML agrupadas por público/região.                |
| `config`             | `seraph.yml` padrão.                                         |
| `site`               | Site Hugo: layouts, assets estáticos, i18n, snapshot.         |
| `cloudflare`         | Worker despachante de cron.                                  |

Dependências são injetadas por construtores; não há estado mutável global.
Coletores aceitam `*http.Client` e um relógio para testes sem rede.

## Desenvolvimento local

O `docker-compose.yml` sobe dois serviços. `site` inicia a imagem Hugo fixada em
modo servidor em <http://localhost:1314> com live reload, montando `site/`.
`collector` compila o `Dockerfile.dev` e valida/sincroniza a cada minuto no
diretório montado `site/static/data`, então o painel mostra o loop completo sem
publicar. Detalhes e overrides: [DEVELOPMENT.pt-br.md](DEVELOPMENT.pt-br.md).

## Contrato do snapshot

`schema_version` é independente da versão da aplicação. Mudanças incompatíveis
incrementam o número; leitores rejeitam versões desconhecidas com
`ErrUnsupportedSchema`. Cada serviço traz status, regiões, tipo de fonte,
horário da observação, latência opcional, erro opcional, `official_url` e
`status_url` opcionais, janelas de manutenção futuras opcionais e um histórico.
Quando um serviço está degradado ou em queda,
ele também traz um `incident` opcional com o resumo oficial, impacto, link
oficial, horários de início e fim, componentes afetados, um tipo
(`maintenance` para janelas programadas) e até cinco atualizações oficiais
recentes, para o painel mostrar o escopo, a linha do tempo, há quanto tempo o
problema dura e se é um incidente ou manutenção programada. A CLI
mescla o snapshot anterior, limita cada
série a 288 pontos (cerca de 24h a cada cinco minutos) e o painel calcula um
ranking de disponibilidade de 24h a partir desses pontos. O painel usa
`status_url` como link do card quando presente, com fallback para `official_url`.
Trata todo campo como opcional, exceto `slug`, `name`, `category`, `regions` e
`status`.

No nível superior, `sources` resume a última execução e um `slo_history`
opcional guarda até 30 dias UTC de segundos de frescor e contagens de fontes
para o painel de confiabilidade. O `seraph slo` lê os mesmos campos.

Favoritos e coleções nomeadas **não** entram no snapshot. Eles ficam no
`localStorage` sob chaves `seraph.*.v1`, mantendo o artefato público anônimo e
cacheável. Essa é a fronteira de privacidade: sem conta, cópia no servidor ou
analytics. O usuário pode exportar a coleção ativa como backup JSON versionado
ou copiar um link que contém apenas slugs de serviços; limpar os dados do
navegador ou trocar de dispositivo exige um desses para restaurar. Sync por
conta fica para uma fase opt-in posterior.

## Escolhas de confiabilidade

- **Escrita atômica:** arquivo temporário no diretório de destino e `rename`,
  para leitores nunca verem um snapshot parcial.
- **Falha suave por serviço:** uma fonte quebrada não bloqueia a execução; vira
  `unknown` com uma nota de erro.
- **Catálogo é dado:** adicionar serviço é uma mudança YAML revisada como código.
- **Validação antes da coleta:** erros de schema falham cedo, com arquivo e
  campo na mensagem.
- **Sem segredos no repositório:** token do GitHub e segredo de trigger ficam na
  Cloudflare; o workflow usa o `GITHUB_TOKEN` padrão.

## Roadmap

1. Notificações PWA para favoritos (a instalação já está implementada).
2. Comparação de latência por região (múltiplos locais de sondagem).
3. Ampliar catálogo verificado e cobertura de regiões.
