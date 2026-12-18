import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { SupabaseService } from '../../../core/services/supabase.service';
import { AuditLogService } from '../../../core/services/audit-log.service';
import { ToastService } from '../../../core/services/toast.service';
import {
  ACCOUNT_STATE_CLASSES,
  ACCOUNT_STATE_LABELS,
  AdminAccount,
  AdminAccountState,
  AdminAccountsService,
  PlanState,
  accountDisplayName,
  accountLastActivity,
  canFollowUp,
  planState
} from '../../../core/services/admin-accounts.service';
import { AdminFollowUpDialogComponent } from './admin-follow-up-dialog.component';
import { PaginationComponent, PageChangeEvent } from '../../../shared/components/pagination.component';

type SortColumn = 'subscriber_code' | 'name' | 'email' | 'state' | 'companies' | 'last_activity' | 'created_at';

/** Contas (subscritores). Os contribuintes de cada uma estão em /admin/subscritores/:ownerId. */
@Component({
  selector: 'app-admin-subscribers',
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, PaginationComponent, AdminFollowUpDialogComponent],
  template: `
    <div class="space-y-6">
      @if (isCreateOpen()) {
        <div class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <form (ngSubmit)="create()" class="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="create-title">
            <div class="p-6 border-b border-gray-100 bg-gray-50/50">
              <h3 id="create-title" class="text-xl font-bold text-gray-800">Nova conta</h3>
              <p class="text-sm text-gray-500 mt-1">O dono recebe um e-mail para confirmar a conta e definir a palavra-passe.</p>
            </div>
            <div class="p-6 space-y-4">
              <div class="space-y-1">
                <label for="new-name" class="text-xs font-semibold text-gray-600">Nome da conta *</label>
                <input id="new-name" name="name" [ngModel]="newName()" (ngModelChange)="newName.set($event)" type="text" maxlength="120" placeholder="Ex.: Minha Loja, Lda"
                  class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
              </div>
              <div class="space-y-1">
                <label for="new-email" class="text-xs font-semibold text-gray-600">E-mail do dono *</label>
                <input id="new-email" name="email" [ngModel]="newEmail()" (ngModelChange)="newEmail.set($event)" type="email" placeholder="dono@empresa.co.mz"
                  class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
              </div>
              @if (createError()) {
                <p class="text-sm text-red-600" role="alert">{{ createError() }}</p>
              }
            </div>
            <div class="p-6 bg-gray-50 border-t border-gray-100 flex gap-3">
              <button type="button" (click)="isCreateOpen.set(false)" [disabled]="isCreating()" class="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl hover:bg-white text-sm font-semibold">Cancelar</button>
              <button type="submit" [disabled]="isCreating()" class="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 text-sm font-bold disabled:opacity-50">
                {{ isCreating() ? 'A criar...' : 'Criar e enviar convite' }}
              </button>
            </div>
          </form>
        </div>
      }

      @if (followUpAccount(); as target) {
        <app-admin-follow-up-dialog [account]="target" (closed)="onFollowUpClosed($event)" />
      }

      <div class="flex flex-wrap justify-between items-center gap-3">
        <h2 class="text-2xl font-bold text-gray-800">Subscritores</h2>
        <div class="flex gap-2">
          <button type="button" (click)="openCreate()" class="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium">+ Nova conta</button>
          <button type="button" (click)="export()" class="bg-white border border-gray-300 text-gray-700 px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors text-sm font-medium">Exportar</button>
        </div>
      </div>

      <!-- Filtros -->
      <div class="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex flex-wrap gap-3 items-center">
        <input [ngModel]="searchTerm()" (ngModelChange)="searchTerm.set($event)" type="search" aria-label="Procurar"
          placeholder="Procurar por conta, e-mail, contribuinte ou NUIT..."
          class="w-full md:flex-1 min-w-0 md:min-w-[260px] px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm">
        <select [ngModel]="stateFilter()" (ngModelChange)="stateFilter.set($event)" aria-label="Estado" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
          <option value="all">Todos os estados</option>
          @for (s of states; track s) {
            <option [value]="s">{{ stateLabels[s] }} ({{ stateCounts()[s] || 0 }})</option>
          }
        </select>
        <select [ngModel]="planFilter()" (ngModelChange)="planFilter.set($event)" aria-label="Plano" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
          <option value="all">Todos os planos</option>
          @for (p of plans(); track p) { <option [value]="p">{{ p }}</option> }
        </select>
        <select [ngModel]="expiryFilter()" (ngModelChange)="expiryFilter.set($event)" aria-label="Validade do plano" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
          <option value="all">Validade do plano</option>
          <option value="expired">Plano expirado</option>
          <option value="valid">Plano não expirado</option>
        </select>
        <select [ngModel]="usageFilter()" (ngModelChange)="usageFilter.set($event)" aria-label="Utilização" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
          <option value="all">Utilização</option>
          <option value="7">Sem usar há 7 dias ou mais</option>
          <option value="15">Sem usar há 15 dias ou mais</option>
          <option value="30">Sem usar há 30 dias ou mais</option>
          <option value="never">Nunca entrou</option>
        </select>
        <select [ngModel]="provinceFilter()" (ngModelChange)="provinceFilter.set($event)" aria-label="Província" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
          <option value="all">Todas as províncias</option>
          @for (p of provinces(); track p) { <option [value]="p">{{ p }}</option> }
        </select>
        <select [ngModel]="posFilter()" (ngModelChange)="posFilter.set($event)" aria-label="Ponto de Venda" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
          <option value="all">Ponto de Venda</option>
          <option value="with">Com POS</option>
          <option value="without">Sem POS</option>
        </select>
      </div>

      @if (isLoading()) {
        <div class="bg-white rounded-xl shadow-sm border border-gray-100 p-12 flex flex-col items-center gap-4">
          <div class="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
          <p class="text-gray-500 text-sm">A carregar contas...</p>
        </div>
      } @else if (loadFailed()) {
        <div class="bg-white rounded-xl shadow-sm border border-gray-100 p-12 text-center text-gray-600">
          <p class="mb-3">Não foi possível carregar as contas.</p>
          <button type="button" (click)="load()" class="text-blue-600 font-semibold hover:underline">Tentar novamente</button>
        </div>
      } @else {
        <div class="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
          <div class="overflow-x-auto">
            <table class="w-full text-left">
              <thead>
                <tr class="bg-gray-50 text-gray-500 text-[10px] uppercase tracking-wider font-semibold">
                  @for (col of columns; track col.id) {
                    <th class="px-5 py-4" [attr.aria-sort]="sortColumn() === col.id ? (sortDirection() === 'asc' ? 'ascending' : 'descending') : null">
                      <button type="button" (click)="toggleSort(col.id)" class="uppercase tracking-wider font-semibold hover:text-gray-800">
                        {{ col.label }}{{ sortColumn() === col.id ? (sortDirection() === 'asc' ? ' ↑' : ' ↓') : '' }}
                      </button>
                    </th>
                  }
                  <th class="px-5 py-4"><span class="sr-only">Acções</span></th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-100">
                @for (account of paginated(); track account.owner_id) {
                  <tr class="hover:bg-gray-50 transition-colors cursor-pointer" (click)="open(account)">
                    <td class="px-5 py-4 text-xs font-bold text-gray-500 font-mono">{{ account.subscriber_code || '—' }}</td>
                    <td class="px-5 py-4">
                      <a [routerLink]="['/admin/subscritores', account.owner_id]" (click)="$event.stopPropagation()" class="font-medium text-gray-900 hover:text-blue-700">{{ displayName(account) }}</a>
                      @if (account.slug && account.state !== 'deleted') {
                        <p class="text-[11px] text-ispc-orange font-mono">{{ account.slug }}</p>
                      }
                    </td>
                    <td class="px-5 py-4 text-sm text-gray-700">
                      {{ account.email }}
                      @if (account.owner_name && account.owner_name !== account.email) {
                        <p class="text-xs text-gray-500">{{ account.owner_name }}</p>
                      }
                    </td>
                    <td class="px-5 py-4">
                      <span class="text-[11px] px-2 py-0.5 rounded-full font-bold border whitespace-nowrap" [class]="stateClasses[account.state]">{{ stateLabels[account.state] }}</span>
                    </td>
                    <td class="px-5 py-4 text-sm text-gray-700">
                      <span class="font-medium">{{ account.companies.length }}</span>
                      @if (account.companies.length) {
                        <p class="text-xs text-gray-500 max-w-[220px] truncate">{{ companySummary(account) }}</p>
                      }
                    </td>
                    <td class="px-5 py-4 text-sm text-gray-700">
                      {{ lastActivity(account) ? (lastActivity(account) | date:'dd/MM/yyyy':'+0200') : 'Nunca entrou' }}
                      @if (account.last_follow_up_at) {
                        <p class="text-xs text-gray-500">Follow-up: {{ account.last_follow_up_at | date:'dd/MM/yyyy':'+0200' }}</p>
                      }
                    </td>
                    <td class="px-5 py-4 text-sm text-gray-700">{{ account.created_at | date:'dd/MM/yyyy':'+0200' }}</td>
                    <td class="px-5 py-4 text-right whitespace-nowrap">
                      @if (account.state === 'pending') {
                        <button type="button" (click)="$event.stopPropagation(); resend(account)" [disabled]="resendingId() !== null"
                          class="text-sm text-blue-600 font-medium hover:underline disabled:opacity-50">
                          {{ resendingId() === account.owner_id ? 'A enviar...' : 'Reenviar convite' }}
                        </button>
                      } @else if (canFollowUp(account)) {
                        <button type="button" (click)="$event.stopPropagation(); followUpAccount.set(account)" class="text-sm text-blue-600 font-medium hover:underline">Follow-up</button>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr><td colspan="8" class="p-12 text-center text-gray-500">Nenhuma conta encontrada.</td></tr>
                }
              </tbody>
            </table>
          </div>
        </div>
        <div class="bg-white rounded-xl shadow-sm border border-gray-100">
          <app-pagination [totalItems]="filtered().length" [pageSizeOptions]="[10, 20, 50]" [defaultPageSize]="10" (pageChange)="onPageChange($event)"></app-pagination>
        </div>
      }
    </div>
  `
})
export class AdminSubscribersComponent implements OnInit {
  private accountsService = inject(AdminAccountsService);
  private supabase = inject(SupabaseService);
  private auditLog = inject(AuditLogService);
  private toast = inject(ToastService);
  private router = inject(Router);

