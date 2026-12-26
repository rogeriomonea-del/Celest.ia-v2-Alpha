# Voos e hotéis no Celest.ia

## Experiência de busca

Abra **Hotéis** na página inicial ou depois de buscar um voo. O destino e as datas vêm do formulário e podem ser ajustados. Para voos noturnos, confira a data local de chegada. Informe cidade, país de duas letras, entrada, saída, adultos e quartos. A busca cobre de uma a 90 noites e até nove adultos. Se houver menores no formulário de voos, o site pede confirmação explícita de que a hospedagem é apenas para os adultos.

Após buscar voos, abra **Voos** em **Compare preços ao vivo**. O painel funciona inclusive se a Duffel falhar. É possível escolher recomendações, preço ou duração e exigir voos diretos. A consulta cobre econômica, econômica premium e executiva. O grupo aceita até nove pessoas, com no máximo um bebê de colo por adulto. Os cartões mostram o valor total, a média por viajante quando aplicável, horários locais, aeroportos, operadoras e bagagem informada. A média não identifica a tarifa de cada criança.

O quadro **Voo + hotel** aparece após as duas consultas quando a cidade e o país coincidem, a hospedagem vai da chegada local à partida da volta e os grupos são idênticos, apenas de adultos. A soma começa pela menor combinação da amostra. Mudar as opções recalcula a estimativa sem nova chamada ao fornecedor. São compras separadas. As ofertas não ficam reservadas.

## Fontes e cobertura

| Recurso | Implementação | Limite |
| --- | --- | --- |
| Comparação de datas | [Calendário e histórico da busca principal](comparacao-de-voos.md) | As cotações adicionais não alteram o ranking da Duffel nem os cálculos de milhas. |
| Voos por grupo, cabine, preço, duração e escalas | Firecrawl Alexandria, provedor Google Flights, operação `flights/search_flights` | Até 12 itinerários da primeira página. Em ida e volta, uma ida é escolhida pela ordenação e a segunda consulta compara as voltas dessa ida. |
| Hospedagem por lugar, datas e ocupação | Firecrawl Alexandria, provedor Booking.com, operações `hotels/search` e `hotels/availability` | Até dez hotéis elegíveis, com preços públicos em reais. Uma chamada adicional confere a primeira propriedade elegível na ordem da fonte, que pode diferir da mais barata. |
| Skyscanner e eDreams | Atalhos externos, comparação de funcionalidades e testes de formato nos aplicativos | Os aplicativos do ChatGPT não fornecem credenciais ao site. O novo painel não importa preços exclusivos, tarifas Prime ou descontos de assinantes. A integração indicativa opcional do Skyscanner permanece separada. |

Os adaptadores exigem os parâmetros da viagem na resposta. O preço inicial de ida e volta (`round_trip_from`) serve para selecionar uma ida. Somente `round_trip_total` com a ida confirmada é exibido. A busca de ida aceita `one_way_total`. A presença de cabine diferente, troca de aeroporto, trecho desconectado ou moeda incorreta descarta a oferta.

Na hospedagem, o valor da estadia inclui os adicionais quantificados pela fonte. A diária média cobre todos os quartos. Oferta, política de cancelamento, quarto e cobranças são lidos juntos. Quando a disponibilidade indica esgotamento, a propriedade sai da lista. Se a chamada adicional falhar, o preço de busca permanece sem selo de disponibilidade. Links permitem repetir a pesquisa na origem, sem garantir o preço.

## Ativação

1. No motor FastAPI de processo único, configure `FIRECRAWL_API_KEY`, `ENGINE_API_KEY` e `ENGINE_SOURCES=google_flights,booking`. Preserve as outras fontes já autorizadas, se houver. Ative `firecrawl_scrape` em `SCRAPE_STRATEGIES`, mantenha o modo simulado desligado e use um diretório persistente para as cotas SQLite.
2. Na aplicação do site no [Coolify](operacao.md), configure `ENGINE_URL=http://celestia-motor:8000`, o mesmo `ENGINE_API_KEY` e um segredo independente `ENGINE_USER_HMAC_KEY`. Configure `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` para a autenticação habitual. O site não lê a configuração do Codex. A chave do Firecrawl pertence somente ao motor.
3. Abra o painel e entre com a conta de teste. O botão de consulta usa uma unidade da cota diária por busca, inclusive ao cancelar. Abrir o painel ou alterar a ordenação local dos hotéis não consulta o Firecrawl.

O navegador usa `/api/engine/live`. A função valida a sessão com o Supabase, envia apenas um identificador pseudônimo e o pedido validado a `/api/jobs/live`, e filtra os campos da resposta. Um POST cria o trabalho. GET e DELETE com `?jobId=...` consultam e cancelam. Na imagem de produção, o GET sem identificador verifica a conexão privada e a presença de ao menos uma fonte disponível para o painel. O motor verifica se a fonte foi autorizada. Resultados são privados, sem cache HTTP, com retenção no motor de dez minutos após o término.

A rota compartilha com as referências o limite padrão de seis consultas diárias por usuário, uma simultânea por usuário e quatro no total. O prazo da consulta ao vivo é 110 segundos. A medição do Firecrawl usa os campos de custo retornados pelo serviço. Os limites padrão são 20 créditos por consulta e 100 ao dia. Como o custo é recebido depois da chamada, não se trata de um teto de faturamento.

## Validação em 25/12/2026

| Cenário de teste | Resultado |
| --- | --- |
| GRU–MCO, 10 a 17/02/2027, executiva, 1 adulto | Três combinações com a mesma ida. O menor total de ida e volta foi R$ 16.475,00. |
| Orlando, EUA, mesmas datas, 1 quarto | Sete hotéis elegíveis. A disponibilidade de um deles foi conferida. O menor preço de lista para sete noites foi R$ 3.791,94. |
| CGH–SDU, 10/02/2027, econômica, 2 adultos, sem escalas | Doze opções diretas. O menor total do grupo foi R$ 545,00. |

A consulta de Orlando passou pelas rotas locais do FastAPI com respostas reais do Firecrawl e consumiu 20 créditos nessa execução. O teste adicional de voo direto usou o adaptador Python e consumiu 5. As consultas de descoberta e desenvolvimento são separadas. Os valores são registros do teste, sem promessa de disponibilidade futura. No Chromium, as respostas capturadas foram reproduzidas em 390 e 1.440 pixels, com sessão simulada e erro da busca principal. A validação não usou uma conta Supabase de produção.

Para executar sem custo, use `python -m pytest -q` na raiz e `npm run build` e `npm test` em `celestia_dashboard`. Para repetir a verificação paga do motor, com a chave no ambiente e dependências instaladas, execute a partir de `engine` o comando abaixo. Ele consulta GRU–MCO em executiva e uma semana em Orlando 47 dias à frente, em um diretório temporário de cotas independente. A cobertura e o custo variam.

```sh
CELESTIA_LIVE_TEST=1 python -m celestia_engine.check_travel
```
