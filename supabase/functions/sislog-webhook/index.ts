import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { runInBackground } from "../_shared/email.ts";
import {
  notifySubscriptionActivated,
  notifySubscriptionPaymentFailed,
} from "../_shared/subscription-notifications.ts";

// Sislog calls this endpoint via GET when a payment succeeds OR fails.
// Success:  entity != "00000"
// Failure:  entity == "00000", errormessage is set (Sislog API v1.3)
//
// Autenticação: este endpoint activa planos pagos, por isso só aceita pedidos
// com o segredo SISLOG_WEBHOOK_SECRET, enviado no URL configurado na Sislog
// (…/functions/v1/sislog-webhook?token=<segredo>) ou no cabeçalho
// x-webhook-secret. Sem o secret configurado, a função recusa tudo.

/** Comparação em tempo constante (não revela o segredo pelo tempo de resposta). */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

/**
 * O valor confirmado pela Sislog corresponde ao pedido? A Sislog usa o valor
 * sem separador decimal (7500.00 → "750000"); aceita-se também em MZN.
 */
function valueMatches(raw: string, amount: number): boolean {
  const value = Number(String(raw).replace(",", "."));
  if (!Number.isFinite(value) || !Number.isFinite(amount)) return false;
  return Math.abs(value - Math.round(amount * 100)) < 1 || Math.abs(value - amount) < 0.01;
}

