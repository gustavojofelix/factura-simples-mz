import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { NavigationError, provideRouter, withHashLocation, withNavigationErrorHandler } from '@angular/router';
import { AppComponent } from './app/app.component';
import { routes } from './app/app.routes';
import { LOCALE_ID, importProvidersFrom, inject, provideAppInitializer } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localePt from '@angular/common/locales/pt';
import localeEnGb from '@angular/common/locales/en-GB';
import localeFr from '@angular/common/locales/fr';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MAT_DIALOG_DEFAULT_OPTIONS, MatDialogConfig } from '@angular/material/dialog';
import { PreferencesService } from './app/core/services/preferences.service';
import { currentLocale, initI18n } from './app/core/i18n/i18n';

registerLocaleData(localePt, 'pt-MZ');
registerLocaleData(localeEnGb, 'en-GB');
registerLocaleData(localeFr, 'fr-FR');

/**
 * Depois de uma nova publicação, os ficheiros (chunks) da versão anterior deixam
 * de existir no servidor. Um separador que ficou aberto com a versão antiga
 * falha ao abrir a página seguinte ("Failed to fetch dynamically imported
 * module"). Nesse caso recarrega-se a aplicação já na página pedida, para
 * buscar a versão nova. No máximo uma vez por minuto, para nunca entrar em ciclo.
 */
const CHUNK_RELOAD_KEY = 'ispc-chunk-reload-at';
function reloadOnStaleChunk(error: NavigationError): void {
  const message = String((error.error as { message?: string } | undefined)?.message ?? error.error ?? '');
  if (!/dynamically imported module|importing a module script failed|module script|ChunkLoadError/i.test(message)) return;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return;
  }
  window.location.hash = `#${error.url}`;
  window.location.reload();
}

// As traduções carregam antes do arranque para que t() seja síncrono em todo o lado.
initI18n().then(() => bootstrapApplication(AppComponent, {
  providers: [
    provideRouter(routes, withHashLocation(), withNavigationErrorHandler(reloadOnStaleChunk)),
    provideAnimations(),
    provideNativeDateAdapter(),
    // Locale da interface (pipes date/number/currency, Material). Documentos fiscais usam 'pt-MZ' explícito.
    { provide: LOCALE_ID, useValue: currentLocale() },
    // Sem fuso global no DatePipe: nas páginas /admin/* os campos timestamp passam
    // ':+0200' (Maputo) explicitamente; datas sem hora ('YYYY-MM-DD') ficam sem
    // conversão. As páginas da empresa usam o pipe appDate (Configurações > Sistema).
    // Carrega as preferências (fuso/formato de data) da empresa activa desde o arranque.
    provideAppInitializer(() => { inject(PreferencesService); }),
    // Diálogos pequenos (confirmações, avisos) ficam sempre com 16px de margem no telemóvel.
    // Os diálogos de formulário usam o ResponsiveDialogService (ecrã inteiro no telemóvel).
    {
      provide: MAT_DIALOG_DEFAULT_OPTIONS,
      useValue: { ...new MatDialogConfig(), maxWidth: 'calc(100vw - 32px)' }
    }
  ]
})).catch(err => console.error(err));
