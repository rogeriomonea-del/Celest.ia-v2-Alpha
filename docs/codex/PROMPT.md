# Celest.ia: um site só, com motor ligado, malha real, scraping real e globo 3D

Você é o engenheiro responsável por terminar o Celest.ia, um buscador de passagens em português do Brasil que compara três formas de pagar o mesmo voo: dinheiro, milhas e upgrade. O dono do projeto é o **Ro**. Ele decide prioridades e é o único que mescla na `main`.

Este arquivo é a especificação completa. Foi escrito depois de rodar o repositório, os testes, os dois sites e as fontes externas em 25/12/2026. **Medido** quer dizer executado nessa data. O resto é decisão ou instrução. A cópia versionada fica em `docs/codex/PROMPT.md`: releia de lá se o contexto for resumido.

---

## 1. Resultado esperado

Uma branch `codex/celestia-v3` em que uma pessoa abre o site, escolhe origem e destino num globo 3D com a malha aérea oficial, busca e recebe:

1. ofertas da Duffel em segundos e, se estiver logada, preços colhidos nas companhias pelo motor Python, com o andamento na tela;
2. a conta certa de dinheiro contra milhas, com câmbio do Banco Central, IOF, taxas e o valor real do milheiro;
3. a origem e o horário de cada número. O que a fonte não informou aparece como "não informado".

O trabalho termina quando todos os itens da **seção 9 (definição de pronto)** tiverem evidência registrada.

## 2. Regras que não podem ser quebradas

1. **Nenhum número inventado.** Preço, taxa, horário, duração, escala, assento, milha ou selo de confiança só aparece se veio de uma fonte ou de uma conta declarada sobre fontes. Campo desconhecido é `null` no contrato e "não informado" na tela. Nunca `0`, nunca valor derivado de hash, nunca voo de demonstração com cara de real.
2. **Segredos fora do repositório.** O repositório é público. Chave só em variável de ambiente do servidor. O Vite publica no navegador tudo que começa com `VITE_`, então `ENGINE_URL`, `ENGINE_API_KEY` e `ENGINE_USER_HMAC_KEY` não levam esse prefixo.
3. **Matemática financeira determinística.** Preço, milha, câmbio e ranking são código testado. Modelo de linguagem não faz conta. Ele pode, no máximo, extrair texto de página, e o valor extraído é conferido (fase 5).
4. **Nenhum teste apagado, pulado ou afrouxado** para passar. Mudanças de teste já autorizadas, sempre mantendo o que o teste verifica:
   - data fixa por data relativa ou relógio congelado;
   - horário, duração, escala ou taxa que o motor inventava ou calculava sem fuso por `null` ou pelo valor certo, e `scheduleEstimated` por `false`. Exemplo: `tests/test_api.py` espera 195 min para GRU 20:05 → PTY 23:20, e o certo é 315;
   - rotas e contagens da malha escrita à mão (`test_airline_mesh.py`, `test_orchestrator.py`) por uma malha SIROS fixa de teste;
   - chamadas de `PurchaseCalculator(…)` em `test_pricing_calculator.py`, porque o construtor muda, e o `offer_key` montado em `test_multicity.py`;
   - `markdown` acrescentado às respostas gravadas da Firecrawl;
   - taxa desconhecida de 0 para `null` em `server/miles/calculator.test.ts`, e "Google Fonts" fora da política de privacidade e do teste dela, já que as fontes passam a ser locais;
   - seletor ou texto de teste de componente, por causa do visual novo;
   - teste da linha A que contradiga uma correção portada da linha B.

   Outro teste que contradiga uma ordem deste arquivo pode mudar no mínimo necessário. Registre no `PLANS.md` o teste, o item que obriga a mudança e o que ele passou a verificar.
5. **Scraping com limite.** Só página pública, sem login. Se o site recusar o acesso ou mostrar CAPTCHA, a fonte é marcada como bloqueada e o motor para de insistir. Não implemente quebra de CAPTCHA, proxy reforçado, rotação de identidade ou outro contorno.
6. **Sem merge na `main`, sem deploy e sem push forçado.** Você entrega a branch `codex/celestia-v3` com commits. Não inclua neles arquivos que já estavam alterados ou fora do Git quando você começou. Ao fim de cada fase, envie só essa branch, porque na nuvem o estado da tarefa expira: `git push https://github.com/rogeriomonea-del/Celest.ia-v2-Alpha.git codex/celestia-v3`. Se for recusado, registre o erro no `PLANS.md` e siga. Pôr o site no ar, comprar créditos e criar contas é com o Ro.
7. **Não afirme o que não testou.** Sem chave, a integração fica "não validada ao vivo" no relatório. Teste com gravação ou simulador não conta como validação ao vivo.

**Ordem de prioridade em conflito:** esta seção; seções 4 a 6; testes e contratos existentes; definição de pronto; preferência visual.

**Ambiguidade:** escolha a opção mais segura e fácil de desfazer, registre em `docs/codex/PLANS.md` e siga.

**Portão que falha:** conserte antes de seguir. **Portão que o ambiente não deixa rodar** (rede, navegador, falta de chave): registre o comando e o erro como "bloqueado pelo ambiente", siga, e tente de novo no fim. Ele aparece no relatório.

## 3. O sistema hoje

### 3.1 Duas linhas que nunca se encontraram

As duas saíram da `main` (`398a7f1`) e cada uma tem metade do produto.

| | Linha A: `origin/claude/flight-search-platform-4oy9gs` (PR 8) | Linha B: `codex/base` (PR 11 + 12 + 13 + 14) |
|---|---|---|
| Site | Visual "Nebula Cartography": escuro, editorial, globo decorativo em SVG, multidestinos, datas flexíveis, painel de estratégias | Visual simples branco e índigo |
| Dados | Chama o motor Python em `/api/search`. Sem motor, mostra **voos falsos** | Duffel real por funções da Vercel, seats.aero para milhas |
| Conta | Não tem | Login Google e Apple (Supabase), buscas salvas, política de privacidade |
| Motor | `celestia_engine/` na raiz: 4 companhias, multidestinos, API FastAPI | Cópia mais antiga em `engine/celestia_engine/`, **desligada**, com correções que a linha A não tem |
| Testes (medido) | 139 em Python passam, 1 falha por data vencida. Sem CI | 301 no site e 36 em Python passam. CI no GitHub Actions |

**Seu trabalho é a união das duas**, mais malha real, scraping que funcione, cálculos corrigidos e 3D. O site já fala com um backend para voos, login e buscas salvas (linha B). O que falta ligar é o motor.

### 3.2 Mapa do código

