# Celest.ia

Plataforma de pesquisa de voos, milhas e hospedagem. O código é versionado no [Celest.ia-v2-Alpha](https://github.com/rogeriomonea-del/Celest.ia-v2-Alpha). O ambiente de produção previsto para esta branch é o **VPS da Hostinger com Coolify**.

## Aplicações no VPS

| Aplicação | Diretório base | Porta interna | Volume | Acesso |
| --- | --- | --- | --- | --- |
| Site e API Node 24 | [celestia_dashboard](celestia_dashboard/Dockerfile) | 3000 | `/assets` | HTTPS pelo proxy do Coolify |
| Motor FastAPI | [Raiz do repositório](Dockerfile) | 8000 | `/dados` | Somente pela rede interna, como `celestia-motor` |

Consulte o **[guia de operação](docs/operacao.md)** para configurar as duas aplicações, separar as chaves, validar o serviço e voltar de versão. A branch de integração é `codex/celestia-v3`. O CI testa o código e as imagens sem publicar no servidor. Os dois arquivos `vercel.json` apenas desabilitam a publicação automática pela integração antiga.

- A busca pública usa Duffel. O módulo de milhas aceita custo do milheiro e consultas opcionais à seats.aero.
- A conta e as buscas salvas usam Supabase Auth e Postgres externos, com login Google ou Apple e acesso por usuário. As [migrações](celestia_dashboard/supabase/migrations) ficam neste repositório.
- O próprio site atende `/api/*`. O servidor valida a sessão antes de solicitar [referências de tarifas](docs/comparacao-de-voos.md) ou [voos e hotéis ao vivo](docs/voos-e-hoteis.md) ao [motor privado](engine/README.md). O motor consulta as fontes autorizadas, entre elas a API do Firecrawl.
- Se o motor estiver indisponível, a busca principal continua independente. A compra e a emissão ficam fora do site.

## Desenvolvimento e testes

Use Node 24 e Python 3.12. Os arquivos de exemplo [do site](celestia_dashboard/.env.example) e [do motor](engine/.env.example) listam as variáveis de ambiente. Guarde os valores reais fora do Git.

```sh
cd celestia_dashboard
npm ci
npm run dev
```

O Vite em desenvolvimento e na prévia compartilha o roteador de API com o servidor Node. Para um motor de desenvolvimento na mesma máquina, use `ENGINE_URL=http://127.0.0.1:8000` no site durante `npm run dev`. Na imagem de produção, o destino permitido é `http://celestia-motor:8000`.

Execute os testes a partir da raiz do repositório.

```sh
(cd celestia_dashboard && npm ci && npm test && npm run build)
python -m pip install -r requirements-dev.txt -r engine/requirements.txt
python -m pytest -q
bash .github/scripts/test-images.sh
```

O último comando requer Docker e cria uma rede e volumes descartáveis. Usa credenciais de teste, sem efetuar compras ou consultar tarifas externas. Os protótipos `research_planner.py` e `scrapers.py` da raiz ficam fora das imagens.

O [registro de decisões](docs/codex/PLANS.md) separa o trabalho de hospedagem das demais fases do projeto.
