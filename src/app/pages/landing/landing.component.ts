import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  QueryList,
  ViewChildren,
  HostListener
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { animate, state, style, transition, trigger } from '@angular/animations';
import { LoginFormComponent } from '../../shared/components/login-form/login-form.component';
import { SubscriptionService } from '../../core/services/subscription.service';
import { LandingCmsService } from '../../core/services/landing-cms.service';
import { SupabaseService } from '../../core/services/supabase.service';
import { currentLocale, t } from '../../core/i18n/i18n';
import { TranslatePipe } from '../../core/i18n/translate.pipe';
import { LanguageSwitcherComponent } from '../../shared/components/language-switcher/language-switcher.component';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    ReactiveFormsModule,
    LoginFormComponent,
    TranslatePipe,
    LanguageSwitcherComponent
  ],
  templateUrl: './landing.component.html',
  styleUrls: ['./landing.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [
    trigger('faqExpand', [
      state('closed', style({
        height: '0px',
        opacity: 0,
        overflow: 'hidden',
        paddingTop: '0',
        paddingBottom: '0'
      })),
      state('open', style({
        height: '*',
        opacity: 1,
        overflow: 'hidden',
        paddingTop: '1rem',
        paddingBottom: '1.25rem'
      })),
      transition('closed <=> open', [
        animate('320ms cubic-bezier(0.4, 0, 0.2, 1)')
      ])
    ])
  ]
})
export class LandingComponent implements OnInit, AfterViewInit, OnDestroy {
  @ViewChildren('revealItem', { read: ElementRef })
  revealItems!: QueryList<ElementRef<HTMLElement>>;

  isScrolled = false;
  activeSection = 'hero';
  mobileMenuOpen = false;
  openFaqIndex: number | null = null;
  contactSuccess = false;
  contactLoading = false;
  contactError = '';
  privacyOpen = false;
  termsOpen = false;
  cookieConsentVisible = false;
  cookiePreferencesOpen = false;
  analyticsCookies = false;
  contactForm!: FormGroup;
  currentYear = new Date().getFullYear();

  private observer?: IntersectionObserver;
  private scrollListener!: () => void;
  private visibleItems = new Set<string>();
  private previousBodyOverflow = '';
  private readonly cookieConsentKey = 'ispc-facil-cookie-consent';
  private readonly sectionIds = [
    'hero',
    'funcionalidades',
    'sobre-nos',
    'precos',
    'faq',
    'contacto'
  ];

  get hero() {
    return this.cmsService.localizedHero();
  }

  getHeroTitleParts() {
    const title = this.hero.title || '';
    const highlight = this.hero.highlightWord || '';
    if (!highlight || !title.toLowerCase().includes(highlight.toLowerCase())) {
      return { hasHighlight: false, prefix: title, highlight: '', suffix: '' };
    }
    const index = title.toLowerCase().indexOf(highlight.toLowerCase());
    const prefix = title.substring(0, index);
    const actualHighlight = title.substring(index, index + highlight.length);
    const suffix = title.substring(index + highlight.length);
    return { hasHighlight: true, prefix, highlight: actualHighlight, suffix };
  }

  get stats() {
    return this.cmsService.localizedStats();
  }

  get features() {
    return this.cmsService.localizedFeatures();
  }

  get values() {
    return this.cmsService.localizedValues();
  }

  get faqs() {
    return this.cmsService.localizedFaqs();
  }

  get contact() {
    return this.cmsService.localizedContact();
  }

  get termsContent() {
    return this.cmsService.localizedTerms();
  }

  get privacyContent() {
    return this.cmsService.localizedPrivacy();
  }

  // Planos por omissão, substituídos pelos planos da BD (nomes/descrições/funcionalidades
  // da BD são mostrados tal como estão gravados).
  plans = [
    {
      name: t('landing.defaultPlans.essential.name'),
      description: t('landing.defaultPlans.essential.description'),
      price: t('landing.defaultPlans.essential.price'),
      currency: 'MZN',
      period: t('landing.pricing.period.monthly'),
      features: [
        t('landing.defaultPlans.essential.features.invoices'),
        t('landing.defaultPlans.common.unlimitedClients'),
        t('landing.defaultPlans.common.ispcCalculation'),
        t('landing.defaultPlans.common.emailSending'),
        t('landing.defaultPlans.essential.features.companies'),
        t('landing.defaultPlans.essential.features.support')
      ],
      highlighted: false
    },
    {
      name: t('landing.defaultPlans.professional.name'),
      description: t('landing.defaultPlans.professional.description'),
      price: t('landing.defaultPlans.professional.price'),
      currency: 'MZN',
      period: t('landing.pricing.period.monthly'),
      features: [
        t('landing.defaultPlans.professional.features.invoices'),
        t('landing.defaultPlans.common.unlimitedClients'),
        t('landing.defaultPlans.common.ispcCalculation'),
        t('landing.defaultPlans.common.emailSending'),
        t('landing.defaultPlans.professional.features.companies'),
        t('landing.defaultPlans.professional.features.reports'),
        t('landing.defaultPlans.professional.features.support'),
        t('landing.defaultPlans.professional.features.export')
      ],
      highlighted: true
    }
  ];

