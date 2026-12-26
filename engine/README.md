# celestia_engine — motor de pesquisa multi-agente

Motor Python privado do Celest.ia. O site recebe os pedidos do navegador e
consulta o motor pela rede interna do Coolify no VPS da Hostinger.

## O que é

Um orquestrador de agentes para pesquisa de passagens:

- **Pré-filtro por metasearch** — cota os candidatos (rota × data) em fontes
  baratas (Google Flights via SerpApi/RapidAPI, Skyscanner) e só leva os mais
  baratos para a etapa cara.
- **Scraping das companhias** — Copa, LATAM, GOL e Azul via Firecrawl
  (Interact e scrape estático) ou Playwright local, com ordem de estratégias
  aprendida a partir do desempenho gravado em CSV.
- **Estratégia de milhas** — custo efetivo (dinheiro + milhas × milheiro do
  programa da oferta), milheiro de equilíbrio por cabine, saldo insuficiente.

## Status

- O site consulta o motor para [referências de preço](../docs/comparacao-de-voos.md)
  e [voos e hotéis](../docs/voos-e-hoteis.md). Configure a mesma `ENGINE_API_KEY`
  no motor e no servidor do site. A autenticação vale inclusive durante os
  testes se a chave estiver configurada. A saúde dispensa autenticação.
  Cada consulta requer fontes explícitas em `ENGINE_SOURCES`.
  A busca normal da Duffel continua independente.
- **Desligado por padrão.** Sem chaves no ambiente nenhuma API paga é chamada
  e nada é raspado: o scraping só roda com `FIRECRAWL_API_KEY` definida ou com
  o extra Playwright instalado, e `SCRAPE_STRATEGIES` controla quais
  estratégias valem (vazio = nenhuma).
- Fora da imagem, os dados locais vão para `engine/data/`, ignorado pelo git.

## Imagem do motor no VPS

Use o [Dockerfile da raiz](../Dockerfile) com contexto na raiz do repositório.
Mantenha o nome interno `celestia-motor`, sem domínio nem porta publicada.
O site acessa `http://celestia-motor:8000`. Configure as chaves apenas na execução.

Monte um volume persistente em `/dados`, gravável pelo usuário do motor (UID 10001).
A imagem testa a escrita antes de iniciar e, em modo real, recusa diretório sem
montagem. O volume guarda as cotas SQLite, histórico, desempenho e malha. Use uma
única réplica e um único processo. Os resultados temporários ficam em memória e
as tarefas em curso são canceladas ao encerrar o motor.

O contêiner usa `GET /api/health` para verificar o processo. O site consulta
`GET /api/status` com chave, sem acionar serviços externos. `GET /api/quota`
exige também o identificador pseudônimo enviado pelo site em `X-Celestia-User`.
A cota reinicia à meia-noite de São Paulo. Na imagem, `CELESTIA_MOCK=1` exige
`APP_ENV=test`. Nesse modo, uma busca de referências testa a persistência da
cota sem usar os provedores, e o resultado fica vazio.

## Como rodar (modo mock, offline)

```bash
cd engine
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
CELESTIA_MOCK=1 python -m celestia_engine search GRU LIS --depart 2030-03-10
```

API HTTP local (mock): `CELESTIA_MOCK=1 python -m celestia_engine serve`.
Scraping local opcional: `pip install -r requirements-scrapers.txt && playwright install chromium`.
Variáveis disponíveis: `.env.example` (copie para `engine/.env`).

## Testes

Na raiz do repositório: `pytest -q` (roda os testes da raiz e `engine/tests`,
sem acesso à rede).

## Aviso legal

Raspar sites de companhias aéreas e o Google Flights viola os Termos de Uso
desses serviços. Habilitar o scraping (chaves, estratégias ou Playwright) é
decisão e responsabilidade do dono do projeto.
