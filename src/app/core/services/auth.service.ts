import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { SupabaseService } from './supabase.service';
import { User, AuthError } from '@supabase/supabase-js';
import { Capacitor } from '@capacitor/core';
import { AuditLogService } from './audit-log.service';
import { LanguageService } from '../i18n/language.service';
import { t } from '../i18n/i18n';
import { bindOfflineCacheToUser } from '../offline/offline-fetch';
import { environment } from '../../../environments/environment';

export interface AuthResponse {
  success: boolean;
  error?: string;
  user?: User;
  /** O email ainda não foi confirmado: pedir o código enviado por email. */
  needsEmailConfirmation?: boolean;
}

export interface UserProfile {
  id: string;
  full_name: string;
  phone?: string;
  email: string;
  role: 'user' | 'admin';
  status?: 'active' | 'suspended' | 'trial';
}

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  currentUser = signal<User | null>(null);
  isLoading = signal<boolean>(true);
  /**
   * Botão "Continuar com Google" desligado por agora (registo e login).
   * Para voltar a ligar: `!Capacitor.isNativePlatform()` — na app nativa o
   * redirect OAuth exige deep links (ainda não configurados).
   */
  readonly googleSignInAvailable = false && !Capacitor.isNativePlatform();

  private languageService = inject(LanguageService);
  private _isAdminCache: boolean | null = null;
  private _authResolved = false;
  /** Utilizador cujo estado (suspenso ou não) já foi verificado nesta página. */
  private verifiedUserId: string | null = null;
  private authInitialized = new Promise<void>((resolve) => {
    this.resolveAuth = resolve;
  });
  private resolveAuth!: () => void;

  constructor(
    private supabase: SupabaseService,
    private router: Router,
    private auditLogService: AuditLogService
  ) {
    this.initAuthListener();
  }

  /**
   * App nativa sem internet: o token expira ao fim de 1h e a renovação falha,
   * por isso o Supabase devolve sessão null — mas mantém-na guardada (só a apaga
   * num logout ou quando o servidor a rejeita). Enquanto estiver guardada, o
   * utilizador continua autenticado; ao voltar a rede o token renova-se sozinho.
   */
  private storedSessionUser(): User | null {
    if (!Capacitor.isNativePlatform()) return null;
    try {
      const key = (this.supabase.auth as unknown as { storageKey: string }).storageKey;
      const raw = localStorage.getItem(key);
      const stored = raw ? JSON.parse(raw) : null;
      return stored?.refresh_token && stored?.user ? (stored.user as User) : null;
    } catch {
      return null;
    }
  }

  /**
   * Origem dos links enviados por email (redefinir senha, OAuth). Na app nativa a
   * origem é https://localhost, que não existe fora do telemóvel: usa-se o domínio
   * raiz, que o Android abre na app (App Links) ou, sem a app, no browser.
   */
  private authRedirectOrigin(): string {
    return Capacitor.isNativePlatform() ? `https://${environment.rootDomain}` : window.location.origin;
  }

  private setUser(user: User | null) {
    this.currentUser.set(user);
    if (Capacitor.isNativePlatform() && user) void bindOfflineCacheToUser(user.id);
  }

  private initAuthListener() {
    this.supabase.auth.getSession().then(({ data: { session } }) => {
      this.setUser(session?.user ?? this.storedSessionUser());
      this.isLoading.set(false);
      if (!this._authResolved) {
        this._authResolved = true;
        this.resolveAuth();
      }
    });

    this.supabase.auth.onAuthStateChange((event, session) => {
      this.setUser(session?.user ?? (event === 'SIGNED_OUT' ? null : this.storedSessionUser()));
      if (session?.user?.id !== this.verifiedUserId) this.verifiedUserId = null;
      this.isLoading.set(false);
      this._isAdminCache = null; // Invalidate cache on auth state change
      if (!this._authResolved) {
        this._authResolved = true;
        this.resolveAuth();
      }
    });
  }

  async waitForInitialization(): Promise<void> {
    return this.authInitialized;
  }

  /**
   * Indica se o utilizador autenticado está suspenso. A consulta ao perfil faz-se
   * uma vez por carregamento da página (ou nenhuma, logo após o login).
   */
  async isCurrentUserSuspended(): Promise<boolean> {
    const user = this.currentUser();
    if (!user) return false;
    if (this.verifiedUserId === user.id) return false;
    const profile = await this.getCurrentProfile();
    if (profile?.status === 'suspended') return true;
    if (this.currentUser()?.id === user.id) this.verifiedUserId = user.id;
    return false;
  }

  /**
   * Registo rápido: só o nome da conta e o email. A palavra-passe e os dados de
   * demonstração escolhem-se em /definir-senha, depois de confirmar o email. O
   * nome da pessoa fica por definir (o perfil usa o email).
   */
  async signUp(
    email: string,
    accountName: string,
    accountSlug: string,
    captchaToken?: string
  ): Promise<AuthResponse> {
    try {
      const { data, error } = await this.supabase.auth.signUp({
        email,
        // O Supabase exige uma palavra-passe: fica uma aleatória, que ninguém
        // conhece, até o dono definir a sua.
        password: this.randomPassword(),
        options: {
          captchaToken,
          data: {
            // O trigger handle_new_user cria a conta (subdomínio) e o perfil.
            account_slug: accountSlug,
            account_name: accountName,
            // Lido em /configurar-empresa, que cria a primeira empresa sem perguntar nada.
            company_name: accountName,
            needs_password: true
          }
        }
      });

      if (error) {
        return { success: false, error: this.translateError(error) };
      }

      if (data.user) {
        // Com a confirmação de email activa não há sessão: o utilizador recebe um
        // código por email e só depois de o confirmar (verifySignupCode) entra.
        if (!data.session) {
          // Email já registado: o Supabase devolve um utilizador fictício, sem identidades.
          if (data.user.identities && data.user.identities.length === 0) {
            return { success: false, error: t('auth.errors.alreadyRegistered') };
          }
          return { success: true, user: data.user, needsEmailConfirmation: true };
        }
        this.notifySignup(email, accountName, undefined, accountSlug);
        return { success: true, user: data.user };
      }

      return { success: false, error: t('auth.messages.signUpError') };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  /**
   * Confirma o email com o código recebido e inicia a sessão. Só depois disto
   * se avisa o administrador e se enviam as boas-vindas.
   */
  async verifySignupCode(email: string, code: string): Promise<AuthResponse> {
    try {
      const { data, error } = await this.supabase.auth.verifyOtp({
        email,
        token: code.trim(),
        type: 'signup'
      });
      if (error || !data.user || !data.session) {
        return { success: false, error: t('auth.verify.invalid') };
      }
      const meta = data.user.user_metadata ?? {};
      this.notifySignup(
        email,
        typeof meta['company_name'] === 'string' ? meta['company_name'] : '',
        undefined,
        typeof meta['account_slug'] === 'string' ? meta['account_slug'] : undefined
      );
      return this.finishSignIn(data.user, 'password');
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  private randomPassword(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') + 'Aa1!';
  }

  /** A conta foi confirmada mas o dono ainda não definiu a palavra-passe. */
  needsPassword(): boolean {
    return this.currentUser()?.user_metadata?.['needs_password'] === true;
  }

  /** Link enviado pelo back office: confirma o email e inicia a sessão. */
  async verifySetupToken(
    tokenHash: string,
    type: 'invite' | 'recovery'
  ): Promise<AuthResponse & { linkInvalid?: boolean }> {
    try {
      const { data, error } = await this.supabase.auth.verifyOtp({ token_hash: tokenHash, type });
      if (error) {
        // Falha de rede: o link continua bom, basta tentar de novo.
        const linkInvalid = !!error.status && error.status >= 400 && error.status < 500 && error.status !== 429;
        return { success: false, linkInvalid, error: this.translateError(error) };
      }
      if (!data.user || !data.session) return { success: false, linkInvalid: true };
      this.currentUser.set(data.user);
      this._isAdminCache = null;
      return { success: true, user: data.user };
    } catch (error: any) {
      return { success: false, error: this.translateError(error) };
    }
  }

  /** Último passo da criação da conta: palavra-passe e dados de demonstração. */
  async completeAccountSetup(password: string, loadDemoData: boolean): Promise<AuthResponse> {
    try {
      const { data, error } = await this.supabase.auth.updateUser({
        password,
        data: { needs_password: null, load_demo_data: loadDemoData }
      });
      if (error) return { success: false, error: this.translateError(error) };
      this.currentUser.set(data.user);
      void this.auditLogService.log(
        'Definiu a Palavra-passe',
        'auth',
        { email: data.user.email }
      );
      return { success: true, user: data.user };
    } catch (error: any) {
      return { success: false, error: this.translateError(error) };
    }
  }

  /** Reenvia o código de confirmação do registo. */
  async resendSignupCode(email: string, captchaToken?: string): Promise<AuthResponse> {
    try {
      const { error } = await this.supabase.auth.resend({
        type: 'signup',
        email,
        options: { captchaToken }
      });
      if (error) return { success: false, error: this.translateError(error) };
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  async signIn(email: string, password: string, captchaToken?: string): Promise<AuthResponse> {
    try {
      const { data, error } = await this.supabase.auth.signInWithPassword({
        email,
        password,
        options: { captchaToken }
      });

      if (error) {
        if (error.message === 'Email not confirmed' || (error as { code?: string }).code === 'email_not_confirmed') {
          return { success: false, needsEmailConfirmation: true, error: this.translateError(error) };
        }
        // Sem await: o registo não deve atrasar a mensagem de erro.
        this.auditLogService.logFailedLogin(email, error.message);
        return { success: false, error: this.translateError(error) };
      }

      if (data.user) {
        return this.finishSignIn(data.user, 'password');
      }

      return { success: false, error: t('auth.messages.signInError') };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  /**
   * Inicia o login / registo com Google. O browser sai da app e o Supabase
   * devolve os tokens em #/auth/callback (tratados em completeOAuthSignIn).
   */
  async signInWithGoogle(): Promise<AuthResponse> {
    try {
      const { error } = await this.supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${this.authRedirectOrigin()}/#/auth/callback`,
          queryParams: { prompt: 'select_account' }
        }
      });
      if (error) {
        return { success: false, error: this.translateError(error) };
      }
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  /**
   * Conclui o login OAuth. Com HashLocationStrategy os tokens chegam como
   * #/auth/callback#access_token=..., que o Supabase não detecta sozinho.
   */
  async completeOAuthSignIn(): Promise<AuthResponse> {
    try {
      await this.waitForInitialization();
      const params = this.readOAuthCallbackParams();

      const providerError = params.get('error_description') || params.get('error');
      if (providerError) {
        const cancelled = params.get('error') === 'access_denied';
        return { success: false, error: cancelled ? t('auth.google.cancelled') : providerError };
      }

      const accessToken = params.get('access_token');
      const refreshToken = params.get('refresh_token');
      if (accessToken && refreshToken) {
        const { data, error } = await this.supabase.auth.setSession({
          access_token: accessToken,
          refresh_token: refreshToken
        });
        // Os tokens não devem ficar no histórico do browser.
        window.history.replaceState(window.history.state, '', `${window.location.pathname}#/auth/callback`);
        if (error) return { success: false, error: this.translateError(error) };
        if (!data.user) return { success: false, error: t('auth.google.error') };
        return this.finishSignIn(data.user, 'google');
      }

      // Sem tokens (ex.: recarregamento após sincronizar a língua): basta haver sessão.
      const { data: { session } } = await this.supabase.auth.getSession();
      if (session?.user) {
        this.currentUser.set(session.user);
        return { success: true, user: session.user };
      }
      return { success: false, error: t('auth.google.error') };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.google.error') };
    }
  }

  /** O utilizador entrou com um fornecedor externo (Google) e não por email/palavra-passe. */
  isOAuthUser(user: User | null = this.currentUser()): boolean {
    const provider = user?.app_metadata?.['provider'];
    return !!provider && provider !== 'email';
  }

  /**
   * Empresa pedida no registo e ainda por criar (null quando não há).
   * `loadDemoData` é null quando o dono ainda não escolheu (ex.: definiu a
   * palavra-passe por "Esqueci a senha" em vez de /definir-senha).
   */
  pendingCompanySetup(): { name: string; loadDemoData: boolean | null } | null {
    const meta = this.currentUser()?.user_metadata;
    const name = typeof meta?.['company_name'] === 'string' ? meta['company_name'].trim() : '';
    if (!name) return null;
    return {
      name,
      loadDemoData: typeof meta?.['load_demo_data'] === 'boolean' ? meta['load_demo_data'] : null
    };
  }

  /** Esquece a empresa pendente do registo, depois de criada. */
  async clearPendingCompanySetup(): Promise<void> {
    const { error } = await this.supabase.auth.updateUser({ data: { company_name: null, load_demo_data: null, demo_business_type: null } });
    if (error) console.warn('Não foi possível limpar os dados do registo:', error.message);
  }

  /** Avisa o administrador de um novo registo (e envia as boas-vindas ao utilizador). */
  notifySignup(email: string, fullName: string, phone?: string, accountSlug?: string): void {
    this.supabase.client.functions.invoke('notify-admin', {
      body: {
        type: 'signup',
        email,
        fullName,
        phone,
        accountSlug
      }
    }).then(({ data, error }) => {
      // invoke() resolve com { error } em vez de rejeitar.
      if (error || data?.success === false) {
        console.error('Error invoking notify-admin:', error ?? data?.error ?? data?.status);
      }
    }).catch(err => console.error('Error invoking notify-admin:', err));
  }

  private readOAuthCallbackParams(): URLSearchParams {
    const params = new URLSearchParams(window.location.search);
    const hash = window.location.hash;
    for (const separator of ['#', '?']) {
      const index = hash.indexOf(separator, 1);
      if (index >= 0) {
        new URLSearchParams(hash.substring(index + 1)).forEach((value, key) => params.set(key, value));
      }
    }
    return params;
  }

  /** Passos comuns a qualquer login: conta suspensa, auditoria e língua do perfil. */
  private async finishSignIn(user: User, method: 'password' | 'google'): Promise<AuthResponse> {
    // Verificar se a conta do utilizador/subscritor foi suspensa
    const { data: profile } = await this.supabase.db
      .from('profiles')
      .select('status, language')
      .eq('id', user.id)
      .maybeSingle();

    if (profile?.status === 'suspended') {
      // Regista antes de terminar a sessão: sem sessão o INSERT seria recusado.
      await this.auditLogService.log(
        'Tentativa de Login em Conta Suspensa',
        'auth',
        { email: user.email, method }
      );
      await this.supabase.auth.signOut();
      this.currentUser.set(null);
      return {
        success: false,
        error: t('auth.messages.accountSuspendedLong')
      };
    }

    this.currentUser.set(user);
    this._isAdminCache = null; // Clear cache on new login
    // O estado do perfil acabou de ser verificado: o authGuard não repete a consulta.
    this.verifiedUserId = user.id;
    // Sem await: o registo de auditoria não deve atrasar a entrada no painel.
    void this.auditLogService.log(
      'Entrou no Sistema (Login)',
      'auth',
      { email: user.email, method }
    );
    // Língua do perfil: se for diferente da actual, a página recarrega já autenticada.
    this.languageService.syncWithProfile(user.id, profile?.language);
    return { success: true, user };
  }

  async signOut(): Promise<void> {
    this._isAdminCache = null; // Clear admin cache on logout
    const user = this.currentUser();
    // Sem rede (ou com rede fraca) nem a auditoria nem o servidor podem impedir
    // a saída: ao fim de alguns segundos a sessão termina só no dispositivo.
    const serverSignOut = (async () => {
      if (user) {
        await this.auditLogService.log(
          'Saiu do Sistema (Logout)',
          'auth',
          { email: user.email }
        );
      }
      const { error } = await this.supabase.auth.signOut();
      return !error;
    })().catch(() => false);
    const timeout = new Promise<boolean>(resolve => setTimeout(() => resolve(false), 5000));
    if (!(await Promise.race([serverSignOut, timeout]))) await this.removeStoredSession();

    this.verifiedUserId = null;
    this.currentUser.set(null);
    if (Capacitor.isNativePlatform()) await bindOfflineCacheToUser(null);
    this.router.navigate(['/']);
  }

  /**
   * Apaga a sessão guardada sem falar com o servidor. O signOut do Supabase
   * (mesmo com scope 'local') faz um pedido de rede e, se este falhar, deixa a
   * sessão guardada — o utilizador ficava preso dentro da app.
   */
  private async removeStoredSession(): Promise<void> {
    const auth = this.supabase.auth as unknown as { storageKey: string; _removeSession?: () => Promise<void> };
    try {
      if (auth._removeSession) await auth._removeSession();
    } catch {
      // segue para a limpeza directa
    }
    try {
      localStorage.removeItem(auth.storageKey);
    } catch {
      // ignore
    }
  }

  async resetPassword(email: string, captchaToken?: string): Promise<AuthResponse> {
    try {
      const { error } = await this.supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${this.authRedirectOrigin()}/#/resetar-senha`,
        captchaToken
      });

      if (error) {
        return { success: false, error: this.translateError(error) };
      }

      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  async completePasswordReset(newPassword: string): Promise<AuthResponse> {
    try {
      const { data, error } = await this.supabase.auth.updateUser({
        password: newPassword,
        ...(this.needsPassword() ? { data: { needs_password: null } } : {})
      });

      if (error) {
        return { success: false, error: this.translateError(error) };
      }

      if (data.user) {
        this.currentUser.set(data.user);
        await this.auditLogService.log(
          'Alterou a Palavra-passe (Recuperação)',
          'auth',
          { email: data.user.email, method: 'password_reset_recovery' }
        );
        return { success: true, user: data.user };
      }

      return { success: false, error: t('auth.messages.passwordUpdateError') };
    } catch (error: any) {
      return { success: false, error: error.message || t('auth.messages.unknownError') };
    }
  }

  async getCurrentUser(): Promise<User | null> {
    let user = this.currentUser();
    if (!user) {
      try {
        const { data } = await this.supabase.auth.getUser();
        user = data.user || null;
        if (user) {
          this.currentUser.set(user);
        }
      } catch (e) {
        console.warn('Erro ao obter utilizador autenticado:', e);
      }
    }
    return user;
  }

  async getCurrentProfile(): Promise<UserProfile | null> {
    const user = await this.getCurrentUser();
    if (!user) return null;

    try {
      const { data, error } = await this.supabase.db
        .from('profiles')
        .select('id, full_name, phone, email, role, status')
        .eq('id', user.id)
        .limit(1)
        .maybeSingle();

      if (error) {
        console.warn('Aviso ao carregar perfil da base de dados:', error.message);
        return {
          id: user.id,
          full_name: user.user_metadata?.['full_name'] || user.email?.split('@')[0] || t('auth.profile.defaultName'),
          phone: user.user_metadata?.['phone'] || '',
          email: user.email!,
          role: 'user',
          status: 'active'
        };
      }

      if (data) {
        return {
          id: data.id,
          full_name: data.full_name,
          phone: data.phone,
          email: user.email!,
          role: data.role === 'admin' ? 'admin' : 'user',
          status: data.status || 'active'
        };
      }

      return null;
    } catch (error) {
      console.error('Erro ao carregar perfil:', error);
      return {
        id: user.id,
        full_name: user.user_metadata?.['full_name'] || user.email?.split('@')[0] || t('auth.profile.defaultName'),
        phone: user.user_metadata?.['phone'] || '',
        email: user.email!,
        role: 'user',
        status: 'active'
      };
    }
  }

  async isAdmin(): Promise<boolean> {
    // Return cached result if available (avoids repeated DB calls per navigation)
    if (this._isAdminCache !== null) return this._isAdminCache;
    const user = await this.getCurrentUser();
    if (!user) {
      this._isAdminCache = false;
      return false;
    }
    const profile = await this.getCurrentProfile();
    this._isAdminCache = profile?.role === 'admin';
    return this._isAdminCache;
  }

  private translateError(error: any): string {
    const message = error?.message || (typeof error === 'string' ? error : '');

    if (message.includes('Failed to fetch') || message.includes('ERR_CONNECTION_TIMED_OUT') || message.includes('no such host') || message.includes('fetch')) {
      return t('auth.errors.connection');
    }

    const errorMap: { [key: string]: string } = {
      'Invalid login credentials': 'auth.errors.invalidCredentials',
      'Email not confirmed': 'auth.errors.emailNotConfirmed',
      'User already registered': 'auth.errors.alreadyRegistered',
      'Password should be at least 6 characters': 'auth.errors.passwordTooShort',
      'Unable to validate email address': 'auth.errors.invalidEmail',
      'Email rate limit exceeded': 'auth.errors.rateLimit',
      'New password should be different from the old password': 'auth.errors.samePassword',
      'Database error granting user': 'auth.errors.databaseGrant'
    };

    if (/captcha/i.test(message)) return t('auth.errors.captchaFailed');
    if (/security purposes|rate limit/i.test(message)) return t('auth.errors.rateLimit');
    if (/Password should be at least/i.test(message)) return t('auth.validation.minLength', { min: 8 });

    const key = errorMap[message];
    return key ? t(key) : (message || t('auth.errors.requestFailed'));
  }

  isAuthenticated(): boolean {
    return this.currentUser() !== null;
  }

  async updateUserProfile(data: { fullName: string; phone?: string }): Promise<void> {
    const user = this.currentUser();
    if (!user) throw new Error(t('auth.errors.notAuthenticated'));

    const { error } = await this.supabase.db
      .from('profiles')
      .update({ full_name: data.fullName, phone: data.phone ?? null })
      .eq('id', user.id);

    if (error) throw error;
  }

  async updateUserPassword(currentPassword: string, newPassword: string, captchaToken?: string): Promise<void> {
    const user = this.currentUser();
    if (!user?.email) throw new Error(t('auth.errors.userNotFound'));

    const { error: signInError } = await this.supabase.auth.signInWithPassword({
      email: user.email,
      password: currentPassword,
      options: { captchaToken }
    });

    if (signInError) {
      const captcha = /captcha/i.test(signInError.message || '');
      throw new Error(t(captcha ? 'auth.errors.captchaFailed' : 'auth.errors.wrongCurrentPassword'));
    }

    const { error } = await this.supabase.auth.updateUser({ password: newPassword });
    if (error) throw error;
  }
}