- `celestia_dashboard/`: site em Vite, React, TypeScript estrito e Tailwind 3. É a raiz do projeto na Vercel (`celestiadashboard`).
  - `api/**`: funções da Vercel com assinatura Web (`export async function POST(request: Request): Promise<Response>`). Rodam como ESM nativo, então **import relativo termina em `.js`**.
  - `server/**`: lógica das funções (`duffel.ts`, `http.ts`, `mapOffer.ts`, `miles/calculator.ts`, `awards/`).
  - `src/shared/api.ts`: contrato HTTP com validação zod, usado pelos dois lados. `src/shared/miles.ts`: programas de milhas.
  - `src/auth/`, `src/features/savedSearches/`, `src/features/miles/`: conta, buscas salvas, preferências de milhas.
  - `supabase/migrations/`: tabelas com RLS.
- `celestia_engine/` (linha A): `agents/` (orquestrador, pré-filtro, scrapers, datas flexíveis, multidestinos), `providers/` (Firecrawl, SerpApi, RapidAPI, Playwright), `pricing/calculator.py`, `routes/` (malha), `storage/` (histórico em CSV), `api.py`.
- `vercel.json`: há dois. O de `celestia_dashboard/` vale para o projeto oficial, com funções e CSP. O da raiz serve um segundo projeto antigo, sem funções. Não coloque nada novo nele.
- `deploy/hostinger-setup.sh` (linha A): instala motor e site num VPS Ubuntu.
- `docs/scraping-protocol.md` e `docs/multicity-contract.md` (linha A): leia antes de mexer nessas partes.
- `scrapers.py` e `research_planner.py` na raiz: código antigo, coberto por testes. Não mexa.

As outras branches do repositório não fazem parte deste trabalho.

## 4. Decisões já tomadas

Não reabra. Se uma delas for impossível, registre o motivo no `PLANS.md` e use a alternativa mais próxima.

1. **Visual:** o da linha A (Nebula). Leia `celestia_dashboard/DESIGN-NOTES.md` depois do merge. As funções da linha B entram nesse visual.
2. **Um motor só:** `celestia_engine/` na raiz. A cópia `engine/` sai depois que as correções e os testes dela forem portados.
3. **O navegador só fala com `/api/*` do próprio site.** As funções da Vercel falam com o motor.
4. **Busca no motor é assíncrona.** Ela pode levar minutos, e as funções têm `maxDuration` de 30 s. O site cria uma tarefa, consulta o andamento e pode cancelar.
5. **Busca no motor exige login, é pedida num botão e tem cota diária.** Cada busca pode gastar crédito pago. A busca Duffel continua pública e automática.
6. **Motor desligado não derruba o site.** Ele funciona só com Duffel e diz isso.
7. **Malha oficial:** ANAC SIROS para voos que tocam o Brasil. As listas escritas à mão ficam só como reserva identificada, para trechos fora do Brasil.
8. **3D:** `three` com React Three Fiber, carregado sob demanda, com alternativa em SVG.
9. **O motor roda em servidor próprio (VPS)**, porque guarda dados em disco e demora. O site roda na Vercel.

## 5. Arquitetura e contratos

```text
Navegador (React)
   │  mesma origem, sem segredo
   ▼
Funções da Vercel  /api/*
   ├── /api/flights/search, /api/places, /api/offers/:id ──► Duffel, seats.aero   (já existe)
   ├── /api/engine/status | search | multi-city | jobs/:id ──► motor no VPS       (fase 3)
   ├── /api/network  ──► motor, ou retrato versionado da malha                    (fase 4)
   └── /api/fx       ──► PTAX do Banco Central, com cache                         (fase 6)
                                  │ Authorization: Bearer ENGINE_API_KEY
                                  ▼
Motor FastAPI (celestia_engine) ──► páginas públicas, Firecrawl, SerpApi, RapidAPI, ANAC, BCB
```

### 5.1 Motor

`POST /api/search` e `POST /api/search/multi-city` continuam existindo. O formato deles é congelado por testes, com **estas mudanças autorizadas**:

- passam a aceitar `null`: `departureTime`, `arrivalTime`, `arrivalDayOffset`, `durationMin`, `layoverMin`, `taxesBrl`, e nas opções e itinerários `cashBrl` e `effectiveTotalBrl`;
- `scheduleEstimated` passa a ser sempre `false`;
- campos novos em voos e cotações: `fetchedAt` e `sourceUrl`.

Acrescente:

| Rota | Comportamento |
|---|---|
| `POST /api/jobs/search`, `POST /api/jobs/multi-city` | Mesmo corpo das rotas síncronas. Responde `202 { jobId, status }`. |
| `GET /api/jobs/{id}` | `{ jobId, kind, status, progress[], result, error }`. `status`: `queued`, `running`, `done`, `failed`, `cancelled`. `result` tem o formato da rota síncrona. |
| `DELETE /api/jobs/{id}` | Cancela de verdade: encerra as tarefas e as sessões da Firecrawl. Se o cancelamento chegar enquanto a sessão está abrindo, espere o id (`asyncio.shield`) e encerre-a. |
| `GET /api/quota` | `{ used, limit, resetsAt }` da pessoa. |
| `GET /api/network` | Malha atual, com data de geração e fonte (fase 4). |

- **Autenticação** obrigatória fora do modo `CELESTIA_MOCK=1`, com `hmac.compare_digest`. Sem `ENGINE_API_KEY` em modo real, o motor recusa tudo menos `/api/health`. Atrás do nginx toda conexão chega de `127.0.0.1`, então liberar por endereço local não serve.
- **Dono da tarefa.** O site envia `X-Celestia-User`, um HMAC-SHA256 do id do usuário com chave própria (`ENGINE_USER_HMAC_KEY`, só no site). Sem esse cabeçalho, tarefas e cota respondem 400. `jobId` é imprevisível (`secrets.token_urlsafe`). Tarefa de outra pessoa responde 404 em `GET` e `DELETE`, também no modo mock.
- **Cota no motor**, em SQLite no disco dele, porque assim ela é contada junto com a criação da tarefa. `ENGINE_DAILY_QUOTA` buscas por pessoa por dia de São Paulo (padrão 6). Multidestinos custa uma por trecho, até 6. A unidade é reservada ao criar a tarefa e devolvida se ela terminar sem nenhuma chamada externa. A devolução acontece uma vez só por `jobId` e vale para o dia da reserva.
- **Uma tarefa ativa por pessoa.** Sob uma trava por pessoa: verifique fila e cota, reserve, crie e só então cancele a anterior. Se o pedido for recusado, a anterior continua. Há limite de tarefas simultâneas e de fila (429 com `Retry-After`). Tarefas ficam em memória, portanto o uvicorn roda com um processo.
- **Cache de 10 minutos só das ofertas brutas**, por fonte, trecho, data, cabine e passageiros. Nunca reaproveite entre pessoas o resultado montado, que depende do saldo e do programa de cada uma. O horário mostrado é o da coleta original.
- CORS fechado, porque o site chama pelo servidor.
- `progress[]` é estruturado: `{ at, source, step, state }`. O log técnico (`agentLog`) traz mensagem de erro de fornecedor. As funções da Vercel o removem antes de responder, também dentro de `legs[]`.

