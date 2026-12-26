# Operação do Celest.ia na Hostinger

O código vem de [Celest.ia-v2-Alpha](https://github.com/rogeriomonea-del/Celest.ia-v2-Alpha). O Coolify no VPS executa o site e o motor. Apenas o site recebe tráfego público. O login e as buscas salvas continuam no Supabase externo. Duffel, Firecrawl e demais fornecedores autorizados recebem as consultas correspondentes.

Este guia cobre a infraestrutura da branch `codex/celestia-v3`. A criação dos recursos e a publicação dependem do responsável pelo VPS. Os testes no GitHub não alteram produção.

## 1. Preparar o ambiente

No Coolify, abra o projeto e o ambiente desejados. Para cada aplicação, selecione **+ New**, conecte o mesmo repositório pelo GitHub App ou como repositório público e escolha **Dockerfile**. Em ambas, use o mesmo destino Docker dedicado ao Celest.ia. Isso permite que o site resolva o nome do motor. Preserve a rede compartilhada dos outros projetos e o proxy Traefik existente nas portas 80 e 443.

Use a branch de integração para homologação. Se o proprietário incorporar esta versão à `main`, passe a usar a `main` na produção. Antes disso, a `main` não contém esta infraestrutura. Deixe as prévias de pull requests e a publicação automática desligadas durante a preparação.

| Campo | Site | Motor |
| --- | --- | --- |
| Base Directory | `/celestia_dashboard` | `/` |
| Dockerfile Location | `/Dockerfile` relativo ao diretório base | `/Dockerfile` |
| Ports Exposes | `3000` | `8000` |
| Port Mappings | vazio | vazio |
| Domains | Domínio público do site com HTTPS | Vazio, inclusive se o painel sugerir um domínio temporário |
| Container naming | Nome gerado a cada implantação | Custom Container Name igual a `celestia-motor` |
| Persistent Storage → Add → Volume Mount | Destination Path `/assets` | Destination Path `/dados` |
| Advanced → Operations → Stop Grace Period (seconds) | `60` | `30` |
| Health Checks | Usar o da imagem em `/healthz` | Usar o da imagem em `/api/health` |

- Crie dois volumes distintos, ambos com **Source Path** vazio. O do site conserva os arquivos estáticos de versões anteriores durante uma troca gradual. O do motor precisa permitir escrita pelo UID 10001 e guarda a cota SQLite, o histórico e a malha. O motor em modo real encerra a inicialização se faltar a montagem ou a permissão de escrita.
- Em **Advanced**, ative a compressão Gzip do site. Mantenha a verificação personalizada do painel desligada para preservar os comandos de saúde das imagens.
- Defina o limite de memória do motor em **Resource Limits** após conferir quanto o servidor tem livre e medir o uso em homologação. Use uma única réplica. Quando o motor é substituído, as consultas em andamento são interrompidas.
- O proxy atual cuida do HTTPS. Não instale outro servidor web nem recrie a rede Docker compartilhada. No caso de Cloudflare, use apenas DNS para manter a contagem por endereço do visitante. Em rede Docker sem IPv6, visitantes IPv6 que chegam com o mesmo endereço privado dividem um limite dez vezes maior.

## 2. Separar as variáveis

Em **Environment Variables**, ajuste **Build time** e **Runtime** para cada chave antes da primeira compilação. Desative **Build time** em todos os segredos. Use as variáveis próprias de cada aplicação. Os nomes com prefixo `VITE_` vão para o navegador.

| Aplicação | Nome | Disponibilidade e valor |
| --- | --- | --- |
| Site | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Build e execução. URL HTTPS e chave pública do projeto. Nunca use a chave de serviço. |
| Site | `VITE_SKYSCANNER_MEDIA_PARTNER_ID` | Opcional no build, somente para afiliado aprovado. |
| Site | `DUFFEL_ACCESS_TOKEN` | Só execução. Use a conta de teste em homologação. |
| Site | `SEATS_AERO_API_KEY` | Só execução, opcional, conforme autorização comercial. |
| Site | `ENGINE_URL` | Só execução. Use exatamente `http://celestia-motor:8000`. |
| Ambos | `ENGINE_API_KEY` | Só execução. Copie o mesmo segredo nas duas aplicações. |
| Site | `ENGINE_USER_HMAC_KEY` | Só execução. Use outro segredo para criar o código de usuário. |
| Motor | `FIRECRAWL_API_KEY` e demais chaves de fontes | Só execução. Habilite apenas provedores autorizados. |
| Motor | `ENGINE_SOURCES`, `SCRAPE_STRATEGIES` | Só execução. Para voos e hotéis via Firecrawl, use respectivamente `google_flights,booking` e `firecrawl_scrape`. |
| Motor | `ENGINE_DAILY_QUOTA`, `FIRECRAWL_CREDITS_PER_SEARCH`, `FIRECRAWL_CREDITS_PER_DAY` | Só execução. Padrões atuais de 6 consultas por usuário, 20 créditos por consulta e 100 por dia. O custo chega após a chamada e pode ultrapassar o limite. |

Gere dois valores aleatórios independentes no gerenciador de senhas ou execute `openssl rand -hex 32` duas vezes em um terminal privado. Guarde os valores no gerenciador e no Coolify. O login do Firecrawl no ChatGPT não configura o motor. Use as credenciais da aplicação. As imagens já definem `APP_ENV=production`. Mantenha a simulação desativada.

Nos serviços externos, confirme a conta Duffel, o projeto Supabase e os fornecedores opcionais. Aplique as [migrações](../celestia_dashboard/supabase/migrations) em ordem, se ainda não aplicadas. Em **Authentication → URL Configuration** do Supabase, confira a URL do site e os redirecionamentos permitidos. No Google e na Apple, confira os domínios autorizados e a URL de retorno do Supabase para cada provedor. Revise os campos de contato e o prazo dos registros do proxy em [privacidade.html](../celestia_dashboard/privacidade.html).

## 3. Verificar a publicação

1. Antes de enviar tráfego ao site, confira a última execução do [CI](../.github/workflows/ci.yml). O [teste das imagens](../.github/scripts/test-images.sh) roda em rede isolada, sem provedores pagos.
2. Publique o motor privado quando a mudança estiver autorizada. Confira a saúde no Coolify, o volume e a ausência de domínio e mapeamento de porta. A porta 8000 fica restrita à rede Docker.
3. Publique o site. No domínio HTTPS, confira a página inicial, `/privacidade` e `/healthz`. A saúde do site deve responder com `ok` verdadeiro mesmo se uma fonte externa cair.
4. Acesse `/api/engine/status` pelo site. Com o motor conectado, confira `enabled` e `available` verdadeiros, `mock` falso e o estado das fontes. Essa leitura não consulta preços. Se o motor estiver desligado, confira o nome interno, a rede e a chave comum. Se a lista de fontes estiver vazia, confira `ENGINE_SOURCES`. O estado de uma fonte reflete sua configuração e pausas locais. Só uma consulta real valida o acesso ao provedor.
5. Valide o login, as buscas salvas e o comportamento da busca pública com o motor indisponível em homologação. Confira o [roteiro de lançamento](go-live-plan.md). As integrações antigas da Vercel devem ser desativadas no painel externo antes da incorporação à `main`, mantendo a continuidade do serviço. O único conteúdo dos dois arquivos `vercel.json` é um [bloqueio de publicação automática pelo Git](https://vercel.com/docs/project-configuration/git-configuration#turning-off-all-automatic-deployments). Ele protege os commits que o incluem. Não apaga prévias existentes nem desconecta os projetos da conta. Remova esses bloqueios somente quando confirmar a desconexão de ambos os projetos antigos.

## 4. Manutenção e recuperação

- **Alterações de código.** Depois da homologação, configure o GitHub App ou um webhook manual do Coolify se desejar publicação automática. Mantenha as prévias de PR desligadas. Em **General → Build → Watch Paths**, use `celestia_dashboard/**` para o site. No motor, inclua `Dockerfile`, `.dockerignore`, `engine/requirements.txt` e `engine/celestia_engine/**`. Isso evita reiniciar o motor a cada mudança de interface quando o evento Git traz os caminhos alterados.
- **Troca de chaves e fontes.** Para suspender uma fonte, retire-a de `ENGINE_SOURCES`. Para trocar a chave interna, atualize o motor e o site na mesma janela de manutenção. Reinicie os serviços afetados e verifique o status. Uma troca da chave HMAC muda a identificação das cotas. Recompile o site ao alterar valores públicos do build.
- **Diagnóstico.** Confira **Deployments** para a compilação e **Logs** para a execução. Durante uma troca, o servidor antigo sinaliza indisponibilidade em `/healthz`, atende por mais 15 segundos e aguarda as respostas em andamento. Evite compartilhar parâmetros de busca, tokens e logs sem revisão.
- **Backup.** Antes de alterações de armazenamento, interrompa novas buscas em uma janela de manutenção, aguarde as consultas e copie o volume do motor com o serviço parado ou use uma ferramenta de backup consistente com SQLite. Proteja a cópia, registre a data e teste a restauração em volume separado. O Postgres do Supabase tem backup independente.
- **Reversão.** Registre os commits e as variáveis de cada aplicação. Em **Rollback**, selecione a imagem anterior disponível ou publique de novo o commit conhecido. Verifique a saúde e a compatibilidade com os dados antes de reabrir o tráfego. A reversão da imagem preserva o volume e não desfaz migrações do banco.

## Referências do Coolify

[Dockerfile](https://coolify.io/docs/applications/builds/dockerfile) · [Variáveis](https://coolify.io/docs/applications/configuration/environment-variables) · [Volumes](https://coolify.io/docs/applications/configuration/persistent-storage) · [Troca gradual](https://coolify.io/docs/applications/deployments/rolling-updates) · [Atualizações automáticas](https://coolify.io/docs/applications/deployments/automatic-deployments) · [Reversão](https://coolify.io/docs/applications/deployments/rollbacks)
