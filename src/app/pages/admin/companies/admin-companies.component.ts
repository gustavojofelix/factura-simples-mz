import { ChangeDetectorRef, Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SupabaseService } from '../../../core/services/supabase.service';
import { AuditLogService } from '../../../core/services/audit-log.service';
import { auditChanges } from '../../../core/utils/audit-changes.util';
import { ActivityService, ActivityType } from '../../../core/services/activity.service';
import { ConfirmDialogService } from '../../../core/services/confirm-dialog.service';
import { ToastService } from '../../../core/services/toast.service';
import { friendlyFunctionError } from '../../../core/utils/error-message';
import { AdminAssignPlanDialogComponent } from './admin-assign-plan-dialog.component';

@Component({
  selector: 'app-admin-companies',
  standalone: true,
  imports: [CommonModule, FormsModule, AdminAssignPlanDialogComponent],
  template: `
      <div class="space-y-6">
        <app-admin-assign-plan-dialog *ngIf="assignPlanCompany() as c" [company]="c" (closed)="onAssignPlanClosed($event)"></app-admin-assign-plan-dialog>

        <!-- Edit Modal -->
        <div *ngIf="isEditModalOpen" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden transform transition-all animate-in fade-in zoom-in duration-200">
            <div class="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <h3 class="text-xl font-bold text-gray-800 font-serif uppercase tracking-tight">Gerir Contribuinte</h3>
              <button (click)="closeEditModal()" class="text-gray-400 hover:text-gray-600">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div class="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
              <div class="space-y-1">
                <label class="text-[10px] font-bold text-gray-500 uppercase">Nome da Entidade</label>
                <input [(ngModel)]="editingCompany.name" type="text" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
              </div>

              <div class="grid grid-cols-2 gap-4">
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">NUIT</label>
                  <input [(ngModel)]="editingCompany.nuit" type="text" maxlength="9" (input)="formatEditNuit()" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                </div>
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Tipo de Entidade</label>
                  <select [(ngModel)]="editingCompany.entity_type" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                    <option value="">Selecionar...</option>
                    <option value="singular">Singular</option>
                    <option value="collective">Colectiva</option>
                  </select>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-4">
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">E-mail da Empresa</label>
                  <input [(ngModel)]="editingCompany.email" type="email" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                </div>
              </div>

              <!-- Actividades Section -->
              <div class="border-t border-gray-100 pt-4 mt-2">
                <h4 class="text-xs font-bold text-gray-700 uppercase tracking-widest mb-3">Tipo de Actividades</h4>
                <div class="grid grid-cols-2 gap-4 mb-4">
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Actividade Principal</label>
                    <select [(ngModel)]="editingCompany.category1" (ngModelChange)="onEditCategory1Change()" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <option value="">Selecionar...</option>
                      <option *ngFor="let cat of getCat1Options()" [value]="cat.id">{{ cat.label }}</option>
                    </select>
                  </div>

                  <div class="space-y-1" *ngIf="getEditCat2Options().length > 0">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Actividade(s) Comerciais</label>
                    <select [(ngModel)]="editingCompany.category2" (ngModelChange)="onEditCategory2Change()" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <option value="">Selecionar...</option>
                      <option *ngFor="let cat of getEditCat2Options()" [value]="cat.id">{{ cat.label }}</option>
                    </select>
                  </div>

                  <div class="space-y-1" *ngIf="getEditCat3Options().length > 0">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Actividade de Serviço</label>
                    <select [(ngModel)]="editingCompany.category3" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <option value="">Selecionar...</option>
                <option *ngFor="let cat of getEditCat3Options()" [value]="cat.id">{{ cat.label }}</option>
                    </select>
                  </div>

                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Volume Negócio/Taxa ISPC</label>
                    <select [(ngModel)]="editingCompany.business_volume" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <ng-container *ngIf="isEditISPCScaleActivity()">
                        <option value="3">3% (até 1.000.000,00MT)</option>
                        <option value="4">4% (> 1.001.000,00MT e ≤ 2.500.000,00MT)</option>
                        <option value="5">5% (> 2.501.000,00MT e ≤ 4.000.000,00MT)</option>
                      </ng-container>
                      <ng-container *ngIf="!isEditISPCScaleActivity()">
                        <ng-container *ngIf="getEditServiceType() === 'nao_liberais'">
                          <option value="12">12% s/ volume ≤ 4.000.000,00MT</option>
                          <option value="20">20% s/ volume > 4.000.000,00MT</option>
                        </ng-container>
                        <ng-container *ngIf="getEditServiceType() === 'liberal'">
                          <option value="15">15% s/ volume ≤ 4.000.000,00MT</option>
                          <option value="20">20% s/ volume > 4.000.000,00MT</option>
                        </ng-container>
                      </ng-container>
                    </select>
                  </div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-4">
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Estado</label>
                  <select [(ngModel)]="editingCompany.status" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                    <option value="active">Activo</option>
                    <option value="suspended">Suspenso</option>
                    <option value="trial">Trial</option>
                  </select>
                </div>
              </div>

              <div class="grid grid-cols-3 gap-4 border-t border-gray-100 pt-4 mt-2">
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">País</label>
                  <select [(ngModel)]="editingCompany.country" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                    <option *ngFor="let c of countries" [value]="c">{{ c }}</option>
                  </select>
                </div>
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Província</label>
                  <select [(ngModel)]="editingCompany.province" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                    <option value="">Selecionar...</option>
                    <option *ngFor="let p of provinces" [value]="p">{{ p }}</option>
                  </select>
                </div>
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Código Postal</label>
                  <input [(ngModel)]="editingCompany.postal_code" type="text" placeholder="Ex: 1100" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                </div>
              </div>

              <div class="space-y-1">
                <label class="text-[10px] font-bold text-gray-500 uppercase">Endereço</label>
                <textarea [(ngModel)]="editingCompany.address" rows="2" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm"></textarea>
              </div>
              <p *ngIf="saveError" class="text-xs text-red-600 font-medium px-1">{{ saveError }}</p>
            </div>

            <div class="p-6 bg-gray-50 border-t border-gray-100 flex space-x-3">
              <button (click)="closeEditModal()" class="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl hover:bg-white transition-colors text-sm font-semibold uppercase tracking-tight">
                Cancelar
              </button>
              <button (click)="saveCompany()" class="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-lg shadow-blue-200 transition-all text-sm font-bold uppercase tracking-tight">
                Guardar
              </button>
            </div>
          </div>
        </div>
        
        <!-- Create Company Modal -->                                                                                                                                               <div *ngIf="isCreateModalOpen" class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
            <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden transform transition-all animate-in fade-in zoom-in duration-200">
              <div class="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
                <h3 class="text-xl font-bold text-gray-800 font-serif uppercase tracking-tight">Novo Contribuinte</h3>
                <button (click)="closeCreateModal()" class="text-gray-400 hover:text-gray-600">
                  <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div class="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Nome da Entidade *</label>
                  <input [(ngModel)]="newCompany.name" type="text" placeholder="Ex: Empresa XYZ, Lda"
                    class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                </div>

                <div class="grid grid-cols-2 gap-4">
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">NUIT *</label>
                    <input [(ngModel)]="newCompany.nuit" type="text" placeholder="9 dígitos" maxlength="9" (input)="formatNuit()"
                      class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                  </div>
                   <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Tipo de Entidade *</label>
                    <select [(ngModel)]="newCompany.entity_type"
                      class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <option value="">Selecionar...</option>
                      <option value="singular">Singular</option>
                      <option value="collective">Colectiva</option>
                    </select>
                  </div>
                </div>

                <div class="grid grid-cols-2 gap-4">
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">E-mail da Empresa *</label>
                    <input [(ngModel)]="newCompany.email" type="email" placeholder="Ex: geral@empresa.co.mz"
                      class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                  </div>
                </div>

                <!-- Actividades Section -->
                <div class="border-t border-gray-100 pt-4 mt-2">
                  <h4 class="text-xs font-bold text-gray-700 uppercase tracking-widest mb-3">Tipo de Actividades</h4>
                  <div class="grid grid-cols-2 gap-4 mb-4">
                    <div class="space-y-1">
                      <label class="text-[10px] font-bold text-gray-500 uppercase">Actividade Principal</label>
                      <select [(ngModel)]="newCompany.category1" (ngModelChange)="onCategory1Change()" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                        <option value="">Selecionar...</option>
                        <option *ngFor="let cat of getCat1Options()" [value]="cat.id">{{ cat.label }}</option>
                      </select>
                    </div>

                    <div class="space-y-1" *ngIf="getCat2Options().length > 0">
                      <label class="text-[10px] font-bold text-gray-500 uppercase">Actividade(s) Comerciais</label>
                      <select [(ngModel)]="newCompany.category2" (ngModelChange)="onCategory2Change()" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                        <option value="">Selecionar...</option>
                        <option *ngFor="let cat of getCat2Options()" [value]="cat.id">{{ cat.label }}</option>
                      </select>
                    </div>

                    <div class="space-y-1" *ngIf="getCat3Options().length > 0">
                      <label class="text-[10px] font-bold text-gray-500 uppercase">Actividade de Serviço</label>
                      <select [(ngModel)]="newCompany.category3" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                        <option value="">Selecionar...</option>
                        <option *ngFor="let cat of getCat3Options()" [value]="cat.id">{{ cat.label }}</option>
                      </select>
                    </div>

                    <div class="space-y-1">
                      <label class="text-[10px] font-bold text-gray-500 uppercase">Volume Negócio/Taxa ISPC</label>
                      <select [(ngModel)]="newCompany.business_volume" class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                        <ng-container *ngIf="isISPCScaleActivity()">
                          <option value="3">3% (até 1.000.000,00MT)</option>
                          <option value="4">4% (> 1.001.000,00MT e ≤ 2.500.000,00MT)</option>
                          <option value="5">5% (> 2.501.000,00MT e ≤ 4.000.000,00MT)</option>
                        </ng-container>
                        <ng-container *ngIf="!isISPCScaleActivity()">
                          <ng-container *ngIf="getServiceType() === 'nao_liberais'">
                            <option value="12">12% s/ volume ≤ 4.000.000,00MT</option>
                            <option value="20">20% s/ volume > 4.000.000,00MT</option>
                          </ng-container>
                          <ng-container *ngIf="getServiceType() === 'liberal'">
                            <option value="15">15% s/ volume ≤ 4.000.000,00MT</option>
                            <option value="20">20% s/ volume > 4.000.000,00MT</option>
                          </ng-container>
                        </ng-container>
                      </select>
                    </div>
                  </div>
                </div>

                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Associar a Empresa *</label>
                  <select [(ngModel)]="newCompany.ref_company_id" (ngModelChange)="onCompanySelected($event)"
                    class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                    <option value="">Selecionar empresa...</option>
                    <option *ngFor="let c of companies()" [value]="c.id">{{ c.name }}</option>
                  </select>
                </div>


                <div class="grid grid-cols-3 gap-4 border-t border-gray-100 pt-4 mt-2">
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">País</label>
                    <select [(ngModel)]="newCompany.country"
                      class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <option *ngFor="let c of countries" [value]="c">{{ c }}</option>
                    </select>
                  </div>
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Província</label>
                    <select [(ngModel)]="newCompany.province"
                      class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                      <option value="">Selecionar...</option>
                      <option *ngFor="let p of provinces" [value]="p">{{ p }}</option>
                    </select>
                  </div>
                </div>

                <div class="space-y-1">
                  <label class="text-[10px] font-bold text-gray-500 uppercase">Endereço</label>
                  <textarea [(ngModel)]="newCompany.address" rows="2" placeholder="Ex: Av. 25 de Setembro, nº 123"
                    class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm"></textarea>
                </div>

                <p *ngIf="createError" class="text-xs text-red-600 font-medium">{{ createError }}</p>
              </div>

              <div class="p-6 bg-gray-50 border-t border-gray-100 flex space-x-3">
                <button (click)="closeCreateModal()" class="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-xl hover:bg-white transition-colors text-sm font-semibold uppercase tracking-tight">
                  Cancelar
                </button>
                <button (click)="createCompany()" [disabled]="isCreating"
                  class="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-lg shadow-blue-200 transition-all text-sm font-bold uppercase tracking-tight disabled:opacity-50">
                  {{ isCreating ? 'A criar...' : 'Criar' }}
                </button>
              </div>
            </div>
          </div>



        <!-- Details Slide-over -->
        <div *ngIf="isDetailsOpen" class="fixed inset-0 z-50 overflow-hidden">
          <div class="absolute inset-0 bg-black/40 backdrop-blur-sm transition-opacity" (click)="closeDetails()"></div>
          <div class="fixed inset-y-0 right-0 max-w-lg w-full bg-white shadow-2xl flex flex-col transform transition-transform animate-in slide-in-from-right duration-300">
            <div class="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <div>
                <h3 class="text-xl font-bold text-gray-800 font-serif uppercase tracking-tight">{{ selectedCompany().name }}</h3>
                <p class="text-[10px] text-gray-500 font-bold uppercase tracking-widest">NUIT: {{ selectedCompany().nuit }}</p>
              </div>
              <button (click)="closeDetails()" class="text-gray-400 hover:text-gray-600 transition-colors">
                <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div class="flex-1 overflow-y-auto p-6 space-y-8">
              <!-- Stats Grid -->
              <div class="grid grid-cols-1 gap-4">
                <div class="bg-blue-50 p-4 rounded-2xl border border-blue-100 text-center">
                  <span class="text-[10px] font-bold text-blue-400 uppercase">Utilizadores</span>
                  <p class="text-xl font-bold text-blue-700">{{ selectedCompany().user_count }}</p>
                </div>
              </div>

              <!-- Users Section -->
              <div class="space-y-4">
                <h4 class="text-xs font-bold text-gray-500 uppercase tracking-widest flex items-center">
                  <svg class="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
                  </svg>
                  Equipa (Operadores)
                </h4>
                <div class="space-y-2">
                  <div *ngFor="let user of selectedCompany().users" class="flex items-center space-x-3 p-3 bg-gray-50 rounded-xl border border-gray-100">
                    <div class="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-700 font-bold text-xs">
                      {{ user.profiles?.full_name?.charAt(0) || 'U' }}
                    </div>
                    <div>
                      <p class="text-sm font-bold text-gray-800 leading-tight">{{ user.profiles?.full_name }}</p>
                      <p class="text-[10px] text-gray-500">{{ user.profiles?.email || 'Sem email' }}</p>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Ponto de Venda -->
              <div class="space-y-3 border-t border-gray-100 pt-6">
                <h4 class="text-xs font-bold text-gray-500 uppercase tracking-widest">Ponto de Venda (POS)</h4>
                <div *ngIf="posInfo() as pos" class="space-y-3">
                  <div class="flex flex-wrap gap-2 text-[11px] font-bold">
                    <span class="px-2 py-1 rounded-full" [class]="pos.access?.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-600'">
                      {{ pos.access?.enabled ? 'POS activo' : 'POS não incluído' }}
                    </span>
                    <span *ngIf="pos.access?.in_grace" class="px-2 py-1 rounded-full bg-amber-100 text-amber-700">Tolerância até {{ pos.access?.grace_until }}</span>
                    <span class="px-2 py-1 rounded-full bg-blue-50 text-blue-700">{{ pos.terminals }} terminal(is) activo(s)</span>
                    <span class="px-2 py-1 rounded-full bg-gray-100 text-gray-600">{{ pos.businessType === 'restaurant' ? 'Restaurante' : 'Loja' }}</span>
                  </div>
                  <label class="flex items-start gap-3 cursor-pointer">
                    <input type="checkbox" class="mt-1 w-4 h-4 accent-blue-600" [checked]="pos.override === true" [disabled]="posBusy()"
                      (change)="setPosOverride($any($event.target).checked ? true : null)">
                    <span class="text-sm">
                      <span class="block font-bold text-gray-800">Activar o POS nesta empresa fora do plano</span>
                      <span class="block text-xs text-gray-500">Excepção para pilotos e testes. Sem a excepção vale o plano da subscrição.</span>
                    </span>
                  </label>
                  <div class="flex items-center gap-2 text-sm">
                    <span class="text-xs text-gray-500">Tolerância após expirar (todas as empresas):</span>
                    <input type="number" min="0" max="60" class="w-16 px-2 py-1 border border-gray-200 rounded-lg text-sm" [value]="pos.graceDays"
                      (change)="setGraceDays(+$any($event.target).value)" [disabled]="posBusy()">
                    <span class="text-xs text-gray-500">dias</span>
                  </div>
                </div>
              </div>

              <!-- Testar lembretes fiscais -->
              <div class="space-y-4 border-t border-gray-100 pt-6">
                <h4 class="text-xs font-bold text-gray-500 uppercase tracking-widest flex items-center">
                  <svg class="w-4 h-4 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                  </svg>
                  Testar lembretes fiscais
                </h4>
                <p class="text-xs text-gray-500 leading-relaxed">
                  Simula uma data para ver que lembretes do Modelo 30 seriam emitidos a este contribuinte.
                  O teste não regista nada e o email vai apenas para o endereço indicado, nunca para o cliente.
                </p>
                <div class="grid grid-cols-2 gap-3">
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Data simulada</label>
                    <input type="date" [ngModel]="taxTestDate()" (ngModelChange)="taxTestDate.set($event)"
                      class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                  </div>
                  <div class="space-y-1">
                    <label class="text-[10px] font-bold text-gray-500 uppercase">Enviar para</label>
                    <input type="email" [ngModel]="taxTestEmail()" (ngModelChange)="taxTestEmail.set($event)"
                      placeholder="O seu email"
                      class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none text-sm">
                  </div>
                </div>
                <div class="flex flex-wrap gap-2">
                  <button (click)="runTaxReminderTest('preview')" [disabled]="taxTestBusy()"
                    class="px-3 py-2 bg-white border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors text-xs font-bold uppercase tracking-tight disabled:opacity-50">
                    {{ taxTestBusy() === 'preview' ? 'A calcular...' : 'Pré-visualizar' }}
                  </button>
                  <button (click)="runTaxReminderTest('test')" [disabled]="taxTestBusy()"
                    class="px-3 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors text-xs font-bold uppercase tracking-tight disabled:opacity-50">
                    {{ taxTestBusy() === 'test' ? 'A enviar...' : 'Enviar lembrete de teste' }}
                  </button>
                </div>

                <p *ngIf="taxTestError()" class="text-xs text-red-600 font-medium">{{ taxTestError() }}</p>

                <div *ngIf="taxTestResult() as res" class="space-y-3">
                  <p *ngIf="res.message" class="text-xs font-medium" [class.text-green-700]="res.ok" [class.text-red-600]="!res.ok">
                    {{ res.message }}
                  </p>
                  <div class="text-[11px] text-gray-600 space-y-1 bg-gray-50 border border-gray-100 rounded-xl p-3">
                    <p>
                      <span class="font-bold">Servidor de email:</span>
                      <span *ngIf="res.smtp_configured" class="text-green-700 font-semibold"> configurado{{ res.from ? ' (' + res.from + ')' : '' }}</span>
                      <span *ngIf="!res.smtp_configured" class="text-red-600 font-semibold"> NÃO configurado (SMTP_HOST/SMTP_USER/SMTP_PASS em falta)</span>
                    </p>
                    <p>
                      <span class="font-bold">Destinatários reais:</span>
                      {{ (res.recipients || res.real_recipients || []).join(', ') || 'nenhum email configurado' }}
                    </p>
                    <p *ngIf="res.sample_used" class="text-amber-700">Nenhum lembrete por enviar nessa data: foi enviado um lembrete de exemplo.</p>
                  </div>

                  <div class="space-y-2">
                    <p class="text-[10px] font-bold text-gray-500 uppercase">Lembretes em {{ formatTaxTestDate(res.reference_date) }}</p>
                    <p *ngIf="!res.reminders?.length" class="text-xs text-gray-500">Nenhum lembrete previsto nesta data.</p>
                    <div *ngFor="let r of res.reminders" class="p-3 rounded-xl border text-xs {{ taxReminderKindClass(r.kind) }}">
                      <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="font-bold uppercase text-[10px] tracking-wider">{{ taxReminderKindLabel(r.kind) }} · {{ r.quarter }}º Trim. {{ r.year }}</span>
                        <span class="text-[10px] text-gray-500">Prazo {{ formatTaxTestDate(r.due_date) }}</span>
                      </div>
                      <p class="font-semibold text-gray-800">{{ r.title }}</p>
                      <p *ngIf="r.already_issued" class="text-[10px] text-gray-500 mt-1">Já emitido (o motor não o voltaria a emitir).</p>
                    </div>
                  </div>

                  <div *ngIf="res.history?.length" class="space-y-2">
                    <p class="text-[10px] font-bold text-gray-500 uppercase">Histórico de lembretes</p>
                    <div *ngFor="let h of res.history" class="flex items-start justify-between gap-2 text-[11px] border-b border-gray-100 pb-1">
                      <span class="text-gray-700">{{ taxReminderKindLabel(h.kind) }} · {{ h.quarter }}º Trim. {{ h.year }}</span>
                      <span class="text-right text-gray-500">
                        {{ formatTaxTestDate(h.created_at) }} ·
                        <ng-container *ngIf="h.emailed_at">enviado</ng-container>
                        <ng-container *ngIf="!h.emailed_at && h.cancelled_at">não enviado ({{ h.email_error }})</ng-container>
                        <ng-container *ngIf="!h.emailed_at && !h.cancelled_at">na fila{{ h.email_error ? ' — ' + h.email_error : '' }}</ng-container>
                      </span>
                    </div>
                  </div>
                </div>
              </div>


            </div>
          </div>
        </div>

       <div class="flex justify-between items-center">
            <h2 class="text-2xl font-bold text-gray-800">Inventário de Contribuintes (Empresas)</h2>
            <div class="flex space-x-2">
              <button (click)="openCreateModal()" class="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors flex items-center space-x-2 text-sm">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
                </svg>
                <span>Novo Contribuinte</span>
              </button>
              <button (click)="exportCompanies()" class="bg-white border border-gray-300 text-gray-700 px-4 py-2 rounded-lg hover:bg-gray-50 transition-colors flex items-center space-x-2 text-sm">
                <svg class="w-4 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <span>Exportar</span>
              </button>
            </div>
          </div>

        <!-- Filters -->
        <div class="bg-white p-4 rounded-xl shadow-sm border border-gray-100 space-y-3">
          <!-- Row 1: Search + Província -->
          <div class="flex flex-wrap gap-3">
            <div class="w-full md:flex-1 min-w-0 md:min-w-[200px]">
              <input [ngModel]="searchTerm()" (ngModelChange)="searchTerm.set($event)" type="text" placeholder="Procurar por nome, NUIT ou subscritor..."
                     class="w-full px-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm">
            </div>
            <div>
              <select [ngModel]="providerFilter()" (ngModelChange)="providerFilter.set($event)" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
                <option value="all">Todas as Províncias</option>
                <option *ngFor="let p of provinces" [value]="p">{{ p }}</option>
              </select>
            </div>
          </div>
          <!-- Row 2: New Filters -->
          <div class="flex flex-wrap gap-3">
            <div>
              <select [ngModel]="planFilter()" (ngModelChange)="planFilter.set($event)" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
                <option value="all">Todos os Planos</option>
                <option *ngFor="let p of availablePlans()" [value]="p">{{ p }}</option>
              </select>
            </div>  
            <div>
              <select [ngModel]="subscriberFilter()" (ngModelChange)="subscriberFilter.set($event)" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
                <option value="all">Todos os Subscritores</option>
                <option *ngFor="let s of availableSubscribers()" [value]="s">{{ s }}</option>
              </select>
            </div>
            <div>
              <select [ngModel]="activityTypeFilter()" (ngModelChange)="activityTypeFilter.set($event)" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
                <option value="all">Tipo de Actividade</option>
                <option *ngFor="let a of activityTypes()" [value]="a.code">{{ a.name }}</option>
              </select>
            </div>
            <div>
              <select [ngModel]="posFilter()" (ngModelChange)="posFilter.set($event)" class="px-4 py-2 border border-gray-200 rounded-lg text-sm bg-gray-50">
                <option value="all">Ponto de Venda</option>
                <option value="with">Com POS ({{ posCount() }})</option>
                <option value="without">Sem POS</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Loading State -->
        <div *ngIf="isLoading()" class="bg-white rounded-xl shadow-sm border border-gray-100 p-12 flex flex-col items-center justify-center space-y-4">
          <div class="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
          <p class="text-gray-500 font-medium animate-pulse uppercase tracking-widest text-[10px]">A carregar contribuintes...</p>
        </div>

        <!-- Companies Table -->
        <div *ngIf="!isLoading()" class="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
          <div class="overflow-x-auto">
            <table class="w-full text-left">
              <thead>
                <tr class="bg-gray-50 text-gray-500 text-[10px] uppercase tracking-wider font-semibold select-none">
                  <th (click)="toggleSort('company_code')" class="px-4 py-4 w-28 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>ID</span>
                      <svg *ngIf="sortColumn() === 'company_code'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>
                  <th (click)="toggleSort('name')" class="px-4 py-4 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>Empresa</span>
                      <svg *ngIf="sortColumn() === 'name'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>
                  <th (click)="toggleSort('nuit')" class="px-4 py-4 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>NUIT</span>
                      <svg *ngIf="sortColumn() === 'nuit'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>
                  <th (click)="toggleSort('province')" class="px-4 py-4 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>Localização</span>
                      <svg *ngIf="sortColumn() === 'province'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>
                  <th (click)="toggleSort('owner_name')" class="px-4 py-4 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>Subscritor</span>
                      <svg *ngIf="sortColumn() === 'owner_name'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>
                  <th (click)="toggleSort('plan')" class="px-4 py-4 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>Plano / Data Limite</span>
                      <svg *ngIf="sortColumn() === 'plan'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>
                  <th (click)="toggleSort('last_access')" class="px-4 py-4 cursor-pointer hover:bg-gray-100 transition-colors">
                    <div class="flex items-center space-x-1">
                      <span>Último Acesso</span>
                      <svg *ngIf="sortColumn() === 'last_access'" class="w-3 h-3" [class.rotate-180]="sortDirection() === 'desc'" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
                      </svg>
                    </div>
                  </th>

                  <th class="px-4 py-4">POS</th>
                  <th class="px-4 py-4 text-center">Ações</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-gray-100">
                <tr *ngFor="let company of filteredCompanies(); let i = index" class="hover:bg-gray-50 transition-colors text-sm">
                  <!-- ID -->
                  <td class="px-4 py-4">
                    <span class="text-xs font-bold text-gray-500 font-mono">
                      {{ company.company_code || '—' }}
                    </span>
                  </td>
                  <!-- Empresa -->
                  <td class="px-4 py-4">
                    <div class="flex flex-col">
                      <span class="font-medium text-gray-900 text-xs uppercase font-serif tracking-tight">{{ company.name }}</span>
                      <span *ngIf="company.activity_type" class="text-[10px] text-gray-400 mt-0.5">{{ getActivityLabel(company.activity_type) }}</span>
                      <span *ngIf="company.account_slug" class="text-[10px] text-ispc-orange font-mono mt-0.5" title="Conta / subdomínio">{{ company.account_slug }}</span>
                    </div>
                  </td>
                  <!-- NUIT (coluna separada) -->
                  <td class="px-4 py-4">
                    <span class="font-mono text-gray-700 text-xs font-semibold">{{ company.nuit || '—' }}</span>
                  </td>
                  <!-- Localização -->
                  <td class="px-4 py-4 text-gray-600">
                    <div class="flex flex-col">
                      <span class="font-medium text-gray-900 text-xs">{{ company.province || 'N/A' }}</span>
                      <span class="text-[10px] text-gray-500">{{ company.district || 'N/A' }}</span>
                    </div>
                  </td>
                  <!-- Subscritor -->
                  <td class="px-4 py-4 text-gray-600">
                    <div class="flex flex-col">
                      <span class="font-medium text-gray-900 text-xs">{{ company.owner_name }}</span>
                      <span class="text-[10px] px-2 py-0.5 rounded-full font-bold uppercase border w-fit mt-1"
                            [ngClass]="getStatusClass(company.status || 'active')">
                        {{ company.status || 'Activo' }}
                      </span>
                    </div>
                  </td>
                  <!-- Plano / Data Limite -->
                  <td class="px-4 py-4">
                    <div class="flex flex-col">
                      <span class="px-2 py-0.5 bg-yellow-100 text-yellow-700 rounded text-[10px] font-bold uppercase border border-yellow-200 w-fit">
                        {{ company.plan || 'TRIAL' }}
                      </span>
                      <span *ngIf="company.plan_expiry" class="text-[10px] mt-1"
                            [class.text-red-600]="isPlanExpired(company.plan_expiry)"
                            [class.text-gray-500]="!isPlanExpired(company.plan_expiry)">
                        Expira: {{ company.plan_expiry | date:'dd/MM/yyyy' }}
                      </span>
                      <span *ngIf="!company.plan_expiry" class="text-[10px] text-gray-400 mt-1">Sem data limite</span>
                    </div>
                  </td>
                  <!-- Último Acesso -->
                  <td class="px-4 py-4">
                    <div class="flex flex-col">
                      <span *ngIf="company.last_access" class="text-xs text-gray-700">
                        {{ company.last_access | date:'dd/MM/yyyy':'+0200' }}
                      </span>
                      <span *ngIf="company.last_access" class="text-[10px] text-gray-400">
                        {{ company.last_access | date:'HH:mm':'+0200' }}
                      </span>
                      <span *ngIf="!company.last_access" class="text-[10px] text-gray-400">—</span>
                    </div>
                  </td>

                  <!-- Ponto de Venda -->
                  <td class="px-4 py-4">
                    <ng-container *ngIf="posOverview()[company.id] as pos; else noPos">
                      <div *ngIf="pos.enabled" class="flex flex-col gap-0.5">
                        <span class="inline-flex w-fit items-center px-2 py-0.5 rounded-full text-[10px] font-bold"
                          [class]="pos.allowed ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'">
                          {{ pos.allowed ? (pos.in_grace ? 'Tolerância' : 'Activo') : 'Expirado' }}
                          · {{ pos.source === 'override' ? 'Excepção' : 'Plano' }}
                        </span>
                        <span class="text-[10px] text-gray-500">
                          {{ pos.business_type === 'restaurant' ? 'Restaurante' : 'Loja' }} · {{ pos.terminals }} term. · {{ pos.staff }} func.
                        </span>
                        <span *ngIf="pos.last_sale_at" class="text-[10px] text-gray-400">Última venda {{ pos.last_sale_at | date:'dd/MM HH:mm':'+0200' }}</span>
                      </div>
                      <span *ngIf="!pos.enabled" class="text-[10px] text-gray-400">—</span>
                    </ng-container>
                    <ng-template #noPos><span class="text-[10px] text-gray-400">—</span></ng-template>
                  </td>

                  <!-- Ações -->
                  <td class="px-4 py-4 text-center">
                    <div class="flex items-center justify-center space-x-2">
                      <button *ngIf="company.status !== 'suspended'" (click)="toggleSuspend(company)"
                              title="Suspender" class="text-red-600 hover:text-red-800 p-1">
                        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
                        </svg>
                      </button>
                      <button *ngIf="company.status === 'suspended'" (click)="toggleSuspend(company)"
                              title="Ativar" class="text-green-600 hover:text-green-800 p-1">
                        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                      </button>
                      <button (click)="openDetails(company)" class="text-orange-600 hover:text-orange-800 p-1" title="Ver Detalhes">
                        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.477 0 8.268 2.943 9.542 7-1.274 4.057-5.065 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                        </svg>
                      </button>
                      <button (click)="assignPlanCompany.set({ id: company.id, name: company.name })" class="text-emerald-600 hover:text-emerald-800 p-1" title="Atribuir plano de subscrição">
                        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
                        </svg>
                      </button>
                      <button (click)="openEditModal(company)" class="text-blue-600 hover:text-blue-800 p-1" title="Editar Contribuinte">
                        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
            <div *ngIf="filteredCompanies().length === 0" class="p-12 text-center text-gray-500">
              Nenhuma empresa encontrada.
            </div>
          </div>
        </div>
      </div>
    `
})
export class AdminCompaniesComponent implements OnInit {
  companies = signal<any[]>([]);
  /** Empresa no diálogo "Atribuir plano". */
  assignPlanCompany = signal<{ id: string; name: string } | null>(null);

