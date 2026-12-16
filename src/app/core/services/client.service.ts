import { Injectable, signal } from '@angular/core';
import { friendlyErrorMessage } from '../utils/error-message';
import { t } from '../i18n/i18n';
import { SupabaseService } from './supabase.service';
import { CompanyService } from './company.service';
import { AuditLogService } from './audit-log.service';
import { auditChanges } from '../utils/audit-changes.util';

export interface Client {
  id: string;
  client_code: string;
  company_id: string;
  name: string;
  nuit?: string;
  email?: string;
  phone?: string;
  address?: string;
  industry?: string;
  document_url?: string;
  document_type?: string;
  is_active: boolean;
  created_at: string;
}

export interface ClientImportData {
  name: string;
  nuit: string;
  email: string;
  phone?: string;
  address: string;
  industry?: string;
  is_active?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class ClientService {
  /** Motivo (já traduzido) da última operação de escrita falhada. */
  lastError: string | null = null;

  clients = signal<Client[]>([]);
  isLoading = signal(false);

  constructor(
    private supabase: SupabaseService,
    private companyService: CompanyService,
    private auditLogService: AuditLogService
  ) { }

  async loadClients() {
    const company = this.companyService.activeCompany();
    if (!company) return;

    this.isLoading.set(true);

    try {
      const { data, error } = await this.supabase.db
        .from('clients')
        .select('*')
        .eq('company_id', company.id)
        // "Consumidor final" é um cliente técnico das vendas do POS.
        .eq('is_walk_in', false)
        .order('client_code', { ascending: true });

      if (error) throw error;

      this.clients.set(data || []);
    } catch (error) {
      console.error('Erro ao carregar clientes:', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  async createClient(clientData: Omit<Client, 'id' | 'company_id' | 'created_at'>): Promise<Client | null> {
    const company = this.companyService.activeCompany();
    if (!company) return null;

    const { data, error } = await this.supabase.db
      .from('clients')
      .insert({
        ...clientData,
        company_id: company.id,
        is_active: true
      })
      .select()
      .single();

    // Re-throw so callers can inspect the error code (e.g. SUBSCRIPTION_FEATURE_DISABLED)
    if (error) throw error;

    await this.auditLogService.log(
      'Criou Cliente',
      'clients',
      { name: data.name, nuit: data.nuit },
      data.id,
      data.name,
      company.id
    );

    // Reload from server to get the trigger-assigned client_code and correct ordering
    await this.loadClients();
    return data;
  }

  async importClients(clients: ClientImportData[]): Promise<{ imported: number; error?: string }> {
    const company = this.companyService.activeCompany();
    if (!company) return { imported: 0, error: t('clients.service.noActiveCompany') };
    if (!clients.length) return { imported: 0 };

    try {
      const { data, error } = await this.supabase.db
        .from('clients')
        .insert(clients.map(client => ({
          ...client,
          company_id: company.id,
          is_active: client.is_active ?? true
        })))
        .select('id, name, nuit');

      if (error) throw error;

      // Um só registo por importação: uma linha por cliente enchia a auditoria.
      await this.auditLogService.log(
        'Importou Clientes',
        'clients',
        { records_count: data?.length || 0 },
        undefined,
        undefined,
        company.id
      );

      await this.loadClients();
      return { imported: data?.length || 0 };
    } catch (error: any) {
      console.error('Erro ao importar clientes:', error);
      return { imported: 0, error: friendlyErrorMessage(error, t('clients.service.importFailed')) };
    }
  }

  async updateClient(id: string, updates: Partial<Client>): Promise<boolean> {
    try {
      const client = this.getClientById(id);
      const { error } = await this.supabase.db
        .from('clients')
        .update(updates)
        .eq('id', id);

      if (error) throw error;

      this.clients.update(clients =>
        clients.map(c => c.id === id ? { ...c, ...updates } : c)
      );

      const changes = auditChanges(client, updates);
      if (changes) {
        await this.auditLogService.log(
          'Atualizou Cliente',
          'clients',
          changes,
          id,
          updates.name || client?.name,
          client?.company_id
        );
      }

      return true;
    } catch (error) {
      console.error('Erro ao actualizar cliente:', error);
      this.lastError = friendlyErrorMessage(error, t('clients.service.updateFailed'));
      return false;
    }
  }

  async deleteClient(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const client = this.getClientById(id);
      const companyId = client?.company_id;
      const name = client?.name;

      // Verificar se o cliente já possui facturas
      const used = await this.isClientUsed(id);
      if (used) {
        return {
          success: false,
          error: t('clients.service.hasInvoices')
        };
      }

      const { error } = await this.supabase.db
        .from('clients')
        .delete()
        .eq('id', id);

      if (error) throw error;

      this.clients.update(clients => clients.filter(c => c.id !== id));

      await this.auditLogService.log(
        'Eliminou Cliente',
        'clients',
        { name },
        id,
        name,
        companyId
      );

      return { success: true };
    } catch (error: any) {
      console.error('Erro ao eliminar cliente:', error);
      return { success: false, error: friendlyErrorMessage(error, t('clients.service.deleteFailed')) };
    }
  }

  async isClientUsed(clientId: string): Promise<boolean> {
    try {
      const { count, error } = await this.supabase.db
        .from('invoices')
        .select('*', { count: 'exact', head: true })
        .eq('client_id', clientId);

      if (error) throw error;
      return (count || 0) > 0;
    } catch (error) {
      console.error('Erro ao verificar facturas do cliente:', error);
      return false;
    }
  }

  async toggleClientActiveStatus(id: string, currentStatus: boolean): Promise<boolean> {
    return this.updateClient(id, { is_active: !currentStatus });
  }

  async isNuitDuplicate(nuit: string, excludeClientId?: string): Promise<boolean> {
    const company = this.companyService.activeCompany();
    if (!company || !nuit) return false;

    try {
      let query = this.supabase.db
        .from('clients')
        .select('id', { count: 'exact', head: true })
        .eq('company_id', company.id)
        .eq('nuit', nuit);

      if (excludeClientId) {
        query = query.not('id', 'eq', excludeClientId);
      }

      const { count, error } = await query;
      if (error) throw error;
      return (count || 0) > 0;
    } catch (error) {
      console.error('Erro ao verificar NUIT duplicado:', error);
      return false;
    }
  }

  getClientById(id: string): Client | undefined {
    return this.clients().find(c => c.id === id);
  }
}
