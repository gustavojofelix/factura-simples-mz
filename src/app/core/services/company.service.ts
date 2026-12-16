import { Injectable, signal, computed, effect, untracked } from '@angular/core';
import { friendlyErrorMessage } from '../utils/error-message';
import { SupabaseService } from './supabase.service';
import { AuthService } from './auth.service';
import { AuditLogService } from './audit-log.service';
import { auditChanges } from '../utils/audit-changes.util';
import { AccountService } from './account.service';
import type { CompanyBankAccount } from './company-bank-account.service';
import { t } from '../i18n/i18n';

export interface Company {
  id: string;
  user_id: string;
  account_id: string;
  name: string;
  nuit: string;
  entity_type?: 'singular' | 'collective';
  address: string;
  country?: string;
  postal_code?: string;
  phone?: string;
  email: string;
  currency: string;
  invoice_prefix: string;
  invoice_number: number;
  logo_url?: string;
  nuit_document_url?: string;
  commercial_activity_document_url?: string;
  category1?: string;
  category2?: string;
  category3?: string;
  business_volume?: string;
  /** @deprecated Ver company_bank_accounts. */
  bank_name?: string;
  /** @deprecated Ver company_bank_accounts. */
  bank_account?: string;
  bank_iban?: string;
  bank_swift?: string;
  nib?: string;
  mpesa_number?: string;
  emola_number?: string;
  documents_metadata?: {
    province?: string;
    district?: string;
    administrativePost?: string;
  };
  status?: 'active' | 'suspended' | 'trial';
  created_at: string;
  updated_at: string;
}

/**
 * True when the company has something to show in the bank-details block: at
 * least one account marked "show on invoice", or M-Pesa / e-Mola. When
 * `accounts` is not available (null/undefined: not loaded, read failed or
 * migration not applied) it falls back to the legacy single-bank columns on
 * `companies` (deprecated, kept until the data migration is verified).
 */
export function companyHasBankDetails(
  company: Company | null | undefined,
  accounts?: CompanyBankAccount[] | null
): boolean {
  if (!company) return false;
  if (accounts?.some(account => account.show_on_invoice)) return true;
  if ([company.mpesa_number, company.emola_number].some(value => !!value?.trim())) return true;
  if (Array.isArray(accounts)) return false;
  return [
    company.bank_name, company.bank_account, company.bank_iban, company.bank_swift, company.nib
  ].some(value => !!value?.trim());
}

@Injectable({
  providedIn: 'root'
})
export class CompanyService {
  companies = signal<Company[]>([]);
  activeCompany = signal<Company | null>(null);
  activeRole = signal<string | null>(null);
  isLoading = signal(false);

  isCompanySuspended = computed(() => this.activeCompany()?.status === 'suspended');

  constructor(
    private supabase: SupabaseService,
    private authService: AuthService,
    private auditLogService: AuditLogService,
    private accountService: AccountService
  ) {
    // As empresas listadas são sempre as da conta activa.
    effect(() => {
      const user = this.authService.currentUser();
      const account = this.accountService.activeAccount();
      if (user && account) {
        if (untracked(this.activeCompany)?.account_id !== account.id) {
          this.activeCompany.set(null);
          this.activeRole.set(null);
        }
        this.loadCompanies();
      } else {
        this.companies.set([]);
        this.activeCompany.set(null);
        this.activeRole.set(null);
      }
    }, { allowSignalWrites: true });
  }

  /** Pedido em curso por conta: o effect e os guards pedem as empresas ao mesmo tempo no arranque. */
  private loadingCompanies: { accountId: string; promise: Promise<void> } | null = null;
  /** Papel do utilizador nas empresas partilhadas, vindo da própria listagem (evita outra consulta). */
  private sharedRoles = new Map<string, string>();

  loadCompanies(): Promise<void> {
    const account = this.accountService.activeAccount();
    if (this.loadingCompanies && this.loadingCompanies.accountId === account?.id) {
      return this.loadingCompanies.promise;
    }
    const promise = this.fetchCompanies().finally(() => {
      if (this.loadingCompanies?.promise === promise) this.loadingCompanies = null;
    });
    if (account) this.loadingCompanies = { accountId: account.id, promise };
    return promise;
  }

