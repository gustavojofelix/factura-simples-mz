# QR no Modelo Geral e página de verificação: plano técnico

> Estado: **para revisão, nada implementado**. Data: 17/12/2026.

## 1. Objectivo

A AT lê o QR impresso no Modelo Geral (M/G) e vê, em `ispcfacil.com`, os valores com que a declaração foi submetida. Se o papel ou o Excel tiverem sido alterados, a diferença fica visível.

**O que prova:** que o documento corresponde às facturas emitidas no ISPC Fácil no momento da submissão.
**O que não prova:** que todas as vendas foram facturadas.

**Fora desta fase:** detalhe das facturas, contas para fiscais, assinatura digital, ficheiro SAF-T assinado e integração com sistemas da AT.

## 2. Problemas actuais a resolver primeiro

O QR só vale se os valores por trás dele forem fiáveis. Hoje não são:

| # | Problema | Onde | Solução |
|---|---|---|---|
| P1 | Voltar a criar a declaração de um trimestre já submetido substitui os valores e mantém o estado «submetida» | `tax.service.ts`, `createDeclaration` | Bloqueio na base de dados (4.2) |
| P2 | O dono da empresa pode alterar ou apagar a declaração pela API | Políticas RLS de `tax_declarations` | Bloqueio na base de dados (4.2) |
| P3 | Os valores gravados são os enviados pelo browser | `createDeclaration` | O servidor calcula ao submeter (4.3) |
| P4 | Registar o pagamento total passa a declaração de «pendente» a «paga» sem ser submetida | `tax.service.ts`, `addPayment` | Exigir submissão antes do pagamento (5.1) |
| P5 | As facturas de demonstração contam para o ISPC | `20261127110000`, `calculate_ispc_for_period` | Sem QR quando existam no período (4.3) |
| P6 | Não encontrei regra na base de dados que impeça emitir hoje uma factura com data de um trimestre já declarado | `invoices` | Contar e mostrar na página (4.4) |

Outros dois pontos a confirmar em produção:

- **Limite de linhas:** o cálculo no browser lê as facturas do ano sem paginação. Com o limite habitual do Supabase (1000 linhas), uma loja com mais facturas teria um total errado e o erro «Divergência entre o cálculo fiscal do cliente e do servidor».
- **Estado `rascunho`:** `createDeclaration` usa-o antes do fim do trimestre, mas a restrição `valid_status` da tabela não o inclui nas migrações.

## 3. Fluxo

1. O contribuinte carrega em **Submeter** e confirma os valores. O aviso diz que deixam de poder ser alterados.
2. O servidor recalcula, guarda uma cópia fixa (o «selo») e gera um código.
3. O M/G (PDF e Excel) passa a ter o QR e o código escrito.
4. O fiscal lê o QR, ou escreve o código em `ispcfacil.com/verificar`.
5. A página mostra os valores selados e o fiscal compara com o documento.

Antes da submissão, o M/G sai sem QR e com a indicação «Não submetida».

## 4. Base de dados

Uma migração nova, aplicada manualmente em produção. Inclui `GRANT` explícitos.

### 4.1 Tabela `tax_declaration_seals`

| Coluna | Uso |
|---|---|
| `id`, `declaration_id`, `company_id` | Ligação à declaração e à empresa, com `ON DELETE RESTRICT` |
| `version` | 1 = inicial, 2 ou mais = substituição. Única por declaração |
| `code` | Código público único, 16 caracteres |
| `nuit`, `company_name` | Copiados no momento, para não mudarem se a empresa for editada |
| `year`, `period`, `start_date`, `end_date` | Período |
| `total_sales`, `ispc_amount`, `splits` | Apuramento, com uma linha por taxa, como no Quadro 8 |
| `invoice_count`, `annulled_count`, `credit_note_count` | Contagens |
| `first_number`, `last_number` | Primeiro e último documento, por tipo (FT, FR, NC) |
| `invoices_hash` | SHA-256 da lista ordenada de documentos (id, número, data, total, estado fiscal) |
| `sealed_at`, `sealed_by` | Data do servidor e autor |
| `superseded_at` | Preenchida quando há substituição |

