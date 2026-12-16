import { currentLocale, t, tOptional } from '../i18n/i18n';

export interface FormattedAuditItem {
  label: string;
  value: string;
  isChange?: boolean;
  oldValue?: string;
  newValue?: string;
  /** Registos antigos: o valor foi guardado, mas sem o anterior não se sabe se mudou. */
  unverified?: boolean;
}

/** Linha de audit_logs (ou da vista admin_audit_logs) tal como as páginas a lêem. */
export interface AuditLogRow {
  id: string;
  created_at: string;
  user_id: string | null;
  user_email: string | null;
  company_id?: string | null;
  action: string;
  category: string;
  entity_name: string | null;
  details: any;
  ip_address?: string | null;
}

/** Um registo pronto a ler: "<actor> <phrase>: <entity>", mais o que mudou. */
export interface AuditSentence {
  actor: string;
  phrase: string;
  entity: string;
  changes: FormattedAuditItem[];
  details: FormattedAuditItem[];
  unverified: FormattedAuditItem[];
}

const CURRENCY_KEYS = new Set([
  'price', 'amount', 'total', 'subtotal', 'tax_amount', 'old_total', 'new_total',
  'invoice_total', 'amount_paid', 'amount_pending', 'ispc_amount', 'min_amount',
  'monthly_price', 'three_months_price', 'six_months_price', 'yearly_price',
  'opening_float', 'expected', 'counted', 'difference'
]);

/** Texto livre: nunca é um código, por isso não se traduz (ex.: um cliente chamado "Outro"). */
const FREE_TEXT_KEYS = new Set([
  'name', 'full_name', 'company_name', 'client', 'client_name', 'company', 'notes', 'reason', 'address',
  'description', 'title', 'reference', 'old_name', 'new_name', 'nome', 'staff', 'product'
]);

/** Dados técnicos, sem significado para quem lê. */
const HIDDEN_KEYS = new Set([
  'slug', 'created_at', 'updated_at', 'content', 'closed_companies', 'at'
]);

