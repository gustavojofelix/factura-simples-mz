import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/services/auth.service';
import { ToastService } from '../../../core/services/toast.service';
import {
  ACCOUNT_STATE_CLASSES,
  ACCOUNT_STATE_LABELS,
  AdminAccount,
  AdminAccountsService,
  accountDisplayName,
  accountLastActivity,
  canFollowUp
} from '../../../core/services/admin-accounts.service';
import { friendlyErrorMessage } from '../../../core/utils/error-message';
import { AdminFollowUpDialogComponent } from './admin-follow-up-dialog.component';
import { AdminCompaniesComponent } from '../companies/admin-companies.component';

/** Uma conta: dados do dono, estado e os seus contribuintes. */
@Component({
  selector: 'app-admin-account-detail',
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, AdminCompaniesComponent, AdminFollowUpDialogComponent],
  template: `
    <div class="space-y-6">
      <a routerLink="/admin/subscritores" class="inline-block text-sm text-gray-600 hover:text-gray-900">← Subscritores</a>

      @if (account(); as a) {
        <section class="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
          <div class="flex flex-wrap justify-between gap-4">
            <div>
              <div class="flex flex-wrap items-center gap-3">
                <h2 class="text-2xl font-bold text-gray-800">{{ displayName(a) }}</h2>
                <span class="text-[11px] px-2 py-0.5 rounded-full font-bold border" [class]="stateClasses[a.state]">{{ stateLabels[a.state] }}</span>
              </div>
              <p class="text-sm text-gray-500 mt-1">
                {{ a.subscriber_code }}@if (a.slug && a.state !== 'deleted') { · <span class="font-mono text-ispc-orange">{{ a.slug }}</span> }
              </p>
            </div>
            @if (a.state !== 'deleted') {
              <div class="flex flex-wrap items-start gap-2 text-sm font-medium">
                @if (a.state === 'pending') {
                  <button type="button" (click)="resend(a)" [disabled]="busy()" class="px-4 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">Reenviar convite</button>
                }
                @if (canFollowUp(a)) {
                  <button type="button" (click)="isFollowUpOpen.set(true)" class="px-4 py-2 rounded-lg bg-blue-600 text-white hover:bg-blue-700">Follow-up por e-mail</button>
                }
                <button type="button" (click)="openEdit(a)" class="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50">Editar</button>
                @if (a.owner_id !== currentUserId()) {
                  <button type="button" (click)="toggleSuspend(a)" [disabled]="busy()"
                    class="px-4 py-2 rounded-lg border disabled:opacity-50"
                    [class]="a.state === 'suspended' ? 'border-green-300 text-green-700 hover:bg-green-50' : 'border-red-300 text-red-700 hover:bg-red-50'">
                    {{ a.state === 'suspended' ? 'Reactivar' : 'Suspender' }}
                  </button>
                }
              </div>
            }
          </div>

          @if (a.state === 'pending') {
            <p class="mt-4 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
              O dono ainda não confirmou o e-mail ou não definiu a palavra-passe. A primeira empresa é criada quando entrar.
            </p>
          }

          <dl class="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6 text-sm">
            <div><dt class="text-xs text-gray-500">Dono</dt><dd class="text-gray-900 break-words">{{ a.owner_name || '—' }}</dd></div>
            <div><dt class="text-xs text-gray-500">E-mail</dt><dd class="text-gray-900 break-words">{{ a.email || '—' }}</dd></div>
            <div><dt class="text-xs text-gray-500">Telefone</dt><dd class="text-gray-900">{{ a.phone || '—' }}</dd></div>
            <div><dt class="text-xs text-gray-500">Utilizadores</dt><dd class="text-gray-900">{{ a.user_count }}</dd></div>
            <div><dt class="text-xs text-gray-500">Criada em</dt><dd class="text-gray-900">{{ a.created_at | date:'dd/MM/yyyy':'+0200' }}</dd></div>
            <div><dt class="text-xs text-gray-500">Último login</dt><dd class="text-gray-900">{{ a.last_sign_in_at ? (a.last_sign_in_at | date:'dd/MM/yyyy HH:mm':'+0200') : '—' }}</dd>
              @if (a.email) {
                <a routerLink="/admin/auditoria" [queryParams]="{ utilizador: a.email, categoria: 'auth' }" class="text-xs text-blue-600 hover:underline">Ver entradas e saídas</a>
              }
            </div>
            <div><dt class="text-xs text-gray-500">Última utilização</dt><dd class="text-gray-900">{{ lastActivity(a) ? (lastActivity(a) | date:'dd/MM/yyyy HH:mm':'+0200') : 'Nunca entrou' }}</dd></div>
            <div><dt class="text-xs text-gray-500">Último follow-up</dt><dd class="text-gray-900">{{ a.last_follow_up_at ? (a.last_follow_up_at | date:'dd/MM/yyyy HH:mm':'+0200') : '—' }}</dd></div>
          </dl>
        </section>

        <app-admin-companies class="block" [ownerId]="a.owner_id" [canCreate]="canCreate()" (created)="load()" />

        @if (isFollowUpOpen()) {
          <app-admin-follow-up-dialog [account]="a" (closed)="onFollowUpClosed($event)" />
        }

        @if (isEditOpen()) {
          <div class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <form (ngSubmit)="save(a)" class="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden" role="dialog" aria-modal="true" aria-labelledby="edit-title">
              <h3 id="edit-title" class="p-6 border-b border-gray-100 bg-gray-50/50 text-xl font-bold text-gray-800">Editar conta</h3>
              <div class="p-6 space-y-4">
                @if (a.account_id) {
                  <div class="space-y-1">
                    <label for="edit-account" class="text-xs font-semibold text-gray-600">Nome da conta *</label>
                    <input id="edit-account" name="account_name" [(ngModel)]="edit.account_name" type="text" maxlength="120" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                  </div>
                }
                <div class="space-y-1">
                  <label for="edit-owner" class="text-xs font-semibold text-gray-600">Nome do dono *</label>
                  <input id="edit-owner" name="owner_name" [(ngModel)]="edit.owner_name" type="text" maxlength="120" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                </div>
                <div class="space-y-1">
                  <label for="edit-phone" class="text-xs font-semibold text-gray-600">Telefone</label>
                  <input id="edit-phone" name="phone" [(ngModel)]="edit.phone" type="tel" maxlength="30" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                </div>
                @if (editError()) { <p class="text-sm text-red-600" role="alert">{{ editError() }}</p> }
              </div>
              <div class="p-6 bg-gray-50 border-t border-gray-100 flex gap-3">
                <button type="button" (click)="isEditOpen.set(false)" class="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl hover:bg-white text-sm font-semibold">Cancelar</button>
                <button type="submit" [disabled]="busy()" class="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 text-sm font-bold disabled:opacity-50">Guardar</button>
              </div>
            </form>
          </div>
        }
      } @else if (isLoading()) {
        <div class="bg-white rounded-xl border border-gray-100 p-12 flex justify-center">
          <div class="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
        </div>
      } @else {
        <div class="bg-white rounded-xl border border-gray-100 p-12 text-center text-gray-600">{{ loadFailed() ? 'Não foi possível carregar a conta.' : 'Conta não encontrada.' }}</div>
      }
    </div>
  `
})
export class AdminAccountDetailComponent implements OnInit {
  private accountsService = inject(AdminAccountsService);
  private authService = inject(AuthService);
  private toast = inject(ToastService);
  private ownerId = inject(ActivatedRoute).snapshot.paramMap.get('ownerId');

