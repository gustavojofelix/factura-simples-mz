import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { NgClass } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { PreferencesService } from '../../core/services/preferences.service';
import { TranslatePipe } from '../../core/i18n/translate.pipe';
import { t } from '../../core/i18n/i18n';
import {
  AuditLogRow,
  AuditSentence,
  AuditValueResolver,
  describeAuditLog,
  getAuditCategoryBadge,
  getAuditCategoryIcon,
  getAuditCategoryLabel
} from '../../core/utils/audit-formatter.util';

interface TimelineEntry extends AuditSentence {
  id: string;
  time: string;
  category: string;
  icon: string;
  badge: string;
  company: string;
  email: string;
  ip: string;
}

interface TimelineDay {
  label: string;
  entries: TimelineEntry[];
}

/**
 * Registos de auditoria em linguagem corrente, agrupados por dia:
 * "Maria Silva alterou os dados de um cliente: João Lda", com o que mudou por
 * baixo. Usado na auditoria da empresa e na do Back Office.
 */
@Component({
  selector: 'app-audit-timeline',
  standalone: true,
  imports: [NgClass, MatIconModule, TranslatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (day of days(); track day.label) {
      <h2 class="px-4 sm:px-6 py-2.5 bg-slate-50 border-b border-slate-100 text-xs font-bold text-slate-500">{{ day.label }}</h2>
      <ul class="divide-y divide-slate-100 border-b border-slate-100">
        @for (entry of day.entries; track entry.id) {
          <li class="flex gap-3 sm:gap-4 px-4 sm:px-6 py-4">
            <div class="w-9 h-9 shrink-0 rounded-lg border flex items-center justify-center" [ngClass]="entry.badge" aria-hidden="true">
              <mat-icon class="!text-lg !w-[18px] !h-[18px] !leading-[18px]">{{ entry.icon }}</mat-icon>
            </div>

            <div class="min-w-0 flex-1">
              <p class="text-sm text-slate-700 break-words">
                <strong class="font-semibold text-slate-900">{{ entry.actor }}</strong>
                {{ entry.phrase }}@if (entry.entity) {<span>: <strong class="font-semibold text-slate-900">{{ entry.entity }}</strong></span>}
              </p>

              @if (entry.changes.length) {
                <ul class="mt-1.5 space-y-1 text-sm text-slate-600">
                  @for (change of entry.changes; track $index) {
                    <li class="break-words">
                      {{ change.label }}:
                      <span class="text-slate-400 line-through">{{ change.oldValue }}</span>
                      <span class="text-slate-400" aria-hidden="true"> → </span>
                      <span class="font-semibold text-slate-800">{{ change.newValue }}</span>
                    </li>
                  }
                </ul>
              }

              <p class="mt-1 text-xs text-slate-400">
                {{ entry.time }} · {{ entry.category }}@if (entry.company) {<span> · {{ entry.company }}</span>}
              </p>

              @if (entry.details.length || entry.unverified.length || entry.email || entry.ip) {
                <button
                  type="button"
                  (click)="toggle(entry.id)"
                  [attr.aria-expanded]="openId() === entry.id"
                  class="mt-1 py-1 text-xs font-semibold text-slate-500 hover:text-slate-800 underline underline-offset-2"
                >
                  {{ (openId() === entry.id ? 'audit.timeline.hideDetails' : 'audit.timeline.showDetails') | t }}
                </button>
              }

              @if (openId() === entry.id) {
                <dl class="mt-2 p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-1.5 text-xs">
                  @for (item of entry.details; track $index) {
                    <div class="flex flex-col sm:flex-row sm:gap-2">
                      <dt class="text-slate-500 sm:w-48 shrink-0">{{ item.label }}</dt>
                      <dd class="font-semibold text-slate-800 break-words min-w-0">{{ item.value }}</dd>
                    </div>
                  }
                  @if (entry.email) {
                    <div class="flex flex-col sm:flex-row sm:gap-2">
                      <dt class="text-slate-500 sm:w-48 shrink-0">{{ 'audit.timeline.email' | t }}</dt>
                      <dd class="font-semibold text-slate-800 break-words min-w-0">{{ entry.email }}</dd>
                    </div>
                  }
                  @if (entry.ip) {
                    <div class="flex flex-col sm:flex-row sm:gap-2">
                      <dt class="text-slate-500 sm:w-48 shrink-0">{{ 'audit.timeline.ip' | t }}</dt>
                      <dd class="font-semibold text-slate-800 break-words min-w-0">{{ entry.ip }}</dd>
                    </div>
                  }
                </dl>
                @if (entry.unverified.length) {
                  <details class="mt-2 text-xs text-slate-500">
                    <summary class="cursor-pointer select-none hover:text-slate-700">{{ 'audit.timeline.otherData' | t }}</summary>
                    <ul class="mt-1.5 pl-4 space-y-1">
                      @for (item of entry.unverified; track $index) {
                        <li class="break-words">{{ item.label }}: {{ item.value }}</li>
                      }
                    </ul>
                  </details>
                }
              }
            </div>
          </li>
        }
      </ul>
    } @empty {
      <p class="px-6 py-12 text-center text-sm text-slate-400">{{ 'audit.page.empty' | t }}</p>
    }
  `
})
export class AuditTimelineComponent {
  private preferences = inject(PreferencesService);

  readonly logs = input.required<AuditLogRow[]>();
  readonly userName = input.required<(log: AuditLogRow) => string>();
  /** Omitir quando só há uma empresa: o nome repetido em cada linha não informa nada. */
  readonly companyName = input<((log: AuditLogRow) => string) | undefined>(undefined);
  readonly resolve = input<AuditValueResolver | undefined>(undefined);

  readonly openId = signal<string | null>(null);

  readonly days = computed<TimelineDay[]>(() => {
    const now = new Date();
    const today = this.preferences.formatDate(now);
    const yesterday = this.preferences.formatDate(new Date(now.getTime() - 24 * 60 * 60 * 1000));
    const days: TimelineDay[] = [];

    for (const log of this.logs()) {
      const date = this.preferences.formatDate(log.created_at);
      const label = date === today ? `${t('audit.timeline.today')}, ${date}`
        : date === yesterday ? `${t('audit.timeline.yesterday')}, ${date}`
        : date;
      let day = days[days.length - 1];
      if (day?.label !== label) {
        day = { label, entries: [] };
        days.push(day);
      }
      day.entries.push(this.toEntry(log));
    }
    return days;
  });

  toggle(id: string) {
    this.openId.update(open => (open === id ? null : id));
  }

  private toEntry(log: AuditLogRow): TimelineEntry {
    const userName = this.userName()(log);
    const sentence = describeAuditLog(log, userName, iso => this.preferences.formatDate(iso), this.resolve());
    return {
      ...sentence,
      id: log.id,
      time: this.preferences.formatTime(log.created_at),
      category: getAuditCategoryLabel(log.category),
      icon: getAuditCategoryIcon(log.category),
      badge: getAuditCategoryBadge(log.category),
      company: this.companyName()?.(log) ?? '',
      email: log.user_email && log.user_email !== sentence.actor ? log.user_email : '',
      ip: log.ip_address ?? ''
    };
  }
}