### 5.2 Site

- `POST /api/engine/search` e `/api/engine/multi-city`: valida com zod, confere o token do Supabase no servidor (`auth.getUser(token)`) e cria a tarefa.
- `GET` e `DELETE /api/engine/jobs/:id`: repassa com a identidade de quem pediu.
- `GET /api/engine/status`: `{ enabled, mock, sources[], quota }`. `sources[]` traz o estado de cada fonte. `quota` só vem com login. Não informa quais chaves existem.
- Em produção (`VERCEL_ENV=production`), motor em modo mock conta como desligado.
- Erros no formato `ApiErrorBody` que já existe, em português, com os códigos novos `login_required`, `quota_exceeded` e `engine_unavailable`.

### 5.3 Um tipo de voo

Una os dois tipos `Flight`. A base é o da linha B (`slices`, `segments`, `currency`, `conditions`). Acrescente o que só o motor traz: tarifa em milhas, estratégia, família tarifária, link de compra e `source { code, label, kind, fetchedAt }`. Horário, duração, validade, bagagem e taxas aceitam `null`. Ordenação, filtros e cartões lidam com `null`: voo sem duração não vence "mais rápido", e o filtro de horário tem a opção "horário não informado".

O mesmo voo vindo de duas fontes (companhia, número, data e cabine iguais) vira um cartão com os dois preços e suas fontes.

O motor recebe só o total de passageiros e trata todos como adultos. Com criança ou bebê, a tela avisa que o preço dele é de adulto.

## 6. Erros conhecidos

Corrija todos, na fase indicada. Cada um precisa de um teste que falhe sem a correção, exceto onde não houver comportamento a testar.

| # | Fase | Onde | Problema | Correção |
|---|---|---|---|---|
| 1 | 5 | `celestia_engine/config.py`, `providers/firecrawl.py` | **Scraping quebrado.** O endereço padrão é `/v1/scrape`, que a Firecrawl desligou em 17/12/2026. Medido: HTTP 410 `ENDPOINT_REMOVED`. | Migrar para `/v2/scrape`. |
| 2 | 5 | `config.py::latam_offers_url` | Medido: `…/ofertas-voos?…` dá "Página não encontrada". | Usar `/br/pt/oferta-voos` (singular), o caminho que a página de promoções da própria LATAM usa nos links. Não testado ao vivo. |
| 3 | 3 | `api.py::_schedule_of` | Inventa partida, chegada e duração a partir de um hash quando a fonte não informa. | `null`. No modo mock, os horários de exemplo passam a vir de `providers/mock.py`, não da API. |
| 4 | 4 | `api.py::_schedule_of` | Calcula duração sem fuso. Medido: GRU 22:05 → LIS 11:30 (+1) dá 805 min. O certo é 625. | Fuso IANA de cada aeroporto. Sem fuso, `null`. Até a fase 4, `null`. |
| 5 | 3 | `api.py::_stops_of`, `_indicative_flight_json` | Inventa escala de 95 ou 90 min e taxas de R$ 0. | `null`. |
| 6 | 3 | `models.py` (`taxes_brl = 0.0`), `firecrawl.py`, `firecrawl_interact.py`, `airline_scraper.py`, `calculator.py::full_miles`, `history.py`, `multicity.py`; no site, `server/miles/calculator.ts` | Taxa desconhecida vira `0` e barateia a emissão em milhas. `history.py` quebra ao formatar `None`. O TypeScript já não calcula o custo nesse caso, mas ainda devolve taxa 0. | `None` e `null`. Sem taxa, não há custo efetivo nem valor do milheiro. Procure todo `or 0.0`. |
| 7 | 1 | `src/App.tsx`, `src/data/flights.ts` (linha A) | Sem motor, `buildFlights` gera voos falsos. | Apagar. Antes, mover a lista `AIRLINES`, que `src/api.ts` importa de lá. |
| 8 | 3 | `components/LiveIntelligence.tsx` | "Confiança" é fixa no código. O minigráfico liga cotações em ordem arbitrária. | Trocar por fatos: quantas fontes responderam, idade do preço. Ordenar por data ou remover o gráfico. |
| 9 | 3 | `api.py::create_app` | API sem autenticação e com CORS `*`. O erro 502 devolve a exceção crua. `/api/status` revela quais chaves existem. | Seção 5.1. |
| 10 | 3 | `src/api.ts::mapEngineOptions` | Chave React duplicada: o `id` não inclui `cabinFinal`. | Incluir. |
| 11 | 6 | `config.py::usd_brl_rate` | Dólar fixo em 5,40, sem IOF. Com a PTAX de 24/12/2026 (5,6779) e IOF de 3,5%, a conta sai 8% abaixo do real. | PTAX e IOF. |
| 12 | 4 | `routes/latam.py`, `gol.py`, `azul.py`, `copa.py` | Malha escrita à mão. Dos 153 pares que tocam o Brasil, 13 não constam na ANAC (ex.: GOL GRU–MIA e GRU–EZE, Copa PTY–REC), e ela cobre 140 dos 766 pares oficiais das quatro. | SIROS. |
| 13 | 5 | `providers/*`, `agents/scrapers.py` | O motor não reconhece página de bloqueio. Ela vira "0 ofertas" e ele insiste, gastando crédito. | Detecção e pausa por fonte. |
| 14 | 5 | `firecrawl_interact.py::open_session`, `firecrawl.py` | Não enviam `location`, e o padrão da Firecrawl é Estados Unidos. | `{"country":"BR","languages":["pt-BR"]}`. |
| 15 | 1 | `tests/test_orchestrator.py` e outros da linha A | Datas fixas de 2026 e 2027 vencem. Uma já venceu (10/09/2026) e derruba 1 teste. | Datas relativas ou relógio congelado em todos. |
| 16 | 1 | `.gitignore` da linha A | `data/` ignora qualquer pasta com esse nome. Arquivo novo em `src/data/` ou `public/data/` some do commit sem aviso. | `/data/`. |
| 17 | 8 | `deploy/hostinger-setup.sh` | Instala Node 20 (fora de suporte) e roda o serviço como root. | Só o motor, usuário próprio, proteções do systemd. |
| 18 | 2 | `celestia_dashboard/package.json` | `engines` aceita Node 20, que a Vercel recusa desde 01/10/2026. `@vercel/node` não é importado e traz avisos de segurança. | `>=22.12` e remover o pacote. |
| 19 | 1 | `index.html` da linha B | Fonte vinda do Google Fonts. | Fontes locais da linha A. Tirar os domínios do Google da CSP e a menção da política de privacidade. |
| 20 | 8 | `index.html`, `sitemap.xml`, `robots.txt` da linha A | Endereço fixo `celest-ia.vercel.app`, mas o projeto escolhido é outro. | Um lugar só para o domínio, com aviso no build se faltar. |
| 21 | 7 | `components/StrategyPanel.tsx` (celular) | A área rolável `.strategy-alternatives` não recebe foco pelo teclado. | `tabIndex` e rótulo. |
| 22 | 3 | `src/App.tsx` (linha B) | Clicar em "Salvar busca" logo após o login pode criar duplicata. | Bloquear enquanto a retomada estiver em curso. |
| 23 | 2 | Vários em Python | `datetime.utcnow()` está obsoleto. | `datetime.now(timezone.utc)`. |
| 24 | 8 | READMEs, `docs/`, `AGENTS.md` | Descrevem um estado que não existe mais. | Reescrever. |