  selectedCycle: 'monthly' | 'quarterly' | 'semiannual' | 'yearly' = 'monthly';
  rawPlans: any[] = [];

  constructor(
    private fb: FormBuilder,
    private cdr: ChangeDetectorRef,
    private subscriptionService: SubscriptionService,
    public cmsService: LandingCmsService,
    private route: ActivatedRoute,
    private supabase: SupabaseService
  ) {}

  async ngOnInit() {
    this.loadCookieConsent();

    // Links dos e-mails (rodapé): /#/?doc=termos ou /#/?doc=privacidade.
    const doc = this.route.snapshot.queryParamMap.get('doc');
    if (doc === 'termos') this.openTerms();
    else if (doc === 'privacidade') this.openPrivacy();

    this.contactForm = this.fb.group({
      nome: ['', [Validators.required, Validators.minLength(2)]],
      email: ['', [Validators.required, Validators.email]],
      assunto: ['', [Validators.required, Validators.minLength(3)]],
      mensagem: ['', [Validators.required, Validators.minLength(10)]]
    });

    this.scrollListener = () => {
      this.isScrolled = window.scrollY > 20;
      this.updateActiveSection();
      this.cdr.markForCheck();
    };

    window.addEventListener('scroll', this.scrollListener, { passive: true });
    this.scrollListener();

    try {
      await this.cmsService.loadAllContent();
      this.cdr.markForCheck();
    } catch (e) {
      console.error('Error loading CMS content:', e);
    }

    await this.loadDynamicPlans();
  }

  setBillingCycle(cycle: 'monthly' | 'quarterly' | 'semiannual' | 'yearly') {
    this.selectedCycle = cycle;
    this.updateDisplayedPlans();
    this.cdr.markForCheck();
  }

  updateDisplayedPlans() {
    if (!this.rawPlans || this.rawPlans.length === 0) return;

    const periodMap = {
      monthly: t('landing.pricing.period.monthly'),
      quarterly: t('landing.pricing.period.quarterly'),
      semiannual: t('landing.pricing.period.semiannual'),
      yearly: t('landing.pricing.period.yearly')
    };

    this.plans = this.rawPlans.map(p => {
      let priceVal = p.monthly_price;
      if (this.selectedCycle === 'quarterly') {
        priceVal = p.three_months_price || (p.monthly_price * 3);
      } else if (this.selectedCycle === 'semiannual') {
        priceVal = p.six_months_price || (p.monthly_price * 6);
      } else if (this.selectedCycle === 'yearly') {
        priceVal = p.yearly_price;
      }

      const isPopular = p.is_popular === true || String(p.is_popular).toLowerCase() === 'true' || p.is_popular === 1;

      return {
        name: p.name,
        description: p.description || '',
        price: priceVal ? priceVal.toLocaleString(currentLocale()) : '0',
        currency: p.currency || 'MZN',
        period: periodMap[this.selectedCycle],
        features: p.features || [],
        highlighted: isPopular
      };
    });
  }