  onAssignPlanClosed(assigned: boolean) {
    this.assignPlanCompany.set(null);
    if (assigned) this.loadCompanies();
  }
  searchTerm = signal('');
  providerFilter = signal('all');
  planFilter = signal('all');
  subscriberFilter = signal('all');
  activityTypeFilter = signal('all');
  /** Ponto de Venda por empresa (admin_pos_overview); vazio se a função não existir ainda. */
  posOverview = signal<Record<string, { enabled: boolean; source: 'plan' | 'override' | null; allowed: boolean; in_grace: boolean;
    business_type: string; terminals: number; staff: number; last_sale_at: string | null }>>({});
  posFilter = signal<'all' | 'with' | 'without'>('all');
  posCount = computed(() => Object.values(this.posOverview()).filter(p => p.enabled).length);
  businessVolumeFilter = signal('all');
  // Create Company
  isCreateModalOpen = false;
  isCreating = false;
  createError = '';
  newCompany: any = {};
  allCompanies = signal<any[]>([]);


  provinces = ['Maputo', 'Gaza', 'Inhambane', 'Sofala', 'Manica', 'Tete', 'Zambézia', 'Nampula', 'Cabo Delgado', 'Niassa'];
  countries = ['Moçambique', 'África do Sul', 'Angola', 'Brasil', 'Eswatini', 'Malawi', 'Portugal', 'Tanzânia', 'Zâmbia', 'Zimbabué'];

