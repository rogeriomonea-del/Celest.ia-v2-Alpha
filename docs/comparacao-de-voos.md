# Como o Celest.ia compara voos e tarifas

**Revisão de 25 de dezembro de 2026** · Implementação sobre `codex/base`, commit `358cc7d`. Escopo restrito à busca, às fontes de tarifa e à comparação de datas. A integração dos demais módulos da v3 segue independente.

Para a consulta do grupo inteiro e de hospedagens, veja [Voos e hotéis ao vivo](voos-e-hoteis.md). A referência de ida individual descrita aqui permanece separada.

## O que o viajante vê

Depois da primeira busca, o painel **Comparar datas e consultar outros sites** funciona inclusive quando o serviço principal falha. Um clique em outra data refaz a consulta da Duffel e desloca ida e volta pelo mesmo número de dias. Há três opções anteriores e três posteriores. O painel mostra o menor total do grupo entre as ofertas recebidas para cada data, antes dos filtros. O destaque de menor preço exige pelo menos duas datas na mesma moeda.

O histórico é local à aba, com até 21 resumos. Cada valor sai da comparação ao vencer a oferta ou após 30 minutos, o que ocorrer primeiro. Uma troca de cabine, rota, composição do grupo ou tipo de viagem separa os resultados. Respostas de teste, sem validade ou com moedas misturadas não alimentam esse histórico.

A consulta opcional **Referências da ida · 1 adulto** usa a mesma data e cabine da partida. Fica separada das opções de compra, da comparação de totais da viagem e das contas de milhas. Essa diferença importa em uma ida e volta para duas pessoas. Uma referência da ida individual não é o total da reserva e não deve ser multiplicada para estimar a volta.

## Fontes e decisões de produto

| Fonte | O que oferece | Uso nesta entrega |
| --- | --- | --- |
| Duffel | Ofertas para as datas, cabine e grupo informados | Busca principal já existente. Alimenta a comparação entre datas. |
| Firecrawl Alexandria · Google Flights | Pesquisa estruturada por rota, data, passageiros, cabine, escalas, alianças e conexões | Nova fonte opcional `google_flights`. Menor preço elegível de uma amostra da primeira página, em BRL. Exige correspondência de cabine em todos os segmentos e continuidade entre aeroportos. |
| Firecrawl Scrape v2 | Leitura da página pública e extração estruturada | Adaptadores para Copa, GOL, LATAM e Azul. A leitura depende da disponibilidade e da autorização de cada fonte. Sem garantias de cobertura. |
| Skyscanner Indicative | Preços históricos por data, para um adulto em econômica, com até quatro dias de defasagem | Adaptador de parceiro corrigido. Consulta opcional e identificação visual da fonte. Em executiva ou econômica premium, a referência de econômica fica de fora. |
| Skyscanner por data | No aplicativo do ChatGPT, busca por cabine e ordenação por conveniência, preço ou duração | O site abre a busca externa por clique. O calendário só aparece para um adulto em econômica. O serviço Live Prices de parceiros não foi ativado. |
| eDreams | Até 15 itinerários por consulta no aplicativo, tarifa comum e Prime, preços por pessoa e do grupo, aeroportos efetivos e moeda | Link para o site e cópia do resumo da viagem. O aplicativo não expõe seletor de cabine nem informa franquia de bagagem. Não há consumo automático da tarifa nem suposição de assinatura. |

**Por que deixar eDreams separada.** No teste, o mercado solicitado foi pt-BR e o retorno usou EUR. Para uma integração futura, guardar sempre moeda original, preço total e individual, aeroportos efetivos, indicação de troca de aeroporto e condição de assinatura. Só comparar a mesma modalidade, cabine, grupo e itinerário. A empresa documenta a integração com ChatGPT e a afiliação. Não foi identificado um contrato público de busca que permita ao Celest.ia consumir as respostas do aplicativo. Links de sessão, códigos de rastreamento de terceiros e identificadores de reserva não são reutilizáveis.

## Catálogo de aviação do Firecrawl

O levantamento foi feito pelo catálogo Alexandria. As capacidades variam por conta, região e versão. O único provedor deste quadro ligado à nova rota nesta entrega é **flights-google-com**.

