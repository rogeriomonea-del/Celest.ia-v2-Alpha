# Preparação para a publicação

O site, a API e o motor são aplicações do mesmo VPS na Hostinger. Consulte o [guia de operação no Coolify](operacao.md) para diretórios, rede, volumes e credenciais. A publicação em produção é uma decisão separada da aprovação dos testes.

## Verificações de produto

- **Busca pública**. Verifique o modo da conta Duffel e a política de cobrança. Confirme uma busca e a atualização de uma oferta antes de aceitar tráfego real.
- **Login e buscas salvas**. Aplique as migrações do Supabase em ordem. Valide Google e Apple no domínio HTTPS definitivo. Verifique com duas contas que as buscas salvas permanecem isoladas e podem ser excluídas.
- **Milhas**. Confira o equivalente calculado para o milheiro informado. Para disponibilizar resgates da seats.aero, confirme a autorização comercial da conta.
- **Consultas adicionais**. Ative somente as fontes autorizadas. Confira no site as informações de disponibilidade, a cota e o comportamento sem motor. Uma cotação real pode consumir créditos.
- **Privacidade**. Revise o contato, o responsável e o prazo de retenção do proxy em `celestia_dashboard/privacidade.html`.
- **Reversão**. Registre as versões anteriores do site e do motor. Verifique a restauração da cópia de segurança antes de alterar dados persistentes.

## Contrato HTTP

Definido em `celestia_dashboard/src/shared/api.ts` (tipos + validação zod usada pelos dois lados).

- `POST /api/flights/search` → `SearchResponse { offers: Flight[], totalOffers, truncated, liveMode, searchedAt, miles }` (até 60 ofertas, preservando as mais baratas, as mais rápidas, cada faixa de escalas e cada companhia). Com `miles: { program, milheiroBrl, balance }` no pedido, cada oferta traz `miles: { equivalentMiles, award, options[] }` e a resposta ecoa `miles: MilesSummary`.
- `GET /api/places?q=` → `PlacesResponse { places: Airport[] }`
- `GET /api/offers/:id` → `OfferResponse { offer: Flight, liveMode }`
- Erros: `ApiErrorBody { error: { code, message } }` com mensagem pt-BR.

- `GET /api/engine/status` informa se o site consegue consultar o motor. A cota individual exige login.
- `/api/engine/references` e `/api/engine/live` usam POST para solicitar, GET para consultar e DELETE para cancelar. Os resultados são privados.