  activityTypes = signal<ActivityType[]>([]);
  isLoadingActivities = signal(false);

  // Modals Extra Logic
  onCategory1Change() {
    this.newCompany.category2 = '';
    this.newCompany.category3 = '';
    this.newCompany.business_volume = '3';
  }

  onCategory2Change() {
    this.newCompany.category3 = '';
    const cat2 = this.newCompany.category2;
    if (cat2 === 'servicos_nao_liberais') {
      this.newCompany.business_volume = '12';
    } else if (cat2 === 'servicos_liberais') {
      this.newCompany.business_volume = '15';
    } else {
      const currentVol = this.newCompany.business_volume;
      if (currentVol === '12' || currentVol === '15' || currentVol === '20') {
         this.newCompany.business_volume = '3';
      }
    }
  }

  getServiceType(): 'liberal' | 'nao_liberais' | null {
    const cat2 = this.newCompany.category2;
    if (cat2 === 'servicos_nao_liberais') return 'nao_liberais';
    if (cat2 === 'servicos_liberais') return 'liberal';
    return null;
  }

  isISPCScaleActivity() {
    const cat2 = this.newCompany.category2;
    return cat2 !== 'servicos_nao_liberais' && cat2 !== 'servicos_liberais';
  }

  getCat1Options() {
    return this.activityTypes().filter(activity => !activity.parent_id)
      .map(activity => ({ id: activity.code, label: activity.name }));
  }

