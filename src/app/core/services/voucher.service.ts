import { Injectable, signal } from '@angular/core';
import { SupabaseService } from './supabase.service';
import { AuditLogService } from './audit-log.service';
import { auditChanges } from '../utils/audit-changes.util';
import { currentLocale, t } from '../i18n/i18n';

export interface Voucher {
  id?: string;
  code: string;
  description?: string;
  discount_type: 'percentage' | 'fixed_amount' | 'trial_days';
  discount_value: number;
  scope: 'global' | 'specific_company' | 'specific_user';
  target_company_id?: string | null;
  target_user_email?: string | null;
  max_uses?: number | null;
  uses_count?: number;
  min_amount?: number | null;
  valid_from?: string;
  valid_until?: string | null;
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
  target_company?: {
    id: string;
    name: string;
    email?: string;
    nuit?: string;
  } | null;
}

export interface VoucherRedemption {
  id?: string;
  voucher_id: string;
  company_id?: string | null;
  user_id?: string | null;
  discount_applied: number;
  redeemed_at?: string;
  company_name?: string;
  user_email?: string;
  voucher_code?: string;
}

export interface VoucherValidationResult {
  valid: boolean;
  message: string;
  voucher?: Pick<Voucher, 'id' | 'code' | 'discount_type' | 'discount_value'>;
  discountAmount?: number;
  finalPrice?: number;
}

@Injectable({
  providedIn: 'root'
})
export class VoucherService {
  vouchers = signal<Voucher[]>([]);
  loading = signal<boolean>(false);

  constructor(
    private supabase: SupabaseService,
    private auditLogService: AuditLogService
  ) {}

