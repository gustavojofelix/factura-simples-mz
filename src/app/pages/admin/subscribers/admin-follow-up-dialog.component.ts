import { Component, OnInit, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ToastService } from '../../../core/services/toast.service';
import {
  AdminAccount,
  AdminAccountsService,
  accountDisplayName,
  accountPlanState
} from '../../../core/services/admin-accounts.service';

type Language = 'pt-MZ' | 'en-GB' | 'fr-FR';
type FollowUpReason = 'expired' | 'inactive';

/** Texto sugerido, na língua do dono. O administrador pode alterá-lo antes de enviar. */
const TEMPLATES: Record<Language, Record<FollowUpReason, { subject: string; body: string }> & { hello: string; bye: string }> = {
  'pt-MZ': {
    hello: 'Olá',
    bye: 'Com os melhores cumprimentos,\nEquipa ISPC Fácil',
    inactive: {
      subject: 'Podemos ajudar com o ISPC Fácil?',
      body: 'Reparámos que não tem usado o ISPC Fácil e gostávamos de saber se podemos ajudar.\n\nTeve alguma dificuldade a configurar a empresa ou a emitir facturas? Responda a este e-mail e ajudamos a começar.'
    },
    expired: {
      subject: 'O seu plano do ISPC Fácil expirou',
      body: 'O seu plano do ISPC Fácil expirou. Os seus dados continuam guardados: para voltar a emitir facturas, basta entrar e escolher um plano em Configurações > Subscrição.\n\nSe tiver alguma dúvida sobre os planos ou o pagamento, responda a este e-mail.'
    }
  },
  'en-GB': {
    hello: 'Hello',
    bye: 'Kind regards,\nThe ISPC Fácil team',
    inactive: {
      subject: 'Can we help you with ISPC Fácil?',
      body: 'We noticed that you have not been using ISPC Fácil and would like to know if we can help.\n\nDid you have any difficulty setting up your company or issuing invoices? Reply to this e-mail and we will help you get started.'
    },
    expired: {
      subject: 'Your ISPC Fácil plan has expired',
      body: 'Your ISPC Fácil plan has expired. Your data is still saved: to issue invoices again, just sign in and choose a plan in Settings > Subscription.\n\nIf you have any questions about the plans or payment, reply to this e-mail.'
    }
  },
  'fr-FR': {
    hello: 'Bonjour',
    bye: 'Cordialement,\nL\'équipe ISPC Fácil',
    inactive: {
      subject: 'Pouvons-nous vous aider avec ISPC Fácil ?',
      body: 'Nous avons remarqué que vous n\'utilisez pas ISPC Fácil et aimerions savoir si nous pouvons vous aider.\n\nAvez-vous eu des difficultés à configurer votre entreprise ou à émettre des factures ? Répondez à cet e-mail et nous vous aiderons à démarrer.'
    },
    expired: {
      subject: 'Votre formule ISPC Fácil a expiré',
      body: 'Votre formule ISPC Fácil a expiré. Vos données sont conservées : pour émettre à nouveau des factures, connectez-vous et choisissez une formule dans Paramètres > Abonnement.\n\nPour toute question sur les formules ou le paiement, répondez à cet e-mail.'
    }
  }
};

/** Escrever e enviar um e-mail de acompanhamento ao dono de uma conta. */
@Component({
  selector: 'app-admin-follow-up-dialog',
  standalone: true,
  imports: [DatePipe, FormsModule],
  template: `
    <div class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <form (ngSubmit)="send()" class="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-full overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="follow-up-title">
        <div class="p-6 border-b border-gray-100 bg-gray-50/50">
          <h3 id="follow-up-title" class="text-xl font-bold text-gray-800">Follow-up por e-mail</h3>
          <p class="text-sm text-gray-500 mt-1 break-words">Para {{ account().email }}</p>
          @if (account().last_follow_up_at) {
            <p class="text-sm text-amber-700 mt-1">Último follow-up enviado em {{ account().last_follow_up_at | date:'dd/MM/yyyy HH:mm':'+0200' }}.</p>
          }
        </div>
        <div class="p-6 space-y-4">
          <div class="space-y-1">
            <label for="follow-up-reason" class="text-xs font-semibold text-gray-600">Modelo</label>
            <select id="follow-up-reason" name="reason" [ngModel]="reason()" (ngModelChange)="useTemplate($event)" class="w-full px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
              <option value="inactive">Cliente sem usar a aplicação</option>
              <option value="expired">Plano expirado</option>
            </select>
          </div>
          <div class="space-y-1">
            <label for="follow-up-subject" class="text-xs font-semibold text-gray-600">Assunto *</label>
            <input id="follow-up-subject" name="subject" [ngModel]="subject()" (ngModelChange)="subject.set($event)" type="text" maxlength="150"
              class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
          </div>
          <div class="space-y-1">
            <label for="follow-up-message" class="text-xs font-semibold text-gray-600">Mensagem *</label>
            <textarea id="follow-up-message" name="message" [ngModel]="message()" (ngModelChange)="message.set($event)" rows="11" maxlength="4000"
              class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm"></textarea>
            <p class="text-xs text-gray-500">O botão para entrar na aplicação é acrescentado automaticamente.</p>
          </div>
          @if (error()) { <p class="text-sm text-red-600" role="alert">{{ error() }}</p> }
        </div>
        <div class="p-6 bg-gray-50 border-t border-gray-100 flex gap-3">
          <button type="button" (click)="closed.emit(false)" [disabled]="isSending()" class="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl hover:bg-white text-sm font-semibold">Cancelar</button>
          <button type="submit" [disabled]="isSending()" class="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 text-sm font-bold disabled:opacity-50">
            {{ isSending() ? 'A enviar...' : 'Enviar e-mail' }}
          </button>
        </div>
      </form>
    </div>
  `
})
export class AdminFollowUpDialogComponent implements OnInit {
  private accountsService = inject(AdminAccountsService);
  private toast = inject(ToastService);

  account = input.required<AdminAccount>();
  /** true se o e-mail foi enviado. */
  closed = output<boolean>();

  reason = signal<FollowUpReason>('inactive');
  subject = signal('');
  message = signal('');
  error = signal('');
  isSending = signal(false);

  ngOnInit() {
    this.useTemplate(accountPlanState(this.account()) === 'expired' ? 'expired' : 'inactive');
  }

  useTemplate(reason: FollowUpReason) {
    const account = this.account();
    const texts = TEMPLATES[account.language as Language] ?? TEMPLATES['pt-MZ'];
    const name = account.owner_name && account.owner_name !== account.email ? account.owner_name : accountDisplayName(account);
    this.reason.set(reason);
    this.subject.set(texts[reason].subject);
    this.message.set(`${texts.hello} ${name},\n\n${texts[reason].body}\n\n${texts.bye}`);
  }

  async send() {
    if (this.isSending()) return;
    const subject = this.subject().trim();
    const message = this.message().trim();
    if (!subject || !message) {
      this.error.set('Preencha o assunto e a mensagem.');
      return;
    }
    this.isSending.set(true);
    this.error.set('');
    try {
      await this.accountsService.sendFollowUp(this.account(), subject, message);
      this.toast.success(`E-mail enviado para ${this.account().email}.`);
      this.closed.emit(true);
    } catch (error) {
      this.error.set((error as Error).message);
    } finally {
      this.isSending.set(false);
    }
  }
}