| Provedor e capacidades | Aplicação | Limite ou decisão |
| --- | --- | --- |
| `flights-google-com` · `flights/search_flights`, `flights/suggest_places` | Preços em dinheiro, busca de locais, escolha da conexão e conferência de cabine | Só ida ativável. Para ida e volta, o primeiro resultado é um preço inicial. Uma segunda consulta com a ida escolhida precisa confirmar `round_trip_total`. Não somar duas referências. |
| `fiber-ai` · `flights/search`, `flights/deals`, `flights/booking-options` | Multidestinos, datas em aberto, escalas, emissões e opções de reserva | Candidato para cobertura adicional. O catálogo indicava 20 créditos Firecrawl por `flights/search` nesta revisão. Conferir custo e cobertura antes de habilitar. |
| `alaskaair-com` · `flights/fare_calendar`, `flights/fare_search`, `flights/schedule` | Calendário e tarifas em USD ou pontos Atmos Rewards | Específico da Alaska. Preços em pontos não representam outros programas. Horário publicado não comprova preço ou assento. |
| `aerodatabox`, `flightaware`, `flightstats-com`, `airportinfo-live` | Situação do voo, atrasos, cancelamentos e painéis de partidas e chegadas | Camada operacional. Conferir aeroporto, número, data e atualização antes de mostrar o estado. Não entra no ranking de tarifas. |
| `awt-cbp-gov`, `panynj-gov`, `catsa-acsta-gc-ca`, `torontopearson-com` | Tempo de espera em controles específicos de imigração ou segurança | Ajuda a contextualizar conexões. São estimativas locais, sem garantia de tempo de conexão. |
| `prioritypass-com` · `airport-lounges/list_airport_lounges` | Salas VIP e informações por aeroporto | Catálogo de serviços. A elegibilidade depende do benefício do passageiro. |

No catálogo consultado, Skyscanner e eDreams não apareceram como provedores de tarifas com esses nomes. Não foi identificado ali um inventário de resgates dos programas brasileiros. O módulo de milhas continua com sua fonte própria.

## Busca, extração e interação

- **Search e Map** ajudam a descobrir páginas oficiais. Use a descoberta para manutenção das fontes. Resultados de pesquisa não constituem evidência de preço.
- **Alexandria** usa `POST /v2/scrape` com o objeto `alexandria`, sem URL nem opções de navegador. Cada item precisa passar pela validação, inclusive quando o HTTP é 200. O preço aceito corresponde a um adulto, só ida, sem troca de aeroporto em escala e em BRL. A ausência de dados de bagagem não significa bagagem incluída.
- **Scrape v2** usa localização brasileira, português, proxy básico, texto e JSON. O adaptador compara a rota e a data com os campos extraídos e busca evidência no texto da página, inclusive para preços e taxas. Essa checagem não garante que o preço continue disponível. CAPTCHA e recusas suspendem a fonte com espera crescente. Os endereços são configurados no servidor.
- **Interact** continua disponível no motor para fluxos revisados. O programa limita a duração, reutiliza o identificador e tenta fechar a sessão também em falha ou cancelamento. Fica desligado por padrão e fora do novo botão do site.
- **Monitor e Crawl** não são necessários para pesquisar uma viagem. Não foram criados alertas recorrentes, consultas em massa nem rotinas de compra.

## Operação e limites

O navegador consulta a função de mesma origem `/api/engine/references`. Em produção, uma leitura sem parâmetros verifica o estado do motor privado e das fontes de referência. O botão exige login, e a função confere a sessão no Supabase antes de enviar ao motor um identificador pseudônimo. As rotas de referências do motor aceitam criação, leitura e cancelamento. A resposta ao site exclui logs, credenciais e URLs fora dos domínios previstos.