  async loadVouchers(): Promise<Voucher[]> {
    this.loading.set(true);
    try {
      const { data, error } = await this.supabase.client
        .from('vouchers')
        .select(`
          *,
          target_company:companies(id, name, email, nuit)
        `)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error loading vouchers:', error);
        return [];
      }

      const list: Voucher[] = (data || []).map((row: any) => ({
        ...row,
        discount_value: Number(row.discount_value),
        min_amount:     Number(row.min_amount) || 0,
        uses_count:     Number(row.uses_count)  || 0
      }));

      this.vouchers.set(list);
      return list;
    } catch (err) {
      console.error('Exception loading vouchers:', err);
      return [];
    } finally {
      this.loading.set(false);
    }
  }

  async createVoucher(voucher: Partial<Voucher>): Promise<Voucher | null> {
    const code = (voucher.code || '').trim().toUpperCase();
    if (!code) throw new Error(t('messages.voucher.codeRequired'));

    const payload = {
      code,
      description:       voucher.description || '',
      discount_type:     voucher.discount_type || 'percentage',
      discount_value:    Number(voucher.discount_value) || 0,
      scope:             voucher.scope || 'global',
      target_company_id: voucher.scope === 'specific_company' ? voucher.target_company_id : null,
      target_user_email: voucher.scope === 'specific_user' ? (voucher.target_user_email || '').trim().toLowerCase() : null,
      max_uses:          voucher.max_uses != null && !isNaN(Number(voucher.max_uses)) ? Number(voucher.max_uses) : null,
      // Always send as number — never use falsy check that treats 0 as "no minimum"
      min_amount:        Number(voucher.min_amount) || 0,
      valid_from:        voucher.valid_from || new Date().toISOString(),
      valid_until:       voucher.valid_until || null,
      is_active:         voucher.is_active !== false
    };

    const { data, error } = await this.supabase.client
      .from('vouchers')
      .insert(payload)
      .select(`
        *,
        target_company:companies(id, name, email, nuit)
      `)
      .single();

    if (error) {
      console.error('Error creating voucher:', error);
      throw new Error(error.message || t('messages.voucher.createError'));
    }

    await this.auditLogService.log('Criou Voucher Promocional', 'vouchers', { scope: payload.scope }, data?.id, payload.code);
    await this.loadVouchers();
    return data;
  }

  async updateVoucher(id: string, voucher: Partial<Voucher>): Promise<boolean> {
    const payload: any = {
      description:       voucher.description || '',
      discount_type:     voucher.discount_type || 'percentage',
      discount_value:    Number(voucher.discount_value) || 0,
      scope:             voucher.scope || 'global',
      target_company_id: voucher.scope === 'specific_company' ? voucher.target_company_id : null,
      target_user_email: voucher.scope === 'specific_user' ? (voucher.target_user_email || '').trim().toLowerCase() : null,
      max_uses:          voucher.max_uses != null && !isNaN(Number(voucher.max_uses)) ? Number(voucher.max_uses) : null,
      // Always send as number — never use falsy check that treats 0 as "no minimum"
      min_amount:        Number(voucher.min_amount) || 0,
      valid_until:       voucher.valid_until || null,
      is_active:         voucher.is_active !== false,
      updated_at:        new Date().toISOString()
    };

    if (voucher.code) {
      payload.code = voucher.code.trim().toUpperCase();
    }

    const { error } = await this.supabase.client
      .from('vouchers')
      .update(payload)
      .eq('id', id);

    if (error) {
      console.error('Error updating voucher:', error);
      return false;
    }

    const previous = this.vouchers().find(v => v.id === id);
    const changes = auditChanges(previous, payload);
    if (changes) {
      await this.auditLogService.log('Atualizou Voucher Promocional', 'vouchers', changes, id, payload.code || previous?.code);
    }
    await this.loadVouchers();
    return true;
  }

  async toggleVoucherActive(id: string, isActive: boolean): Promise<boolean> {
    const { error } = await this.supabase.client
      .from('vouchers')
      .update({ is_active: isActive, updated_at: new Date().toISOString() })
      .eq('id', id);

    if (error) {
      console.error('Error toggling voucher state:', error);
      return false;
    }

    await this.auditLogService.log(
      isActive ? 'Ativou Voucher' : 'Desativou Voucher',
      'vouchers',
      null,
      id,
      this.vouchers().find(v => v.id === id)?.code
    );

    await this.loadVouchers();
    return true;
  }

  async deleteVoucher(id: string): Promise<boolean> {
    const { error } = await this.supabase.client
      .from('vouchers')
      .delete()
      .eq('id', id);

    if (error) {
      console.error('Error deleting voucher:', error);
      return false;
    }

    await this.auditLogService.log('Eliminou Voucher Promocional', 'vouchers', null, id, this.vouchers().find(v => v.id === id)?.code);
    await this.loadVouchers();
    return true;
  }

  /**
   * Valida o voucher para um plano e ciclo. O preço e o desconto são calculados
   * no servidor (subscription_quote): o cliente não lê a tabela de vouchers.
   */
  async validateVoucher(
    rawCode: string,
    companyId: string,
    planName: string,
    billingCycle: string
  ): Promise<VoucherValidationResult> {
    const code = (rawCode || '').trim().toUpperCase();
    if (!code) {
      return { valid: false, message: t('messages.voucher.enterCode') };
    }

    const { data, error } = await this.supabase.client.rpc('subscription_quote', {
      p_company_id: companyId,
      p_plan_name: planName,
      p_billing_cycle: billingCycle,
      p_voucher_code: code
    });

    if (error || !data) {
      console.error('Error validating voucher:', error);
      return { valid: false, message: t('messages.voucher.notFound') };
    }

    if (data.voucher_error || !data.voucher) {
      const minAmount = Number(data.min_amount) || 0;
      const messages: Record<string, string> = {
        NOT_FOUND: t('messages.voucher.notFound'),
        DISABLED: t('messages.voucher.disabled'),
        NOT_YET_ACTIVE: t('messages.voucher.notYetActive'),
        EXPIRED: t('messages.voucher.expired'),
        USAGE_LIMIT: t('messages.voucher.usageLimit'),
        OTHER_COMPANY: t('messages.voucher.otherCompany'),
        OTHER_USER: t('messages.voucher.otherUser'),
        MIN_AMOUNT: t('messages.voucher.minAmount', {
          amount: minAmount.toLocaleString(currentLocale(), { minimumFractionDigits: 2 })
        })
      };
      return { valid: false, message: messages[data.voucher_error] || t('messages.voucher.notFound') };
    }

    return {
      valid: true,
      message: t('messages.voucher.applied'),
      voucher: {
        id: data.voucher.id,
        code: data.voucher.code,
        discount_type: data.voucher.discount_type,
        discount_value: Number(data.voucher.discount_value) || 0
      },
      discountAmount: Number(data.discount_amount) || 0,
      finalPrice: Number(data.final_price) || 0
    };
  }

  /**
   * Activa um plano a 0 MZN com um voucher que cobre o valor total. O servidor
   * valida o voucher, regista o resgate e cria o período de subscrição.
   */
  async activatePlanWithVoucher(
    companyId: string,
    planName: string,
    billingCycle: string,
    code: string
  ): Promise<{ ok: boolean; error?: string }> {
    const { error } = await this.supabase.client.rpc('activate_plan_with_voucher', {
      p_company_id: companyId,
      p_plan_name: planName,
      p_billing_cycle: billingCycle,
      p_voucher_code: (code || '').trim().toUpperCase()
    });
    if (error) {
      console.error('Error activating plan with voucher:', error);
      return { ok: false, error: error.message };
    }
    await this.auditLogService.log(
      'Ativou/Atualizou Subscrição da Empresa',
      'subscription_periods',
      { planName, billingCycle, amount: 0, source: 'voucher', voucher: code },
      undefined,
      planName,
      companyId
    );
    return { ok: true };
  }

  async getRedemptions(voucherId?: string): Promise<VoucherRedemption[]> {
    try {
      let query = this.supabase.client
        .from('voucher_redemptions')
        .select(`
          *,
          vouchers(code),
          companies(name)
        `)
        .order('redeemed_at', { ascending: false });

      if (voucherId) {
        query = query.eq('voucher_id', voucherId);
      }

      const { data, error } = await query;
      if (error) {
        console.error('Error loading redemptions:', error);
        return [];
      }

      return (data || []).map((row: any) => ({
        id: row.id,
        voucher_id: row.voucher_id,
        company_id: row.company_id,
        user_id: row.user_id,
        discount_applied: Number(row.discount_applied),
        redeemed_at: row.redeemed_at,
        company_name: row.companies?.name || 'Cliente Geral',
        voucher_code: row.vouchers?.code || t('messages.voucher.codeFallback')
      }));
    } catch (err) {
      console.error('Exception loading redemptions:', err);
      return [];
    }
  }
}