  private async fetchCompanies() {
    const user = this.authService.currentUser();
    const account = this.accountService.activeAccount();
    if (!user || !account) return;

    this.isLoading.set(true);

    try {
      const [
        { data: ownedCompanies, error: ownedError },
        { data: sharedCompanies, error: sharedError }
      ] = await Promise.all([
        this.supabase.db
          .from('companies')
          .select('*')
          .eq('user_id', user.id)
          .eq('account_id', account.id)
          .order('created_at', { ascending: false }),
        this.supabase.db
          .from('company_users')
          .select('company_id, role, companies(*)')
          .eq('user_id', user.id)
          .neq('role', 'owner')
      ]);

      if (ownedError) throw ownedError;
      if (sharedError) throw sharedError;

      const sharedRows = (sharedCompanies || [])
        .filter((cu: any) => cu.companies !== null && cu.companies.account_id === account.id);
      const shared = sharedRows.map((cu: any) => cu.companies);

      // A conta pode ter mudado enquanto a consulta corria.
      if (this.accountService.activeAccount()?.id !== account.id) return;

      this.sharedRoles = new Map(sharedRows.map((cu: any) => [cu.company_id as string, cu.role as string]));
      const allCompanies = [...(ownedCompanies || []), ...shared];
      this.companies.set(allCompanies);

      if (allCompanies.length > 0 && !this.activeCompany()) {
        const savedCompanyId = localStorage.getItem(this.activeCompanyKey(account.id));
        const company = savedCompanyId
          ? allCompanies.find(c => c.id === savedCompanyId) || allCompanies[0]
          : allCompanies[0];
        await this.setActiveCompany(company);
      }
    } catch (error) {
      console.error('Erro ao carregar empresas:', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  private activeCompanyKey(accountId: string): string {
    return `activeCompanyId:${accountId}`;
  }

  async setActiveCompany(company: Company) {
    this.activeCompany.set(company);
    localStorage.setItem(this.activeCompanyKey(company.account_id), company.id);
    this.activeRole.set(null);
    try {
      const role = await this.getUserRole(company.id);
      this.activeRole.set(role);
    } catch (error) {
      console.error('Erro ao buscar cargo do utilizador:', error);
    }
  }

  async createCompany(companyData: Partial<Company>): Promise<Company | null> {
    const user = this.authService.currentUser();
    // Só o titular cria empresas, e sempre dentro da conta activa.
    const account = this.accountService.activeAccount();
    if (!user || !account?.is_owner) return null;

    const { data, error } = await this.supabase.db
      .from('companies')
      .insert({
        ...companyData,
        user_id: user.id,
        account_id: account.id
      })
      .select()
      .single();

    // Re-throw so callers can inspect the error code (e.g. SUBSCRIPTION_FEATURE_DISABLED)
    if (error) throw error;

    this.companies.update(companies => [...companies, data]);
    await this.setActiveCompany(data);

    await this.auditLogService.log(
      'Criou Empresa',
      'settings',
      { company_name: data.name, nuit: data.nuit },
      data.id,
      data.name,
      data.id
    );

    return data;
  }

  async updateCompany(id: string, updates: Partial<Company>, skipAuditLog = false): Promise<boolean> {
    try {
      await this.updateCompanyOrThrow(id, updates, skipAuditLog);
      return true;
    } catch (error) {
      console.error('Erro ao actualizar empresa:', error);
      return false;
    }
  }

  /** Igual a updateCompany, mas propaga o erro para o chamador mostrar o motivo. */
  async updateCompanyOrThrow(id: string, updates: Partial<Company>, skipAuditLog = false): Promise<void> {
    const oldCompany = this.companies().find(c => c.id === id);
    const { error } = await this.supabase.db
      .from('companies')
      .update(updates)
      .eq('id', id);

    if (error) throw error;

    this.companies.update(companies =>
      companies.map(c => c.id === id ? { ...c, ...updates } : c)
    );

    if (this.activeCompany()?.id === id) {
      this.activeCompany.update(c => c ? { ...c, ...updates } : null);
    }

    const changes = skipAuditLog ? null : auditChanges(oldCompany, updates);
    if (changes) {
      await this.auditLogService.log(
        'Atualizou Configurações da Empresa',
        'settings',
        changes,
        id,
        updates.name || oldCompany?.name,
        id
      );
    }
  }

  async deleteCompany(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const oldCompany = this.companies().find(c => c.id === id);
      // A conta tem sempre pelo menos uma empresa (o servidor aplica a mesma regra).
      if (this.companies().length <= 1) {
        return { success: false, error: t('company.service.lastCompany') };
      }

      // 1. Check for dependent records
      const checks = [
        { table: 'invoices', label: t('company.service.recordInvoices') },
        { table: 'products', label: t('company.service.recordProducts') },
        { table: 'clients', label: t('company.service.recordClients') },
        { table: 'tax_declarations', label: t('company.service.recordDeclarations') }
      ];

      for (const check of checks) {
        const { count, error: countError } = await this.supabase.db
          .from(check.table)
          .select('*', { count: 'exact', head: true })
          .eq('company_id', id);

        if (countError) throw countError;

        if (count && count > 0) {
          return { 
            success: false, 
            error: t('company.service.hasRecords', { records: check.label }) 
          };
        }
      }

      // 2. Perform deletion if no records found
      const { error } = await this.supabase.db
        .from('companies')
        .delete()
        .eq('id', id);

      if (error) throw error;

      this.companies.update(companies => companies.filter(c => c.id !== id));

      if (this.activeCompany()?.id === id) {
        const remaining = this.companies();
        if (remaining.length > 0) {
          await this.setActiveCompany(remaining[0]);
        } else {
          this.activeCompany.set(null);
          this.activeRole.set(null);
        }
      }

      await this.auditLogService.log(
        'Eliminou Empresa',
        'settings',
        { company_name: oldCompany?.name, nuit: oldCompany?.nuit },
        id,
        oldCompany?.name,
        id
      );

      return { success: true };
    } catch (error: any) {
      console.error('Erro ao deletar empresa:', error);
      return { success: false, error: friendlyErrorMessage(error, t('company.service.deleteFailed')) };
    }
  }

  async getUserRole(companyId: string): Promise<string | null> {
    const user = this.authService.currentUser();
    if (!user) return null;

    const company = this.companies().find(c => c.id === companyId);
    if (company?.user_id === user.id) return 'owner';
    const knownRole = this.sharedRoles.get(companyId);
    if (company && knownRole) return knownRole;

    const { data, error } = await this.supabase.db
      .from('company_users')
      .select('role')
      .eq('company_id', companyId)
      .eq('user_id', user.id)
      .limit(1)
      .maybeSingle();

    if (error || !data) return null;
    return data.role;
  }

  /**
   * Verifica se um NUIT já está registado por qualquer entidade da plataforma.
   * O RLS impede o cliente de consultar empresas de outros subscritores, pelo
   * que a verificação é delegada numa RPC que devolve apenas sim/não.
   *
   * Em caso de falha de rede devolve `true` (disponível) — o trigger
   * `enforce_company_nuit_unique` é a garantia final no servidor.
   */
  async isNuitAvailable(nuit: string, excludeCompanyId?: string): Promise<boolean> {
    const clean = (nuit || '').replace(/\D/g, '');
    if (clean.length !== 9) return true;

    const { data, error } = await this.supabase.db.rpc('is_company_nuit_available', {
      p_nuit: clean,
      p_exclude_company_id: excludeCompanyId ?? null
    });

    if (error) {
      console.warn('Não foi possível verificar o NUIT antecipadamente:', error.message);
      return true;
    }

    return data !== false;
  }

  /** Mensagem legível para o erro de NUIT duplicado devolvido pelo servidor. */
  static isDuplicateNuitError(error: any): boolean {
    return error?.details === 'DUPLICATE_COMPANY_NUIT';
  }

  isOwner(companyId: string): boolean {
    const user = this.authService.currentUser();
    if (!user) return false;

    const company = this.companies().find(c => c.id === companyId);
    return company?.user_id === user.id;
  }
}