Esta lista é o que foi achado até aqui, não o total. A fase 8 é procurar o resto.

## 7. Fases

Faça na ordem. Cada fase termina com commit e com o portão passando. Use subagentes quando as partes forem independentes (por exemplo, malha e câmbio). Quem revisa não pode ser quem escreveu.

Os comandos estão em bash. No Windows, use WSL ou o equivalente.

### Fase 0. Preparar

1. Leia este arquivo inteiro. Se a saída do terminal for cortada, leia em blocos.
2. **Traga a base, a linha A e o que já foi feito.** Na nuvem, a tarefa pode abrir na `main`, ou numa branch `work` sem remoto e com o histórico cortado. Nesse caso o merge da fase 1 falha com `refusing to merge unrelated histories`. Este bloco serve para qualquer ponto de partida:
   ```bash
   REPO=https://github.com/rogeriomonea-del/Celest.ia-v2-Alpha.git
   CORTE=; [ "$(git rev-parse --is-shallow-repository)" = true ] && CORTE=--unshallow
   git fetch $CORTE "$REPO" '+refs/heads/main:refs/remotes/origin/main' '+refs/heads/codex/*:refs/remotes/origin/codex/*' '+refs/heads/claude/*:refs/remotes/origin/claude/*'
   git merge-base origin/codex/base origin/claude/flight-search-platform-4oy9gs
   ```
   A última linha precisa mostrar `398a7f1…`. Se não mostrar, **pare e avise o Ro**: sem a linha A não há o que unir. É o único bloqueio de ambiente que interrompe o trabalho.
3. **Entre na sua branch.** Se ela já existir, outra tarefa começou o trabalho: leia o `docs/codex/PLANS.md` dela e continue de onde parou.
   ```bash
   V3=codex/celestia-v3
   if git show-ref --verify --quiet "refs/heads/$V3"; then git switch "$V3"
   elif git show-ref --verify --quiet "refs/remotes/origin/$V3"; then git switch --no-track -c "$V3" "origin/$V3"
   else git switch --no-track -c "$V3" origin/codex/base; fi
   ```
4. Se ainda não existir, crie `docs/codex/PLANS.md` com `Progress`, `Surprises & Discoveries`, `Decision Log` e `Outcomes & Retrospective`. Atualize a cada parada. Quem ler só esse arquivo e este precisa conseguir continuar.
5. **Rede necessária:** `github.com`, `registry.npmjs.org`, `pypi.org`, `files.pythonhosted.org`, `cdn.playwright.dev`, `archive.ubuntu.com`, `security.ubuntu.com`, `siros.anac.gov.br`, `olinda.bcb.gov.br`, `www.voegol.com.br`, `www.copaair.com` e `docs.firecrawl.dev`. Com chaves, também `api.firecrawl.dev`, `api.duffel.com`, `*.supabase.co`, `seats.aero`, `serpapi.com` e `*.p.rapidapi.com`. Instale o navegador dos testes com `npx playwright install --with-deps chromium`, que também baixa bibliotecas do Ubuntu. Se o `apt-get update` falhar por um repositório que este projeto não usa, desative-o e repita.
6. Rode o portão e anote os números.

**Portão**
```bash
(cd celestia_dashboard && npm ci && npm run typecheck && npm test && npx vite build)
```
```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt -r engine/requirements.txt && .venv/bin/python -m pytest -q
```

### Fase 1. Unir as duas linhas

`git merge origin/claude/flight-search-platform-4oy9gs` gera **18 conflitos** (medido). Nenhum é em Python.

| Arquivo | Como resolver |
|---|---|
| `.gitignore` | União, com `/data/` ancorado. |
| `README.md`, `celestia_dashboard/README.md` | Provisório da linha B. Reescreva na fase 8. |
| `index.html` | Linha A. |
| `package.json` | União. Gere o `package-lock.json` de novo com `npm install`. |
| `vite.config.ts` | Linha B (testes, página `/privacidade`). **Não** traga o proxy `/api` da linha A. |
| `src/types.ts` | Seção 5.3. |
| `src/data/flights.ts` | Apagar, depois de mover `AIRLINES`. |
| `src/App.tsx` | Estrutura e visual da linha A, comportamento da linha B. Divida em componentes: os dois arquivos somam mais de 1.400 linhas. |
| `AirlineLogo`, `AirportInput`, `FilterSidebar`, `FlightCard`, `Footer`, `Header`, `SearchBar`, `SortTabs` | Visual da A. Da B, preserve logo real da companhia, busca de lugares na Duffel, painel de milhas, menu da conta e, no `Footer`, o link de privacidade. Os testes de componente da B dizem o que não pode sumir. |

Cuidado com o que o Git junta sem avisar:

- `src/api.ts` (A) e `src/lib/api.ts` + `src/shared/api.ts` (B) passam a coexistir. Deixe um cliente só.
- `pytest.ini` tem `pythonpath = . engine`. Depois do merge, o motor da raiz esconde o de `engine/`, e `engine/tests/test_engine_pairing.py` falha ao importar `offer_identity`. É o sinal de que as correções ainda não foram portadas.

**Portar de `engine/celestia_engine/` para `celestia_engine/`** (compare com `diff -ru`):

- `pricing/calculator.py`: milheiro do programa de cada oferta (`milheiro_for`, `default_program`); equilíbrio só contra dinheiro na mesma cabine; saldo só do programa da busca.
- `models.py`: `offer_identity`, `has_placeholder_numbers`, `PurchaseOption.miles_program`. Troque `itinerary_key()` por `offer_identity` em `agents/miles.py`, `agents/orchestrator.py` (lá, no lugar da desambiguação própria de `_audit`), `agents/multicity.py` e `api.py`, inclusive em `_selection_json`. Se faltar um, a seleção de multidestinos deixa de achar o voo.
- `agents/base.py`, `agents/scrapers.py`: orçamento de tempo por subagente; tempo esgotado registrado como falha, distinto de cancelamento externo; uma passagem só quando o endereço não aceita cabine.
- `providers/firecrawl_interact.py`, `providers/firecrawl_scripts.py`: um prazo só, dividido entre os passos, e `retries=1` ao abrir a sessão.
- `agents/flex_scout.py`, `storage/history.py`, `config.py`: calendário dentro do limite de concorrência; histórico vazio devolve `None`; milheiro ≤ 0 gera aviso e usa o padrão.