  readonly stateLabels = ACCOUNT_STATE_LABELS;
  readonly stateClasses = ACCOUNT_STATE_CLASSES;
  readonly states = Object.keys(ACCOUNT_STATE_LABELS) as AdminAccountState[];
  readonly displayName = accountDisplayName;
  readonly lastActivity = accountLastActivity;
  readonly canFollowUp = canFollowUp;
  readonly columns: { id: SortColumn; label: string }[] = [
    { id: 'subscriber_code', label: 'ID' },
    { id: 'name', label: 'Conta' },
    { id: 'email', label: 'Dono' },
    { id: 'state', label: 'Estado' },
    { id: 'companies', label: 'Contribuintes' },
    { id: 'last_activity', label: 'Última utilização' },
    { id: 'created_at', label: 'Criada em' }
  ];

  accounts = signal<AdminAccount[]>([]);
  isLoading = signal(true);
  loadFailed = signal(false);
  resendingId = signal<string | null>(null);

  searchTerm = signal('');
  stateFilter = signal<'all' | AdminAccountState>('all');
  planFilter = signal('all');
  expiryFilter = signal<'all' | PlanState>('all');
  usageFilter = signal<'all' | '7' | '15' | '30' | 'never'>('all');
  followUpAccount = signal<AdminAccount | null>(null);
  provinceFilter = signal('all');
  posFilter = signal<'all' | 'with' | 'without'>('all');
  /** Empresas com Ponto de Venda activo (admin_pos_overview). */
  private posCompanies = signal<Set<string>>(new Set());