**Código:** 16 caracteres aleatórios em base32, sem letras ambíguas, no formato `XXXX-XXXX-XXXX-XXXX`. São 80 bits, por isso não é viável adivinhá-lo. Não contém NUIT nem número sequencial.

**Acesso:** os membros da empresa só lêem. Ninguém escreve directamente; só as funções do servidor.

**Estado fiscal no hash:** apenas «válida» ou «anulada». Se o hash usasse `paga` ou `vencida`, mudaria com um simples recebimento.

### 4.2 Bloqueio da declaração

Trigger `BEFORE UPDATE OR DELETE` em `tax_declarations`, no mesmo padrão de `guard_issued_invoice`. Com selo activo:

- não se pode apagar a declaração;
- não mudam período, datas, vendas, taxa, ISPC nem `model_30_data`;
- o estado só passa de `submetida` para `paga`;
- continuam livres `payment_date` e `notes`.

O pedido directo do cliente também deixa de poder pôr o estado em `submetida`. Só a função 4.3 o faz.

### 4.3 Função `submit_tax_declaration(p_declaration_id)`

`SECURITY DEFINER`, só para `authenticated`, numa única transacção:

1. Confirma que quem chama pode submeter por esta empresa, com a mesma regra das políticas actuais.
2. Bloqueia a linha (`FOR UPDATE`). Se já houver selo activo, devolve-o, para um duplo clique não criar dois.
3. Recusa se o trimestre ainda não terminou, pela hora de Maputo, ou se a empresa não tem NUIT.
4. Recusa se houver facturas `is_demo` no período.
5. Determina a taxa no servidor, com a regra que já existe em `ai_simulate_ispc`. Essa regra passa para uma função interna partilhada, para não haver duas cópias.
6. Recalcula vendas e ISPC com `calculate_ispc_split`.
7. Se o resultado diferir do gravado em mais de 0,01, recusa com `DECLARATION_OUTDATED`. O utilizador recalcula e vê os novos valores antes de submeter.
8. Grava o selo e passa a declaração a `submetida`. Os triggers actuais preenchem `submitted_at` e param os lembretes.

**Substituição:** `replace_tax_declaration(p_declaration_id)` recalcula, actualiza a declaração, marca o selo antigo como substituído e cria a versão seguinte. Uma declaração paga mantém os pagamentos. Se o novo ISPC for maior, volta a `submetida`, com a diferença por pagar.

### 4.4 Função pública `verify_tax_declaration(p_code)`

`SECURITY DEFINER`, com `GRANT` a `anon` e `authenticated`. Aceita só um código exacto e devolve só os campos da secção 6. Não permite listar nem pesquisar por NUIT.

Devolve também `changed_after_submission`: compara as facturas actuais do trimestre com `invoices_hash`. Cobre facturas emitidas depois com data antiga (P6) e alterações feitas directamente na base de dados.

Uma função na base de dados chega. Não é preciso uma Edge Function.

## 5. Aplicação

### 5.1 Impostos

- `tax.service.ts`: `submitDeclaration` chama a função 4.3. `createDeclaration` recusa declarações já submetidas.
- `taxes.component`: diálogo de confirmação com vendas, n.º de facturas e ISPC; mensagem clara para `DECLARATION_OUTDATED`; acção **Substituir declaração**.
- **Registar pagamento** só aparece depois da submissão (P4).
- Textos em pt-MZ, en-GB e fr-FR.

### 5.2 Documento

- Biblioteca `qrcode`, carregada só ao abrir o documento. O projecto não tem nenhuma para QR.
- Conteúdo do QR: `https://ispcfacil.com/v/<código>`, sempre com o domínio principal, nunca o subdomínio da conta nem o endereço da app móvel.
- **PDF** (`modelo-geral.component.ts`): bloco na página 2, fora dos quadros oficiais, com QR de cerca de 25 mm, código e «Verifique em ispcfacil.com/verificar».
- **Excel** (`modelo-geral-excel.service.ts`): mesma imagem e mesmo código, pelo mecanismo já usado para o escudo.
- O M/G submetido lê os valores do selo, não os da empresa ou da declaração.
- Na substituição, o Quadro 1 assinala «Declaração de Substituição».
- O QR aplica-se ao Modelo 30 se este voltar a ser o formulário activo (`ACTIVE_ISPC_DECLARATION_FORM`). Fica num componente partilhado.

