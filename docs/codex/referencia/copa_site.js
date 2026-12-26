// Busca de ida e volta no site da Copa, no modo código do Firecrawl Interact.
// Lá, `page` (Playwright) já vem pronta e a última expressão é a resposta.
//
// O motor escreve antes deste arquivo, com valores já validados:
//   const P = {"origem":"GRU","destino":"MCO","ida":"2027-01-01","volta":"2027-01-15"};
//
// Conferido no site em 25/12/2026: aviso de cookies, escolha dos aeroportos e abertura
// do calendário. Na sessão seguinte o site recusou o acesso. Daí em diante (dias,
// "Pesquisar voos", resultados) só foi conferido numa página simulada.
// Só ida não está mapeada. Diante de recusa, o fluxo para: não insista nem contorne.
const r = { estado: 'erro', etapa: 'abrir', url: null, texto: null };
let aba = page;

const RECUSA = /acesso est[áa] temporariamente restrito|access is temporarily restricted|acceso est[áa] temporalmente restringido|access denied|atividade automatizada|automated activity|(?<!prote\w+ (por|pelo|by) (o |google )*re)captcha/i; // o rodapé "protegido por reCAPTCHA" não é recusa
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const lerTexto = () => aba.evaluate(() => (document.body ? document.body.innerText : '')).catch(() => '');
const parar = (estado, detalhe) => { throw Object.assign(new Error(detalhe || estado), { estado }); };
const conferirRecusa = async () => { if (RECUSA.test(await lerTexto())) parar('bloqueada'); };

// Os ids aparecem duas vezes na página (celular e computador), por isso `:visible`.
const escolherAeroporto = async (id, iata) => {
  const campo = page.locator(`input#${id}:visible`).first();
  await campo.click({ timeout: 10000 });
  await campo.fill('');
  await campo.pressSequentially(iata, { delay: 80 });
  // O código fica colado no nome do aeroporto ("GuarulhosGRU"), então a comparação é
  // com o elemento cujo texto inteiro é o código, não com o texto da opção.
  const opcao = page.locator('[role="listbox"]:visible [role="option"]').filter({ has: page.getByText(iata, { exact: true }) }).first();
  await opcao.waitFor({ timeout: 12000 });
  await opcao.click();
  await page.waitForTimeout(400);
  const valor = await campo.inputValue();
  if (!valor.includes(`(${iata})`)) parar('mudou_o_site', `${id} ficou com "${valor}"`);
};

const escolherDia = async (iso) => {
  const [ano, mes, dia] = iso.split('-').map(Number);
  const alvo = page.locator(`.rdp-root button.rdp-day_button[aria-label$=", ${dia} de ${MESES[mes - 1]} de ${ano}"]:visible`).first();
  for (let avancos = 0; avancos <= 12; avancos += 1) {
    if (await alvo.count()) {
      if (await alvo.isDisabled()) parar('data_indisponivel', iso);
      await alvo.click();
      return;
    }
    await page.locator('.rdp-root button.rdp-button_next:visible').first().click({ timeout: 5000 });
    await page.waitForTimeout(300);
  }
  parar('data_indisponivel', iso);
};

try {
  await conferirRecusa();

  r.etapa = 'cookies';
  const soNecessarios = page.locator('#truste-consent-required');
  await soNecessarios.waitFor({ timeout: 4000 }).catch(() => {});
  if (await soNecessarios.isVisible().catch(() => false)) await soNecessarios.click();

  r.etapa = 'aeroportos';
  await escolherAeroporto('origin', P.origem);
  await escolherAeroporto('destination', P.destino);

  r.etapa = 'datas';
  await page.locator('#datecalendar-input-big-id:visible').first().click({ timeout: 8000 });
  await page.locator('.rdp-root:visible').first().waitFor({ timeout: 8000 });
  await escolherDia(P.ida);
  await page.waitForTimeout(400);
  await escolherDia(P.volta);

  r.etapa = 'busca';
  page.context().on('page', (nova) => { aba = nova; });
  await page.locator('#btn-search:visible').first().click({ timeout: 8000 });

  r.etapa = 'resultados';
  for (let i = 0; i < 20; i += 1) {
    await aba.waitForTimeout(3000);
    if (/shopping\.copaair\.com/.test(aba.url()) && /(R\$|BRL|US\$|USD)\s?\d/.test(await lerTexto())) { r.estado = 'resultados'; break; }
    await conferirRecusa();
  }
  if (r.estado !== 'resultados') parar('sem_resultado', 'a página de resultados não mostrou preço em 60 s');
} catch (erro) {
  const recusou = RECUSA.test(await lerTexto());
  r.estado = recusou ? 'bloqueada' : erro.estado || (erro.name === 'TimeoutError' ? 'mudou_o_site' : 'erro');
  r.detalhe = String(erro.message).split('\n')[0].slice(0, 300);
}
r.url = aba.url();
r.texto = r.estado === 'resultados' ? (await lerTexto()).slice(0, 60000) : null;
JSON.stringify(r);