  getCat2Options() {
    const cat1 = this.newCompany.category1;
    if (!cat1) return [];
    const parent = this.activityTypes().find(activity => activity.code === cat1);
    if (!parent) return [];
    return this.activityTypes().filter(activity => activity.parent_id === parent.id)
      .map(activity => ({ id: activity.code, label: activity.name }));
  }

  getCat3Options() {
    const cat1 = this.newCompany.category1;
    const cat2 = this.newCompany.category2;
    if (!cat1 || !cat2) return [];
    const parent = this.activityTypes().find(activity => activity.code === cat2);
    if (!parent) return [];
    return this.activityTypes().filter(activity => activity.parent_id === parent.id)
      .map(activity => ({ id: activity.code, label: activity.name }));
  }

  formatNuit() {
    if (!this.newCompany.nuit) return;
    let value = this.newCompany.nuit.replace(/\D/g, '');
    if (value.length > 9) {
      value = value.substring(0, 9);
    }
    this.newCompany.nuit = value;
  }

  // Phase 2 & 3: UI Logic
  /**
   * A aplicação não usa zone.js: estes campos não são sinais, por isso depois
   * de um await é preciso pedir a actualização do ecrã (markForCheck). Sem isso
   * o modal só aparecia "às vezes" (quando outra coisa redesenhava a página).
   */
  private cdr = inject(ChangeDetectorRef);
  isEditModalOpen = false;
  editingCompany: any = {};
  saveError = '';
  isDetailsOpen = false;
  selectedCompany = signal<any>({});
  posInfo = signal<{ access: any; override: boolean | null; terminals: number; businessType: string; graceDays: number } | null>(null);
  posBusy = signal(false);
  taxTestDate = signal<string>(new Date().toISOString().slice(0, 10));
  taxTestEmail = signal<string>('');
  taxTestResult = signal<any>(null);
  taxTestError = signal<string>('');
  taxTestBusy = signal<'preview' | 'test' | null>(null);
  isLoading = signal(false);