  sortColumn = signal<SortColumn>('created_at');
  sortDirection = signal<'asc' | 'desc'>('desc');
  currentPage = signal(1);
  pageSize = signal(10);

  isCreateOpen = signal(false);
  isCreating = signal(false);
  createError = signal('');
  newName = signal('');
  newEmail = signal('');

  stateCounts = computed(() => {
    const counts: Partial<Record<AdminAccountState, number>> = {};
    for (const a of this.accounts()) counts[a.state] = (counts[a.state] ?? 0) + 1;
    return counts;
  });
  plans = computed(() => this.distinct('plan'));
  provinces = computed(() => this.distinct('province'));

  filtered = computed(() => {
    const term = this.searchTerm().trim().toLowerCase();
    const state = this.stateFilter();
    const plan = this.planFilter();
    const expiry = this.expiryFilter();
    const usage = this.usageFilter();
    const idleSince = Date.now() - Number(usage) * 24 * 60 * 60 * 1000;
    const province = this.provinceFilter();
    const pos = this.posFilter();
    const withPos = this.posCompanies();

    const list = this.accounts().filter(a => {
      if (state !== 'all' && a.state !== state) return false;
      // O plano e a validade têm de ser do mesmo contribuinte.
      const withPlan = plan === 'all' ? a.companies : a.companies.filter(c => c.plan === plan);
      if (plan !== 'all' && withPlan.length === 0) return false;
      if (expiry !== 'all') {
        // "Não expirado" = nenhum contribuinte com o plano expirado.
        if (withPlan.length === 0 || withPlan.some(c => planState(c) === 'expired') !== (expiry === 'expired')) return false;
      }
      if (usage !== 'all') {
        const last = accountLastActivity(a);
        if (usage === 'never' ? !!last : !last || new Date(last).getTime() > idleSince) return false;
      }
      if (province !== 'all' && !a.companies.some(c => c.province === province)) return false;
      if (pos !== 'all' && a.companies.some(c => withPos.has(c.id)) !== (pos === 'with')) return false;
      if (!term) return true;
      return [a.account_name, a.slug, a.owner_name, a.email, a.phone, a.subscriber_code,
        ...a.companies.flatMap(c => [c.name, c.nuit, c.company_code])]
        .some(value => value?.toLowerCase().includes(term));
    });

    const column = this.sortColumn();
    const direction = this.sortDirection() === 'asc' ? 1 : -1;
    const key = (a: AdminAccount): string | number => {
      switch (column) {
        case 'name': return accountDisplayName(a).toLowerCase();
        case 'companies': return a.companies.length;
        case 'last_activity': return accountLastActivity(a) ?? '';
        case 'state': return ACCOUNT_STATE_LABELS[a.state];
        default: return (a[column] ?? '').toLowerCase();
      }
    };
    return list.sort((a, b) => {
      const x = key(a);
      const y = key(b);
      return x < y ? -direction : x > y ? direction : 0;
    });
  });