| Onde | Configuração |
| --- | --- |
| Servidor do site | `ENGINE_URL=http://celestia-motor:8000` na rede privada do [Coolify](operacao.md), `ENGINE_API_KEY` e `ENGINE_USER_HMAC_KEY` independentes, mais URL e chave pública do Supabase. O navegador nunca recebe as três variáveis do motor. |
| Motor Python | Mesma `ENGINE_API_KEY`, um processo, diretório de dados persistente para SQLite. Em modo real, toda rota exceto `/api/health` exige Bearer, inclusive a API anterior. |
| Fontes opcionais | `ENGINE_SOURCES` é a lista de fontes autorizadas para o painel. Começar com `google_flights` se houver autorização e `FIRECRAWL_API_KEY`. Outras opções são `skyscanner` com chave de parceiro e `copa,gol,latam,azul` para páginas permitidas. Nenhuma fonte adicionada por padrão. |
| Cota | `ENGINE_DAILY_QUOTA` vale 6 consultas por pessoa por dia de São Paulo por padrão. Cada criação aceita consome uma unidade, mesmo em caso de cancelamento posterior. Uma consulta ativa por pessoa e quatro no total. Prazo de 90 segundos. Consulta de resultado por até dez minutos após o término. |
| Firecrawl | `FIRECRAWL_CREDITS_PER_SEARCH` e `FIRECRAWL_CREDITS_PER_DAY` valem 20 e 100 por padrão. O custo vem de `data.creditsCost` ou de `metadata.creditsUsed`. Como o custo chega com a resposta, a última requisição pode exceder o limite. Falhas de rede podem impedir a contabilização. Minutos do Interact são separados. |
| Skyscanner | `SKYSCANNER_API_KEY` somente no motor. `VITE_SKYSCANNER_MEDIA_PARTNER_ID` é opcional, público e só cabe ao afiliado aprovado. Sem ele, usam-se páginas públicas. Com crianças ou bebês, a busca deve ser preenchida no parceiro para evitar idades presumidas. |

Sem configuração da ponte, o site mantém a busca principal e os atalhos. O modo de simulação não alimenta referências. A lista de fontes é específica da nova rota. A busca de linha de comando e a rota antiga do motor têm suas próprias opções.

## Evidência e validação

- Pesquisa de teste em executiva no Google Flights via Firecrawl Alexandria, entre GRU e MCO. O conector devolveu quatro opções na amostra solicitada. O adaptador Python processou o retorno real e selecionou o menor preço elegível. Custo observado de cinco créditos nessa chamada, sem garantia de preço futuro. O teste não comprou nem reservou nada.
- Foram consultados o calendário do [Skyscanner](https://skyscanner.net/g/referrals/v1/flights/home?mediaPartnerId=2850210&utm_term=skyscanner_chatgpt_mcp_app) e a busca da eDreams pelo ChatGPT para conferir os formatos. As chaves do ChatGPT não são transferidas ao projeto.
- Testes locais de compilação, componentes, contratos, isolamento entre contas, cancelamento, limites, falhas e navegação em 390 e 1.440 pixels. Conferência de tela com API de voos simulada. A validação completa entre o VPS da Hostinger, Supabase, motor e contas comerciais ainda depende das credenciais e do ambiente de execução.
- A prioridade de ativação é o Google Flights estruturado. Confirmar preço e disponibilidade na origem antes de qualquer emissão. A seguir, avaliar cobertura incremental de outras fontes antes de gastar créditos por consulta.

Para reproduzir os testes locais em um checkout com dependências instaladas, execute `python -m pytest -q` na raiz. Em `celestia_dashboard`, execute `npm run build` e `npm test`.

## Referências

- [Firecrawl Scrape e Alexandria](https://docs.firecrawl.dev/features/scrape) · [Interact](https://docs.firecrawl.dev/features/interact) · [Busca](https://docs.firecrawl.dev/features/search)
- [Skyscanner Indicative](https://developers.skyscanner.net/docs/flights-indicative-prices/overview) · [Links de busca](https://developers.skyscanner.net/docs/referrals/flights-parameters) · [Uso e atribuição visual](https://developers.skyscanner.net/docs/getting-started/usage-guidelines) · [Acesso comercial](https://www.partners.skyscanner.net/contact/travel-api)
- [eDreams no ChatGPT](https://www.edreamsodigeo.com/press-releases/2026/04/edreams-odigeo-further-scales-agentic-ai-ecosystem-by-integrating-conversational-planning-and-immediate-booking-fulfilment/) · [Parcerias](https://www.edreamsodigeo.com/partnership/affiliates/)