  // Ordering
  sortColumn = signal<string>('company_code');
  sortDirection = signal<'asc' | 'desc'>('asc');

  availablePlans = computed(() => {
    const plans = new Set<string>();
    this.companies().forEach(c => { if (c.plan) plans.add(c.plan); });
    return Array.from(plans).sort();
  });

  availableSubscribers = computed(() => {
    const subs = new Set<string>();
    this.companies().forEach(c => { if (c.owner_name && c.owner_name !== 'N/A') subs.add(c.owner_name); });
    return Array.from(subs).sort();
  });

  filteredCompanies = computed(() => {
    let list = this.companies();

    if (this.providerFilter() !== 'all') {
      list = list.filter(c => c.province === this.providerFilter());
    }

    if (this.planFilter() !== 'all') {
      list = list.filter(c => c.plan === this.planFilter());
    }

    if (this.subscriberFilter() !== 'all') {
      list = list.filter(c => c.owner_name === this.subscriberFilter());
    }

    if (this.activityTypeFilter() !== 'all') {
      list = list.filter(c => c.activity_type === this.activityTypeFilter());
    }

    if (this.posFilter() !== 'all') {
      const withPos = this.posFilter() === 'with';
      list = list.filter(c => !!this.posOverview()[c.id]?.enabled === withPos);
    }

    if (this.businessVolumeFilter() !== 'all') {
      list = list.filter(c => {
        const vol = c.usage_30d || 0;
        if (this.businessVolumeFilter() === 'low') return vol < 50000;
        if (this.businessVolumeFilter() === 'medium') return vol >= 50000 && vol <= 500000;
        if (this.businessVolumeFilter() === 'high') return vol > 500000;
        return true;
      });
    }

    if (this.searchTerm()) {
      const term = this.searchTerm().toLowerCase();
      list = list.filter(c =>
        c.name?.toLowerCase().includes(term) ||
        c.nuit?.toLowerCase().includes(term) ||
        c.owner_name?.toLowerCase().includes(term) ||
        c.company_code?.toLowerCase().includes(term) ||
        c.account_slug?.toLowerCase().includes(term)
      );
    }

    // Apply Sorting
    const col = this.sortColumn();
    const dir = this.sortDirection();

    list = [...list].sort((a, b) => {
      let valA = a[col];
      let valB = b[col];

      if (valA === null || valA === undefined) valA = '';
      if (valB === null || valB === undefined) valB = '';

      if (typeof valA === 'string') valA = valA.toLowerCase();
      if (typeof valB === 'string') valB = valB.toLowerCase();

      if (valA < valB) return dir === 'asc' ? -1 : 1;
      if (valA > valB) return dir === 'asc' ? 1 : -1;
      return 0;
    });

    return list;
  });

