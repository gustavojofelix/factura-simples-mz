import { Injectable, inject } from '@angular/core';
import { SupabaseService } from './supabase.service';
import { AuditLogService } from './audit-log.service';
import { ConfirmDialogService } from './confirm-dialog.service';
import { ToastService } from './toast.service';
import { auditChanges } from '../utils/audit-changes.util';
import { friendlyErrorMessage, friendlyFunctionError } from '../utils/error-message';

export type AdminAccountState = 'active' | 'pending' | 'suspended' | 'no_account' | 'deleted';

export interface AdminAccountCompany {
  id: string;
  name: string;
  nuit: string | null;
  company_code: string | null;
  province: string | null;
  status: string | null;
  plan: string | null;
  plan_expiry: string | null;
}

/** Conta (subscritor) como a devolve admin_accounts_overview. */
export interface AdminAccount {
  owner_id: string;
  account_id: string | null;
  account_name: string | null;
  slug: string | null;
  subscriber_code: string | null;
  owner_name: string | null;
  email: string | null;
  phone: string | null;
  state: AdminAccountState;
  created_at: string;
  last_sign_in_at: string | null;
  user_count: number;
  companies: AdminAccountCompany[];
}

export const ACCOUNT_STATE_LABELS: Record<AdminAccountState, string> = {
  active: 'Activa',
  pending: 'Pendente',
  suspended: 'Suspensa',
  no_account: 'Sem conta',
  deleted: 'Eliminada'
};

export const ACCOUNT_STATE_CLASSES: Record<AdminAccountState, string> = {
  active: 'bg-green-100 text-green-700 border-green-200',
  pending: 'bg-amber-100 text-amber-700 border-amber-200',
  suspended: 'bg-red-100 text-red-700 border-red-200',
  no_account: 'bg-gray-100 text-gray-600 border-gray-200',
  deleted: 'bg-gray-100 text-gray-500 border-gray-200'
};

/** Nome a mostrar: o da conta ou, sem conta, o do utilizador. */
export function accountDisplayName(account: AdminAccount): string {
  return account.account_name || account.owner_name || account.email || '—';
}

/** Gestão de contas no back office. As mensagens ficam em português (só administradores). */
@Injectable({ providedIn: 'root' })
export class AdminAccountsService {
  private supabase = inject(SupabaseService);
  private auditLog = inject(AuditLogService);
  private confirmDialog = inject(ConfirmDialogService);
  private toast = inject(ToastService);

  async list(): Promise<AdminAccount[]> {
    const { data, error } = await this.supabase.db.rpc('admin_accounts_overview');
    if (error) throw error;
    return (data ?? []) as AdminAccount[];
  }

  /** Cria a conta e envia ao dono o link para confirmar o e-mail. Lança um Error com a mensagem a mostrar. */
  async create(accountName: string, email: string): Promise<{ userId: string; emailSent: boolean }> {
    const name = accountName.trim();
    const cleanEmail = email.trim().toLowerCase();
    const data = await this.invoke({ action: 'create', accountName: name, email: cleanEmail }, 'Não foi possível criar a conta.');
    await this.auditLog.log(
      'Novo Subscritor Criado',
      'admin_subscribers',
      { name, email: cleanEmail },
      data.userId,
      name
    );
    return { userId: data.userId, emailSent: data.emailSent };
  }

  async resendInvite(account: AdminAccount): Promise<void> {
    try {
      await this.invoke({ action: 'resend', userId: account.owner_id }, 'Não foi possível reenviar o convite.');
    } catch (error) {
      this.toast.error((error as Error).message);
      return;
    }
    this.toast.success(`Convite reenviado para ${account.email}.`);
    await this.auditLog.log(
      'Convite de Conta Reenviado',
      'admin_subscribers',
      { email: account.email },
      account.owner_id,
      accountDisplayName(account)
    );
  }

  private async invoke(body: Record<string, unknown>, fallback: string): Promise<{ userId: string; emailSent: boolean }> {
    const { data, error } = await this.supabase.client.functions.invoke('admin-create-user', { body });
    if (error) throw new Error(await friendlyFunctionError(error, fallback));
    if (!data?.success) throw new Error(data?.error || fallback);
    return data;
  }

  /** Pede confirmação e suspende ou reactiva a conta inteira. Devolve true se mudou. */
  async toggleSuspend(account: AdminAccount): Promise<boolean> {
    const suspending = account.state !== 'suspended';
    const name = accountDisplayName(account);
    const confirmed = await this.confirmDialog.confirm({
      title: suspending ? 'Suspender conta?' : 'Reactivar conta?',
      message: suspending
        ? `O dono e todos os utilizadores convidados de "${name}" deixam de ter acesso, incluindo os pontos de venda.`
        : `O dono e os utilizadores convidados de "${name}" voltam a ter acesso.`,
      confirmLabel: suspending ? 'Suspender' : 'Reactivar',
      danger: suspending
    });
    if (!confirmed) return false;

    const status = suspending ? 'suspended' : 'active';
    const { error } = await this.supabase.db.rpc('admin_set_account_status', { p_owner_id: account.owner_id, p_status: status });
    if (error) {
      this.toast.error(friendlyErrorMessage(error, 'Não foi possível alterar o estado da conta.'));
      return false;
    }
    await this.auditLog.log(
      suspending ? 'Subscritor Suspenso' : 'Subscritor Ativado',
      'admin_subscribers',
      { subscriber_id: account.owner_id, new_status: status },
      account.owner_id,
      name
    );
    return true;
  }

  /** Lança o erro da base de dados se alguma gravação falhar. */
  async update(account: AdminAccount, changes: { account_name: string; owner_name: string; phone: string }): Promise<void> {
    const next = {
      account_name: changes.account_name.trim() || null,
      owner_name: changes.owner_name.trim() || null,
      phone: changes.phone.trim() || null
    };
    if (account.account_id && next.account_name !== account.account_name) {
      const { error } = await this.supabase.db.from('accounts').update({ name: next.account_name }).eq('id', account.account_id);
      if (error) throw error;
    }
    const { error } = await this.supabase.db
      .from('profiles')
      .update({ full_name: next.owner_name, phone: next.phone })
      .eq('id', account.owner_id);
    if (error) throw error;

    await this.auditLog.log(
      'Perfil de Subscritor Atualizado',
      'admin_subscribers',
      auditChanges({ account_name: account.account_name, owner_name: account.owner_name, phone: account.phone }, next),
      account.owner_id,
      next.account_name || next.owner_name || account.email || ''
    );
  }
}
