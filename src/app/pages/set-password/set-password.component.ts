import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AccountService } from '../../core/services/account.service';
import { AuthService } from '../../core/services/auth.service';
import { t } from '../../core/i18n/i18n';
import { TranslatePipe } from '../../core/i18n/translate.pipe';
import { LanguageSwitcherComponent } from '../../shared/components/language-switcher/language-switcher.component';

/**
 * /definir-senha: último passo da criação da conta. Chega-se aqui depois do
 * código do registo (já com sessão) ou pelo link enviado pelo back office
 * (?token_hash=…&type=…). O token só é gasto ao submeter, para que os filtros de
 * e-mail que abrem os links não o invalidem.
 */
@Component({
  selector: 'app-set-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    TranslatePipe,
    LanguageSwitcherComponent
  ],
  template: `
    <div class="relative min-h-screen flex items-center justify-center bg-gradient-to-br from-gray-50 to-gray-100 py-16 px-4 sm:px-6 lg:px-8">
      <div class="absolute top-4 right-4 z-20">
        <app-language-switcher />
      </div>
      <div class="max-w-md w-full">
        <div class="bg-white rounded-2xl shadow-xl p-8">
          @if (linkExpired()) {
            <div class="text-center">
              <mat-icon class="!text-5xl !w-12 !h-12 text-ispc-orange mb-4">link_off</mat-icon>
              <h1 class="text-2xl font-bold text-gray-900 mb-2">{{ 'auth.setPassword.expiredTitle' | t }}</h1>
              <p class="text-gray-600 mb-6">{{ 'auth.setPassword.expiredText' | t }}</p>
              <a routerLink="/entrar" class="font-medium text-ispc-orange hover:underline">{{ 'auth.reset.backToLogin' | t }}</a>
            </div>
          } @else {
            <div class="text-center mb-8">
              <h1 class="text-3xl font-bold text-gray-900 mb-2">{{ 'auth.setPassword.title' | t }}</h1>
              <p class="text-gray-600">{{ 'auth.setPassword.subtitle' | t }}</p>
            </div>

            <form [formGroup]="form" (ngSubmit)="onSubmit()" class="space-y-4">
              <mat-form-field appearance="outline" class="w-full">
                <mat-label>{{ 'common.fields.password' | t }}</mat-label>
                <input
                  matInput
                  [type]="hidePassword() ? 'password' : 'text'"
                  formControlName="password"
                  [placeholder]="'auth.register.passwordPlaceholder' | t"
                  autocomplete="new-password"
                />
                <mat-icon matPrefix class="text-gray-400">lock</mat-icon>
                <button
                  mat-icon-button
                  matSuffix
                  type="button"
                  [attr.aria-label]="'auth.register.togglePassword' | t"
                  (click)="hidePassword.set(!hidePassword())"
                >
                  <mat-icon>{{ hidePassword() ? 'visibility_off' : 'visibility' }}</mat-icon>
                </button>
                @if (form.controls.password.hasError('required')) {
                  <mat-error>{{ 'auth.validation.requiredShort' | t }}</mat-error>
                } @else if (form.controls.password.hasError('minlength')) {
                  <mat-error>{{ 'auth.validation.minLength' | t: { min: 8 } }}</mat-error>
                }
              </mat-form-field>

              <div class="rounded-xl border border-orange-200 bg-orange-50/60 px-3 py-2">
                <mat-checkbox formControlName="loadDemoData" color="primary">
                  <span class="text-sm font-medium text-gray-800">{{ 'auth.register.loadDemoData' | t }}</span>
                </mat-checkbox>
                <p class="text-xs text-gray-600 ml-10 -mt-1">{{ 'auth.register.loadDemoDataHint' | t }}</p>
              </div>

              @if (error()) {
                <p class="text-sm text-center text-rose-600" role="alert">{{ error() }}</p>
              }

              <button
                mat-raised-button
                type="submit"
                class="w-full !bg-ispc-orange !text-white !py-3 !text-lg"
                [disabled]="isLoading()"
              >
                @if (isLoading()) {
                  <mat-spinner diameter="20" class="inline-block mr-2"></mat-spinner>
                }
                <span>{{ 'auth.setPassword.submit' | t }}</span>
              </button>
            </form>
          }
        </div>
      </div>
    </div>
  `
})
export class SetPasswordComponent implements OnInit {
  private authService = inject(AuthService);
  private accountService = inject(AccountService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  readonly form = inject(FormBuilder).nonNullable.group({
    password: ['', [Validators.required, Validators.minLength(8)]],
    loadDemoData: [true]
  });

  isLoading = signal(false);
  hidePassword = signal(true);
  linkExpired = signal(false);
  error = signal('');

  /** Token do link do back office, ainda por usar. */
  private token: { hash: string; type: 'invite' | 'recovery' } | null = null;

  async ngOnInit() {
    const params = this.route.snapshot.queryParamMap;
    const hash = params.get('token_hash');
    if (hash) {
      this.token = { hash, type: params.get('type') === 'recovery' ? 'recovery' : 'invite' };
      return;
    }

    await this.authService.waitForInitialization();
    if (!this.authService.isAuthenticated()) {
      this.router.navigate(['/entrar'], { replaceUrl: true });
    } else if (!this.authService.needsPassword()) {
      // Já definida (ex.: voltou atrás no browser).
      this.router.navigate(['/painel'], { replaceUrl: true });
    }
  }

  async onSubmit() {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    if (this.isLoading()) return;
    this.isLoading.set(true);
    this.error.set('');

    if (this.token) {
      const verified = await this.authService.verifySetupToken(this.token.hash, this.token.type);
      if (!verified.success) {
        this.isLoading.set(false);
        if (verified.linkInvalid) this.linkExpired.set(true);
        else this.error.set(verified.error || t('auth.errors.requestFailed'));
        return;
      }
      // Gasto: se a palavra-passe for recusada, a nova tentativa usa a sessão criada.
      this.token = null;
    }

    const { password, loadDemoData } = this.form.getRawValue();
    const result = await this.authService.completeAccountSetup(password, loadDemoData);
    if (!result.success) {
      this.isLoading.set(false);
      this.error.set(result.error || t('auth.messages.passwordUpdateError'));
      return;
    }

    // Segue para a conta; a primeira empresa é criada em /configurar-empresa.
    const target = await this.accountService.resolvePostLoginTarget();
    if (target.kind === 'external') {
      window.location.href = target.url;
    } else {
      this.router.navigate([target.route], { replaceUrl: true });
    }
  }
}