### 5.3 Página pública

Rotas sem sessão em `app.routes.ts`: `/v/:code` (resultado) e `/verificar` (escrever o código). A página é leve, pensada para telemóvel, em português e com `noindex`.

## 6. O que a página mostra

| Estado | Mensagem |
|---|---|
| Válida | «Declaração submetida em DD/MM/AAAA HH:MM» e os valores |
| Substituída | «Esta declaração foi substituída», com a data. Não mostra o código novo |
| Alterada depois | Valores selados e o aviso «Há alterações nas facturas deste trimestre após a submissão» |
| Não encontrada | «Código inválido. Confirme o documento» |

**Campos propostos, sujeitos a validação jurídica:** NUIT, nome, trimestre, total de vendas, linhas por taxa, ISPC, n.º de facturas, anuladas e notas de crédito, primeiro e último número, versão.

**Nunca mostra:** clientes, produtos, facturas individuais, contactos, morada ou dados bancários.

## 7. Riscos

| Risco | Resposta |
|---|---|
| QR falso que abre um site parecido | Instruir a AT a confirmar o domínio `ispcfacil.com` ou a escrever o código em `/verificar`. É o risco principal, e nenhuma medida só do nosso lado o elimina |
| Papel perdido ou fotografado expõe os valores | A página só mostra totais, que já estão no próprio papel, mais as contagens |
| A AT tem de confiar no nosso servidor | Aceitável nesta fase. A assinatura digital em cadeia vem depois |
| QR ilegível após impressão ou fotocópia | Testar em papel. O código escrito serve de alternativa |
| A AT não aceita um elemento extra no M/G | Fica fora dos quadros oficiais. Confirmar antes de publicar |

## 8. Ordem de execução

| Etapa | Entrega | Depende de |
|---|---|---|
| 1 | Migração: tabela, bloqueio e funções | Decisões D1 a D3 |
| 2 | Submissão, substituição e pagamento na aplicação | 1 |
| 3 | Página `/v/:code` e `/verificar` | 1, D4 |
| 4 | QR no PDF e no Excel | 2 e 3 |
| 5 | Testes em produção com uma empresa de teste | 4 |

**Publicação:** o bloqueio impede a versão antiga da aplicação de submeter. A migração e a aplicação web têm de sair juntas. A app Android instalada só volta a submeter depois de actualizada.

**Declarações antigas:** não recebem QR automaticamente, porque não há garantia de que os valores não mudaram desde a submissão. Podem obtê-lo por substituição.

## 9. Testes de aceitação

1. Submeter cria um selo. Um duplo clique não cria dois.
2. Alterar ou apagar pela API uma declaração submetida dá erro.
3. Uma factura nova entre o cálculo e a submissão dá `DECLARATION_OUTDATED`.
4. Uma factura emitida depois, com data do trimestre, activa o aviso na página.
5. Receber o pagamento de uma factura **não** activa o aviso.
6. Substituir invalida o QR antigo e o novo funciona.
7. Trimestre por terminar, empresa sem NUIT ou com facturas de demonstração: recusado.
8. Um visitante sem sessão não consegue ler a tabela, só consultar um código exacto.
9. Uma empresa com mais de 1000 facturas no ano submete com o total certo.
10. O QR lê-se no PDF, impresso a preto e branco, fotocopiado e no Excel.

## 10. Decisões necessárias

| # | Pergunta | Recomendação |
|---|---|---|
| D1 | Quem pode submeter? | Manter só o dono da empresa, como nas políticas actuais |
| D2 | Facturas emitidas no período de teste (`is_trial`) contam? | Sim, se não forem de demonstração. Confirmar, porque são impressas com marca de água |
| D3 | Quantas substituições são permitidas? | Sem limite, todas guardadas e numeradas |
| D4 | Que campos são públicos? | Os da secção 6, após validação jurídica |
| D5 | A AT aceita o QR no M/G? | Confirmar antes da etapa 4. As etapas 1 e 2 são úteis mesmo sem QR |
