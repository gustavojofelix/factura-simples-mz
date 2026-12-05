import { Component, DestroyRef, OnInit, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ResponsiveDialogService } from '../../core/services/responsive-dialog.service';
import { ActivatedRoute, Router } from '@angular/router';
import { SUBSCRIPTION_TAB_INDEX } from '../../core/guards/subscription.guard';

/** Separador "Empresas" (ver settings.component.html). */
const COMPANIES_TAB_INDEX = 2;
import { CommonModule } from '@angular/common';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { MatTabsModule } from '@angular/material/tabs';
import { MatCardModule } from '@angular/material/card';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatButtonModule } from '@angular/material/button';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatIconModule } from '@angular/material/icon';
import { MatTableModule } from '@angular/material/table';
import { MatChipsModule } from '@angular/material/chips';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSnackBar, MatSnackBarModule } from '@angular/material/snack-bar';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatMenuModule } from '@angular/material/menu';
import { ListCardComponent } from '../../shared/ui/list-card.component';
import { CompanyService, Company } from '../../core/services/company.service';
import { AccountService } from '../../core/services/account.service';
import { TenantService } from '../../core/services/tenant.service';
import { SubscriptionService, SubscriptionPlan, SubscriptionPeriod, SubscriptionPageText, PurchasePreview } from '../../core/services/subscription.service';
import { UserManagementService, UserWithCompanies } from '../../core/services/user-management.service';
import { AuthService } from '../../core/services/auth.service';
import { CompanyDialogComponent } from '../../shared/components/company-dialog.component';
import { UserCompanyDialogComponent } from '../../shared/components/user-company-dialog.component';
import { PaymentDialogComponent } from '../../shared/components/payment-dialog/payment-dialog.component';
import { ActivityService } from '../../core/services/activity.service';
import { CompanyBankAccountService } from '../../core/services/company-bank-account.service';
import { SubscriptionLimitDialogComponent } from '../../shared/components/subscription-limit-dialog.component';
import { DocumentSettingsTabComponent } from './document-settings-tab/document-settings-tab.component';
import { PosAdminComponent } from '../pos-admin/pos-admin.component';
import { PosAdminService } from '../../core/services/pos-admin.service';
import { friendlyErrorMessage } from '../../core/utils/error-message';
import { PreferencesService } from '../../core/services/preferences.service';
import { currentLocale, t } from '../../core/i18n/i18n';
import { TranslatePipe } from '../../core/i18n/translate.pipe';

@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    MatTabsModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatButtonModule,
    MatSelectModule,
    MatSlideToggleModule,
    MatIconModule,
    MatTableModule,
    MatChipsModule,
    MatDialogModule,
    MatSnackBarModule,
    MatTooltipModule,
    MatProgressSpinnerModule,
    DocumentSettingsTabComponent,
    PosAdminComponent,
    MatMenuModule,
    ListCardComponent,
    TranslatePipe
  ],
  templateUrl: './settings.component.html',
  styleUrls: ['./settings.component.css']
})
export class SettingsComponent implements OnInit {
  private responsiveDialog = inject(ResponsiveDialogService);
  companies = this.companyService.companies;
  allUsers = this.userManagementService.allUsers;
  currentUserId = signal<string>('');

  systemForm!: FormGroup;
  selectedCompanyId = signal<string | null>(null);
  /** Lê directamente do serviço: actualiza sozinho quando o plano é activado (polling/webhook). */
  subscription = this.subscriptionService.subscription;
  /** Título, introdução e aviso da página de Subscrição definidos no back office. */
  subscriptionText = signal<SubscriptionPageText>({ title: '', intro: '', notice: '' });

  selectedTab = signal(0);
  private destroyRef = inject(DestroyRef);
  private router = inject(Router);