/** Pares antes/depois gravados como campos soltos: [anterior, novo, rótulo]. */
const CHANGE_PAIRS: readonly (readonly [string, string, string])[] = [
  ['old_role', 'new_role', 'role'],
  ['old_name', 'new_name', 'name'],
  ['old_total', 'new_total', 'total'],
  ['old_status', 'new_status', 'status'],
  ['previous_status', 'status', 'status'],
  ['de', 'para', 'status'],
  ['old_number', 'invoice_number', 'invoice_number']
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT_LENGTH = 160;
const MAX_NESTED_DEPTH = 3;

/** Formata datas ISO; por omissão DD/MM/AAAA (as páginas da empresa passam o formato de Configurações > Sistema). */
export type AuditDateFormatter = (iso: string) => string;

/**
 * Troca um valor técnico (ex.: o UUID de uma empresa ou utilizador) pelo nome
 * correspondente; devolve undefined quando não o conhece.
 */
export type AuditValueResolver = (key: string, value: unknown) => string | undefined;

function normalizeAuditKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function isEmptyAuditValue(val: unknown): boolean {
  return val === null || val === undefined || val === ''
    || (Array.isArray(val) && val.length === 0)
    || (typeof val === 'object' && !Array.isArray(val) && Object.keys(val as object).length === 0);
}

function shorten(text: string): string {
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH - 1)}…` : text;
}

/** Campo sem interesse para o leitor: identificadores que não se conseguem trocar por um nome. */
function isTechnical(key: string, val: unknown, resolve?: AuditValueResolver): boolean {
  const normalizedKey = normalizeAuditKey(key);
  if (HIDDEN_KEYS.has(normalizedKey)) return true;
  if (/(^|_)id$/.test(normalizedKey) || (typeof val === 'string' && UUID.test(val))) return !resolve?.(key, val);
  return false;
}

export function formatAuditValue(key: string, val: any, formatDate?: AuditDateFormatter, resolve?: AuditValueResolver): string {
  if (isEmptyAuditValue(val)) return t('audit.timeline.empty');

  const resolved = resolve?.(key, val);
  if (resolved) return resolved;

  if (Array.isArray(val)) {
    return val.some(item => item !== null && typeof item === 'object')
      ? t('audit.timeline.fileUpdated')
      : shorten(val.map(item => formatAuditValue(key, item, formatDate, resolve)).join(', '));
  }
  if (typeof val === 'object') {
    return shorten(Object.entries(val)
      .filter(([k, v]) => !isEmptyAuditValue(v) && !isTechnical(k, v, resolve))
      .map(([k, v]) => `${formatAuditLabel(k)}: ${formatAuditValue(k, v, formatDate, resolve)}`)
      .join(' · '));
  }

  const normalizedKey = normalizeAuditKey(key);

  if (typeof val === 'boolean') {
    if (normalizedKey === 'is_active') return t(val ? 'common.status.active' : 'audit.values.deactivated');
    return t(val ? 'common.actions.yes' : 'common.actions.no');
  }

  // Os valores monetários podem vir como texto (ex.: "1500.00").
  if (CURRENCY_KEYS.has(normalizedKey) && typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val.trim())) {
    val = Number(val);
  }

  if (typeof val === 'number') {
    if (CURRENCY_KEYS.has(normalizedKey)) {
      return new Intl.NumberFormat(currentLocale(), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }).format(val) + ' MZN';
    }
    if (normalizedKey === 'tax_rate' || normalizedKey === 'discount_percent') return `${val}%`;
    if (normalizedKey === 'records_count') return t('audit.formatter.recordsCount', { count: val });
    return val.toString();
  }

  const str = String(val).trim();

  // Ficheiros e ligações: interessa saber que mudaram, não o endereço.
  if (normalizedKey.endsWith('_url') || /^(data:|https?:\/\/)/i.test(str)) return t('audit.timeline.fileUpdated');

  if (!FREE_TEXT_KEYS.has(normalizedKey)) {
    const known = tOptional(`audit.values.${str.toLowerCase()}`);
    if (known) return known;
    // Códigos sem tradução: "servicos_liberais" → "Servicos liberais".
    if (/^[a-z]+(_[a-z0-9]+)+$/.test(str)) {
      const words = str.replace(/_/g, ' ');
      return words.charAt(0).toUpperCase() + words.slice(1);
    }
  }

  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}.*)?$/.test(str)) {
    const d = new Date(str);
    if (!isNaN(d.getTime())) return formatDate ? formatDate(str) : d.toLocaleDateString(currentLocale());
  }

  // Os textos de e-mail podem ter HTML.
  return shorten(str.replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/\s+/g, ' ').trim());
}

function knownLabel(key: string): string | undefined {
  return tOptional(`audit.fields.${normalizeAuditKey(key)}`);
}

export function formatAuditLabel(key: string): string {
  const known = knownLabel(key);
  if (known) return known;
  const words = normalizeAuditKey(key).replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function changeItem(
  key: string, oldVal: unknown, newVal: unknown,
  formatDate?: AuditDateFormatter, resolve?: AuditValueResolver
): FormattedAuditItem {
  const isFile = normalizeAuditKey(key).endsWith('_url');
  if (isFile || Array.isArray(newVal) && newVal.some(v => v !== null && typeof v === 'object')) {
    const value = t(isEmptyAuditValue(newVal) ? 'audit.timeline.fileRemoved' : 'audit.timeline.fileUpdated');
    return { label: formatAuditLabel(key), value };
  }
  const oldValue = formatAuditValue(key, oldVal, formatDate, resolve);
  const newValue = formatAuditValue(key, newVal, formatDate, resolve);
  return {
    label: formatAuditLabel(key),
    value: t('audit.formatter.changeFromTo', { old: oldValue, new: newValue }),
    isChange: true,
    oldValue,
    newValue
  };
}

export function formatAuditDetails(
  rawDetails: any,
  formatDate?: AuditDateFormatter,
  resolve?: AuditValueResolver
): FormattedAuditItem[] {
  if (!rawDetails) return [];

  let details = rawDetails;
  if (typeof details === 'string') {
    try {
      details = JSON.parse(details);
    } catch {
      return [{ label: t('audit.formatter.details'), value: details }];
    }
  }
  if (typeof details !== 'object' || details === null) {
    return [{ label: t('audit.formatter.details'), value: String(details) }];
  }

  const items: FormattedAuditItem[] = [];
  const consumed = new Set(['updates', 'old', 'changes']);

  // 1. Alterações com o valor anterior. Sem ele (registos antigos, que guardavam
  //    o formulário inteiro) o campo fica marcado como não confirmado.
  const oldValues = details.old && typeof details.old === 'object' ? details.old : {};
  const saved = { ...(details.changes ?? {}), ...(details.updates ?? {}) };
  for (const [key, newVal] of Object.entries(saved)) {
    if (isTechnical(key, newVal, resolve)) continue;
    if (Object.prototype.hasOwnProperty.call(oldValues, key)) {
      const item = changeItem(key, oldValues[key], newVal, formatDate, resolve);
      if (!item.isChange || item.oldValue !== item.newValue) items.push(item);
    } else if (!isEmptyAuditValue(newVal) && knownLabel(key)) {
      items.push({ label: formatAuditLabel(key), value: formatAuditValue(key, newVal, formatDate, resolve), unverified: true });
    }
  }

  // 2. Pares antes/depois gravados como campos soltos.
  for (const [oldKey, newKey, labelKey] of CHANGE_PAIRS) {
    if (isEmptyAuditValue(details[oldKey]) || isEmptyAuditValue(details[newKey]) || consumed.has(newKey)) continue;
    consumed.add(oldKey).add(newKey);
    const item = changeItem(labelKey, details[oldKey], details[newKey], formatDate, resolve);
    if (item.oldValue !== item.newValue) items.push(item);
  }

  // 3. Restantes campos, sem os vazios nem os técnicos.
  for (const [key, val] of Object.entries(details)) {
    if (!consumed.has(key)) pushAuditItems(items, key, val, formatDate, resolve, 1);
  }
  return items;
}

/** Acrescenta um campo à lista, abrindo os objectos campo a campo. */
function pushAuditItems(
  items: FormattedAuditItem[],
  key: string,
  val: any,
  formatDate: AuditDateFormatter | undefined,
  resolve: AuditValueResolver | undefined,
  depth: number
): void {
  if (isEmptyAuditValue(val) || isTechnical(key, val, resolve)) return;
  if (typeof val === 'object' && !Array.isArray(val) && depth < MAX_NESTED_DEPTH) {
    for (const [subKey, subVal] of Object.entries(val)) {
      pushAuditItems(items, subKey, subVal, formatDate, resolve, depth + 1);
    }
    return;
  }
  items.push({ label: formatAuditLabel(key), value: formatAuditValue(key, val, formatDate, resolve) });
}

/** "Gerou Factura (Emitiu Rascunho)" → "gerou_factura_emitiu_rascunho". */
function auditActionKey(action: string): string {
  return action
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

/**
 * As acções ficam gravadas em português; a frase legível, na língua da
 * interface, está em audit.phrases.<acção normalizada> ("criou um cliente").
 */
export function getAuditPhrase(action: string | null | undefined): string {
  if (!action) return '';
  // Acções com um sufixo variável: "Atualizou Secção do Site (hero)".
  return tOptional(`audit.phrases.${auditActionKey(action)}`)
    ?? tOptional(`audit.phrases.${auditActionKey(action.replace(/\s*\([^)]*\)\s*$/, ''))}`)
    ?? t('audit.timeline.fallback', { action });
}

/** A mesma frase como título: "Criou um cliente". */
export function getAuditActionLabel(action: string | null | undefined): string {
  const phrase = getAuditPhrase(action);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** Transforma um registo numa frase: quem, o que fez, a quê, e o que mudou. */
export function describeAuditLog(
  log: AuditLogRow,
  userName: string,
  formatDate?: AuditDateFormatter,
  resolve?: AuditValueResolver
): AuditSentence {
  const details = log.details && typeof log.details === 'object' ? { ...log.details } : log.details;
  let actor = userName;

  if (details && typeof details === 'object') {
    // No POS a sessão é a do terminal; quem agiu foi o funcionário identificado pelo PIN.
    if (log.category === 'pos') {
      actor = details.staff || details.waiter || userName;
      delete details.staff;
      delete details.waiter;
    }
    // Nos acessos, o e-mail é o do próprio utilizador e o motivo é uma mensagem técnica.
    if (log.category === 'auth') {
      delete details.email;
      delete details.method;
      delete details.reason;
    }
  }

  const entity = log.entity_name && !UUID.test(log.entity_name) && log.category !== 'auth' ? log.entity_name : '';
  const items = formatAuditDetails(details, formatDate, resolve).filter(i => i.isChange || i.value !== entity);

  return {
    actor,
    phrase: getAuditPhrase(log.action),
    entity,
    changes: items.filter(i => i.isChange),
    details: items.filter(i => !i.isChange && !i.unverified),
    unverified: items.filter(i => i.unverified)
  };
}

/** Os detalhes de um registo numa só linha de texto (exportação CSV). */
export function auditDetailsText(sentence: AuditSentence): string {
  return [...sentence.changes, ...sentence.details].map(i => `${i.label}: ${i.value}`).join(' | ');
}

/** Célula CSV. O apóstrofo impede o Excel de executar como fórmula um texto começado por =, +, - ou @. */
export function auditCsvCell(value: string | null | undefined): string {
  const text = value ?? '';
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
}

export interface AuditCategory {
  id: string;
  label: string;
}

/** Categorias gravadas em audit_logs.category; o rótulo está em audit.categories.<id>. */
export const AUDIT_CATEGORY_IDS = [
  'auth', 'clients', 'products', 'invoices', 'reports', 'declarations',
  'payments', 'pos', 'settings', 'users', 'subscriptions', 'system'
] as const;

/** Categorias que não aparecem no filtro da empresa, mas cujas entradas podem lá surgir. */
const EXTRA_CATEGORY_IDS = [
  'security', 'admin_companies', 'admin_subscribers', 'admin_activities',
  'subscription_plans', 'subscription_payments', 'subscription_periods', 'platform_settings', 'vouchers', 'landing_content', 'ai_knowledge'
];

/** Categorias com o rótulo na língua da interface (chamar em tempo de execução). */
export function getAuditCategories(): AuditCategory[] {
  return AUDIT_CATEGORY_IDS.map(id => ({ id, label: t(`audit.categories.${id}`) }));
}

export function getAuditCategoryLabel(category: string): string {
  return (AUDIT_CATEGORY_IDS as readonly string[]).includes(category) || EXTRA_CATEGORY_IDS.includes(category)
    ? t(`audit.categories.${category}`)
    : category;
}

export function getAuditCategoryBadge(category: string): string {
  switch (category) {
    case 'auth': return 'bg-cyan-50 border-cyan-200 text-cyan-700';
    case 'clients': return 'bg-sky-50 border-sky-200 text-sky-700';
    case 'products': return 'bg-violet-50 border-violet-200 text-violet-700';
    case 'invoices': return 'bg-indigo-50 border-indigo-200 text-indigo-700';
    case 'reports': return 'bg-emerald-50 border-emerald-200 text-emerald-700';
    case 'declarations': return 'bg-amber-50 border-amber-200 text-amber-700';
    case 'payments': return 'bg-green-50 border-green-200 text-green-700';
    case 'pos': return 'bg-teal-50 border-teal-200 text-teal-700';
    case 'settings': return 'bg-purple-50 border-purple-200 text-purple-700';
    case 'users': return 'bg-pink-50 border-pink-200 text-pink-700';
    case 'subscriptions': return 'bg-rose-50 border-rose-200 text-rose-700';
    default: return 'bg-slate-50 border-slate-200 text-slate-700';
  }
}

export function getAuditCategoryIcon(category: string): string {
  switch (category) {
    case 'auth': return 'login';
    case 'clients': return 'people';
    case 'products': return 'inventory_2';
    case 'invoices': return 'receipt_long';
    case 'reports': return 'bar_chart';
    case 'declarations': return 'description';
    case 'payments': return 'payments';
    case 'pos': return 'point_of_sale';
    case 'settings': return 'settings';
    case 'users': return 'manage_accounts';
    case 'subscriptions': return 'workspace_premium';
    case 'security': return 'shield';
    case 'admin_companies': return 'business';
    case 'admin_subscribers': return 'people';
    case 'subscription_payments': return 'payments';
    case 'subscription_plans':
    case 'subscription_periods': return 'workspace_premium';
    case 'vouchers': return 'local_offer';
    default: return 'history';
  }
}
