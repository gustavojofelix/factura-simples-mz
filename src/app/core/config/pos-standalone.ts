import { InjectionToken } from '@angular/core';

/**
 * True na aplicação POS publicada no seu próprio domínio (projecto Angular `pos`,
 * arranque em src/main.pos.ts). Na aplicação ISPC Fácil fica false: aí o POS é
 * a rota /pos dentro da mesma aplicação.
 */
export const POS_STANDALONE = new InjectionToken<boolean>('POS_STANDALONE', { factory: () => false });