serve(async (req) => {
  // CORS support
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }

  const url = new URL(req.url);

  // ── Autenticação ───────────────────────────────────────────────────────────
  const webhookSecret = Deno.env.get("SISLOG_WEBHOOK_SECRET") || "";
  if (!webhookSecret) {
    console.error("[SislogWebhook] SISLOG_WEBHOOK_SECRET não está configurado: pedido recusado.");
    return new Response("Webhook not configured", { status: 503 });
  }
  const providedSecret = url.searchParams.get("token") || req.headers.get("x-webhook-secret") || "";
  if (!safeEqual(providedSecret, webhookSecret)) {
    console.warn(`[SislogWebhook] Pedido sem segredo válido (${req.method}).`);
    return new Response("Unauthorized", { status: 401 });
  }

  // O URL traz o segredo: regista-se só o método e o caminho.
  console.log(`[SislogWebhook] Incoming request: ${req.method} ${url.pathname}`);

  const params: Record<string, string> = {};

  // 1. Parse URL query parameters
  url.searchParams.forEach((val, key) => {
    if (key.toLowerCase() !== "token") params[key.toLowerCase()] = val;
  });

  // 2. If POST request, attempt to read body parameters based on Content-Type
  if (req.method === "POST") {
    try {
      const contentType = req.headers.get("content-type") || "";
      console.log(
        `[SislogWebhook] Parsing POST body with Content-Type: ${contentType}`,
      );

      if (contentType.includes("application/x-www-form-urlencoded")) {
        const text = await req.text();
        console.log(`[SislogWebhook] Raw urlencoded body: ${text}`);
        const searchParams = new URLSearchParams(text);
        searchParams.forEach((val, key) => {
          params[key.toLowerCase()] = val;
        });
      } else if (contentType.includes("application/json")) {
        const body = await req.json();
        console.log(`[SislogWebhook] Raw JSON body:`, JSON.stringify(body));
        if (body && typeof body === "object") {
          Object.keys(body).forEach((key) => {
            params[key.toLowerCase()] = String(body[key] ?? "");
          });
        }
      } else {
        // Fallback: try parsing body as urlencoded text
        const text = await req.text();
        console.log(`[SislogWebhook] Fallback raw body: ${text}`);
        const searchParams = new URLSearchParams(text);
        searchParams.forEach((val, key) => {
          params[key.toLowerCase()] = val;
        });
      }
    } catch (e) {
      console.error("[SislogWebhook] Error parsing POST body:", e);
    }
  }

  console.log(
    `[SislogWebhook] Parsed parameters (lowercased keys):`,
    JSON.stringify(params),
  );

  const entity = params["entity"] || "";
  const reference = params["reference"] || "";
  const value = params["value"] || "0";
  const transactionId =
    params["transactionid"] || params["transaction_id"] || "";
  const provider = params["provider"] || "";
  const paymentdatetime = params["paymentdatetime"] || "";
  const errormessage = params["errormessage"] || "";

  if (!transactionId) {
    console.warn("[SislogWebhook] Missing transactionId. Rejecting request.");
    return new Response("Missing transactionId", {
      status: 400,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !supabaseServiceKey) {
    console.error("[SislogWebhook] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY em falta.");
    return new Response("Internal Server Error", { status: 500 });
  }
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  try {
    // ── Find the matching payment record ─────────────────────────────────────
    console.log(
      `[SislogWebhook] Looking up payment record for reference_code: ${transactionId}`,
    );
    const { data: payment, error: paymentError } = await supabase
      .from("subscription_payments")
      .select("*")
      .eq("reference_code", transactionId)
      .single();

    if (paymentError || !payment) {
      console.error(
        "[SislogWebhook] Payment not found for transactionId:",
        transactionId,
        paymentError,
      );
      return new Response("Payment not found", { status: 404 });
    }

    console.log(
      `[SislogWebhook] Found payment record:`,
      JSON.stringify(payment),
    );

    // ── FAILED PAYMENT (Sislog v1.3) ─────────────────────────────────────────
    // When entity === "00000" the wallet returned an error (e.g. user cancelled / wrong PIN)
    if (entity === "00000") {
      const decodedError = decodeURIComponent(errormessage || "Unknown error");
      console.warn(
        `[SislogWebhook] Payment failed for transactionId ${transactionId}: ${decodedError}`,
      );

      const { error: updateFailedError } = await supabase
        .from("subscription_payments")
        .update({
          status: "failed",
          sislog_response: {
            ...payment.sislog_response,
            failureReason: decodedError,
            provider,
            failedAt: paymentdatetime,
          },
        })
        .eq("id", payment.id);

      if (updateFailedError) {
        console.error(
          "[SislogWebhook] Failed to update payment status to failed:",
          updateFailedError,
        );
        throw updateFailedError;
      }

      // Aviso interno à LTS (só na primeira notificação de falha).
      if (payment.status !== "failed") {
        runInBackground(notifySubscriptionPaymentFailed(supabase, payment.id, decodedError));
      }

      // Must return 200 so Sislog stops retrying
      return new Response("OK", { status: 200 });
    }

    // ── SUCCESSFUL PAYMENT ───────────────────────────────────────────────────
    if (payment.status === "completed") {
      console.log(
        `[SislogWebhook] Payment for transactionId ${transactionId} is already processed.`,
      );
      // Already processed (Sislog retried) — respond 200 to stop retries.
      // Se os e-mails ainda não saíram (ex.: SMTP em falta), tenta de novo.
      // Sem as colunas *_notified_at (migração 20261009110000 por aplicar) não
      // há como saber se já foi enviado: assume que sim, para não duplicar.
      const hasNotifyColumns = "client_notified_at" in payment && "admin_notified_at" in payment;
      if (hasNotifyColumns && (!payment.client_notified_at || !payment.admin_notified_at)) {
        runInBackground(notifySubscriptionActivated(supabase, payment.id, { source: "webhook" }));
      }
      return new Response("OK", { status: 200 });
    }

    // Só os pagamentos pedidos à Sislog (M-Pesa / e-Mola) são confirmados aqui;
    // os do back office (transferência, numerário, oferta) não passam pelo webhook.
    if (!["mpesa", "emola"].includes(payment.payment_method) || payment.status === "cancelled") {
      console.warn(`[SislogWebhook] Pagamento ${payment.id} não é confirmável pelo webhook (${payment.payment_method}, ${payment.status}).`);
      return new Response("Payment not confirmable", { status: 409 });
    }

    // O valor pago tem de ser o valor pedido. Se não for, o plano não é
    // activado: o pagamento fica por confirmar à mão em Receitas (back office).
    if (!valueMatches(value, Number(payment.amount))) {
      console.error(
        `[SislogWebhook] Valor não corresponde para ${transactionId}: recebido "${value}", esperado ${payment.amount}.`,
      );
      await supabase
        .from("subscription_payments")
        .update({
          sislog_response: {
            ...payment.sislog_response,
            valueMismatch: { received: value, expected: payment.amount, entity, reference, provider, paymentdatetime },
          },
        })
        .eq("id", payment.id);
      runInBackground(
        notifySubscriptionPaymentFailed(
          supabase,
          payment.id,
          `Valor confirmado pela Sislog (${value}) diferente do valor pedido (${payment.amount}). Confirmar manualmente.`,
        ),
      );
      // 200 para a Sislog não repetir: repetir não muda o valor.
      return new Response("OK", { status: 200 });
    }

    // 1. Criar o período de subscrição (entra na fila). Feito ANTES de marcar o
    // pagamento como concluído: se falhar, devolvemos 500, a Sislog volta a
    // tentar e o pagamento continua 'pending'. É idempotente por payment_id.
    // Se a empresa já tem tempo pago, o período começa no dia seguinte ao fim
    // do último; senão começa hoje. O plano escolhido vale nesse período.
    const { data: period, error: periodError } = await supabase.rpc(
      "enqueue_subscription_period",
      {
        p_company_id: payment.company_id,
        p_plan_name: payment.plan_name,
        p_billing_cycle: payment.billing_cycle,
        p_amount: payment.amount,
        p_currency: payment.currency || "MZN",
        p_payment_method: payment.payment_method,
        p_payment_id: payment.id,
        p_source: "payment",
      },
    );
    if (periodError) {
      console.error("[SislogWebhook] enqueue_subscription_period failed:", periodError);
      throw periodError;
    }
    const periodRow = Array.isArray(period) ? period[0] : period;
    console.log(
      `[SislogWebhook] Period for company ${payment.company_id}: ${payment.plan_name} ${periodRow?.start_date} → ${periodRow?.end_date}`,
    );

    // 2. Mark payment as completed
    console.log(`[SislogWebhook] Marking payment ${payment.id} as completed`);
    const { error: updateCompleteError } = await supabase
      .from("subscription_payments")
      .update({
        status: "completed",
        sislog_response: {
          ...payment.sislog_response,
          entity,
          reference,
          value,
          provider,
          paymentdatetime,
          period_start: periodRow?.start_date ?? null,
          period_end: periodRow?.end_date ?? null,
        },
      })
      .eq("id", payment.id);

    if (updateCompleteError) {
      console.error(
        "[SislogWebhook] Failed to update payment status to completed:",
        updateCompleteError,
      );
      throw updateCompleteError;
    }

    // 2b. Voucher de desconto usado neste pagamento: só agora conta como usado.
    const voucher = payment.sislog_response?.voucher;
    if (voucher?.id) {
      const { error: voucherError } = await supabase.rpc("redeem_voucher", {
        p_voucher_id: voucher.id,
        p_company_id: payment.company_id,
        p_user_id: voucher.user_id ?? null,
        p_discount_applied: Number(voucher.discount) || 0,
      });
      if (voucherError) console.error("[SislogWebhook] redeem_voucher failed:", voucherError);
    }

    // 3. Factura no OfficeGest, emitida já (data de hoje), com as datas do
    // período na descrição. Em runInBackground para o runtime não cortar o
    // pedido quando respondemos à Sislog. Se falhar, o pagamento fica sem
    // officegest_document_id e o admin emite-a em Receitas → Sincronizar.
    // 4. E-mails de confirmação (cliente + LTS) DEPOIS da factura, para seguirem
    // com o PDF em anexo. Tudo em segundo plano, para responder 200 à Sislog de
    // imediato. notifySubscriptionActivated é idempotente
    // (client_notified_at / admin_notified_at) e regista tudo em email_log.
    runInBackground(
      fetch(`${supabaseUrl}/functions/v1/sync-officegest`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${supabaseServiceKey}`,
        },
        body: JSON.stringify({ payment_ids: [payment.id] }),
      })
        .then(async (r) => {
          const txt = await r.text().catch(() => "");
          console.log(`[SislogWebhook] OfficeGest sync result (${r.status}): ${txt}`);
        })
        .catch((e) => console.error("[SislogWebhook] OfficeGest sync failed:", e))
        // Se a factura falhou, não vale a pena esperar por ela.
        .then(() => notifySubscriptionActivated(supabase, payment.id, { source: "webhook", invoiceWaitSeconds: 5 }))
        .then((r) => console.log(`[SislogWebhook] Notifications for ${payment.id}:`, JSON.stringify(r))),
    );

    // Must return 200 so Sislog considers the notification delivered
    return new Response("OK", { status: 200 });
  } catch (error: any) {
    console.error("[SislogWebhook] Error processing Sislog webhook:", error);
    // Return 500 → Sislog will retry every 5 min up to 5 times
    return new Response("Internal Server Error", { status: 500 });
  }
});
