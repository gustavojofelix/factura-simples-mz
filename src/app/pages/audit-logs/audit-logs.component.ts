import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { CompanyService } from '../../core/services/company.service';
import { SupabaseService } from '../../core/services/supabase.service';
import { PaginationComponent, PageChangeEvent } from '../../shared/components/pagination.component';
import { PreferencesService } from '../../core/services/preferences.service';
import {
  AuditLogRow,
  AuditSentence,
  auditCsvCell,
  auditDetailsText,
  describeAuditLog,
  getAuditCategories,
  getAuditCategoryLabel
} from '../../core/utils/audit-formatter.util';
import { AuditTimelineComponent } from '../../shared/components/audit-timeline.component';
import { TranslatePipe } from '../../core/i18n/translate.pipe';
import { t } from '../../core/i18n/i18n';
import { saveFile } from '../../core/utils/file-save';

@Component({
  selector: 'app-audit-logs',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginationComponent, AuditTimelineComponent, TranslatePipe],
  template: `
    <div class="p-4 sm:p-6 max-w-5xl mx-auto space-y-6">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 class="text-3xl font-extrabold text-slate-900 tracking-tight">{{ 'audit.page.title' | t }}</h1>
          <p class="text-slate-500 text-sm mt-1">{{ 'audit.page.subtitle' | t }}</p>
        </div>
        <button (click)="exportToCSV()" class="flex items-center space-x-2 px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-xl hover:bg-slate-50 transition-all font-semibold shadow-sm text-sm">
          <svg class="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span>{{ 'audit.page.exportCsv' | t }}</span>
        </button>
      </div>

      <!-- Filters Panel -->
      <div class="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <!-- Company Selector -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{{ 'audit.filters.company' | t }}</label>
            <select [(ngModel)]="selectedCompanyId" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-700 focus:ring-2 focus:ring-orange-500 outline-none">
              <option value="all">{{ 'audit.filters.allCompanies' | t }}</option>
              <option *ngFor="let comp of companyService.companies()" [value]="comp.id">{{ comp.name }}</option>
            </select>
          </div>

          <!-- Category Filter -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{{ 'audit.filters.category' | t }}</label>
            <select [ngModel]="selectedCategory()" (ngModelChange)="onCategoryChange($event)"
              class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-700 focus:ring-2 focus:ring-orange-500 outline-none">
              <option value="all">{{ 'audit.filters.allCategories' | t }}</option>
              <option *ngFor="let cat of categories" [value]="cat.id">{{ cat.label }}</option>
            </select>
          </div>

          <!-- Start Date -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{{ 'audit.filters.startDate' | t }}</label>
            <input type="date" [(ngModel)]="startDate" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-700 focus:ring-2 focus:ring-orange-500 outline-none">
          </div>

          <!-- End Date -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{{ 'audit.filters.endDate' | t }}</label>
            <input type="date" [(ngModel)]="endDate" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-700 focus:ring-2 focus:ring-orange-500 outline-none">
          </div>
        </div>

        <div class="flex items-center gap-4">
          <!-- Text Search -->
          <div class="flex-1">
            <input type="text" [ngModel]="searchTerm()" (ngModelChange)="onSearchInput($event)" [placeholder]="'audit.filters.searchPlaceholder' | t"
              class="w-full px-4 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500">
          </div>
          <button (click)="clearFilters()" class="text-xs font-semibold text-slate-500 hover:text-orange-500 transition-colors uppercase tracking-wider">
            {{ 'audit.filters.clear' | t }}
          </button>
        </div>
      </div>

      <div *ngIf="loadError()" class="bg-red-50 border border-red-200 text-red-700 rounded-2xl p-4 text-sm flex items-center justify-between gap-4">
        <span><strong>{{ 'audit.page.loadError' | t }}</strong> {{ loadError() }}</span>
        <button (click)="loadLogs()" class="text-xs font-bold uppercase tracking-wider hover:underline">{{ 'audit.page.retry' | t }}</button>
      </div>

      <!-- Loading Spinner -->
      <div *ngIf="isLoading()" class="bg-white rounded-2xl border border-slate-100 p-12 flex flex-col items-center justify-center space-y-4">
        <div class="w-10 h-10 border-4 border-orange-500 border-t-transparent rounded-full animate-spin"></div>
        <p class="text-slate-500 text-xs tracking-wider animate-pulse">{{ 'audit.page.loading' | t }}</p>
      </div>

      <!-- Registos: quem fez o quê, e quando -->
      <div *ngIf="!isLoading()" class="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
        <app-audit-timeline
          *ngIf="!loadError()"
          [logs]="logs()"
          [userName]="getUserName"
          [companyName]="companyService.companies().length > 1 ? getCompanyName : undefined"
        />

        <!-- Pagination -->
        <div class="border-t border-slate-100">
          <app-pagination
            [totalItems]="totalLogsCount()"
            [pageSizeOptions]="[10, 20, 50]"
            [defaultPageSize]="pageSize()"
            [currentPage]="currentPage()"
            (pageChange)="onPageChange($event)">
          </app-pagination>
        </div>
      </div>
    </div>

  `
})
export class AuditLogsComponent implements OnInit {
  logs = signal<AuditLogRow[]>([]);
  totalLogsCount = signal(0);
  isLoading = signal(false);
  loadError = signal('');

