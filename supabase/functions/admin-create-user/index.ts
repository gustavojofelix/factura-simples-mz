import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { accountOrigin, siteUrl } from "../_shared/account-url.ts"
import { detailsTable, emailLayout, escapeHtml, getSmtpConfig, isEmail, sendEmail } from "../_shared/email.ts"

// Contas criadas no back office, com o mesmo fluxo do registo: só o nome da
// conta e o e-mail. O dono recebe um link para confirmar o e-mail e definir a
// palavra-passe (/definir-senha); a primeira empresa é criada quando entrar.
//
//   { action: 'create', accountName, email }
//   { action: 'resend', userId }   volta a enviar o link a uma conta pendente

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    status,
  })
}

const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{1,30}[a-z0-9])$/

/** Igual a slugifyAccount (src/app/core/utils/tenant.util.ts). */
function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
}

function randomSuffix(): string {
  return crypto.randomUUID().slice(0, 6)
}

/** Endereço a partir do nome (ou do e-mail). As colisões resolve-as a base de dados. */
function slugFor(accountName: string, email: string): string {
  for (const candidate of [slugify(accountName), slugify(email.split('@')[0])]) {
    if (SLUG_PATTERN.test(candidate)) return candidate
  }
  return `conta-${randomSuffix()}`
}

// O link abre a app com o token e só é gasto quando o dono carrega em "Entrar":
// os filtros de e-mail que abrem os links não o invalidam.
// deno-lint-ignore no-explicit-any
function setupUrl(properties: any, fallbackType: string): string {
  const params = new URLSearchParams({
    token_hash: properties.hashed_token,
    type: properties.verification_type ?? fallbackType,
  })
  return `${siteUrl()}/#/definir-senha?${params}`
}