Preserve da linha A: `agents/multicity.py` e suas configurações, `scrape_hard_cap`, número de adultos no link de compra e a verificação `isascii()` dos códigos IATA.

Depois mova os 7 arquivos de teste de `engine/tests/` para `tests/`, com o `conftest.py` que bloqueia rede (os testes da linha A também passam com ele, medido), apague `engine/`, simplifique o `pytest.ini` e ajuste o CI.

**Atualize o `AGENTS.md` já nesta fase.** Ele chega com o merge, você o lê automaticamente a cada sessão, e hoje ele manda partir do PR 8 e trata o contrato do motor como intocável. Aponte para este arquivo, registre as mudanças autorizadas da seção 5.1 e corrija a contagem de testes.

**Portão:** comandos da fase 0, com o `requirements.txt` da raiz. Os 301 testes do site e os 171 de Python continuam existindo (140 da A mais os 31 de `engine/tests/`; os 5 de `tests/test_scrapers.py` e `tests/test_research_planner.py` são iguais nas duas linhas) e passam. `git grep -n buildFlights -- celestia_dashboard` não acha nada.

### Fase 2. Atualizar versões

Versões testadas juntas em 25/12/2026: `react` e `react-dom` 19.3, `three` 0.188, `@react-three/fiber` 9.8, `zod` 4.6.7 ou mais novo, `vite` 8.4, `@vitejs/plugin-react` 6.4, `vitest` 5.1, `jsdom` 31.3, `lucide-react` 1.96, `@supabase/supabase-js` 2.121, tipos correspondentes, Node ≥ 22.12. Tailwind continua na 3 e TypeScript na 5.6.

- Mude todas no `package.json` e rode um `npm install` só. Em duas etapas dá `ERESOLVE`.
- O fiber 9 exige React 19.
- O que quebra (medido na linha B): o tipo do `ref` em `useClickOutside`; as opções `required_error`, `invalid_type_error` e `errorMap` do zod em `src/shared/api.ts`, que viram `error`; `defaultErrorMap` em `server/http.ts`; e 14 testes que conferem mensagens em português. **As mensagens em português são o comportamento certo.** Mude o código, não os testes.

**Portão:** tudo verde, `npm audit` sem aviso grave ou crítico (medido: chega a zero sem `@vercel/node`).

### Fase 3. Ligar o motor ao site

1. Corrija primeiro os itens 3, 5, 6, 8, 9, 10 e 22 da seção 6. Ligar antes disso levaria número inventado para a tela.
2. Implemente as seções 5.1, 5.2 e 5.3, menos `/api/network` e `/api/fx`, que ficam para as fases 4 e 6.
3. **Desenvolvimento local:** hoje `/api` só roda com `vercel dev`. Crie um plugin do Vite que monte `api/**` com a mesma assinatura Web no `dev` e no `preview`, para que o desenvolvimento e os testes de ponta a ponta sobre o build rodem sem a Vercel. O código do plugin não pode ir para `dist/`.
4. **Tela.** A busca Duffel sai na hora, para todos. Com login e motor ligado, os resultados trazem o botão **"Buscar também nas companhias"** com a cota restante. Os achados do motor entram na lista sem apagar os da Duffel e sem fazer a página pular. Mostre etapas reais (`progress[]`) e um botão de cancelar. Sem login, o botão convida a entrar e explica o motivo.
5. **Multidestinos:** a Duffel busca cada trecho em separado, para todos, e o motor complementa. **Datas flexíveis** dependem do motor: sem ele, a opção aparece desativada com o motivo.
6. Consulte o andamento com intervalo crescente, pare quando a aba estiver oculta e retome na volta. Busca nova cancela a anterior nos dois lados.
7. Um `.env.example` para cada lado, com todas as variáveis.

**Portão:** Playwright com o motor em `CELESTIA_MOCK=1` e dois simuladores locais, um do Supabase (usuário e buscas salvas) e um da Duffel (use as respostas de `server/__fixtures__`). O endereço da Duffel é fixo em `server/duffel.ts`: aceite `DUFFEL_BASE_URL` só fora de produção. Cubra: Duffel e motor na mesma lista, sem login, cota esgotada, motor fora do ar, cancelamento, multidestinos, e tarefa de outra pessoa respondendo 404. Um teste faz o build com valores sentinela em todas as variáveis de servidor e confirma que nenhum aparece em `dist/`.

### Fase 4. Malha aérea real

**Fonte:** SIROS, da ANAC, atualizado todo dia, licença Creative Commons Atribuição (cite a ANAC na tela).

- Voos: `https://siros.anac.gov.br/siros/registros/registros/registros.csv` (26 MB, 70 mil linhas)
- Aeródromos: `https://siros.anac.gov.br/siros/registros/aerodromo/aerodromos.csv`
- Companhias: `https://siros.anac.gov.br/siros/registros/cia/cias.csv`

**Formato (medido):** UTF-8 com BOM, separador `;`, linhas CRLF. No arquivo de voos **a primeira linha é um aviso** e o cabeçalho está na segunda. A coluna de destino é `Cód Destino`, sem ponto, e a de origem é `Cód. Origem`, com ponto. `Seg`…`Dom` trazem o número do dia ou `0`. Início e fim de operação são AAAA-MM-DD. Coordenadas usam vírgula decimal. IATA ausente aparece como `...`.

**Tudo está em UTC, inclusive a data e o dia da semana** (medido: só assim a ida e a volta do mesmo avião se encaixam). O LATAM 8148 sai de Guarulhos às 22:40 e aparece no dia seguinte à 01:40. Converta a partida para o fuso da origem antes de comparar com o dia que a pessoa escolheu.

**Regras:**

- Só `Tipo Serviço == "REGULAR DE PASSAGEIROS"`.
- Voos por semana, em datas UTC: agrupe pelo código ICAO bruto (`Cód. Empresa`), origem e destino. Para cada um dos 7 dias a partir da data, conte os distintos por (`Nº Voo`, data, `Horário Partida`) com início ≤ dia ≤ fim e coluna do dia diferente de `0`. Some `Quant. Assentos` uma vez por voo.
- Só depois converta para a companhia que vende: as empresas do grupo LATAM vendem como `LA`, embora a tabela traga `TAM`→`JJ`, `LPE`→`LP` e `LAP`→`PZ`. `ACN` (Azul Conecta, `2F` na tabela) vende como `AD`; o campo `Codeshare` mostra isso (`AZU/5854 início: … fim: …`).
- Duração programada: mediana de chegada menos partida, módulo 24 h, sobre os voos distintos da semana. É dado oficial e serve para conferir o que o scraping traz.
- Fuso IANA: calcule pelas coordenadas com `timezonefinder` **no script que gera o retrato**, não em produção. Faça isso para todos os aeródromos com IATA do arquivo (5.771 no mundo, medido), porque as conexões passam por aeroportos fora da malha. A tabela completa fica no motor; o site recebe só os aeroportos da malha.
- Distância por haversine com raio 6.371,0088 km. GRU–LIS dá 7.935 km.

