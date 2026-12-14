// Arranque da aplicação POS (projecto Angular `pos`, publicada no seu próprio domínio).
// A aplicação ISPC Fácil arranca em src/main.ts.
import { bootstrapApplication } from '@angular/platform-browser';
import { provideAnimations } from '@angular/platform-browser/animations';
import { provideRouter, withHashLocation, withNavigationErrorHandler } from '@angular/router';
import { Component, LOCALE_ID } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { registerLocaleData } from '@angular/common';
import localePt from '@angular/common/locales/pt';
import localeEnGb from '@angular/common/locales/en-GB';
import localeFr from '@angular/common/locales/fr';
import { MAT_DIALOG_DEFAULT_OPTIONS, MatDialogConfig } from '@angular/material/dialog';
import { posRoutes } from './app/pos.routes';
import { POS_STANDALONE } from './app/core/config/pos-standalone';
import { currentLocale, initI18n } from './app/core/i18n/i18n';
import { reloadOnStaleChunk } from './app/core/utils/stale-chunk';

registerLocaleData(localePt, 'pt-MZ');
registerLocaleData(localeEnGb, 'en-GB');
registerLocaleData(localeFr, 'fr-FR');

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  template: '<router-outlet></router-outlet>'
})
class PosAppComponent {}

initI18n().then(() => bootstrapApplication(PosAppComponent, {
  providers: [
    provideRouter(posRoutes, withHashLocation(), withNavigationErrorHandler(reloadOnStaleChunk)),
    provideAnimations(),
    { provide: LOCALE_ID, useValue: currentLocale() },
    { provide: POS_STANDALONE, useValue: true },
    {
      provide: MAT_DIALOG_DEFAULT_OPTIONS,
      useValue: { ...new MatDialogConfig(), maxWidth: 'calc(100vw - 32px)' }
    }
  ]
})).catch(err => console.error(err));
