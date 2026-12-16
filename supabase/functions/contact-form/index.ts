import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import {
  detailsTable,
  emailLayout,
  escapeHtml,
  isEmail,
  sanitizeHeader,
  sendEmail,
  uniqueEmails,
} from "../_shared/email.ts";

// Formulário de contacto da página inicial. É público (o visitante não tem
// sessão), por isso o destinatário é fixo no servidor e há um limite de envios
// por hora, por endereço IP e no total, contado em public.email_log.

const DEFAULT_CONTACT_EMAIL = "info@ispcfacil.com";
const KIND = "contact_form";
const MAX_PER_IP_PER_HOUR = 5;
const MAX_TOTAL_PER_HOUR = 60;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** O IP nunca é guardado em claro, só o seu resumo. */
async function hashIp(req: Request, salt: string): Promise<string> {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${ip}`));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, code: "METHOD_NOT_ALLOWED" }, 405);

  try {
    const body = (await req.json().catch(() => null)) ?? {};
    const name = sanitizeHeader(text(body.name, 120));
    const email = text(body.email, 254);
    const subject = sanitizeHeader(text(body.subject, 150));
    const message = text(body.message, 5000);
    if (name.length < 2 || !isEmail(email) || subject.length < 3 || message.length < 10) {
      return json({ success: false, code: "INVALID_INPUT" }, 400);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!supabaseUrl || !serviceKey) return json({ success: false, code: "SERVER_CONFIG" }, 500);
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const ipHash = await hashIp(req, serviceKey);
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recent = () =>
      db.from("email_log")
        .select("id", { count: "exact", head: true })
        .eq("kind", KIND)
        .eq("status", "sent")
        .gte("created_at", since);
    const [byIp, total] = await Promise.all([recent().eq("related_id", ipHash), recent()]);
    if (byIp.error || total.error) {
      console.error("[contact-form] rate limit check failed:", byIp.error ?? total.error);
      return json({ success: false, code: "SERVER_ERROR" }, 500);
    }
    if ((byIp.count ?? 0) >= MAX_PER_IP_PER_HOUR || (total.count ?? 0) >= MAX_TOTAL_PER_HOUR) {
      return json({ success: false, code: "RATE_LIMITED" }, 429);
    }

    const inner = `
      <p>Recebeu uma nova mensagem pelo formulário de contacto da página inicial.</p>
      ${detailsTable([
        ["Nome", name],
        ["Email", email],
        ["Assunto", subject],
        ["Data/Hora", new Date().toLocaleString("pt-PT", { timeZone: "Africa/Maputo" })],
      ])}
      <p><strong>Mensagem</strong></p>
      <p>${escapeHtml(message).replace(/\r?\n/g, "<br>")}</p>`;

    const configured = uniqueEmails([Deno.env.get("CONTACT_FORM_EMAIL")]);
    const result = await sendEmail(db, {
      kind: KIND,
      to: configured.length ? configured : DEFAULT_CONTACT_EMAIL,
      replyTo: email,
      subject: `[Contacto] ${subject}`,
      html: emailLayout(
        "Nova mensagem de contacto",
        inner,
        "Para responder ao visitante, basta responder a este e-mail.",
      ),
      text: `Nome: ${name}\nEmail: ${email}\nAssunto: ${subject}\n\n${message}`,
      relatedTable: KIND,
      relatedId: ipHash,
    });

    if (!result.ok) return json({ success: false, code: "SEND_FAILED" }, 502);
    return json({ success: true });
  } catch (error) {
    console.error("[contact-form] unexpected error:", error);
    return json({ success: false, code: "SERVER_ERROR" }, 500);
  }
});