  paginated = computed(() => {
    const list = this.filtered();
    // Um filtro pode deixar menos páginas do que a actual.
    const lastPage = Math.max(1, Math.ceil(list.length / this.pageSize()));
    const start = (Math.min(this.currentPage(), lastPage) - 1) * this.pageSize();
    return list.slice(start, start + this.pageSize());
  });

  ngOnInit() {
    this.load();
    this.loadPos();
  }

  async load() {
    this.isLoading.set(true);
    this.loadFailed.set(false);
    try {
      this.accounts.set(await this.accountsService.list());
    } catch (error) {
      console.error('Erro ao carregar contas:', error);
      this.loadFailed.set(true);
    } finally {
      this.isLoading.set(false);
    }
  }

  private async loadPos() {
    const { data, error } = await this.supabase.db.rpc('admin_pos_overview');
    if (error) {
      console.error('Erro ao carregar o Ponto de Venda:', error);
      return;
    }
    this.posCompanies.set(new Set((data ?? []).filter((r: any) => r.enabled).map((r: any) => r.company_id as string)));
  }

  private distinct(field: 'plan' | 'province'): string[] {
    const values = this.accounts().flatMap(a => a.companies.map(c => c[field]));
    return [...new Set(values.filter((v): v is string => !!v))].sort();
  }

