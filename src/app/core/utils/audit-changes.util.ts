/**
 * Alterações a gravar na auditoria: só os campos que mudaram, cada um com o
 * valor anterior e o novo. Antes gravava-se o formulário inteiro, e a auditoria
 * mostrava dezenas de campos que ninguém tinha alterado.
 */
export interface AuditChanges {
  updates: Record<string, unknown>;
  old: Record<string, unknown>;
}

const IGNORED_KEYS = new Set(['id', 'created_at', 'updated_at']);

/** Valor gravado no lugar do conteúdo de um ficheiro (ex.: logótipo em base64). */
const FILE_PLACEHOLDER = 'ficheiro';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]|$)/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

/** undefined, '' e espaços contam como vazio: não são uma alteração em relação a null. */
function normalize(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  if (Array.isArray(value) && value.length === 0) return null;
  return value;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  // Os valores numeric da base de dados podem chegar como texto ("1500.00").
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  // Uma coluna timestamp devolve data e hora; o formulário envia só a data.
  if (typeof a === 'string' && typeof b === 'string' && (DATE_ONLY.test(a) || DATE_ONLY.test(b)) && ISO_DATE.test(a) && ISO_DATE.test(b)) {
    return a.slice(0, 10) === b.slice(0, 10);
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function compact(value: unknown): unknown {
  return typeof value === 'string' && value.startsWith('data:') ? FILE_PLACEHOLDER : value;
}

/** Devolve null quando nada mudou. */
export function auditChanges(before: object | null | undefined, updates: object): AuditChanges | null {
  const result: AuditChanges = { updates: {}, old: {} };

  const compare = (previous: Record<string, unknown>, next: Record<string, unknown>) => {
    for (const [key, rawNew] of Object.entries(next)) {
      // undefined não é enviado à base de dados, logo não altera nada.
      if (IGNORED_KEYS.has(key) || rawNew === undefined) continue;
      const rawOld = previous[key];
      if (isPlainObject(rawNew)) {
        compare(isPlainObject(rawOld) ? rawOld : {}, rawNew);
        continue;
      }
      const oldValue = normalize(rawOld);
      const newValue = normalize(rawNew);
      if (sameValue(oldValue, newValue)) continue;
      result.updates[key] = compact(newValue);
      result.old[key] = compact(oldValue);
    }
  };

  compare((before ?? {}) as Record<string, unknown>, updates as Record<string, unknown>);
  return Object.keys(result.updates).length ? result : null;
}
