import { Injectable, signal } from '@angular/core';
import { friendlyErrorMessage } from '../utils/error-message';
import { t } from '../i18n/i18n';
import { SupabaseService } from './supabase.service';
import { CompanyService } from './company.service';
import { AuditLogService } from './audit-log.service';
import { auditChanges } from '../utils/audit-changes.util';

export interface Product {
  id: string;
  code: string;
  barcode?: string;
  company_id: string;
  name: string;
  description?: string;
  price: number;
  type: 'produto' | 'servico';
  /** null = sem controlo de stock. */
  stock?: number | null;
  unit?: string;
  is_active: boolean;
  created_at: string;
}

export interface ProductImportData {
  name: string;
  type: 'produto' | 'servico';
  code?: string;
  barcode?: string;
  description?: string;
  price: number;
  unit?: string;
  stock?: number | null;
  is_active?: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class ProductService {
  /** Motivo (já traduzido) da última operação de escrita falhada. */
  lastError: string | null = null;

  products = signal<Product[]>([]);
  isLoading = signal(false);

  constructor(
    private supabase: SupabaseService,
    private companyService: CompanyService,
    private auditLogService: AuditLogService
  ) {}

  async loadProducts() {
    const company = this.companyService.activeCompany();
    if (!company) return;

    this.isLoading.set(true);

    try {
      const { data, error } = await this.supabase.db
        .from('products')
        .select('*')
        .eq('company_id', company.id)
        .order('code', { ascending: true });

      if (error) throw error;

      this.products.set(data || []);
    } catch (error) {
      console.error('Erro ao carregar produtos:', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  async createProduct(productData: Omit<Product, 'id' | 'company_id' | 'created_at' | 'code'> & { code?: string }): Promise<Product | null> {
    const company = this.companyService.activeCompany();
    if (!company) return null;

    if (await this.isProductDuplicate(productData.name, productData.type)) {
      throw new Error(t('products.service.duplicateName'));
    }

    const { data, error } = await this.supabase.db
      .from('products')
      .insert({
        ...productData,
        company_id: company.id,
        is_active: true
      })
      .select()
      .single();

    // Re-throw so callers can inspect the error code (e.g. SUBSCRIPTION_FEATURE_DISABLED)
    if (error) throw error;

    await this.auditLogService.log(
      'Criou Produto/Serviço',
      'products',
      { name: data.name, code: data.code, price: data.price, type: data.type },
      data.id,
      data.name,
      company.id
    );

    // Reload from server to get the trigger-assigned code and correct ordering
    await this.loadProducts();
    return data;
  }

  async updateProduct(id: string, updates: Partial<Product>): Promise<boolean> {
    try {
      const prod = this.getProductById(id);
      if (updates.name && await this.isProductDuplicate(updates.name, updates.type || prod?.type, id)) {
        return false;
      }
      const { error } = await this.supabase.db
        .from('products')
        .update(updates)
        .eq('id', id);

      if (error) throw error;

      this.products.update(products =>
        products.map(p => p.id === id ? { ...p, ...updates } : p)
      );

      const changes = auditChanges(prod, updates);
      if (changes) {
        await this.auditLogService.log(
          'Atualizou Produto/Serviço',
          'products',
          changes,
          id,
          updates.name || prod?.name,
          prod?.company_id
        );
      }

      return true;
    } catch (error) {
      console.error('Erro ao actualizar produto:', error);
      this.lastError = friendlyErrorMessage(error, t('products.service.updateFailed'));
      return false;
    }
  }

  async deleteProduct(id: string): Promise<{ success: boolean; error?: string }> {
    try {
      const prod = this.getProductById(id);
      const companyId = prod?.company_id;
      const name = prod?.name;

      // Verificar se o produto já foi vendido
      const sold = await this.isProductSold(id);
      if (sold) {
        return { 
          success: false, 
          error: t('products.service.hasSales') 
        };
      }

      const { error } = await this.supabase.db
        .from('products')
        .delete()
        .eq('id', id);

      if (error) throw error;

      this.products.update(products => products.filter(p => p.id !== id));

      await this.auditLogService.log(
        'Eliminou Produto/Serviço',
        'products',
        { name },
        id,
        name,
        companyId
      );

      return { success: true };
    } catch (error: any) {
      console.error('Erro ao eliminar produto:', error);
      return { success: false, error: friendlyErrorMessage(error, t('products.service.deleteFailed')) };
    }
  }

  async isProductSold(productId: string): Promise<boolean> {
    try {
      const { count, error } = await this.supabase.db
        .from('invoice_items')
        .select('*', { count: 'exact', head: true })
        .eq('product_id', productId);

      if (error) throw error;
      return (count || 0) > 0;
    } catch (error) {
      console.error('Erro ao verificar vendas do produto:', error);
      return false;
    }
  }

  async toggleProductActiveStatus(id: string, currentStatus: boolean): Promise<boolean> {
    return this.updateProduct(id, { is_active: !currentStatus });
  }

  async isProductDuplicate(name: string, type?: Product['type'], excludeProductId?: string): Promise<boolean> {
    const company = this.companyService.activeCompany();
    if (!company || !name.trim()) return false;

    let query = this.supabase.db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', company.id)
      .ilike('name', name.trim());

    if (type) query = query.eq('type', type);
    if (excludeProductId) query = query.not('id', 'eq', excludeProductId);

    const { count, error } = await query;
    if (error) throw error;
    return (count || 0) > 0;
  }

  async isProductIdentifierDuplicate(
    field: 'code' | 'barcode',
    value: string | null | undefined,
    excludeProductId?: string
  ): Promise<boolean> {
    const company = this.companyService.activeCompany();
    const identifier = value?.trim();
    if (!company || !identifier) return false;

    let query = this.supabase.db
      .from('products')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', company.id)
      .eq(field, identifier);

    if (excludeProductId) query = query.not('id', 'eq', excludeProductId);

    const { count, error } = await query;
    if (error) throw error;
    return (count || 0) > 0;
  }

  async importProducts(products: ProductImportData[]): Promise<{ imported: number; error?: string }> {
    const company = this.companyService.activeCompany();
    if (!company) return { imported: 0, error: t('products.service.noActiveCompany') };

    try {
      const { data, error } = await this.supabase.db
        .from('products')
        .insert(products.map(product => ({
          ...product,
          stock: product.type === 'produto' ? product.stock ?? null : null,
          is_active: product.is_active ?? true,
          company_id: company.id
        })))
        .select('id, name, code, price, type');
      if (error) throw error;

      // Um só registo por importação: uma linha por produto enchia a auditoria.
      await this.auditLogService.log(
        'Importou Produtos/Serviços', 'products', { records_count: data?.length || 0 }, undefined, undefined, company.id
      );
      await this.loadProducts();
      return { imported: data?.length || 0 };
    } catch (error: any) {
      console.error('Erro ao importar produtos:', error);
      if (error?.code === '23505') {
        const detail = `${error?.message || ''} ${error?.details || ''}`;
        const field = t(detail.includes('barcode') ? 'products.service.fieldBarcode' : detail.includes('code') ? 'products.service.fieldCode' : 'products.service.fieldIdentifier');
        return { imported: 0, error: t('products.service.duplicateIdentifier', { field }) };
      }
      return { imported: 0, error: friendlyErrorMessage(error, t('products.service.importFailed')) };
    }
  }

  getProductById(id: string): Product | undefined {
    return this.products().find(p => p.id === id);
  }
}