**Entregue:** o módulo do motor com download condicional (`ETag`), leitura em fluxo e atualização diária; um retrato versionado para o site abrir sem depender da ANAC (no protótipo, 56 kB, ou 15 kB com gzip); `GET /api/network`; e o planejador usando a malha. Se a companhia não opera o trecho naquele dia, o motor não gasta crédito com ela. Conexões saem de dois trechos reais da mesma companhia.

O retrato fica dentro de `celestia_dashboard/`, porque as funções da Vercel não enxergam o resto do repositório. JSON importado em função Node exige `with { type: 'json' }`.

**Limite honesto:** o SIROS cobre voos que tocam o Brasil. Para o resto do mundo, use trechos observados em ofertas reais, com fonte e data, e as listas antigas só como reserva identificada. Não use o `routes.dat` do OpenFlights: está abandonado há anos.

**Portão:** seu leitor reproduz `malha-esperada.json` e `malha-dia-local.json` a partir da amostra congelada. Exemplo, semana de 15/01/2027: GRU→LIS com LATAM 14 voos e 4.669 assentos, TAP 18 e 5.148; CGH→SDU com GOL 152, LATAM 128, Azul 62 e duração de 60 min. O arquivo inteiro de 25/12/2026 dava 1.700 rotas por companhia, 1.221 pares, 45 companhias e 204 aeroportos. Esses totais mudam todo dia, então não os fixe em teste.

### Fase 5. Scraping real

**O que respondeu em 25/12/2026**, com uma requisição simples por página, sem chave e sem navegador:

| Fonte | Medido | Decisão |
|---|---|---|
| GOL, tarifas da rota: `https://www.voegol.com.br/br/voos-de-sao-paulo-para-salvador` | HTTP 200, 35 tarifas com preço, data e "visto há 4 minutos". O `robots.txt` libera | **Implementar primeiro** |
| Copa, tarifas da rota: `https://www.copaair.com/pt-br/voos-de-sao-paulo-para-cidade-do-panama-pa` | HTTP 200, 5 tarifas. O `robots.txt` respondeu 401 | **Implementar primeiro** |
| Azul, tarifas da rota | HTTP 403 | Bloqueada |
| LATAM | Conexão recusada. Pela Firecrawl, o endereço do motor deu 404 | Bloqueada, até o `smoke` provar o contrário |
| GOL, busca em `b2c.voegol.com.br` (é o endereço que o motor usa hoje) | Abre e responde "Não foi possível processar sua busca" | Desligar |
| Copa, busca de voos | Desafio anti-robô | Bloqueada |

O produto precisa ser bom mesmo quando só a Duffel responder.

**1. Leitor das páginas públicas de tarifa** (`providers/tarifas_publicas.py`, só com `httpx`). Os dados estão em `<script id="__NEXT_DATA__" type="application/json">`, dentro de `props.pageProps.apolloState.data`. Percorra o JSON e junte todo objeto com `__typename` igual a `Fare`. Campos: `originAirportCode`, `destinationAirportCode`, `departureDate`, `returnDate` (vazio = só ida), `flightType`, `totalPrice`, `currencyCode`, `travelClass`, `priceLastSeen { value, unit }`, `redemption`.

- Em `ROUND_TRIP`, `totalPrice` é ida e volta. Nunca compare com só ida.
- O código pode ser de cidade (`SAO`, `RIO`). Vale para a cidade, não para um aeroporto.
- `visto_em` = hora da leitura menos `priceLastSeen` (`unit` vem no singular ou no plural: `day`, `hours`). Descarte a tarifa com esse campo nulo ou ausente, como as de destaque da página, e a que tiver `redemption` preenchido.
- Número de voo e horários vêm nulos. É **preço de referência por data**, não oferta. Entra como `FareQuote` no pré-filtro (`PriceScoutAgent._sources`) e na tela como "Referência: R$ 612 em 10/02, vista há 18 min no site da GOL", com link. Não entra na lista de voos nem serve de `P` na conta do milheiro.
- O endereço usa o nome da cidade e nem sempre é previsível (`cidade-do-panama-pa`). Monte o índice com as listas públicas de rotas: `https://www.voegol.com.br/br/sitemap/voos-cidade-para-cidade/page-1` e `https://www.copaair.com/pt-br/sitemap/voos-de-cidade-para-cidade/page-1`. Elas incluem rotas que a companhia não voa, então cruze com a malha.
- Uma requisição por vez em cada site, cache de 30 min por página, `User-Agent` que identifica o Celest.ia, e respeito ao `robots.txt`. Se ele responder 4xx, conta como ausente (RFC 9309), que é o caso da Copa; o `urllib.robotparser` faz o contrário com 401 e 403. Se a própria página recusar, a fonte fica bloqueada.

**2. Firecrawl v2**, para quem tiver chave. `POST /v2/scrape` com `formats: ["markdown", {"type":"json","schema":…,"prompt":…}]` e proxy `basic`. `jsonOptions` não existe mais. Resultado em `data.json`, custo em `data.metadata.creditsUsed` e o status da página raspada em `data.metadata.statusCode`: **HTTP 200 da API não significa que a página abriu**. A sessão interativa é `POST /v2/scrape/{scrapeId}/interact`, e `DELETE` no mesmo caminho a encerra. Confirme os campos na documentação antes de codar.

**3. Extração conferida.** O esquema pede preço, moeda, taxas, horários, escalas, família tarifária e bagagem, com `null` quando não estiver visível. O prompt de extração proíbe calcular ou deduzir. Depois, **cada preço extraído precisa aparecer no `markdown` da mesma página**. O que não aparecer é descartado e contado.

**4. Bloqueio.** Reconheça CAPTCHA, "Access Denied", página de erro e status ≥ 400. A fonte fica "bloqueada" e pausada por um tempo que dobra a cada repetição. A tela mostra o estado por fonte.

**5. Controle.** `ENGINE_SOURCES` lista as fontes ligadas. Sem ela, vale o comportamento atual (fonte com chave liga sozinha), e as páginas públicas de GOL e Copa ficam desligadas até serem listadas. Limite de créditos por busca e por dia, contados pelo que a API informa, porque uma pessoa pode criar várias contas.

**6. Proveniência.** Todo preço leva fonte, endereço e horário. Oferta com mais de 30 minutos aparece como "pode ter mudado". Playwright local continua como última opção, desligado no servidor por padrão.

**7. Validação ao vivo:** `python -m celestia_engine smoke --origem GRU --destino SSA --data AAAA-MM-DD --fontes gol_tarifas,copa_tarifas` chama cada fonte pedida, imprime uma tabela (fonte, estado, tarifas, menor preço, créditos, segundos) e grava a evidência, sem segredos, em `docs/validacao/`. Fica fora do CI.

