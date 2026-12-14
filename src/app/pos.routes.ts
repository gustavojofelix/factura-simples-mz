import { Routes } from '@angular/router';

/**
 * Rotas da aplicação POS (domínio próprio). Só o terminal: a entrada é feita
 * com o código de emparelhamento e o PIN do operador, sem login da aplicação.
 */
export const posRoutes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./pages/pos/pos.component').then(m => m.PosComponent)
  },
  // Ecrã do cliente (2.º monitor do terminal). Mesmo caminho que na aplicação ISPC Fácil.
  {
    path: 'pos-cliente',
    loadComponent: () => import('./pages/pos/pos-customer-display.component').then(m => m.PosCustomerDisplayComponent)
  },
  // Links e atalhos antigos (<conta>.ispcfacil.com/pos) continuam a abrir o terminal.
  { path: '**', redirectTo: '' }
];
