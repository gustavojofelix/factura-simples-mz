import { Component, EventEmitter, Input, Output, ViewChild, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { AuthService } from '../../../core/services/auth.service';
import { TranslatePipe } from '../../../core/i18n/translate.pipe';
import { t } from '../../../core/i18n/i18n';
import { TurnstileComponent } from '../turnstile/turnstile.component';

/**
 * Confirmação do email com o código enviado no registo. Usado no registo e no
 * login de uma conta ainda por confirmar. Emite `verified` já com a sessão iniciada.
 */
@Component({
  selector: 'app-email-code-step',
  standalone: true,
  imports: [
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatIconModule,
    MatProgressSpinnerModule,
    TranslatePipe,
    TurnstileComponent
  ],
  template: `
    <form (ngSubmit)="verify()" class="space-y-5">
      <div class="text-center">
        <mat-icon class="!text-4xl !w-10 !h-10 text-ispc-orange">mark_email_read</mat-icon>
        <h3 class="mt-2 text-lg font-semibold" [class]="dark ? 'text-white' : 'text-gray-900'">{{ 'auth.verify.title' | t }}</h3>
        <p class="mt-1 text-sm" [class]="dark ? 'text-slate-300' : 'text-gray-600'">{{ 'auth.verify.intro' | t: { email: email } }}</p>
      </div>

      <mat-form-field appearance="outline" class="w-full" [class.custom-dark-form-field]="dark">
        <mat-label>{{ 'auth.verify.codeLabel' | t }}</mat-label>
        <input
          matInput
          name="code"
          [(ngModel)]="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="10"
          [placeholder]="'auth.verify.codePlaceholder' | t"
          class="tracking-[0.4em] text-center text-lg"
          [class]="dark ? '!text-white' : ''"
        />
      </mat-form-field>

      @if (message()) {
        <p class="text-sm text-center" [class.text-rose-600]="isError()" [class.text-emerald-600]="!isError()">{{ message() }}</p>
      }

      <button
        mat-raised-button
        type="submit"
        class="w-full !bg-ispc-orange !text-white !py-3 !text-lg"
        [disabled]="busy() || cleanCode().length < 6"
      >
        @if (busy()) {
          <mat-spinner diameter="20" class="inline-block mr-2"></mat-spinner>
          <span>{{ 'auth.verify.verifying' | t }}</span>
        } @else {
          <span>{{ 'auth.verify.submit' | t }}</span>
        }
      </button>

      <p class="text-xs text-center" [class]="dark ? 'text-slate-400' : 'text-gray-500'">{{ 'auth.verify.spamHint' | t }}</p>

      <app-turnstile></app-turnstile>

      <div class="flex items-center justify-between text-sm">
        <button type="button" [class]="dark ? 'text-slate-300 hover:text-white' : 'text-gray-600 hover:text-gray-900'" (click)="back.emit()">
          {{ 'auth.verify.back' | t }}
        </button>
        <button type="button" class="font-medium text-ispc-orange hover:underline disabled:opacity-50" [disabled]="busy()" (click)="resend()">
          {{ 'auth.verify.resend' | t }}
        </button>
      </div>
    </form>
  `
})
export class EmailCodeStepComponent {
  @Input({ required: true }) email = '';
  /** Dentro de um cartão escuro (formulário de login). */
  @Input() dark = false;
  @Output() verified = new EventEmitter<void>();
  @Output() back = new EventEmitter<void>();
  @ViewChild(TurnstileComponent) captcha?: TurnstileComponent;

  code = '';
  busy = signal(false);
  message = signal('');
  isError = signal(false);

  constructor(private authService: AuthService) {}

  cleanCode(): string {
    return (this.code || '').replace(/\D/g, '');
  }

  async verify() {
    const code = this.cleanCode();
    if (code.length < 6 || this.busy()) return;
    this.busy.set(true);
    this.message.set('');
    const result = await this.authService.verifySignupCode(this.email, code);
    this.busy.set(false);
    if (result.success) {
      this.verified.emit();
    } else {
      this.isError.set(true);
      this.message.set(result.error || t('auth.verify.invalid'));
    }
  }

  async resend() {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set('');
    const captchaToken = await this.captcha?.getToken();
    const result = await this.authService.resendSignupCode(this.email, captchaToken);
    this.captcha?.reset();
    this.busy.set(false);
    this.isError.set(!result.success);
    this.message.set(result.success ? t('auth.verify.resent') : (result.error || t('auth.errors.requestFailed')));
  }
}