  async loadDynamicPlans() {
    try {
      const dbPlans = await this.subscriptionService.loadPlans();
      if (dbPlans && dbPlans.length > 0) {
        const activePlans = dbPlans
          .filter(p => p.is_active !== false && p.code !== 'trial')
          .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));

        if (activePlans.length > 0) {
          this.rawPlans = activePlans;
          this.updateDisplayedPlans();

          // Mark plan reveal items as visible
          this.plans.forEach((_, i) => this.visibleItems.add(`plan-${i}`));
          this.cdr.markForCheck();
          setTimeout(() => this.observeRevealItems(), 100);
        }
      }
    } catch (e) {
      console.error('Error loading dynamic plans in landing:', e);
    }
  }

  ngAfterViewInit() {
    // Also mark initial plans as visible by default
    this.plans.forEach((_, i) => this.visibleItems.add(`plan-${i}`));

    if (typeof IntersectionObserver === 'undefined') {
      return;
    }

    this.observer = new IntersectionObserver(entries => {
      let changed = false;

      entries.forEach(entry => {
        if (!entry.isIntersecting) {
          return;
        }

        const target = entry.target as HTMLElement;
        const key = target.dataset['revealKey'];

        if (key && !this.visibleItems.has(key)) {
          this.visibleItems.add(key);
          changed = true;
        }

        this.observer?.unobserve(target);
      });

      if (changed) {
        this.cdr.markForCheck();
      }
    }, {
      threshold: 0.18,
      rootMargin: '0px 0px -8% 0px'
    });

    this.observeRevealItems();
  }

  ngOnDestroy() {
    if (this.scrollListener) {
      window.removeEventListener('scroll', this.scrollListener);
    }

    this.observer?.disconnect();
    document.body.style.overflow = this.previousBodyOverflow;
  }

  openPrivacy(event?: Event) {
    event?.preventDefault();
    this.previousBodyOverflow = document.body.style.overflow;
    this.privacyOpen = true;
    document.body.style.overflow = 'hidden';
    this.cdr.markForCheck();
  }

  closePrivacy() {
    this.privacyOpen = false;
    document.body.style.overflow = this.previousBodyOverflow;
    this.cdr.markForCheck();
  }

  openTerms(event?: Event) {
    event?.preventDefault();
    this.previousBodyOverflow = document.body.style.overflow;
    this.termsOpen = true;
    document.body.style.overflow = 'hidden';
    this.cdr.markForCheck();
  }

  closeTerms() {
    this.termsOpen = false;
    document.body.style.overflow = this.previousBodyOverflow;
    this.cdr.markForCheck();
  }

  openCookiePreferences(event?: Event) {
    event?.preventDefault();
    this.cookiePreferencesOpen = true;
    this.cdr.markForCheck();
  }

  acceptCookies() {
    this.analyticsCookies = true;
    this.saveCookieConsent();
  }

  rejectCookies() {
    this.analyticsCookies = false;
    this.saveCookieConsent();
  }

  saveCookiePreferences() {
    this.saveCookieConsent();
  }

  private saveCookieConsent() {
    try {
      localStorage.setItem(this.cookieConsentKey, JSON.stringify({
        necessary: true,
        analytics: this.analyticsCookies,
        updatedAt: new Date().toISOString()
      }));
    } catch {
      // Consent still applies for the current session if storage is unavailable.
    }

    this.cookieConsentVisible = false;
    this.cookiePreferencesOpen = false;
    this.cdr.markForCheck();
  }

  private loadCookieConsent() {
    try {
      const storedConsent = localStorage.getItem(this.cookieConsentKey);
      if (!storedConsent) {
        this.cookieConsentVisible = true;
        return;
      }

      this.analyticsCookies = JSON.parse(storedConsent).analytics === true;
    } catch {
      this.cookieConsentVisible = true;
    }
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.privacyOpen) this.closePrivacy();
    if (this.termsOpen) this.closeTerms();
    if (this.cookiePreferencesOpen) {
      this.cookiePreferencesOpen = false;
      this.cdr.markForCheck();
    }
  }

  toggleFaq(index: number) {
    this.openFaqIndex = this.openFaqIndex === index ? null : index;
  }

  scrollToSection(sectionId: string, event?: MouseEvent) {
    event?.preventDefault();
    this.mobileMenuOpen = false;
    this.activeSection = sectionId;

    const target = document.getElementById(sectionId);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    this.cdr.markForCheck();
  }

  isVisible(key: string): boolean {
    if (key && key.startsWith('plan-')) {
      return true;
    }
    return this.visibleItems.has(key);
  }

  isFieldInvalid(field: string): boolean {
    const control = this.contactForm.get(field);
    return !!(control && control.invalid && control.touched);
  }

  getContactError(field: string): string {
    const control = this.contactForm.get(field);
    if (!control || !control.touched) return '';
    if (control.hasError('required')) return t('landing.contact.errors.required');
    if (control.hasError('email')) return t('landing.contact.errors.email');
    if (control.hasError('minlength')) {
      const min = control.errors?.['minlength']?.requiredLength;
      return t('landing.contact.errors.minLength', { min });
    }
    return '';
  }

  async onContactSubmit() {
    if (this.contactLoading) return;
    if (this.contactForm.invalid) {
      this.contactForm.markAllAsTouched();
      return;
    }

    this.contactLoading = true;
    this.contactError = '';
    this.cdr.markForCheck();

    const { nome, email, assunto, mensagem } = this.contactForm.value;
    try {
      const { data, error } = await this.supabase.client.functions.invoke('contact-form', {
        body: { name: nome, email, subject: assunto, message: mensagem }
      });
      if (error) throw error;
      if (!data?.success) throw new Error('contact-form: unexpected response');
      this.contactSuccess = true;
    } catch (e: any) {
      console.error('Error sending contact message:', e);
      this.contactError = t(e?.context?.status === 429
        ? 'landing.contact.errors.rateLimited'
        : 'landing.contact.errors.sendFailed');
    } finally {
      this.contactLoading = false;
      this.cdr.markForCheck();
    }
  }

  resetContact() {
    this.contactSuccess = false;
    this.contactError = '';
    this.contactForm.reset();
    this.cdr.markForCheck();
  }

  private observeRevealItems() {
    this.revealItems?.forEach(item => {
      const element = item.nativeElement;
      const key = element.dataset['revealKey'];

      if (!key) {
        return;
      }

      this.observer?.observe(element);
    });
  }

  private updateActiveSection() {
    const offset = window.scrollY + 132;
    let nextSection = this.activeSection;

    for (const sectionId of this.sectionIds) {
      const element = document.getElementById(sectionId);
      if (!element) {
        continue;
      }

      const top = element.offsetTop;
      const bottom = top + element.offsetHeight;

      if (offset >= top && offset < bottom) {
        nextSection = sectionId;
        break;
      }
    }

    this.activeSection = nextSection;
  }
}