  constructor(
    private supabase: SupabaseService,
    private auditLogService: AuditLogService,
    private activityService: ActivityService,
    private confirmDialog: ConfirmDialogService,
    private toast: ToastService
  ) { }

  ngOnInit() {
    // Run all init queries in parallel
    Promise.all([
      this.loadCompanies(),
      this.loadAllCompanies(),
      this.loadActivityCatalog()
    ]);
  }

  async loadActivityCatalog() {
    this.isLoadingActivities.set(true);
    try {
      this.activityTypes.set(await this.activityService.list(false));
    } catch (error) {
      console.error('Erro ao carregar catálogo de actividades:', error);
    } finally {
      this.isLoadingActivities.set(false);
    }
  }

  async loadPosOverview() {
    const { data, error } = await this.supabase.db.rpc('admin_pos_overview');
    if (error) {
      console.error('Error loading POS overview:', error);
      return;
    }
    this.posOverview.set(Object.fromEntries((data || []).map((row: any) => [row.company_id, row])));
  }

  async loadCompanies() {
    this.loadPosOverview();
    this.isLoading.set(true);
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    try {
      const { data, error } = await this.supabase.db
        .from('companies')
        .select(`
          *,
          profiles (full_name, last_sign_in_at),
          subscriptions (plan_name, next_billing_date, status),
          company_users (count),
          accounts (slug)
        `)
        .order('name', { ascending: true });

      if (error) throw error;

      this.companies.set(data?.map(c => {
        // Active subscription
        const activeSub = c.subscriptions?.find((s: any) => s.status === 'active') || c.subscriptions?.[0];

        return {
          ...c,
          owner_name: c.profiles?.full_name || 'N/A',
          account_slug: c.accounts?.slug || null,
          last_access: c.profiles?.last_sign_in_at || null,
          plan: activeSub?.plan_name || 'Trial',
          plan_expiry: activeSub?.next_billing_date || null,
          user_count: c.company_users?.[0]?.count || 0
        };
      }) || []);
    } catch (error) {
      console.error('Error loading companies:', error);
    } finally {
      this.isLoading.set(false);
    }
  }

  isPlanExpired(date: string | null): boolean {
    if (!date) return false;
    return new Date(date) < new Date();
  }

  getActivityLabel(key: string): string {
    return this.activityTypes().find(activity => activity.code === key)?.name || key;
  }

  toggleSort(column: string) {
    if (this.sortColumn() === column) {
      this.sortDirection.set(this.sortDirection() === 'asc' ? 'desc' : 'asc');
    } else {
      this.sortColumn.set(column);
      this.sortDirection.set('asc');
    }
  }

  getStatusClass(status: string) {
    switch (status) {
      case 'active': return 'bg-green-100 text-green-700 border-green-200';
      case 'suspended': return 'bg-red-100 text-red-700 border-red-200';
      case 'trial': return 'bg-blue-100 text-blue-700 border-blue-200';
      default: return 'bg-green-100 text-green-700 border-green-200';
    }
  }

  async toggleSuspend(company: any) {
    const isSuspending = company.status !== 'suspended';
    const confirmed = await this.confirmDialog.confirm({
      title: isSuspending ? 'Suspender Contribuinte?' : 'Ativar Contribuinte?',
      message: isSuspending
        ? `O acesso do contribuinte "${company.name}" será suspenso imediatamente.`
        : `O contribuinte "${company.name}" será reativado.`,
      confirmLabel: isSuspending ? 'Suspender' : 'Ativar',
      danger: isSuspending
    });
    if (!confirmed) return;

    const newStatus = isSuspending ? 'suspended' : 'active';
    const { error } = await this.supabase.db
      .from('companies')
      .update({ status: newStatus })
      .eq('id', company.id);

    if (error) {
      console.error('Error updating company status:', error);
      return;
    }

    await this.auditLogService.log(
      newStatus === 'suspended' ? 'Contribuinte Suspenso' : 'Contribuinte Ativado',
      'admin_companies',
      { company_id: company.id, new_status: newStatus },
      company.id,
      company.name,
      company.id
    );

    this.loadCompanies();
  }

  /** Valores antes da edição, para a auditoria registar só o que mudou. */
  private originalCompany: any = null;

  // Phase 2: Edit Methods
  async openEditModal(company: any) {
    this.editingCompany = {
      ...company,
      country: company.country || 'Moçambique',
      postal_code: company.postal_code || ''
    };
    const activities = await this.activityService.getCompanyActivities(company.id);
    const principal = activities.find(a => a.activity_role === 'principal')?.activity_type;
    const category2 = activities.find(a => a.activity_type?.level === 2)?.activity_type;
    const category3 = activities.find(a => a.activity_type?.level === 3)?.activity_type;
    this.editingCompany.category1 = principal?.code || this.editingCompany.category1 || '';
    this.editingCompany.category2 = category2?.code || this.editingCompany.category2 || '';
    this.editingCompany.category3 = category3?.code || this.editingCompany.category3 || '';
    this.originalCompany = { ...this.editingCompany };
    this.isEditModalOpen = true;
    this.cdr.markForCheck();
  }

