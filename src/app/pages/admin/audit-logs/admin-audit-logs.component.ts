import { Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { SupabaseService } from '../../../core/services/supabase.service';
import { PaginationComponent, PageChangeEvent } from '../../../shared/components/pagination.component';
import { AuditLogRow, auditCsvCell, auditDetailsText, describeAuditLog } from '../../../core/utils/audit-formatter.util';
import { PreferencesService } from '../../../core/services/preferences.service';
import { AuditTimelineComponent } from '../../../shared/components/audit-timeline.component';

/** Linha da vista admin_audit_logs: sem os dados internos/financeiros das empresas. */
interface AdminAuditLogRow extends AuditLogRow {
  company_name: string | null;
  content_hidden: boolean;
}

@Component({
  selector: 'app-admin-audit-logs',
  standalone: true,
  imports: [CommonModule, FormsModule, PaginationComponent, AuditTimelineComponent],
  template: `
    <div class="space-y-6">
      <div class="flex justify-between items-center">
        <div>
          <h2 class="text-2xl font-bold text-gray-800">Auditoria</h2>
          <p class="text-xs text-gray-500 font-medium">Quem fez o quê, e quando, em toda a plataforma</p>
          <p class="text-xs text-gray-400 mt-0.5">Os clientes, valores facturados e impostos das empresas não aparecem aqui: só a própria empresa os vê.</p>
        </div>
        <button (click)="exportCSV()" class="bg-white border border-gray-300 text-gray-700 px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors flex items-center space-x-2 text-sm font-semibold">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span>Exportar CSV</span>
        </button>
      </div>

      <!-- Advanced Filters -->
      <div class="bg-white p-6 rounded-xl shadow-sm border border-gray-100 space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <!-- Filter by Subscriber -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Subscritor</label>
            <select [(ngModel)]="selectedUserEmail" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none">
              <option value="all">Todos os Subscritores</option>
              <option *ngFor="let p of profiles" [value]="p.email">{{ p.full_name || p.email }} ({{ p.email }})</option>
            </select>
          </div>

          <!-- Filter by Company -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Empresa / Contribuinte</label>
            <select [(ngModel)]="selectedCompanyId" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none">
              <option value="all">Todas as Empresas</option>
              <option *ngFor="let c of companies" [value]="c.id">{{ c.name }} (NUIT: {{ c.nuit }})</option>
            </select>
          </div>

          <!-- Filter by Category -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Categoria</label>
            <select [(ngModel)]="selectedCategory" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none">
              <option value="all">Todas as Categorias</option>
              <option *ngFor="let cat of categories" [value]="cat.id">{{ cat.label }}</option>
            </select>
          </div>

          <!-- Entradas e saídas -->
          <div class="flex flex-col space-y-1">
            <label for="access-filter" class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Entradas e saídas</label>
            <select id="access-filter" [(ngModel)]="selectedAccess" (change)="onAccessChange()"
              class="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none">
              <option value="all">Todos os registos</option>
              <option value="login">Só entradas (login)</option>
              <option value="logout">Só saídas (logout)</option>
            </select>
          </div>

          <!-- Filter by Date -->
          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">De</label>
            <input type="date" [(ngModel)]="startDate" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none">
          </div>

          <div class="flex flex-col space-y-1">
            <label class="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Até</label>
            <input type="date" [(ngModel)]="endDate" (change)="applyFilters()"
              class="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm text-gray-700 focus:ring-2 focus:ring-blue-500 outline-none">
          </div>
        </div>

        <div class="flex items-center gap-4">
          <!-- Text Search -->
          <div class="flex-1">
            <input type="text" [ngModel]="searchTerm()" (ngModelChange)="onSearchInput($event)" placeholder="Pesquise por acção, e-mail ou IP..."
              class="w-full px-4 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
          </div>
          <button (click)="clearFilters()" class="text-xs font-semibold text-gray-500 hover:text-blue-600 transition-colors uppercase tracking-wider">
            Limpar Filtros
          </button>
        </div>
      </div>

      <div *ngIf="loadError()" class="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 text-sm flex items-center justify-between gap-4">
        <span><strong>Não foi possível carregar o histórico de auditoria.</strong> {{ loadError() }}</span>
        <button (click)="loadLogs()" class="text-xs font-bold uppercase tracking-wider hover:underline">Tentar novamente</button>
      </div>

      <!-- Loading State -->
      <div *ngIf="isLoading()" class="bg-white rounded-xl shadow-sm border border-gray-100 p-12 flex flex-col items-center justify-center space-y-4">
        <div class="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
        <p class="text-gray-500 text-xs tracking-wider animate-pulse">A CARREGAR DADOS DE AUDITORIA...</p>
      </div>

      <!-- Registos: quem fez o quê, e quando -->
      <div *ngIf="!isLoading()" class="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
        <app-audit-timeline
          *ngIf="!loadError()"
          [logs]="logs()"
          [userName]="getUserName"
          [companyName]="getCompanyName"
          [resolve]="resolveAuditValue"
        />

        <!-- Pagination -->
        <div class="border-t border-gray-100">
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
export class AdminAuditLogsComponent implements OnInit {
  logs = signal<AdminAuditLogRow[]>([]);
  profiles: any[] = [];
  companies: any[] = [];
  isLoading = signal(false);
  loadError = signal('');

  // Map of user_id -> profile (full_name, email) built from the loaded profiles
  userProfiles = signal<Record<string, { full_name?: string; email?: string }>>({});

  // Filters state (server-side)
  selectedUserEmail = 'all';
  selectedCompanyId = 'all';
  selectedCategory = 'all';
  selectedAccess: 'all' | 'login' | 'logout' = 'all';
  startDate = '';
  endDate = '';

  // Pesquisa feita no servidor (sobre todos os registos, não só a página actual)
  searchTerm = signal('');
  private searchTimer: ReturnType<typeof setTimeout> | undefined;

  // Pagination state
  currentPage = signal(1);
  pageSize = signal(10);

  // Todas as categorias efectivamente escritas no registo (cliente e triggers).
  categories = [
    { id: 'auth', label: 'Login e Logout' },
    { id: 'security', label: 'Segurança e Acessos' },
    { id: 'admin_subscribers', label: 'Subscritores (Back Office)' },
    { id: 'admin_companies', label: 'Contribuintes (Back Office)' },
    { id: 'admin_activities', label: 'Actividades (Back Office)' },
    { id: 'subscription_plans', label: 'Planos' },
    { id: 'subscriptions', label: 'Subscrições' },
    { id: 'subscription_payments', label: 'Pagamentos de Subscrição' },
    { id: 'vouchers', label: 'Vouchers' },
    { id: 'landing_content', label: 'Conteúdo do Site' },
    { id: 'ai_knowledge', label: 'Base Fiscal da IA' },
    { id: 'subscription_periods', label: 'Períodos de Subscrição' },
    { id: 'platform_settings', label: 'Definições da Plataforma' },
    { id: 'clients', label: 'Clientes' },
    { id: 'products', label: 'Produtos' },
    { id: 'invoices', label: 'Faturas' },
    { id: 'payments', label: 'Pagamentos' },
    { id: 'pos', label: 'Ponto de Venda (POS)' },
    { id: 'declarations', label: 'Declarações' },
    { id: 'reports', label: 'Relatórios' },
    { id: 'settings', label: 'Configurações da Empresa' },
    { id: 'system', label: 'Configurações do Sistema' },
    { id: 'users', label: 'Utilizadores' }
  ];

  totalLogsCount = signal(0);

  private preferences = inject(PreferencesService);
  private route = inject(ActivatedRoute);

  constructor(private supabase: SupabaseService) {}

  async ngOnInit() {
    // Ligação "Ver entradas e saídas" da ficha do subscritor.
    const params = this.route.snapshot.queryParamMap;
    this.selectedUserEmail = params.get('utilizador') || 'all';
    this.selectedCategory = params.get('categoria') || 'all';
    await this.loadFilterMetadata();
    await this.loadLogs();
  }

  async loadFilterMetadata() {
    try {
      // Load all subscribers/profiles
      const { data: profs } = await this.supabase.db
        .from('profiles')
        .select('id, email, full_name')
        .order('full_name', { ascending: true });
      this.profiles = profs || [];

      const map: Record<string, { full_name?: string; email?: string }> = {};
      for (const p of this.profiles) {
        if (p.id) map[p.id] = { full_name: p.full_name, email: p.email };
      }
      this.userProfiles.set(map);

      // Load all companies
      const { data: comps } = await this.supabase.db
        .from('companies')
        .select('id, name, nuit')
        .order('name', { ascending: true });
      this.companies = comps || [];
    } catch (error) {
      console.error('Erro ao carregar metadados dos filtros:', error);
    }
  }

  /** As entradas e saídas são da categoria 'auth': outra categoria daria sempre uma lista vazia. */
  onAccessChange() {
    if (this.selectedAccess !== 'all') this.selectedCategory = 'auth';
    this.applyFilters();
  }

  applyFilters() {
    this.currentPage.set(1);
    this.loadLogs();
  }

  /** Consulta com todos os filtros activos, para o intervalo [from, to]. */
  private buildQuery(from: number, to: number) {
    let query = this.supabase.db
      // Vista que omite os dados internos/financeiros das empresas (details e entity_name).
      .from('admin_audit_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (this.selectedCategory !== 'all') {
      query = query.eq('category', this.selectedCategory);
    }
    if (this.selectedAccess !== 'all') {
      // Textos gravados pelo AuthService ao entrar e ao sair.
      query = query.eq('action', this.selectedAccess === 'login' ? 'Entrou no Sistema (Login)' : 'Saiu do Sistema (Logout)');
    }
    if (this.selectedUserEmail !== 'all') {
      query = query.eq('user_email', this.selectedUserEmail);
    }
    if (this.selectedCompanyId !== 'all') {
      query = query.eq('company_id', this.selectedCompanyId);
    }
    if (this.startDate) {
      query = query.gte('created_at', new Date(`${this.startDate}T00:00:00`).toISOString());
    }
    if (this.endDate) {
      query = query.lte('created_at', new Date(`${this.endDate}T23:59:59.999`).toISOString());
    }

    // Vírgulas, parênteses e curingas têm significado na sintaxe or() do PostgREST.
    const term = this.searchTerm().replace(/[,()*%]/g, ' ').trim();
    if (term) {
      const like = `%${term}%`;
      query = query.or(
        `action.ilike.${like},user_email.ilike.${like},entity_name.ilike.${like},ip_address.ilike.${like}`
      );
    }
    return query;
  }

  async loadLogs() {
    this.isLoading.set(true);
    this.loadError.set('');
    try {
      const from = (this.currentPage() - 1) * this.pageSize();
      const { data, error, count } = await this.buildQuery(from, from + this.pageSize() - 1);
      if (error) throw error;

      this.logs.set(data || []);
      this.totalLogsCount.set(count || 0);
    } catch (error: any) {
      console.error('Erro ao carregar histórico global de auditoria:', error);
      this.logs.set([]);
      this.totalLogsCount.set(0);
      this.loadError.set(error?.message || 'Tente novamente.');
    } finally {
      this.isLoading.set(false);
    }
  }

  onSearchInput(term: string) {
    this.searchTerm.set(term ?? '');
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.applyFilters(), 350);
  }

  getUserName = (log: AuditLogRow): string => {
    const profile = log.user_id ? this.userProfiles()[log.user_id] : undefined;
    return profile?.full_name || log.user_email || 'Sistema';
  };

  getCompanyName = (log: AuditLogRow): string => (log as AdminAuditLogRow).company_name || '';

  onPageChange(event: PageChangeEvent) {
    this.currentPage.set(event.page);
    this.pageSize.set(event.pageSize);
    this.loadLogs(); // Reload from server with new page
  }

  clearFilters() {
    this.selectedUserEmail = 'all';
    this.selectedCompanyId = 'all';
    this.selectedCategory = 'all';
    this.selectedAccess = 'all';
    this.startDate = '';
    this.endDate = '';
    this.searchTerm.set('');
    this.applyFilters();
  }

  /** Mostra o nome da empresa ou do utilizador em vez do identificador técnico (UUID). */
  resolveAuditValue = (_key: string, value: unknown): string | undefined => {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      return undefined;
    }
    const company = this.companies.find(c => c.id === value);
    if (company) return company.name;
    const profile = this.userProfiles()[value];
    return profile ? (profile.full_name || profile.email) : undefined;
  };

  getCategoryLabel(category: string): string {
    const found = this.categories.find(c => c.id === category);
    return found ? found.label : category;
  }

  async exportCSV() {
    const data = await this.fetchAllForExport();
    if (data.length === 0) return;

    const headers = ['Quando', 'Quem', 'O que fez', 'Detalhes', 'Categoria', 'Empresa', 'E-mail', 'IP'];

    const rows = data.map(l => {
      const s = describeAuditLog(l, this.getUserName(l), iso => this.preferences.formatDate(iso), this.resolveAuditValue);
      return [
        this.preferences.formatDateTime(l.created_at, true),
        s.actor,
        s.entity ? `${s.phrase}: ${s.entity}` : s.phrase,
        auditDetailsText(s),
        this.getCategoryLabel(l.category),
        l.company_name,
        l.user_email,
        l.ip_address
      ].map(auditCsvCell);
    });

    const csvContent = '\uFEFF'
      + headers.join(';') + '\n'
      + rows.map(r => r.join(';')).join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    const timestamp = new Date().toISOString().split('T')[0];
    link.setAttribute('href', url);
    link.setAttribute('download', `auditoria_global_${timestamp}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /** Exporta todos os registos que respeitam os filtros, não apenas a página visível. */
  private async fetchAllForExport(): Promise<AdminAuditLogRow[]> {
    const all: AdminAuditLogRow[] = [];
    const batch = 1000;
    try {
      for (let from = 0; from < 50000; from += batch) {
        const { data, error } = await this.buildQuery(from, from + batch - 1);
        if (error) throw error;
        all.push(...(data || []));
        if (!data || data.length < batch) break;
      }
    } catch (error: any) {
      console.error('Erro ao exportar auditoria:', error);
      this.loadError.set(error?.message || 'Não foi possível exportar o histórico.');
    }
    return all;
  }
}