  companySummary(account: AdminAccount): string {
    return account.companies.map(c => c.name).join(', ');
  }

  open(account: AdminAccount) {
    this.router.navigate(['/admin/subscritores', account.owner_id]);
  }

  toggleSort(column: SortColumn) {
    if (this.sortColumn() === column) {
      this.sortDirection.update(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      this.sortColumn.set(column);
      this.sortDirection.set('asc');
    }
  }

  onPageChange(event: PageChangeEvent) {
    this.currentPage.set(event.page);
    this.pageSize.set(event.pageSize);
  }

  async resend(account: AdminAccount) {
    this.resendingId.set(account.owner_id);
    await this.accountsService.resendInvite(account);
    this.resendingId.set(null);
  }

  onFollowUpClosed(sent: boolean) {
    this.followUpAccount.set(null);
    if (sent) this.load();
  }

  openCreate() {
    this.newName.set('');
    this.newEmail.set('');
    this.createError.set('');
    this.isCreateOpen.set(true);
  }

  async create() {
    if (this.isCreating()) return;
    const name = this.newName().trim();
    const email = this.newEmail().trim();
    if (name.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      this.createError.set('Indique o nome da conta e um e-mail válido.');
      return;
    }

    this.isCreating.set(true);
    this.createError.set('');
    try {
      const { emailSent } = await this.accountsService.create(name, email);
      this.isCreateOpen.set(false);
      if (emailSent) this.toast.success(`Conta criada. Convite enviado para ${email}.`);
      else this.toast.error('A conta foi criada, mas o e-mail não foi enviado. Use "Reenviar convite".');
      await this.load();
    } catch (error) {
      this.createError.set((error as Error).message);
    } finally {
      this.isCreating.set(false);
    }
  }

  /** Uma linha por contribuinte (as contas ainda sem contribuintes também aparecem). */
  async export() {
    const accounts = this.filtered();
    if (accounts.length === 0) return;
    await this.auditLog.log('Exportação de Subscritores', 'admin_subscribers', { records_count: accounts.length });

    const date = (value: string | null | undefined) => (value ? new Date(value).toLocaleDateString('pt-MZ') : '');
    // As células que começam por = + - @ seriam lidas como fórmulas pelo Excel.
    const cell = (value: unknown) => {
      const text = String(value ?? '');
      return `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
    };
    const headers = ['ID Conta', 'Conta', 'Endereço', 'Dono', 'E-mail', 'Telefone', 'Estado', 'Criada em', 'Última utilização', 'Último follow-up',
      'ID Contribuinte', 'Contribuinte', 'NUIT', 'Província', 'Plano', 'Data Limite Plano', 'Validade'];
    const rows = accounts.flatMap(a => {
      const base = [a.subscriber_code, accountDisplayName(a), a.slug, a.owner_name, a.email, a.phone, ACCOUNT_STATE_LABELS[a.state], date(a.created_at),
        date(accountLastActivity(a)), date(a.last_follow_up_at)];
      if (a.companies.length === 0) return [[...base, '', '', '', '', '', '', '']];
      return a.companies.map(c => [...base, c.company_code, c.name, c.nuit, c.province, c.plan, date(c.plan_expiry),
        planState(c) === 'expired' ? 'Expirado' : 'Não expirado']);
    });

    const csv = '\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(';')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `subscritores_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
}