  closeEditModal() {
    this.isEditModalOpen = false;
    this.editingCompany = {};
    this.saveError = '';
  }

  formatEditNuit() {
    if (!this.editingCompany.nuit) return;
    let value = this.editingCompany.nuit.replace(/\D/g, '');
    if (value.length > 9) {
      value = value.substring(0, 9);
    }
    this.editingCompany.nuit = value;
  }

  onEditCategory1Change() {
    this.editingCompany.category2 = '';
    this.editingCompany.category3 = '';
    this.editingCompany.business_volume = '3';
  }

  onEditCategory2Change() {
    this.editingCompany.category3 = '';
    const cat2 = this.editingCompany.category2;
    if (cat2 === 'servicos_nao_liberais') {
      this.editingCompany.business_volume = '12';
    } else if (cat2 === 'servicos_liberais') {
      this.editingCompany.business_volume = '15';
    } else {
      const currentVol = this.editingCompany.business_volume;
      if (currentVol === '12' || currentVol === '15' || currentVol === '20') {
        this.editingCompany.business_volume = '3';
      }
    }
  }

  getEditServiceType(): 'liberal' | 'nao_liberais' | null {
    const cat2 = this.editingCompany.category2;
    if (cat2 === 'servicos_nao_liberais') return 'nao_liberais';
    if (cat2 === 'servicos_liberais') return 'liberal';
    return null;
  }

  isEditISPCScaleActivity() {
    const cat2 = this.editingCompany.category2;
    return cat2 !== 'servicos_nao_liberais' && cat2 !== 'servicos_liberais';
  }

  getEditCat2Options() {
    const cat1 = this.editingCompany.category1;
    if (!cat1) return [];
    const parent = this.activityTypes().find(activity => activity.code === cat1);
    if (!parent) return [];
    return this.activityTypes().filter(activity => activity.parent_id === parent.id)
      .map(activity => ({ id: activity.code, label: activity.name }));
  }

  getEditCat3Options() {
    const cat1 = this.editingCompany.category1;
    const cat2 = this.editingCompany.category2;
    if (!cat1 || !cat2) return [];
    const parent = this.activityTypes().find(activity => activity.code === cat2);
    if (!parent) return [];
    return this.activityTypes().filter(activity => activity.parent_id === parent.id)
      .map(activity => ({ id: activity.code, label: activity.name }));
  }

  getCompanyActivityPayload(company: any) {
    const serviceRole = company.category2 === 'servicos_liberais' || company.category2 === 'servicos_nao_liberais'
      ? 'servico' as const
      : 'comercial' as const;
    return [
      company.category1 ? { activity_type_id: this.activityTypes().find(a => a.code === company.category1)?.id, activity_role: 'principal' as const, is_primary: true } : null,
      company.category2 ? { activity_type_id: this.activityTypes().find(a => a.code === company.category2)?.id, activity_role: serviceRole, is_primary: false } : null,
      company.category3 ? { activity_type_id: this.activityTypes().find(a => a.code === company.category3)?.id, activity_role: serviceRole, is_primary: false } : null
    ].filter((activity): activity is { activity_type_id: string; activity_role: 'principal' | 'comercial' | 'servico'; is_primary: boolean } => !!activity?.activity_type_id);
  }

  async saveCompany() {
    this.saveError = '';
    const { error } = await this.supabase.db
      .from('companies')
      .update({
        name: this.editingCompany.name,
        nuit: this.editingCompany.nuit,
        status: this.editingCompany.status,
        country: this.editingCompany.country || 'Moçambique',
        province: this.editingCompany.province || null,
        postal_code: this.editingCompany.postal_code || null,
        address: this.editingCompany.address,
        email: this.editingCompany.email,
        entity_type: this.editingCompany.entity_type,
        category1: this.editingCompany.category1 || null,
        category2: this.editingCompany.category2 || null,
        category3: this.editingCompany.category3 || null,
        business_volume: this.editingCompany.business_volume || '3',
        documents_metadata: {
          province: this.editingCompany.province || null
        }
      })
      .eq('id', this.editingCompany.id);

    if (error) {
      console.error('Error saving company:', error);
      this.saveError = 'Erro ao guardar contribuinte. Tente novamente.';
      this.cdr.markForCheck();
      return;
    }

    await this.activityService.saveCompanyActivities(
      this.editingCompany.id,
      this.getCompanyActivityPayload(this.editingCompany)
    );

    // Só os campos deste formulário: a ficha completa da empresa tem contas
    // bancárias e a numeração das facturas, que não podem ficar na auditoria.
    const { name, nuit, status, country, province, postal_code, address, email, entity_type,
      category1, category2, category3, business_volume } = this.editingCompany;
    await this.auditLogService.log(
      'Contribuinte Atualizado',
      'admin_companies',
      auditChanges(this.originalCompany, {
        name, nuit, status, country, province, postal_code, address, email, entity_type,
        category1, category2, category3, business_volume
      }),
      this.editingCompany.id,
      this.editingCompany.name,
      this.editingCompany.id
    );

    this.closeEditModal();
    this.cdr.markForCheck();
    this.loadCompanies();
  }

  async openDetails(company: any) {
    this.selectedCompany.set({ ...company, users: [] });
    this.isDetailsOpen = true;
    this.resetTaxReminderTest();

    const { data: usersData } = await this.supabase.db
      .from('company_users')
      .select('*, profiles:profiles!company_users_user_id_fkey(full_name, email)')
      .eq('company_id', company.id);

    // Cliques rápidos em duas empresas: ignora a resposta da anterior.
    if (this.selectedCompany()?.id !== company.id) return;
    this.selectedCompany.set({
      ...company,
      users: usersData || []
    });
    await this.loadPosInfo(company.id);
  }

  // --- Ponto de Venda: estado, excepção por empresa e tolerância global -------

  async loadPosInfo(companyId: string) {
    this.posInfo.set(null);
    const [access, override, terminals, company, grace] = await Promise.all([
      this.supabase.db.rpc('company_pos_access', { p_company_id: companyId }),
      this.supabase.db.from('company_feature_overrides').select('enabled').eq('company_id', companyId).eq('feature_code', 'pos').maybeSingle(),
      this.supabase.db.from('pos_terminals').select('id', { count: 'exact', head: true }).eq('company_id', companyId).is('revoked_at', null),
      this.supabase.db.from('companies').select('pos_business_type').eq('id', companyId).single(),
      this.supabase.db.from('platform_settings').select('value').eq('key', 'pos_grace_days').maybeSingle()
    ]);
    if (this.selectedCompany()?.id !== companyId) return;
    this.posInfo.set({
      access: access.data,
      override: override.data ? override.data.enabled : null,
      terminals: terminals.count ?? 0,
      businessType: company.data?.pos_business_type ?? 'retail',
      graceDays: Number(grace.data?.value ?? 5)
    });
  }

  async setPosOverride(enabled: true | null) {
    const companyId = this.selectedCompany()?.id;
    if (!companyId) return;
    this.posBusy.set(true);
    const { error } = enabled
      ? await this.supabase.db.from('company_feature_overrides')
          .upsert({ company_id: companyId, feature_code: 'pos', enabled: true, notes: 'Activado no backoffice' })
      : await this.supabase.db.from('company_feature_overrides').delete().eq('company_id', companyId).eq('feature_code', 'pos');
    this.posBusy.set(false);
    if (error) {
      this.toast.error('Não foi possível alterar o POS desta empresa: ' + error.message);
      return;
    }
    this.toast.success(enabled ? 'POS activado nesta empresa' : 'Excepção removida: vale o plano');
    await Promise.all([this.loadPosInfo(companyId), this.loadPosOverview()]);
  }