**Portão:** seu leitor reproduz `tarifa-publica-esperado.json`. Testes com respostas gravadas para sucesso, página vazia, bloqueio, 410, preço ausente do texto, moeda estrangeira e estouro de crédito. Rode o `smoke` uma vez em GOL (GRU–SSA) e Copa (GRU–PTY), que não precisam de chave, e nas fontes com chave no ambiente. As outras ficam "não validadas ao vivo".

### Fase 6. Cálculos reais

**Câmbio.** PTAX do Banco Central, sem chave:

```text
https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)?@moeda='USD'&@dataInicial='12-15-2026'&@dataFinalCotacao='12-25-2026'&$filter=tipoBoletim eq 'Fechamento'&$orderby=dataHoraCotacao desc&$format=json
```

Codifique espaços e aspas na URL. Datas em MM-DD-AAAA. Feriado e moeda inexistente respondem 200 com lista vazia, então busque uma janela e use a cotação mais recente. Use `cotacaoVenda`. Só há AUD, CAD, CHF, DKK, EUR, GBP, JPY, NOK, SEK e USD. Outra moeda fica sem conversão.

`preço em BRL = valor × PTAX venda × (1 + spread) × (1 + IOF)`

IOF de 3,5% em compra internacional no cartão (Decreto 6.306/2007, art. 15-B, com redação de 2025), em configuração com data. Spread padrão 0, ajustável pela pessoa e sempre escrito na tela. Todo valor convertido leva "estimativa" e a data da cotação. Exemplo: US$ 100,00 na PTAX de 24/12/2026 (5,6779) = **R$ 587,66**.

**Milheiro.** É o método do Ro. Por passageiro, em reais, com arredondamento só na exibição:

```text
P  = menor preço realmente comprável do mesmo produto, na mesma cabine
P' = P + (malas incluídas no resgate − malas no dinheiro) × preço da mala
       ± valor da flexibilidade (soma se só o resgate é reembolsável, subtrai se só o dinheiro é)
       − (milhas que a compra em dinheiro renderia ÷ 1000) × piso
C  = tudo que sai do bolso no resgate (taxas, encargos, IOF)
M  = milhas do resgate

valor do milheiro = (P' − C) ÷ (M ÷ 1000)
ganho absoluto    = (P' − C) − piso × (M ÷ 1000)
```

- **`piso`** é quanto custa repor 1.000 milhas. Vem do valor que a pessoa digita em Milhas (já existe em `src/features/miles`). Se ela não digitou, use o padrão do programa em `src/shared/miles.ts` (29, 22, 24 e 34), que não tem fonte registrada: mostre como "valor de referência, ajuste para o seu". Programa sem padrão não recebe veredito. A tela sempre diz qual piso usou.
- Veredito: "indiferente" se a diferença entre valor e piso for de até 2% do piso; senão "resgatar" ou "pagar em dinheiro".
- Mostre sempre os dois números. Um milheiro alto com poucas milhas pode valer quase nada em reais.
- Cabines diferentes não se comparam: devolva erro, não número.
- Avise quando `C ≥ P'` e quando o resgate usar menos de 50 mil milhas.
- O `breakeven` atual é travado em zero (`max(0, …)`). O valor do milheiro **não**: negativo é informação.

| M | C | P | Extras | Piso | Milheiro | Ganho | Veredito |
|---|---|---|---|---|---|---|---|
| 60.000 | 180 | 3.500 | nenhum | 22 | 55,33 | 2.000,00 | resgatar |
| 120.000 | 310 | 6.480 (executiva) | +2 malas a 180, flexibilidade 250, 9.600 milhas não acumuladas | 24,50 | 54,54 | 3.604,80 | resgatar |

**Resto da conta:** preço por pessoa e total do grupo; ida e volta; multidestinos somando trechos separados, com aviso de que são reservas independentes; duração com fuso; dia de chegada, que pode ser o anterior.

**Portão:** existe código em Python e em TypeScript para as mesmas contas. Os dois leem `milheiro.json`, `cambio.json` e `duracoes.json` e dão o mesmo resultado. Testes de propriedade: mais taxa nunca aumenta o valor do milheiro; sem extras, dobrar milhas, taxas e preço mantém o milheiro e dobra o ganho.

### Fase 7. Globo 3D e acabamento

**Globo na abertura do site** (substitui `NebulaGlobe.tsx`, que coloca os aeroportos numa faixa fixa em vez de usar coordenadas):

- Esfera com contorno real dos continentes (`world-atlas/land-110m.json`, 55 kB) e aeroportos nas coordenadas da malha.
- Escolhida a origem, saem arcos de círculo máximo para os destinos reais. Espessura ou brilho segue a frequência semanal. Filtro por companhia.
- Tocar num aeroporto mostra nome, destinos e frequência, e permite usá-lo como origem ou destino.
- Durante a busca, um avião percorre a rota. Ao escolher um voo, o globo mostra o itinerário com as escalas reais.
- A luz vem da posição do Sol na hora atual, então o lado noturno é o verdadeiro.
- Câmera inclinada e arcos com altura. No protótipo, GRU–LIS visto de frente parecia uma linha reta.

**Movimento no resto do site:** profundidade 3D em CSS no cartão de embarque do melhor voo, transição entre lista e detalhe, entrada em sequência dos resultados. Discreto e abaixo de 300 ms. Atualize as `DESIGN-NOTES.md`, que hoje limitam movimento a brilho e deslocamento.

**Condições técnicas:**

- `three` e o globo num pacote separado, carregado quando a área estiver visível e o navegador ocioso. Medido no protótipo: 245 kB com gzip, sem violar a CSP atual.
- Resolução limitada a 1,75× a densidade da tela. Pausa fora da tela e com a aba oculta. Libere geometrias e texturas ao desmontar. `THREE.Clock` está obsoleto; use `THREE.Timer`.
- Preferência "Animação 3D: automática, ligada, desligada", salva no navegador.
- No automático, use SVG com as mesmas coordenadas quando houver `prefers-reduced-motion`, falta de WebGL, perda de contexto ou renderizador por software. **`failIfMajorPerformanceCaveat` não detecta o SwiftShader** (medido no Chromium sem tela): confira o nome do renderizador. No teste de ponta a ponta, use "ligada", que força o 3D.
- O globo é um reforço. Tudo que ele faz também pode ser feito pelo formulário e por uma lista de destinos em texto. O `canvas` fica fora da ordem de foco.

**Acabamento:** revise cada estado em 360, 390, 768, 1024 e 1440 px: inicial, carregando, resultados, vazio, erro, motor desligado, sem login, cota esgotada, detalhe e menus. **Tire capturas, olhe para elas no tamanho real e conserte o que estiver feio, cortado, desalinhado ou vazio.** Textos em português correto e direto, sem jargão de motor ("subagente", "scrape", "pré-filtro") na tela.