  /** Separador Ponto de Venda: só com o módulo no plano (ou numa excepção da empresa). É o último separador. */
  private posAdmin = inject(PosAdminService);
  // O Vendedor (user) não configura o POS (a base de dados também o recusa).
  posEnabled = computed(() => !!this.posAdmin.access()?.enabled && this.companyService.activeRole() !== 'user');
  readonly posTabIndex = 5;
  /** ?tab=pos pedido antes de se saber se o POS está activo (o separador ainda não existe). */
  private wantPosTab = signal(false);

  /** Subscrição da empresa activa expirada: só o separador de subscrição fica disponível. */
  locked = computed(() => {
    const active = this.companyService.activeCompany();
    const sub = this.subscription();
    return !!active && sub?.company_id === active.id && this.subscriptionService.isExpired();
  });
  loading = signal(false);
  selectedCycle = signal<'monthly' | 'quarterly' | 'semiannual' | 'yearly'>('monthly');

  get availablePlans(): SubscriptionPlan[] {
    return this.subscriptionService.availablePlans
      .filter((p) => p.is_active !== false)
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
  }
  companyColumns = ['name', 'nuit', 'phone', 'actions'];
  userColumns = ['email', 'companies', 'actions'];

  timezones = [
    { value: 'Africa/Maputo', label: 'Africa/Maputo (CAT)' },
    { value: 'Africa/Johannesburg', label: 'Africa/Johannesburg (SAST)' },
    { value: 'UTC', label: 'UTC' }
  ];