  readonly stateLabels = ACCOUNT_STATE_LABELS;
  readonly stateClasses = ACCOUNT_STATE_CLASSES;
  readonly displayName = accountDisplayName;
  readonly lastActivity = accountLastActivity;
  readonly canFollowUp = canFollowUp;

  account = signal<AdminAccount | null>(null);
  isLoading = signal(true);
  loadFailed = signal(false);
  busy = signal(false);
  currentUserId = computed(() => this.authService.currentUser()?.id ?? null);
  /** Numa conta pendente a primeira empresa é criada pelo próprio dono, ao entrar. */
  canCreate = computed(() => ['active', 'no_account'].includes(this.account()?.state ?? ''));

  isFollowUpOpen = signal(false);
  isEditOpen = signal(false);
  editError = signal('');
  edit = { account_name: '', owner_name: '', phone: '' };

  ngOnInit() {
    this.load();
  }

  async load() {
    this.isLoading.set(true);
    this.loadFailed.set(false);
    try {
      const accounts = await this.accountsService.list();
      this.account.set(accounts.find(a => a.owner_id === this.ownerId) ?? null);
    } catch (error) {
      console.error('Erro ao carregar a conta:', error);
      this.loadFailed.set(true);
    } finally {
      this.isLoading.set(false);
    }
  }

  async resend(account: AdminAccount) {
    this.busy.set(true);
    await this.accountsService.resendInvite(account);
    this.busy.set(false);
  }

  async toggleSuspend(account: AdminAccount) {
    this.busy.set(true);
    if (await this.accountsService.toggleSuspend(account)) await this.load();
    this.busy.set(false);
  }

  onFollowUpClosed(sent: boolean) {
    this.isFollowUpOpen.set(false);
    if (sent) this.load();
  }

  openEdit(account: AdminAccount) {
    this.edit = {
      account_name: account.account_name ?? '',
      owner_name: account.owner_name ?? '',
      phone: account.phone ?? ''
    };
    this.editError.set('');
    this.isEditOpen.set(true);
  }

  async save(account: AdminAccount) {
    if (!this.edit.owner_name.trim() || (account.account_id && !this.edit.account_name.trim())) {
      this.editError.set('Preencha os campos obrigatórios.');
      return;
    }
    this.busy.set(true);
    try {
      await this.accountsService.update(account, this.edit);
      this.isEditOpen.set(false);
      this.toast.success('Conta actualizada.');
      await this.load();
    } catch (error) {
      this.editError.set(friendlyErrorMessage(error, 'Não foi possível guardar.'));
    } finally {
      this.busy.set(false);
    }
  }
}
