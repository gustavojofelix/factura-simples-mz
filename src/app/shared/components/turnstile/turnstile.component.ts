import { AfterViewInit, Component, ElementRef, OnDestroy, ViewChild } from '@angular/core';
import { environment } from '../../../../environments/environment';
import { currentLanguage } from '../../../core/i18n/i18n';

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<void> | null = null;

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        scriptPromise = null;
        reject(new Error('turnstile'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

/**
 * Verificação anti-robôs (Cloudflare Turnstile) para os pedidos de autenticação:
 * registo, login, recuperação de palavra-passe e reenvio do código.
 *
 * Só existe quando `environment.turnstileSiteKey` está preenchido — a mesma
 * chave tem de estar activa no Supabase (Authentication → Attack Protection).
 * Sem chave, `getToken()` devolve undefined e os pedidos seguem sem captcha.
 *
 * Uso: `const captchaToken = await this.captcha?.getToken();` e, depois de cada
 * pedido (com ou sem sucesso), `this.captcha?.reset()` — o token só vale uma vez.
 */
@Component({
  selector: 'app-turnstile',
  standalone: true,
  template: `@if (enabled) { <div #host class="flex justify-center min-h-[65px]"></div> }`
})
export class TurnstileComponent implements AfterViewInit, OnDestroy {
  @ViewChild('host') host?: ElementRef<HTMLElement>;

  readonly enabled = !!environment.turnstileSiteKey;

  private widgetId: string | null = null;
  private token: string | null = null;
  private waiters: Array<(token: string | undefined) => void> = [];
  private destroyed = false;

  async ngAfterViewInit() {
    if (!this.enabled || !this.host) return;
    try {
      await loadTurnstile();
    } catch {
      this.settle(undefined);
      return;
    }
    if (this.destroyed || !window.turnstile) return;
    this.widgetId = window.turnstile.render(this.host.nativeElement, {
      sitekey: environment.turnstileSiteKey,
      language: currentLanguage().slice(0, 2),
      callback: (token: string) => {
        this.token = token;
        this.settle(token);
      },
      'expired-callback': () => { this.token = null; },
      'error-callback': () => {
        this.token = null;
        this.settle(undefined);
      }
    });
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.settle(undefined);
    if (this.widgetId && window.turnstile) {
      try { window.turnstile.remove(this.widgetId); } catch { /* já removido */ }
    }
  }

  /**
   * Token para o próximo pedido. Espera (até 20 s) que a verificação termine;
   * devolve undefined se o captcha estiver desligado ou não se conseguir obter.
   */
  getToken(): Promise<string | undefined> {
    if (!this.enabled) return Promise.resolve(undefined);
    if (this.token) return Promise.resolve(this.token);
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== done);
        resolve(undefined);
      }, 20000);
      const done = (token: string | undefined) => {
        clearTimeout(timer);
        resolve(token);
      };
      this.waiters.push(done);
    });
  }

  /** Pede um token novo (cada token só pode ser usado num pedido). */
  reset() {
    this.token = null;
    if (this.widgetId && window.turnstile) {
      try { window.turnstile.reset(this.widgetId); } catch { /* widget indisponível */ }
    }
  }

  private settle(token: string | undefined) {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach(w => w(token));
  }
}
