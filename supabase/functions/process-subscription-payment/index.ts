import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { runInBackground } from "../_shared/email.ts";
import { notifySubscriptionPaymentFailed } from "../_shared/subscription-notifications.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Credenciais Sislog (LTS Moz / SMS2Q). Definir SISLOG_URL, SISLOG_USER e
// SISLOG_API_KEY nos secrets do projecto; os valores abaixo são só o recurso
// enquanto os secrets não existirem.
const SISLOG_URL     = Deno.env.get("SISLOG_URL")     || "https://sms2q.com/mobile/reference/request";
const SISLOG_USER    = Deno.env.get("SISLOG_USER")    || "LTSMOZ";
const SISLOG_API_KEY = Deno.env.get("SISLOG_API_KEY") || "ZLYMYJcEOmuVdiZkWKzLvPPd4LMVTKUs";

const BILLING_CYCLES = ["monthly", "quarterly", "semiannual", "yearly"];
/** Pedidos USSD por empresa em 10 minutos (evita usar a função para incomodar terceiros). */
const MAX_REQUESTS_PER_WINDOW = 5;
const WINDOW_MINUTES = 10;

const VOUCHER_ERRORS: Record<string, string> = {
  NOT_FOUND:      "Voucher não encontrado.",
  DISABLED:       "Este voucher está desactivado.",
  NOT_YET_ACTIVE: "Este voucher ainda não está activo.",
  EXPIRED:        "Este voucher expirou.",
  USAGE_LIMIT:    "Este voucher atingiu o limite de utilizações.",
  OTHER_COMPANY:  "Este voucher pertence a outra empresa.",
  OTHER_USER:     "Este voucher pertence a outro utilizador.",
  MIN_AMOUNT:     "O valor do plano é inferior ao mínimo exigido por este voucher.",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status,
  });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    // O valor a cobrar NÃO vem do pedido: é calculado abaixo, no servidor, a
    // partir do plano, do ciclo e do voucher (subscription_quote).
    const {
      companyId,
      subscriptionId,
      planName,
      billingCycle = 'monthly',
      paymentMethod,
      phoneNumber,
      voucherCode,
    } = await req.json();

    if (!companyId || !phoneNumber || !paymentMethod || !planName) {
      return reply({ success: false, error: "Parâmetros de pagamento em falta (empresa, plano, telefone ou método)." }, 400);
    }
    if (!['mpesa', 'emola'].includes(paymentMethod) || !BILLING_CYCLES.includes(billingCycle)) {
      return reply({ success: false, error: "Método de pagamento ou ciclo de facturação inválido." }, 400);
    }

    const supabaseUrl        = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const anonKey            = Deno.env.get('SUPABASE_ANON_KEY') || '';
    if (!supabaseUrl || !supabaseServiceKey || !anonKey) {
      return reply({ success: false, error: "Configuração do servidor em falta." }, 500);
    }

    // ── Quem está a pagar? ──────────────────────────────────────────────────
    // A chave anónima passa no verify_jwt da plataforma: é preciso um utilizador real.
    const authHeader = req.headers.get('Authorization') || '';
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData, error: userError } = await userClient.auth.getUser();
    const user = userData?.user;
    if (userError || !user) {
      return reply({ success: false, error: "Sessão inválida. Entre novamente no sistema." }, 401);
    }

    // Cliente service role: gravar o pagamento e enviar avisos internos.
    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // ── Preço (com o JWT do utilizador: a função valida o acesso à empresa) ──
    const { data: quote, error: quoteError } = await userClient.rpc('subscription_quote', {
      p_company_id:    companyId,
      p_plan_name:     planName,
      p_billing_cycle: billingCycle,
      p_voucher_code:  typeof voucherCode === 'string' && voucherCode.trim() ? voucherCode.trim() : null,
    });
    if (quoteError || !quote) {
      console.warn('subscription_quote failed:', quoteError?.message);
      const forbidden = quoteError?.code === '42501';
      return reply(
        { success: false, error: forbidden ? "Sem acesso a esta empresa." : "Não foi possível calcular o valor do plano." },
        forbidden ? 403 : 400,
      );
    }
    if (quote.voucher_error) {
      return reply({
        success: false,
        code: `VOUCHER_${quote.voucher_error}`,
        error: VOUCHER_ERRORS[quote.voucher_error] || "Voucher inválido.",
      });
    }
    const amount = Number(quote.final_price);
    if (!Number.isFinite(amount) || amount <= 0) {
      return reply({ success: false, code: 'NOTHING_TO_PAY', error: "Este plano não tem valor a pagar." });
    }
    const resolvedPlanName: string = quote.plan_name || planName;

    // ── A compra é permitida? ───────────────────────────────────────────────
    // Qualquer plano pago pode ser comprado: se a empresa já tem tempo pago, o
    // novo período entra na fila (ver enqueue_subscription_period). Só se
    // bloqueia o regresso ao Trial e uma fila com mais de 360 dias à frente.
    // Verificado ANTES do pedido USSD para que o cliente nunca seja cobrado.
    const { data: blockReason, error: blockError } = await supabase.rpc('subscription_purchase_block_reason', {
      p_company_id:    companyId,
      p_plan_name:     resolvedPlanName,
      p_billing_cycle: billingCycle,
    });
    if (blockError) {
      // Erro transitório: não bloquear o pagamento (o webhook aceita-o sempre).
      console.warn('subscription_purchase_block_reason failed:', blockError.message);
    } else if (blockReason) {
      const error = blockReason === 'SUBSCRIPTION_QUEUE_LIMIT'
        ? 'Já tem mais de 360 dias de subscrição pagos à frente. Poderá comprar mais tempo mais tarde.'
        : 'Não é possível voltar ao período de teste depois de subscrever um plano pago.';
      return reply({ success: false, code: blockReason, error });
    }

    // ── Normalize phone number ──────────────────────────────────────────────
    // Sislog requires full number with country code: e.g. 25884xxxxxxx
    let cleanPhone = String(phoneNumber).replace(/\s+/g, '').replace(/^\+/, '');
    if (!cleanPhone.startsWith('258') && cleanPhone.length === 9) {
      cleanPhone = '258' + cleanPhone;
    }
    if (!/^258(84|85|86|87)\d{7}$/.test(cleanPhone)) {
      return reply({ success: false, error: "Número de telemóvel inválido." }, 400);
    }

    // ── Limite de pedidos ───────────────────────────────────────────────────
    const since = new Date(Date.now() - WINDOW_MINUTES * 60_000).toISOString();
    const { count: recentCount } = await supabase
      .from('subscription_payments')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .in('payment_method', ['mpesa', 'emola'])
      .gte('created_at', since);
    if ((recentCount ?? 0) >= MAX_REQUESTS_PER_WINDOW) {
      return reply({
        success: false,
        code: 'TOO_MANY_REQUESTS',
        error: "Demasiados pedidos de pagamento em pouco tempo. Aguarde alguns minutos e tente novamente.",
      }, 429);
    }

    // ── Generate transactionId (max 22 alphanumeric chars per Sislog docs) ──
    const uuid          = crypto.randomUUID().replace(/-/g, '').slice(0, 9).toUpperCase();
    const ts            = Date.now().toString().slice(-9);
    const referenceCode = `S${ts}${uuid}`;  // 19 chars — well within 22 char limit

    // ── Value format: 2 decimal places, no comma or point ──────────────────
    // e.g. 7500.00 MZN → "750000"
    const sislogValue = Math.round(amount * 100).toString();

    // ── Deadline: 3 days from today (yyyymmdd) ──────────────────────────────
    const deadlineDate = new Date();
    deadlineDate.setDate(deadlineDate.getDate() + 3);
    const deadlineStr = deadlineDate.toISOString().replace(/-/g, '').slice(0, 8);

    // ── Sislog request payload ───────────────────────────────────────────────
    const sislogPayload: Record<string, string> = {
      username:      SISLOG_USER,
      transactionId: referenceCode,
      value:         sislogValue,
      deadline:      deadlineStr,
      cel:           cleanPhone,
    };

    let sislogResult: any = {};
    let sislogOk = true;

    try {
      const sislogResponse = await fetch(SISLOG_URL, {
        method:  'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept':       'application/json',
          'apikey':       SISLOG_API_KEY,
        },
        body: JSON.stringify(sislogPayload),
      });

      const responseText = await sislogResponse.text();
      try {
        sislogResult = JSON.parse(responseText);
      } catch {
        sislogResult = { rawResponse: responseText };
      }

      console.log('=> SISLOG payload:',  JSON.stringify(sislogPayload));
      console.log('=> SISLOG response:', JSON.stringify(sislogResult));

      if (
        sislogResult.status?.toLowerCase() === 'invalid' ||
        !sislogResponse.ok
      ) {
        sislogOk = false;
        const sislogError = sislogResult.errorMessage || `HTTP ${sislogResponse.status}`;
        console.error('Sislog returned error:', sislogError);
        sislogResult._errorMessage = sislogError;
      }
    } catch (err: any) {
      console.error("Erro na comunicação com Sislog:", err);
      sislogResult = { error: err.message || "Falha de ligação ao WebService da Sislog" };
      sislogOk = false;
    }

    // ── Persist payment record to Supabase ───────────────────────────────────
    const paymentRow: Record<string, unknown> = {
      subscription_id: subscriptionId || null,
      company_id:      companyId,
      plan_name:       resolvedPlanName,
      billing_cycle:   billingCycle,
      amount:          amount,
      currency:        'MZN',
      payment_method:  paymentMethod,
      phone_number:    cleanPhone,
      reference_code:  referenceCode,
      status:          sislogOk ? 'pending' : 'failed',
      // O voucher só é dado como usado quando o pagamento for confirmado (sislog-webhook).
      sislog_response: quote.voucher
        ? {
          ...sislogResult,
          voucher: {
            id: quote.voucher.id,
            code: quote.voucher.code,
            discount: Number(quote.discount_amount) || 0,
            user_id: user.id,
          },
        }
        : sislogResult,
      // Quem pagou recebe também a confirmação por e-mail (ver sislog-webhook).
      payer_email:     user.email ? user.email.trim() : null,
    };

    let { data: inserted, error: insertError } = await supabase
      .from('subscription_payments').insert(paymentRow).select('id').single();
    if (insertError && /payer_email/.test(insertError.message ?? '')) {
      // Migração 20261009110000 ainda não aplicada: grava sem a coluna nova.
      console.warn('payer_email column missing; inserting payment without it.');
      delete paymentRow.payer_email;
      ({ data: inserted, error: insertError } = await supabase
        .from('subscription_payments').insert(paymentRow).select('id').single());
    }
    if (insertError) {
      console.error('Erro ao gravar subscription_payments:', insertError);
    }

    // ── Return error if Sislog rejected ──────────────────────────────────────
    if (!sislogOk) {
      // Falha imediata do pedido USSD: aviso interno à LTS (só admin).
      if (inserted?.id) {
        const reason = sislogResult._errorMessage || sislogResult.errorMessage || sislogResult.error || 'Pedido USSD rejeitado pela Sislog';
        runInBackground(notifySubscriptionPaymentFailed(supabase, inserted.id, String(reason)));
      }
      return reply({
        success: false,
        error:   sislogResult._errorMessage || sislogResult.errorMessage || "Não foi possível enviar o pedido de pagamento. Tente novamente.",
      });
    }

    // Sem registo do pagamento, o webhook não o encontraria e o cliente pagava
    // sem o plano ficar activo: melhor avisar já.
    if (insertError) {
      return reply({ success: false, error: "Não foi possível registar o pagamento. Não confirme o pedido no telemóvel e tente novamente." }, 500);
    }

    // ── Success ──────────────────────────────────────────────────────────────
    const entity    = sislogResult.entity    || null;
    const reference = sislogResult.reference || null;

    return reply({
      success:        true,
      referenceCode,
      status:         'pending',
      pushSent:       true,
      amount,
      message:        `Pedido enviado para ${phoneNumber}. Verifique o seu telemóvel e introduza o PIN ${String(paymentMethod).toUpperCase()} para confirmar o pagamento.`,
      paymentDetails: { entity, reference, amount, phoneNumber },
    });

  } catch (error: any) {
    console.error("Erro no processamento do pagamento:", error);
    return reply({ success: false, error: "Erro ao processar o pagamento. Tente novamente." }, 500);
  }
});
