// E-mail de acompanhamento (follow-up) a um subscritor, enviado do back office.
// O texto é escrito (ou revisto) pelo administrador; aqui só se aplica a moldura
// da marca e o botão de entrada. Só administradores da plataforma.
//
// Body: { userId: string, subject: string, message: string }
// Resposta: { success, error? }

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.8";
import { accountOrigin } from "../_shared/account-url.ts";
import { adminRecipients, emailLayout, escapeHtml, isEmail, sendEmail } from "../_shared/email.ts";
import { type Localized, normalizeLanguage, pick } from "../_shared/i18n.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const MAX_SUBJECT = 150;
const MAX_MESSAGE = 4000;

const OPEN_APP: Localized = {
  "pt-MZ": "Entrar no ISPC Fácil",
  "en-GB": "Open ISPC Fácil",
  "fr-FR": "Ouvrir ISPC Fácil",
};

/** Ao contrário dos e-mails automáticos, a este pode responder-se (replyTo). */
const FOOTER: Localized = {
  "pt-MZ": "Precisa de ajuda? Basta responder a este e-mail.",
  "en-GB": "Need help? Just reply to this e-mail.",
  "fr-FR": "Besoin d'aide ? Répondez simplement à cet e-mail.",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** Texto simples → parágrafos (linha em branco) e quebras de linha. */
function toParagraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, "<br/>")}</p>`)
    .join("\n");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, error: "Método não permitido." }, 405);

  try {
    const db = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { persistSession: false } },
    );

    // A chave anónima passa no verify_jwt: o papel de quem chama verifica-se aqui.
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return json({ success: false, error: "Não autenticado." }, 401);
    const { data: caller, error: callerError } = await db.auth.getUser(token);
    if (callerError || !caller?.user) {
      return json({ success: false, error: "Sessão inválida. Entre novamente no sistema." }, 401);
    }
    const { data: callerProfile } = await db
      .from("profiles")
      .select("role, status")
      .eq("id", caller.user.id)
      .maybeSingle();
    if (callerProfile?.role !== "admin" || callerProfile?.status === "suspended") {
      return json({ success: false, error: "Apenas administradores da plataforma podem enviar este e-mail." }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const userId = typeof body.userId === "string" ? body.userId.trim() : "";
    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    const message = typeof body.message === "string" ? body.message.replace(/\r\n?/g, "\n").trim() : "";
    if (!userId) return json({ success: false, error: "Conta não indicada." }, 400);
    if (!subject || subject.length > MAX_SUBJECT) {
      return json({ success: false, error: `Indique um assunto com até ${MAX_SUBJECT} caracteres.` }, 400);
    }
    if (!message || message.length > MAX_MESSAGE) {
      return json({ success: false, error: `Escreva uma mensagem com até ${MAX_MESSAGE} caracteres.` }, 400);
    }

    const [{ data: profile }, { data: account }] = await Promise.all([
      db.from("profiles").select("email, status, language").eq("id", userId).maybeSingle(),
      db.from("accounts").select("slug, status").eq("owner_user_id", userId).maybeSingle(),
    ]);
    if (!profile || !isEmail(profile.email)) {
      return json({ success: false, error: "Esta conta não tem um e-mail válido." }, 404);
    }
    if (
      profile.status === "suspended" || account?.status === "suspended" ||
      String(account?.slug ?? "").startsWith("eliminada-")
    ) {
      return json({ success: false, error: "A conta está suspensa ou eliminada." }, 409);
    }

    const language = normalizeLanguage(profile.language);
    const inner = `
      ${toParagraphs(message)}
      <p style="text-align:center;margin:28px 0;">
        <a href="${escapeHtml(accountOrigin(account?.slug))}" style="background-color:#f16c39;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:bold;font-size:14px;display:inline-block;">${escapeHtml(pick(OPEN_APP, language))}</a>
      </p>`;

    const sent = await sendEmail(db, {
      kind: "account_follow_up",
      to: profile.email,
      replyTo: adminRecipients()[0],
      subject,
      html: emailLayout(subject, inner, pick(FOOTER, language), language),
      text: message,
      relatedTable: "profiles",
      relatedId: userId,
    });
    if (!sent.ok) {
      return json({ success: false, error: "Não foi possível enviar o e-mail. Tente novamente." }, 502);
    }
    return json({ success: true });
  } catch (error) {
    console.error("admin-follow-up:", error);
    return json({ success: false, error: "Erro interno do servidor." }, 500);
  }
});