  // Map of user_id -> profile (full_name, email) for the users present in the loaded logs
  userProfiles = signal<Record<string, { full_name?: string; email?: string }>>({});

  // Filtros, pesquisa e paginação são todos aplicados no servidor.
  selectedCompanyId = 'all';
  startDate = '';
  endDate = '';
  selectedCategory = signal('all');
  searchTerm = signal('');
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  // Pagination state
  currentPage = signal(1);
  pageSize = signal(10);

  categories = getAuditCategories();

  /** Formato de data e fuso horário de Configurações > Sistema. */
  private preferences = inject(PreferencesService);

  constructor(
    public companyService: CompanyService,
    private supabase: SupabaseService,
    private router: Router
  ) {}

  async ngOnInit() {
    await this.companyService.loadCompanies();
    const role = this.companyService.activeRole();
    if (role !== 'owner' && role !== 'admin') {
      this.router.navigate(['/painel']);
      return;
    }
    await this.loadLogs();
  }

  applyFilters() {
    this.currentPage.set(1);
    this.loadLogs();
  }

  /**
   * Consulta com os filtros activos. Inclui, além das entradas das empresas,
   * os logins/logouts dos utilizadores dessas empresas — esses eventos não têm
   * empresa associada (acontecem antes de se escolher uma).
   */
  private async fetchPage(from: number, to: number) {
    const compIds = this.selectedCompanyId !== 'all'
      ? [this.selectedCompanyId]
      : this.companyService.companies().map(c => c.id);
    if (compIds.length === 0) return null;

    const { data: members } = await this.supabase.db
      .from('company_users')
      .select('user_id')
      .in('company_id', compIds);
    const memberIds = [...new Set((members || []).map((m: any) => m.user_id).filter(Boolean))];

    let query = this.supabase.db
      .from('audit_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to);

    const scope = [`company_id.in.(${compIds.join(',')})`];
    if (memberIds.length) {
      scope.push(`and(category.eq.auth,company_id.is.null,user_id.in.(${memberIds.join(',')}))`);
    }
    query = query.or(scope.join(','));

    if (this.selectedCategory() !== 'all') query = query.eq('category', this.selectedCategory());

    // As datas do filtro são do dia local (Maputo), não de UTC.
    if (this.startDate) query = query.gte('created_at', new Date(`${this.startDate}T00:00:00`).toISOString());
    if (this.endDate) query = query.lte('created_at', new Date(`${this.endDate}T23:59:59.999`).toISOString());

    // Vírgulas, parênteses e curingas têm significado na sintaxe or() do PostgREST.
    const term = this.searchTerm().replace(/[,()*%]/g, ' ').trim();
    if (term) {
      const like = `%${term}%`;
      query = query.or(
        `action.ilike.${like},user_email.ilike.${like},entity_name.ilike.${like},ip_address.ilike.${like}`
      );
    }
    return await query;
  }

  async loadLogs() {
    this.isLoading.set(true);
    this.loadError.set('');

    try {
      const from = (this.currentPage() - 1) * this.pageSize();
      const result = await this.fetchPage(from, from + this.pageSize() - 1);
      if (!result) {
        this.logs.set([]);
        this.totalLogsCount.set(0);
        return;
      }

      const { data, error, count } = result;
      if (error) throw error;

      this.logs.set(data || []);
      this.totalLogsCount.set(count || 0);
      await this.loadUserProfiles(data || []);
    } catch (error: any) {
      console.error('Erro ao carregar registos de auditoria:', error);
      this.logs.set([]);
      this.totalLogsCount.set(0);
      this.loadError.set(error?.message || t('audit.page.retryHint'));
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * Resolves the display name of the users referenced by the loaded logs.
   * Names are read from `profiles`, so a renamed user is reflected on old entries too.
   */
  private async loadUserProfiles(logs: any[]) {
    const ids = Array.from(new Set(logs.map(l => l.user_id).filter((id): id is string => !!id)));
    if (ids.length === 0) {
      this.userProfiles.set({});
      return;
    }

    try {
      const { data, error } = await this.supabase.db
        .from('profiles')
        .select('id, full_name, email')
        .in('id', ids);

      if (error) throw error;

      const map: Record<string, { full_name?: string; email?: string }> = {};
      for (const p of data || []) {
        map[p.id] = { full_name: p.full_name, email: p.email };
      }
      this.userProfiles.set(map);
    } catch (error) {
      console.warn('Não foi possível carregar os nomes dos utilizadores:', error);
      this.userProfiles.set({});
    }
  }

  getUserName = (log: AuditLogRow): string => {
    const profile = log.user_id ? this.userProfiles()[log.user_id] : undefined;
    return profile?.full_name || log.user_email || t('audit.common.system');
  };

  getCompanyName = (log: AuditLogRow): string =>
    this.companyService.companies().find(c => c.id === log.company_id)?.name || '';

  onCategoryChange(category: string) {
    this.selectedCategory.set(category);
    this.applyFilters();
  }

  onSearchInput(term: string) {
    this.searchTerm.set(term ?? '');
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.applyFilters(), 350);
  }

  onPageChange(event: PageChangeEvent) {
    this.currentPage.set(event.page);
    this.pageSize.set(event.pageSize);
    this.loadLogs();
  }

  clearFilters() {
    this.selectedCompanyId = 'all';
    this.selectedCategory.set('all');
    this.startDate = '';
    this.endDate = '';
    this.searchTerm.set('');
    this.applyFilters();
  }

  async exportToCSV() {
    const data = await this.fetchAllForExport();
    if (data.length === 0) return;

    const headers = [
      t('audit.columns.dateTime'),
      t('audit.columns.user'),
      t('audit.columns.action'),
      t('audit.columns.details'),
      t('audit.columns.category'),
      t('audit.timeline.company'),
      t('audit.timeline.email'),
      t('audit.timeline.ip')
    ];

    const rows = data.map(l => {
      const s: AuditSentence = describeAuditLog(l, this.getUserName(l), iso => this.preferences.formatDate(iso));
      return [
        this.preferences.formatDateTime(l.created_at, true),
        s.actor,
        s.entity ? `${s.phrase}: ${s.entity}` : s.phrase,
        auditDetailsText(s),
        getAuditCategoryLabel(l.category),
        this.getCompanyName(l),
        l.user_email,
        l.ip_address
      ].map(auditCsvCell);
    });

    const csvContent = '\uFEFF'
      + headers.map(auditCsvCell).join(';') + '\n'
      + rows.map(r => r.join(';')).join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const timestamp = new Date().toISOString().split('T')[0];
    void saveFile(blob, `${t('audit.export.fileName')}_${timestamp}.csv`);
  }

  /** Exporta todos os registos que respeitam os filtros, não apenas a página visível. */
  private async fetchAllForExport(): Promise<AuditLogRow[]> {
    const all: AuditLogRow[] = [];
    const batch = 1000;
    try {
      for (let from = 0; from < 50000; from += batch) {
        const result = await this.fetchPage(from, from + batch - 1);
        if (!result) break;
        const { data, error } = result;
        if (error) throw error;
        all.push(...(data || []));
        if (!data || data.length < batch) break;
      }
      await this.loadUserProfiles(all);
    } catch (error: any) {
      console.error('Erro ao exportar auditoria:', error);
      this.loadError.set(error?.message || t('audit.page.retryHint'));
    }
    return all;
  }
}