  dateFormats = [
    { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY' },
    { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY' },
    { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' }
  ];

  constructor(
    private fb: FormBuilder,
    private companyService: CompanyService,
    public subscriptionService: SubscriptionService,
    private userManagementService: UserManagementService,
    private authService: AuthService,
    private dialog: MatDialog,
    private snackBar: MatSnackBar,
    private activityService: ActivityService,
    private bankAccountService: CompanyBankAccountService,
    private route: ActivatedRoute,
    private preferences: PreferencesService,
    public accountService: AccountService,
    private tenant: TenantService
  ) {
    effect(() => {
      const account = this.accountService.activeAccount();
      if (account && !this.accountNameControl.dirty) {
        this.accountNameControl.setValue(account.name || '', { emitEvent: false });
      }
    });

    effect(() => {
      if (this.locked() && this.selectedTab() !== SUBSCRIPTION_TAB_INDEX) {
        this.selectedTab.set(SUBSCRIPTION_TAB_INDEX);
      }
    }, { allowSignalWrites: true });

    // Mostra os preços no período da subscrição carregada/activada (ex.: Trimestral),
    // para o cartão do plano actual aparecer como "Plano Atual" e não como downgrade
    // do separador Mensal. Só muda quando a subscrição ou o seu período mudam,
    // para não desfazer a escolha do utilizador nas actualizações por polling.
    let lastCycleKey = '';
    effect(() => {
      const sub = this.subscription();
      const key = sub ? `${sub.id}:${sub.billing_cycle}` : '';
      if (key === lastCycleKey) return;
      lastCycleKey = key;
      const cycle = sub?.billing_cycle;
      if (cycle === 'monthly' || cycle === 'quarterly' || cycle === 'semiannual' || cycle === 'yearly') {
        this.selectedCycle.set(cycle);
      }
    }, { allowSignalWrites: true });

    effect(() => {
      if (this.wantPosTab() && this.posEnabled() && !this.locked()) {
        this.selectedTab.set(this.posTabIndex);
        this.wantPosTab.set(false);
      }
    }, { allowSignalWrites: true });
  }

  /** Método de pagamento da subscrição (inclui os do back office: transferência, numerário, oferta). */
  paymentMethodLabel(method: string | null | undefined): string {
    if (!method) return t('settings.subscription.notDefined');
    if (['mpesa', 'emola', 'transfer', 'cash', 'offer'].includes(method)) {
      return t(`settings.subscription.methods.${method}`);
    }
    return method.toUpperCase();
  }

  async ngOnInit() {
    this.subscriptionService.subscriptionPageText()
      .then(text => this.subscriptionText.set(text))
      .catch(() => { /* fica o texto por omissão */ });

    const user = this.authService.currentUser();
    if (user) {
      this.currentUserId.set(user.id);
    }

    // ?tab=subscricao ("Ver Planos", limite do plano, subscrição expirada) abre o
    // separador Subscrições — também quando já se está nesta página, porque o
    // componente é reaproveitado e o ngOnInit não volta a correr.
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      if (params.get('tab') === 'subscricao') {
        this.selectedTab.set(SUBSCRIPTION_TAB_INDEX);
      } else if (params.get('tab') === 'pos') {
        this.wantPosTab.set(true);
      } else if (params.get('tab') === 'empresa') {
        // "Completar dados" do aviso no painel: abre a edição da empresa activa.
        this.selectedTab.set(COMPANIES_TAB_INDEX);
        const company = this.companyService.activeCompany();
        if (company) this.openCompanyDialog(company);
        this.router.navigate([], { relativeTo: this.route, queryParams: { tab: null }, queryParamsHandling: 'merge', replaceUrl: true });
      }
    });

    this.initializeForms();
    await this.loadAllData();
  }

  /**
   * Ao sair do separador Subscrições, retira ?tab=subscricao do URL; senão um
   * novo "Ver Planos" navegaria para o mesmo URL e o router ignorá-lo-ia.
   */
  onTabChange(index: number) {
    const tab = this.route.snapshot.queryParamMap.get('tab');
    if ((index !== SUBSCRIPTION_TAB_INDEX && tab === 'subscricao') || (index !== this.posTabIndex && tab === 'pos')) {
      this.router.navigate([], { relativeTo: this.route, queryParams: { tab: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }

  initializeForms() {
    this.systemForm = this.fb.group({
      // Moeda Padrão e Início do Ano Fiscal não são usados pela aplicação
      // (moeda é sempre MZN; o ano fiscal é o ano civil) — por isso não aparecem.
      timezone: ['Africa/Maputo', Validators.required],
      date_format: ['DD/MM/YYYY', Validators.required],
      enable_notifications: [true],
      // Mesma regra do CHECK system_settings_notification_email_check e do isEmail() das edge functions
      notification_email: ['', [Validators.email, Validators.pattern(/^[^@\s]+@[^@\s]+\.[^@\s]+$/), Validators.maxLength(254)]]
    });
  }

  async loadAllData() {
    this.loading.set(true);
    // Os utilizadores dependem das empresas do subscritor, por isso vêm depois.
    await this.companyService.loadCompanies();
    await this.loadUsers();
    const list = this.companies();
    if (list.length > 0 && !this.selectedCompanyId()) {
      const active = this.companyService.activeCompany();
      await this.loadCompanySettings(active && list.some(c => c.id === active.id) ? active.id : list[0].id);
    }
    this.loading.set(false);
  }

  async loadCompanySettings(companyId: string) {
    this.selectedCompanyId.set(companyId);
    this.loading.set(true);

    await Promise.all([
      this.subscriptionService.loadSubscription(companyId),
      this.userManagementService.loadSystemSettings(companyId)
    ]);

    const settings = this.userManagementService.settings();
    this.systemForm.reset({
      timezone: settings?.timezone || 'Africa/Maputo',
      date_format: settings?.date_format || 'DD/MM/YYYY',
      enable_notifications: settings?.enable_notifications ?? true,
      notification_email: settings?.notification_email || ''
    });
    // Só o proprietário pode alterar (RLS): para os restantes o formulário fica só de leitura.
    if (this.canEditSystemSettings()) {
      this.systemForm.enable();
    } else {
      this.systemForm.disable();
    }

    this.loading.set(false);
  }

  accountNameControl = new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.minLength(2)] });
  savingAccountName = signal(false);

  accountAddress(): string {
    const account = this.accountService.activeAccount();
    return account ? this.tenant.accountOrigin(account.slug) : '';
  }

  async saveAccountName() {
    if (this.accountNameControl.invalid) return;
    this.savingAccountName.set(true);
    try {
      await this.accountService.updateAccountName(this.accountNameControl.value.trim());
      this.accountNameControl.markAsPristine();
      this.snackBar.open(t('settings.messages.accountNameUpdated'), t('common.actions.close'), { duration: 3000, panelClass: ['success-snackbar'] });
    } catch (error) {
      this.snackBar.open(friendlyErrorMessage(error, t('settings.messages.accountUpdateFailed')), t('common.actions.close'), {
        duration: 5000,
        panelClass: ['error-snackbar']
      });
    } finally {
      this.savingAccountName.set(false);
    }
  }

  /** As configurações do sistema só podem ser alteradas pelo proprietário da empresa. */
  canEditSystemSettings(): boolean {
    const id = this.selectedCompanyId();
    return !!id && this.companyService.isOwner(id);
  }

  async saveSystemSettings() {
    if (!this.canEditSystemSettings()) {
      this.snackBar.open(t('settings.messages.ownerOnly'), t('common.actions.close'), { duration: 5000 });
      return;
    }
    if (this.systemForm.invalid) {
      this.systemForm.markAllAsTouched();
      return;
    }

    const companyId = this.selectedCompanyId();
    if (!companyId) {
      this.snackBar.open(t('settings.messages.selectCompanyFirst'), t('common.actions.close'), { duration: 3000 });
      return;
    }

    this.loading.set(true);
    const values = this.systemForm.getRawValue();
    const notificationEmail = (values.notification_email || '').trim();
    const result = await this.userManagementService.updateSystemSettings(companyId, {
      ...values,
      language: 'pt',
      notification_email: notificationEmail || null
    } as any);

    this.loading.set(false);

    if (result.ok) {
      if (result.data) this.preferences.applyIfActive(companyId, result.data);
      this.snackBar.open(t('settings.messages.settingsUpdated'), t('common.actions.close'), {
        duration: 3000
      });
    } else {
      this.snackBar.open(result.error || t('settings.messages.settingsUpdateError'), t('common.actions.close'), {
        duration: 6000
      });
    }
  }

  openCompanyDialog(company?: Company) {
    const dialogRef = this.responsiveDialog.open(CompanyDialogComponent, {
      size: 'xl',
      data: { company }
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (!result) return;
      const { companyActivities, bankAccounts, ...companyData } = result;
      try {
        if (company) {
          await this.companyService.updateCompanyOrThrow(company.id, companyData);
          await this.activityService.saveCompanyActivities(company.id, companyActivities || []);
          // undefined = as contas não chegaram a ser carregadas no diálogo; não mexer.
          if (bankAccounts) await this.bankAccountService.saveForCompany(company.id, bankAccounts);
          this.snackBar.open(t('settings.messages.companyUpdated'), t('common.actions.close'), { duration: 3000 });
          await this.companyService.loadCompanies();
          if (companyData.name && companyData.name !== company.name) {
            await this.propagateCompanyRename(company.name, companyData.name);
          }
        } else {
          const newCompany = await this.companyService.createCompany(companyData);
          if (newCompany) {
            await this.activityService.saveCompanyActivities(newCompany.id, companyActivities || []);
            if (bankAccounts?.length) await this.bankAccountService.saveForCompany(newCompany.id, bankAccounts);
            this.snackBar.open(t('settings.messages.companyCreated'), t('common.actions.close'), { duration: 3000 });
            await this.companyService.loadCompanies();
          } else {
            this.snackBar.open(t('settings.messages.sessionExpiredCreate'), t('common.actions.close'), { duration: 6000 });
          }
        }
      } catch (error: any) {
        console.error(company ? 'Erro ao actualizar empresa:' : 'Erro ao criar empresa:', error);
        if (this.isPlanLimitError(error)) {
          this.dialog.open(SubscriptionLimitDialogComponent, {
            width: '420px',
            panelClass: 'subscription-limit-dialog',
            data: { errorMessage: error?.message }
          });
          return;
        }
        const fallback = company ? t('settings.messages.companyUpdateFailed') : t('settings.messages.companyCreateFailed');
        this.snackBar.open(friendlyErrorMessage(error, fallback), t('common.actions.close'), { duration: 8000 });
      }
    });
  }

  /**
   * O nome da empresa aparece também na lista de utilizadores e, quando a conta
   * herdou o nome da empresa no registo, no nome da conta (selector de contas,
   * ecrã de login do subdomínio). Actualiza ambos; uma falha aqui não desfaz a
   * alteração da empresa.
   */
  private async propagateCompanyRename(oldName: string, newName: string): Promise<void> {
    try {
      const account = this.accountService.activeAccount();
      if (account?.is_owner && (account.name || '').trim() === oldName.trim()) {
        await this.accountService.updateAccountName(newName);
      }
      await this.loadUsers();
    } catch (error) {
      console.warn('Não foi possível propagar o novo nome da empresa:', error);
    }
  }

  /** Erros de limite/funcionalidade do plano levantados pelos triggers de subscrição. */
  private isPlanLimitError(error: any): boolean {
    if (error?.code !== 'P0001') return false;
    if (['SUBSCRIPTION_FEATURE_DISABLED', 'SUBSCRIPTION_LIMIT_REACHED', 'SUBSCRIPTION_EXPIRED'].includes(error?.details)) return true;
    return /plano|subscri/i.test(error?.message ?? '');
  }

  async deleteCompany(company: Company) {
    if (!confirm(t('settings.messages.deleteCompanyConfirm', { name: company.name }))) return;

    const result = await this.companyService.deleteCompany(company.id);
    if (result.success) {
      this.snackBar.open(t('settings.messages.companyDeleted'), t('common.actions.close'), { duration: 3000 });
    } else {
      this.snackBar.open(result.error || t('settings.messages.companyDeleteFailed'), t('common.actions.close'), { duration: 6000 });
    }
  }

  openUserDialog(user?: UserWithCompanies) {
    const dialogRef = this.responsiveDialog.open(UserCompanyDialogComponent, {
      size: 'md',
      data: {
        userId: user?.user_id,
        userEmail: user?.user_email,
        userCompanies: user?.companies
      }
    });

    dialogRef.afterClosed().subscribe(async (result) => {
      if (!result) return;
      this.loading.set(true);
      const inviter = this.authService.currentUser();
      const inviterName = inviter?.user_metadata?.['full_name'] || inviter?.email || undefined;

      const newCompanies: Array<{ company_id: string; role: string }> = result.companies || [];
      const newCompanyIds = new Set(newCompanies.map(c => c.company_id));
      const errors: string[] = [];
      const warnings: string[] = [];

      // Ao editar, remover o acesso às empresas desmarcadas (só as do proprietário, nunca o próprio owner)
      if (user) {
        for (const oldComp of user.companies) {
          if (oldComp.role === 'owner' || !this.companyService.isOwner(oldComp.company_id)) continue;
          if (!newCompanyIds.has(oldComp.company_id)) {
            const res = await this.userManagementService.removeUserFromCompany(user.user_id, oldComp.company_id);
            if (!res.ok) errors.push(`${oldComp.company_name}: ${res.error}`);
          }
        }
      }

      for (let i = 0; i < newCompanies.length; i++) {
        const { company_id, role } = newCompanies[i];
        const companyName = this.getCompanyName(company_id);
        const res = await this.userManagementService.addUserToCompany(
          result.email,
          company_id,
          role as any,
          result.fullName || undefined,
          result.phone || undefined,
          companyName,
          inviterName
        );
        if (!res.ok) errors.push(newCompanies.length > 1 ? `${companyName}: ${res.error}` : res.error!);
        if (res.warning) warnings.push(res.warning);
      }

      this.loading.set(false);
      await this.loadUsers();

      if (errors.length) {
        this.snackBar.open(errors.join(' | '), t('common.actions.close'), { duration: 10000 });
      } else if (warnings.length) {
        this.snackBar.open(warnings[0], t('common.actions.close'), { duration: 10000 });
      } else {
        this.snackBar.open(
          user ? t('settings.messages.accessUpdated') : t('settings.messages.inviteSent', { email: result.email }),
          t('common.actions.close'),
          { duration: 4000 }
        );
      }
    });
  }

  /** Utilizadores das empresas do subscritor activo. */
  private loadUsers(): Promise<void> {
    return this.userManagementService.loadAllUsers(this.companies().map(c => c.id));
  }

  /** Só o proprietário de pelo menos uma empresa pode convidar (RLS e função invite-user). */
  canInviteUsers = computed(() => this.companies().some(c => this.companyService.isOwner(c.id)));

  /** O proprietário (e o próprio utilizador) não são geridos a partir desta lista. */
  canManageUser(user: UserWithCompanies): boolean {
    if (user.user_id === this.currentUserId()) return false;
    return user.companies.some(c => c.role !== 'owner' && this.companyService.isOwner(c.company_id));
  }

  /** Retira ao utilizador o acesso a todas as empresas que o utilizador actual gere. */
  async revokeUserAccess(user: UserWithCompanies) {
    const managed = user.companies.filter(c => c.role !== 'owner' && this.companyService.isOwner(c.company_id));
    if (!managed.length) return;
    if (!confirm(t('settings.messages.revokeAccessConfirm', {
      email: user.user_email,
      companies: managed.map(c => c.company_name).join(', ')
    }))) return;

    this.loading.set(true);
    const errors: string[] = [];
    for (const company of managed) {
      const res = await this.userManagementService.removeUserFromCompany(user.user_id, company.company_id);
      if (!res.ok) errors.push(managed.length > 1 ? `${company.company_name}: ${res.error}` : res.error!);
    }
    await this.loadUsers();
    this.loading.set(false);

    if (errors.length) {
      this.snackBar.open(errors.join(' | '), t('common.actions.close'), { duration: 8000 });
    } else {
      this.snackBar.open(t('settings.messages.accessRemoved'), t('common.actions.close'), { duration: 3000 });
    }
  }

  async removeUserFromCompany(userId: string, companyId: string) {
    if (!confirm(t('settings.messages.removeAccessConfirm'))) return;

    const result = await this.userManagementService.removeUserFromCompany(userId, companyId);
    if (result.ok) {
      await this.loadUsers();
      this.snackBar.open(t('settings.messages.accessRemoved'), t('common.actions.close'), { duration: 3000 });
    } else {
      this.snackBar.open(result.error || t('settings.messages.removeAccessFailed'), t('common.actions.close'), { duration: 6000 });
    }
  }

  async changePlan(plan: SubscriptionPlan, cycle?: 'monthly' | 'quarterly' | 'semiannual' | 'yearly') {
    const targetCycle = cycle || this.selectedCycle();
    const sub = this.subscription();
    const companyId = this.selectedCompanyId();

    if (!companyId) {
      this.snackBar.open(t('settings.messages.selectCompanyFirst'), t('common.actions.close'), { duration: 3000 });
      return;
    }

    // O Trial não se compra nem se volta a ele.
    if (this.isPlanUnavailable(plan)) {
      this.snackBar.open(t('settings.messages.downgradeToTrial'), t('common.actions.close'), { duration: 6000 });
      return;
    }
    if (this.queueLimitReached(plan)) {
      this.snackBar.open(t('settings.messages.queueLimit'), t('common.actions.close'), { duration: 6000 });
      return;
    }

    // Qualquer plano pago: se ainda houver tempo pago, o período entra na fila.
    const dialogRef = this.responsiveDialog.open(PaymentDialogComponent, {
      size: 'sm',
      data: {
        companyId,
        subscriptionId: sub?.id,
        plan,
        billingCycle: targetCycle
      },
      panelClass: 'dark-dialog'
    });

    dialogRef.afterClosed().subscribe(async (success) => {
      if (success) {
        await this.loadCompanySettings(companyId);
      }
    });
  }

  getStatusColor(status: string): string {
    const colors: Record<string, string> = {
      active: 'bg-green-500',
      trialing: 'bg-blue-500',
      past_due: 'bg-red-500',
      cancelled: 'bg-gray-500'
    };
    return colors[status] || 'bg-gray-500';
  }

  getStatusLabel(status: string): string {
    const keys: Record<string, string> = {
      active: 'settings.status.active',
      trialing: 'settings.status.trialing',
      past_due: 'settings.status.pastDue',
      cancelled: 'settings.status.cancelled'
    };
    return keys[status] ? t(keys[status]) : status;
  }

  getCycleLabel(cycle: string): string {
    const keys: Record<string, string> = {
      monthly: 'settings.cycles.monthly',
      quarterly: 'settings.cycles.quarterly',
      semiannual: 'settings.cycles.semiannual',
      yearly: 'settings.cycles.yearly'
    };
    return keys[cycle] ? t(keys[cycle]) : cycle;
  }

  getPlanPriceForCycle(plan: SubscriptionPlan, cycle: 'monthly' | 'quarterly' | 'semiannual' | 'yearly'): number {
    switch (cycle) {
      case 'quarterly':
        return plan.three_months_price || (plan.monthly_price * 3);
      case 'semiannual':
        return plan.six_months_price || (plan.monthly_price * 6);
      case 'yearly':
        return plan.yearly_price;
      case 'monthly':
      default:
        return plan.monthly_price;
    }
  }

  getRoleLabel(role: string): string {
    const keys: Record<string, string> = {
      owner: 'settings.roles.owner',
      admin: 'settings.roles.admin',
      manager: 'settings.roles.manager',
      user: 'settings.roles.user',
      invited: 'settings.roles.invited'
    };
    return keys[role] ? t(keys[role]) : role;
  }

  getCompanyName(companyId: string): string {
    return this.companies().find(c => c.id === companyId)?.name || 'Unknown';
  }

  formatCurrency(value: number, currency?: string): string {
    const curr = currency || 'MZN';
    const formatted = new Intl.NumberFormat(currentLocale(), {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
    return `${formatted} ${curr}`;
  }

  formatDate(date: string): string {
    return this.preferences.formatDate(date);
  }

  /** Planos gratuitos (Trial) não se compram. */
  isPlanUnavailable(plan: SubscriptionPlan): boolean {
    return this.subscriptionService.isPlanUnavailable(plan);
  }

  /** Já há mais de 360 dias pagos à frente (um upgrade começa hoje e nunca é bloqueado). */
  queueLimitReached(plan?: SubscriptionPlan): boolean {
    return this.subscriptionService.queueLimitReached(plan);
  }

  /** Onde cai este plano se for comprado agora, no período seleccionado. */
  purchasePreview(plan: SubscriptionPlan): PurchasePreview {
    return this.subscriptionService.purchasePreview(plan, this.selectedCycle());
  }

  /** Períodos já pagos que ainda não começaram. */
  upcomingPeriods(): SubscriptionPeriod[] {
    return this.subscriptionService.upcomingPeriods();
  }

  /** O plano é o da subscrição da empresa (independentemente do período ou de estar expirada). */
  isSamePlan(plan: SubscriptionPlan): boolean {
    const name = (this.subscription()?.plan_name || '').trim().toLowerCase();
    return !!name && name === plan.name.trim().toLowerCase();
  }

  /** "Plano Atual": mesmo plano, mesmo período seleccionado e subscrição ainda activa. */
  isCurrentPlan(plan: SubscriptionPlan): boolean {
    return this.isSamePlan(plan)
      && this.subscription()?.billing_cycle === this.selectedCycle()
      && this.hasActivePeriod();
  }

  /** Subscrição actual activa (não expirada): só é possível fazer upgrade. */
  hasActivePeriod(): boolean {
    return this.subscriptionService.hasActivePeriod();
  }

}