**Portão:** seção 8.

### Fase 8. Caçar erros e entregar

1. Revise o diff completo contra `origin/main` como se fosse de outra pessoa, por área: segurança, dinheiro e datas, concorrência e cancelamento, acessibilidade, desempenho, textos. Se puder, use um subagente por área, sem lhe contar o que você acha que está certo.
2. Tente quebrar: clique duplo, voltar e avançar do navegador, rede lenta, motor morrendo no meio, ano bissexto, virada de ano, voo que cruza a linha de data, 9 passageiros, aeroporto sem fuso, nome com acento.
3. Corrija tudo que for confirmado, com teste. O que não for corrigido vai para o relatório, com o motivo.
4. Revise o `AGENTS.md` (menos de 32 KiB) e reescreva os READMEs e o `docs/go-live-plan.md`.
5. Escreva `docs/operacao.md` para quem não programa: contas a criar, variáveis de cada lado, instalação do motor no VPS com subdomínio próprio, migrações do Supabase, como rodar o `smoke`, como ligar e desligar uma fonte, como trocar uma chave.
6. Ajuste o `deploy/hostinger-setup.sh` para instalar só o motor, com nginx e HTTPS no subdomínio. Ele gera a `ENGINE_API_KEY` na primeira vez e diz onde colá-la.

## 8. Portões de qualidade finais

Crie um comando que rode tudo (`npm run verify` no site e um equivalente em Python) e use o mesmo no CI.

| Verificação | Limite |
|---|---|
| Tipos, testes do site, testes Python, build | 100% verdes, nenhum pulado |
| Ponta a ponta (Playwright, sobre o build de produção) | fluxos da fase 3, mais globo em 3D e em SVG |
| axe em todos os estados, celular e computador | 0 violação |
| Lighthouse celular | desempenho ≥ 90, acessibilidade 100, boas práticas ≥ 95, SEO 100 |
| Erros no console e violações de CSP | 0 |
| Rolagem horizontal entre 360 e 1440 px | nenhuma |
| `npm audit` | 0 grave ou crítico |
| JS inicial / pacote 3D (gzip) | ≤ 160 kB / ≤ 260 kB |
| Segredos no build e no histórico novo | 0 |

Ponto de partida medido: JS inicial de 85 kB; Lighthouse 100/100/96/100 na linha B e 96/100/96/100 na A.

**Amostras com resultado conhecido, em `docs/codex/fixtures/`.** Os testes leem direto dessa pasta. Não altere os arquivos.

| Arquivo | Prova | Linguagem |
|---|---|---|
| `siros-amostra.csv`, `aerodromos-amostra.csv` → `malha-esperada.json` | leitura do SIROS e contagem semanal | Python |
| `malha-dia-local.json` | conversão de UTC para o dia local | Python |
| `tarifa-publica.html` → `tarifa-publica-esperado.json` | leitor de tarifas (estrutura real, valores fictícios) | Python |
| `milheiro.json`, `cambio.json`, `duracoes.json` | contas | Python e TypeScript |
| `ptax-usd.json`, `ptax-feriado.json` | leitura da PTAX, com e sem cotação | quem chamar a PTAX |

Origem: `siros-amostra.csv` e `aerodromos-amostra.csv` são recortes do [Registro de serviços aéreos da ANAC](https://dados.gov.br/dados/conjuntos-dados/voos-e-operacoes-aereas-registro-de-servicos-aereos) (SIROS), licença Creative Commons Atribuição, baixados em 25/12/2026. As malhas esperadas foram calculadas a partir deles. `ptax-usd.json` e `ptax-feriado.json` são respostas da [API PTAX do Banco Central](https://dadosabertos.bcb.gov.br/dataset/dolar-americano-usd-todos-os-boletins-diarios), licença [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). As outras amostras foram criadas para este projeto.

## 9. Definição de pronto

- [ ] Há um motor, um cliente HTTP e um tipo de voo. `engine/` e `src/data/flights.ts` não existem mais.
- [ ] Com simuladores, uma busca logada mostra Duffel e motor na mesma lista, com andamento real, cota e cancelamento. Se houver chaves, o mesmo ao vivo.
- [ ] Com o motor desligado, o site funciona e avisa. Nenhum voo de demonstração aparece.
- [ ] Todo preço mostra fonte e horário. Todo valor desconhecido aparece como "não informado".
- [ ] A malha vem da ANAC, reproduz as amostras, alimenta o motor e aparece no globo e em lista.
- [ ] O `smoke` leu tarifas reais de GOL e Copa ao vivo, com a evidência em `docs/validacao/`.
- [ ] O Firecrawl usa a v2, confere preços contra o texto da página, reconhece bloqueio e respeita limite de crédito.
- [ ] Câmbio, IOF, milheiro e durações batem com as amostras em Python e em TypeScript.
- [ ] O globo 3D usa coordenadas reais e tem alternativa em SVG testada.
- [ ] Os 24 erros da seção 6 estão corrigidos, cada um com teste ou com a razão de não ter.
- [ ] Todos os portões da seção 8 passam num clone limpo.
- [ ] `docs/operacao.md`, `AGENTS.md` e READMEs descrevem o que existe.

Item que só não fecha por falta de chave ou por bloqueio do ambiente fica marcado "não validado ao vivo", com o comando e o erro, e conta como concluído. Todo o resto precisa estar fechado. Se o navegador não rodar, a primeira linha do relatório diz que o visual não foi conferido na tela.

## 10. Relatório final

Escreva `docs/codex/RELATORIO.md` e responda com um resumo, em português e nesta ordem:

1. O que funciona agora, em até 5 linhas.
2. Tabela dos portões: comando, resultado, data.
3. Erros encontrados além da seção 6: onde, causa, correção, teste.
4. O que **não** foi validado ao vivo e o que falta para validar.
5. Decisões que você tomou e como desfazer cada uma.
6. O que depende do Ro.

**Já se sabe que depende do Ro.** Não invente valor, não espere por isso, só liste:

- e-mail de contato na política de privacidade (hoje `[PREENCHER: e-mail de contato]`);
- domínio do site e subdomínio do motor;
- chaves de Duffel, Supabase, Firecrawl, SerpApi ou RapidAPI e seats.aero (o uso comercial do seats.aero exige acordo com eles);
- ligar em produção a leitura de GOL e Copa, depois de avaliar os termos de uso de cada site;
- cota diária, limite de créditos e o piso padrão de cada programa de milhas.

---

**Lembrete da tarefa.** Una as duas linhas, ligue o motor ao site, traga malha, preços e contas reais, ponha o globo 3D e entregue com os erros caçados e corrigidos. Trabalhe fase por fase, com portão e commit em cada uma. Não invente número, não exponha segredo, não enfraqueça teste, não mescle na `main` e não diga que validou o que não rodou. Só pare quando a seção 9 estiver completa e o relatório escrito.