  async setGraceDays(days: number) {
    const companyId = this.selectedCompany()?.id;
    if (!Number.isFinite(days) || days < 0 || days > 60) return;
    this.posBusy.set(true);
    const { error } = await this.supabase.db.from('platform_settings')
      .upsert({ key: 'pos_grace_days', value: Math.round(days), updated_at: new Date().toISOString() });
    this.posBusy.set(false);
    if (error) {
      this.toast.error('Não foi possível guardar a tolerância: ' + error.message);
      return;
    }
    this.toast.success(`Tolerância do POS: ${Math.round(days)} dias`);
    if (companyId) await this.loadPosInfo(companyId);
  }

  closeDetails() {
    this.isDetailsOpen = false;
    this.selectedCompany.set({});
  }

  // --- Testar lembretes fiscais (Edge Function send-tax-reminders) -----------
  // 'preview' não escreve nada; 'test' envia "[TESTE]" só para o email indicado.

  private resetTaxReminderTest() {
    this.taxTestDate.set(new Date().toISOString().slice(0, 10));
    this.taxTestEmail.set('');
    this.taxTestResult.set(null);
    this.taxTestError.set('');
    this.taxTestBusy.set(null);
  }

  async runTaxReminderTest(mode: 'preview' | 'test') {
    const companyId = this.selectedCompany()?.id;
    if (!companyId) return;

    const email = this.taxTestEmail().trim();
    if (mode === 'test' && email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      this.taxTestError.set('Indique um endereço de email válido.');
      return;
    }

    this.taxTestBusy.set(mode);
    this.taxTestError.set('');
    try {
      const body: Record<string, unknown> = {
        mode,
        company_id: companyId,
        reference_date: this.taxTestDate() || undefined,
      };
      if (mode === 'test') {
        body['sample'] = true;
        if (email) body['to'] = email;
      }

      const { data, error } = await this.supabase.client.functions.invoke('send-tax-reminders', { body });
      if (error) throw error;
      this.taxTestResult.set(data);
    } catch (error) {
      console.error('Erro ao testar lembretes fiscais:', error);
      this.taxTestResult.set(null);
      this.taxTestError.set(await friendlyFunctionError(error, 'Não foi possível testar os lembretes fiscais.'));
    } finally {
      this.taxTestBusy.set(null);
    }
  }

  taxReminderKindLabel(kind: string): string {
    switch (kind) {
      case 'qend': return 'Fim do trimestre';
      case 'd15': return '15 dias';
      case 'd7': return '7 dias';
      case 'd1': return '1 dia';
      case 'd0': return 'Último dia';
      case 'overdue': return 'Incumprimento';
      default: return kind;
    }
  }

  taxReminderKindClass(kind: string): string {
    switch (kind) {
      case 'overdue':
      case 'd0':
      case 'd1': return 'bg-red-50 border-red-200';
      case 'd7': return 'bg-orange-50 border-orange-200';
      default: return 'bg-blue-50 border-blue-200';
    }
  }

  formatTaxTestDate(value: string | null | undefined): string {
    if (!value) return '—';
    const [y, m, d] = value.slice(0, 10).split('-');
    return d && m && y ? `${d}/${m}/${y}` : value;
  }

  async loadAllCompanies() {
    const { data } = await this.supabase.db
      .from('companies')
      .select('id, name, user_id')
      .order('name', { ascending: true });
    this.allCompanies.set(data || []);
  }

  onCompanySelected(companyId: string) {
    const company = this.allCompanies().find(c => c.id === companyId);
    if (company) this.newCompany.user_id = company.user_id;
  }

  openCreateModal() {
    this.newCompany = {
      country: 'Moçambique',
      business_volume: '3'
    };
    this.createError = '';
    this.isCreateModalOpen = true;
  }

  closeCreateModal() {
    this.isCreateModalOpen = false;
    this.newCompany = {};
    this.createError = '';
  }

  async createCompany() {
    if (!this.newCompany.name || !this.newCompany.nuit || !this.newCompany.user_id || !this.newCompany.email || !this.newCompany.entity_type) {
      this.createError = 'Nome, NUIT, E-mail, Tipo de Entidade e Subscritor são obrigatórios.';
      return;
    }

    this.isCreating = true;
    this.createError = '';

    try {
      const { data, error } = await this.supabase.db
        .from('companies')
        .insert({
          name: this.newCompany.name,
          nuit: this.newCompany.nuit,
          user_id: this.newCompany.user_id,
          phone: this.newCompany.phone || null,
          province: this.newCompany.province || null,
          district: this.newCompany.district || null,
          address: this.newCompany.address || 'Endereço não especificado',
          email: this.newCompany.email,
          entity_type: this.newCompany.entity_type,
          status: 'active',
          category1: this.newCompany.category1 || null,
          category2: this.newCompany.category2 || null,
          category3: this.newCompany.category3 || null,
          business_volume: this.newCompany.business_volume || '3',
          documents_metadata: {
            province: this.newCompany.province || null,
            district: this.newCompany.district || null,
            administrativePost: this.newCompany.administrativePost || null
          }

        })
        .select()
        .single();

      if (error) throw error;

      await this.activityService.saveCompanyActivities(
        data.id,
        this.getCompanyActivityPayload(this.newCompany)
      );
      
      await this.auditLogService.log(
        'Novo Contribuinte Registado',
        'admin_companies',
        { company_id: data.id, name: this.newCompany.name, nuit: this.newCompany.nuit },
        data.id,
        this.newCompany.name,
        data.id
      );

      this.closeCreateModal();
      this.loadCompanies();
    } catch (error: any) {
      this.createError = error.message || 'Erro ao criar contribuinte.';
    } finally {
      this.isCreating = false;
      this.cdr.markForCheck();
    }
  }

  async exportCompanies() {
    const data = this.filteredCompanies();
    if (data.length === 0) return;
    
    await this.auditLogService.log(
      'Exportação de Contribuintes',
      'admin_companies',
      { records_count: data.length }
    );

    const headers = ['ID', 'Nome', 'NUIT', 'Provincia', 'Distrito', 'Proprietario', 'Plano', 'Data Limite Plano', 'Ultimo Acesso', 'Utilizadores'];

    const rows = data.map(c => [
      `"${(c.company_code || '').replace(/"/g, '""')}"`,
      `"${(c.name || '').replace(/"/g, '""')}"`,
      `"${(c.nuit || '').replace(/"/g, '""')}"`,
      `"${(c.province || 'N/A').replace(/"/g, '""')}"`,
      `"${(c.district || 'N/A').replace(/"/g, '""')}"`,
      `"${(c.owner_name || 'N/A').replace(/"/g, '""')}"`,
      `"${(c.plan || 'Trial').replace(/"/g, '""')}"`,
      `"${c.plan_expiry ? new Date(c.plan_expiry).toLocaleDateString('pt-MZ') : 'N/A'}"`,
      `"${c.last_access ? new Date(c.last_access).toLocaleDateString('pt-MZ') : 'N/A'}"`,
      c.user_count ?? 0
    ]);

    const csvContent = '\uFEFF'
      + headers.join(';') + '\n'
      + rows.map(r => r.join(';')).join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    const timestamp = new Date().toISOString().split('T')[0];
    link.setAttribute('href', url);
    link.setAttribute('download', `empresas_ispcfacil_${timestamp}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}