// deno-lint-ignore no-explicit-any
async function sendSetupEmail(admin: any, userId: string, email: string, accountName: string, slug: string | null, link: string) {
  const safeLink = escapeHtml(link)
  const inner = `
      <p>Olá,</p>
      <p>Foi criada a conta <strong>${escapeHtml(accountName)}</strong> no ISPC Fácil para si. Falta só confirmar o seu e-mail e definir a palavra-passe.</p>
      ${detailsTable([
        ['Endereço da conta', accountOrigin(slug).replace(/^https?:\/\//, '')],
        ['E-mail de acesso', email],
      ])}
      <p style="text-align:center;margin:28px 0;">
        <a href="${safeLink}" style="background-color:#f16c39;color:#ffffff;padding:14px 28px;text-decoration:none;border-radius:8px;font-weight:bold;font-size:14px;display:inline-block;">Confirmar e-mail e definir palavra-passe</a>
      </p>
      <p>Os 14 dias de teste só começam a contar quando entrar pela primeira vez.</p>
      <p style="font-size:12px;color:#6b7280;">O link tem validade limitada e só pode ser usado uma vez. Se expirar, peça-nos um novo.<br/>Se o botão não funcionar, copie este link para o navegador:<br/><span style="word-break:break-all;">${safeLink}</span></p>`

  return await sendEmail(admin, {
    kind: 'account_invite',
    to: email,
    subject: 'Confirme a sua conta no ISPC Fácil',
    html: emailLayout('Confirme a sua conta', inner),
    relatedTable: 'auth.users',
    relatedId: userId,
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false } }
    )

    // Só administradores da plataforma. A chave anónima passa no verify_jwt,
    // por isso o papel de quem chama é verificado aqui.
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    const { data: callerData, error: callerError } = jwt
      ? await admin.auth.getUser(jwt)
      : { data: null, error: new Error('missing token') }
    const caller = callerData?.user
    if (callerError || !caller) throw new HttpError(401, 'Sessão inválida. Entre novamente no sistema.')

    const { data: callerProfile } = await admin
      .from('profiles')
      .select('role, status')
      .eq('id', caller.id)
      .maybeSingle()
    if (callerProfile?.role !== 'admin' || callerProfile?.status === 'suspended') {
      throw new HttpError(403, 'Apenas administradores da plataforma podem criar contas.')
    }

    const body = await req.json().catch(() => ({}))

    // Antes de criar seja o que for: sem e-mail o dono não teria como entrar.
    if (!getSmtpConfig()) {
      throw new HttpError(503, 'O serviço de e-mail não está configurado, por isso não é possível enviar o convite.')
    }

    if (body.action === 'resend') {
      if (typeof body.userId !== 'string' || !body.userId) throw new HttpError(400, 'Conta não indicada.')

      const { data: target } = await admin.auth.admin.getUserById(body.userId)
      const user = target?.user
      if (!user?.email) throw new HttpError(404, 'Conta não encontrada.')

      const confirmed = !!user.email_confirmed_at
      if (confirmed && user.user_metadata?.needs_password !== true) {
        throw new HttpError(409, 'Esta conta já foi confirmada. Se o dono não consegue entrar, deve usar "Esqueceu-se da palavra-passe?".')
      }

      // Confirmou mas não chegou a definir a palavra-passe: o convite já não serve.
      const type = confirmed ? 'recovery' : 'invite'
      const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type, email: user.email })
      if (linkError || !link?.properties?.hashed_token) {
        console.error('generateLink (resend):', linkError)
        throw new HttpError(500, 'Não foi possível gerar um novo link.')
      }

      const { data: account } = await admin
        .from('accounts')
        .select('name, slug')
        .eq('owner_user_id', user.id)
        .maybeSingle()

      const sent = await sendSetupEmail(
        admin, user.id, user.email, account?.name || user.email, account?.slug ?? null, setupUrl(link.properties, type)
      )
      if (!sent.ok) throw new HttpError(502, 'Não foi possível enviar o e-mail. Tente novamente.')
      return json({ success: true, emailSent: true, userId: user.id })
    }

    if (body.action !== 'create') throw new HttpError(400, 'Pedido inválido. Actualize a página e tente novamente.')

    const accountName = typeof body.accountName === 'string' ? body.accountName.trim() : ''
    if (accountName.length < 2 || accountName.length > 120) throw new HttpError(400, 'Indique o nome da conta.')
    if (!isEmail(body.email)) throw new HttpError(400, 'Indique um e-mail válido.')
    const email = body.email.trim().toLowerCase()

    const { data: existing } = await admin
      .from('profiles')
      .select('id')
      .eq('email', email)
      .limit(1)
    if (existing?.length) throw new HttpError(409, 'Já existe um utilizador com este e-mail.')

    // Os mesmos dados que o registo envia: handle_new_user cria o perfil e a conta.
    const slug = slugFor(accountName, email)
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({
      type: 'invite',
      email,
      options: {
        data: {
          account_slug: slug,
          account_name: accountName,
          company_name: accountName,
          needs_password: true,
        },
      },
    })
    if (linkError || !link?.user || !link.properties?.hashed_token) {
      console.error('generateLink (create):', linkError)
      const exists = /already|exists/i.test(linkError?.message ?? '')
      throw new HttpError(exists ? 409 : 500, exists
        ? 'Já existe um utilizador com este e-mail.'
        : 'Não foi possível criar a conta.')
    }
    const userId = link.user.id

    // handle_new_user engole os erros para não bloquear o registo: confirmar a conta.
    const findAccount = () => admin.from('accounts').select('slug').eq('owner_user_id', userId).maybeSingle()
    let { data: account } = await findAccount()
    if (!account) {
      const { error: insertError } = await admin.from('accounts').insert({
        slug: `${slug.slice(0, 25).replace(/-+$/, '')}-${randomSuffix()}`,
        name: accountName,
        owner_user_id: userId,
      })
      if (insertError) {
        console.error('Falha ao criar a conta:', insertError)
        await admin.auth.admin.deleteUser(userId)
        throw new HttpError(500, 'Não foi possível criar a conta.')
      }
      account = (await findAccount()).data
    }

    const sent = await sendSetupEmail(
      admin, userId, email, accountName, account?.slug ?? null, setupUrl(link.properties, 'invite')
    )
    // A conta existe mesmo que o e-mail falhe: fica pendente e pode reenviar-se.
    return json({ success: true, emailSent: sent.ok, userId })
  } catch (error) {
    if (error instanceof HttpError) return json({ success: false, error: error.message }, error.status)
    console.error('admin-create-user:', error)
    return json({ success: false, error: 'Erro interno do servidor.' }, 500)
  }
})
