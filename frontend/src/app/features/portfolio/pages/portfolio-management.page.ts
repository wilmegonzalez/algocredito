import { FILTER_GROUPS } from '../domain/portfolio-filter-presentation';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideBriefcaseBusiness as BriefcaseBusiness,
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideFilter as Filter,
  LucideFolderPlus as FolderPlus,
  LucideRefreshCw as RefreshCw,
  LucideSave as Save,
  LucideUsersRound as UsersRound
} from '@lucide/angular';
import {
  catchError,
  finalize,
  forkJoin,
  of,
  type Subscription,
  switchMap,
  takeWhile,
  timer
} from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import type {
  PortfolioAssignmentHistory,
  PortfolioAssignmentJob,
  PortfolioCriteria,
  PortfolioOptions,
  PortfolioPreviewResponse,
  PortfolioSegment,
  PortfolioSelectionItem
} from '../models/portfolio.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { PortfolioApiService } from '../data-access/portfolio-api.service';
import {
  clonePortfolioCriteria,
  createPortfolioCriteria,
  createPortfolioTargetDraft
} from '../domain/portfolio-management.factories';
import {
  appendPortfolioSegment,
  portfolioAssignmentPayload,
  portfolioSegmentCreatePayload,
  portfolioTargetCreatePayload,
  portfolioTargetsByType,
  togglePortfolioLoanSelection,
  togglePortfolioPageSelection
} from '../domain/portfolio-management.mappers';
import {
  portfolioAssignmentStatusLabel,
  portfolioGuaranteeLabel,
  portfolioGuaranteeSummary,
  portfolioJobStatusLabel,
  portfolioLoanStatusLabel,
  portfolioManagementErrorMessage,
  portfolioRiskLabel
} from '../domain/portfolio-management.normalizers';
import {
  isPortfolioAssignmentJobRunning,
  isPortfolioAssignmentReady,
  isPortfolioPageSelected
} from '../domain/portfolio-management.predicates';
import type {
  PortfolioAssignmentType,
  PortfolioTargetDraft
} from '../domain/portfolio-management.types';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [PaginationBarComponent, PageHeaderComponent, CommonModule, FormsModule, RouterLink, IconComponent],
  templateUrl: './portfolio-management.page.html',
  styleUrl: './portfolio-management.page.scss'
})
export class PortfolioManagementPage implements OnInit {
  private readonly portfolioApi = inject(PortfolioApiService);
  private readonly keys = inject(IdempotencyKeysService);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  readonly icons = {
    BriefcaseBusiness, ChevronLeft, ChevronRight, Filter,
    FolderPlus, RefreshCw, Save, UsersRound
  };
  loading = false;
  error = '';
  options: PortfolioOptions | null = null;
  segments: PortfolioSegment[] = [];
  preview: PortfolioPreviewResponse | null = null;
  criteria: PortfolioCriteria = createPortfolioCriteria();
  selectedSegmentId = '';
  segmentName = '';
  savingSegment = false;
  selectedLoanIds = new Set<string>();
  assignmentType: PortfolioAssignmentType = 'USER';
  assignmentTargetId = '';
  responsibleUserId = '';
  startsOn = '';
  endsOn = '';
  assignmentReason = '';
  assigning = false;
  job: PortfolioAssignmentJob | null = null;
  history: PortfolioAssignmentHistory | null = null;
  historyStatus = '';
  historyLoading = false;
  historyError='';
  private historyRequest?: Subscription;
  creatingTarget = false;
  exporting = false;
  newTarget: PortfolioTargetDraft = createPortfolioTargetDraft();
  activeSection: 'SELECTION' | 'RESULTS' | 'ASSIGNMENT' | 'HISTORY' = 'SELECTION';

  readonly filterGroups=[{key:'client',label:'Cliente y préstamo'},{key:'financial',label:'Situación financiera'},{key:'aging',label:'Antigüedad y fechas'},{key:'location',label:'Ubicación'},{key:'guarantee',label:'Garantías'},{key:'responsible',label:'Responsables y seguimiento'}];
  readonly loanStatusOptions=[{value:'DISBURSED',label:'Desembolsado'},{value:'ACTIVE',label:'Activo'},{value:'DEFAULTED',label:'Incumplimiento formal'}];
  readonly riskOptions=[{value:'CURRENT',label:'Al día'},{value:'LOW',label:'Bajo'},{value:'MEDIUM',label:'Medio'},{value:'HIGH',label:'Alto'},{value:'CRITICAL',label:'Crítico'}];
  readonly currencyOptions=[{value:'DOP',label:'Peso dominicano (RD$)'},{value:'USD',label:'Dólar estadounidense (US$)'},{value:'EUR',label:'Euro (€)'}];
  previewLoading=false;
  confirmingAssignment=false;
  private readonly emptyCriteria=createPortfolioCriteria();
  private appliedCriteria=clonePortfolioCriteria(this.criteria);
  private previewVersion=0;
  get criteriaChanged(){return JSON.stringify(this.criteria)!==JSON.stringify(this.appliedCriteria);}
  private filterActive(key:keyof PortfolioCriteria){const value=this.criteria[key];return Array.isArray(value)?value.length>0:value!==this.emptyCriteria[key] && value!=='' && value!==null;}
  get activeFilterCount(){return (Object.keys(this.criteria) as (keyof PortfolioCriteria)[]).filter(k=>this.filterActive(k)).length;}
  filterCount(group:string){return (FILTER_GROUPS[group as keyof typeof FILTER_GROUPS] as readonly (keyof PortfolioCriteria)[]).filter(k=>this.filterActive(k)).length;}
  clearCriterion(key:keyof PortfolioCriteria){Object.assign(this.criteria,{[key]:createPortfolioCriteria()[key]});this.selectedSegmentId='';}
  clearGroup(group:string){for(const key of FILTER_GROUPS[group as keyof typeof FILTER_GROUPS])this.clearCriterion(key);}
  toggleCriterion(key:'productIds'|'loanStatuses'|'currencies'|'riskLevels'|'agingBucketCodes'|'guaranteeTypes'|'collectorIds',value:string){
    const values=this.criteria[key] as string[];Object.assign(this.criteria,{[key]:values.includes(value)?values.filter(v=>v!==value):[...values,value]});this.selectedSegmentId='';
  }

  get canManageSegments() { return this.session.hasPermission('portfolio.segments.manage'); }
  get canManageTargets() { return this.session.hasPermission('portfolio.targets.manage'); }
  get canAssign() { return this.session.hasPermission('portfolio.assign'); }
  get canExport() { return this.session.hasPermission('portfolio.export'); }
  get allPageSelected() {
    return isPortfolioPageSelected(
      this.preview?.items ?? [],
      this.selectedLoanIds
    );
  }
  get assignmentReady() {
    return isPortfolioAssignmentReady({
      assignmentType: this.assignmentType,
      assignmentTargetId: this.assignmentTargetId,
      responsibleUserId: this.responsibleUserId,
      startsOn: this.startsOn,
      assignmentReason: this.assignmentReason
    });
  }

  ngOnInit() { this.load(); }

  setActiveSection(section: 'SELECTION' | 'RESULTS' | 'ASSIGNMENT' | 'HISTORY') {
    this.activeSection = section;
  }

  load() {
    if(this.loading || this.previewLoading)return;
    this.loading = true;
    this.error = '';
    forkJoin({
      options: this.portfolioApi.portfolioManagementOptions(),
      segments: this.portfolioApi.portfolioSegments()
    }).pipe(
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: ({ options, segments }) => {
        this.options = options;
        this.segments = segments;
        this.search(1);
        this.loadHistory(1);
      },
      error: (cause) => this.error = portfolioManagementErrorMessage(cause)
    });
  }

  search(page: number, showResults = false) {
    if(this.previewLoading)return;
    const criteria=clonePortfolioCriteria(this.criteria);
    const changed=JSON.stringify(criteria)!==JSON.stringify(this.appliedCriteria);
    const version=++this.previewVersion;
    this.previewLoading=true;
    this.loading = true;
    this.error = '';
    this.portfolioApi.previewPortfolio(criteria, page, 25).pipe(
      finalize(() => { this.loading = false; this.previewLoading=false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (preview) => {
        if(version!==this.previewVersion)return;
        if(changed)this.selectedLoanIds.clear();
        this.appliedCriteria=criteria;
        this.preview = preview;
        if (!this.startsOn) this.startsOn = preview.operationalDate;
        if (showResults) this.activeSection = 'RESULTS';
      },
      error: (cause) => this.error = portfolioManagementErrorMessage(cause)
    });
  }

  clearFilters() {
    this.criteria = createPortfolioCriteria();
    this.selectedSegmentId = '';
    this.segmentName = '';
    this.selectedLoanIds.clear();
    this.search(1);
  }

  applySelectedSegment() {
    const segment = this.segments.find((item) => item.id === this.selectedSegmentId);
    if (!segment) return;
    this.criteria = clonePortfolioCriteria(segment.criteria);
    this.segmentName = segment.name;
    this.selectedLoanIds.clear();
    this.search(1);
  }

  saveSegment() {
    if (!this.canManageSegments || this.savingSegment) return;
    this.savingSegment = true;
    this.portfolioApi.createPortfolioSegment(
      portfolioSegmentCreatePayload(this.segmentName, this.criteria)
    ).pipe(
      finalize(() => { this.savingSegment = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (segment) => {
        this.segments = appendPortfolioSegment(this.segments, segment);
        this.selectedSegmentId = segment.id;
        this.toast.success('Segmento guardado.');
      },
      error: (cause) => this.toast.error(portfolioManagementErrorMessage(cause))
    });
  }

  toggleTargetMember(id:string){this.newTarget.memberIds=this.newTarget.memberIds.includes(id)?this.newTarget.memberIds.filter(v=>v!==id):[...this.newTarget.memberIds,id];}

  targetsByType(type: string) {
    return portfolioTargetsByType(this.options?.targets ?? [], type);
  }

  toggleLoan(id: string) {
    this.selectedLoanIds = togglePortfolioLoanSelection(
      this.selectedLoanIds,
      id
    );
  }

  togglePage() {
    if (!this.preview) return;
    this.selectedLoanIds = togglePortfolioPageSelection(
      this.selectedLoanIds,
      this.preview.items
    );
  }

  async assign() {
    if (!this.canAssign || this.assigning || this.confirmingAssignment || this.criteriaChanged || this.previewLoading) return;
    if (!this.assignmentReady || !this.preview) return;
    const selected = [...this.selectedLoanIds];
    this.confirmingAssignment=true;
    const confirmed = await this.confirmation.ask({
      title: '¿Confirmar asignación de cartera?',
      message: selected.length
        ? `Se asignarán ${selected.length} préstamos seleccionados.`
        : `Se asignarán los ${this.preview.pagination.total} préstamos que coinciden con los filtros.`,
      detail: 'La operación conservará responsable anterior, nuevo responsable, fechas y motivo.',
      summary: [
        {label:'Responsable',value:this.options?.users.find(u=>u.id===this.responsibleUserId)?.name || 'Seleccionado'},
        {label:'Destino',value:this.assignmentType==='USER'?'Individual':this.options?.targets.find(t=>t.id===this.assignmentTargetId)?.name || this.options?.branches?.find(b=>b.id===this.assignmentTargetId)?.name || this.assignmentType},
        {label:'Vigencia',value:this.startsOn+' — '+(this.endsOn || 'Sin fecha final')},
        {label:'Motivo',value:this.assignmentReason.trim()}
      ],
      confirmLabel: 'Iniciar asignación'
    });
    this.confirmingAssignment=false;
    this.cdr.markForCheck();
    if (!confirmed) return;
    this.assigning = true;
    // Una clave por intento de asignación: reintentar tras perder la
    // respuesta no encola dos trabajos. Se libera cuando el trabajo existe.
    const assignmentScope = `portfolio-assignment:${this.selectedSegmentId || 'loans'}:${this.responsibleUserId}:${this.assignmentTargetId}`;
    this.portfolioApi.createPortfolioAssignmentJob(portfolioAssignmentPayload({
      selectedSegmentId: this.selectedSegmentId,
      selectedLoanIds: this.selectedLoanIds,
      criteria: this.criteria,
      assignmentType: this.assignmentType,
      responsibleUserId: this.responsibleUserId,
      assignmentTargetId: this.assignmentTargetId,
      startsOn: this.startsOn,
      endsOn: this.endsOn,
      assignmentReason: this.assignmentReason
    }, `web:${this.keys.keyFor(assignmentScope)}`)).pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (job) => {
        this.keys.release(assignmentScope);
        this.job = job;
        this.pollJob(job.id);
      },
      error: (cause) => {
        this.assigning = false;
        this.cdr.markForCheck();
        this.toast.error(portfolioManagementErrorMessage(cause));
      }
    });
  }

  pollJob(jobId: string) {
    timer(0, 1500).pipe(
      switchMap(() => this.portfolioApi.portfolioAssignmentJob(jobId).pipe(
        catchError(() => of(this.job as PortfolioAssignmentJob))
      )),
      takeWhile(
        (job) => isPortfolioAssignmentJobRunning(job.status),
        true
      ),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (job) => {
        this.job = job;
        this.assigning = isPortfolioAssignmentJobRunning(job.status);
        this.cdr.markForCheck();
      },
      complete: () => {
        this.assigning = false;
        if (this.job?.status === 'COMPLETED') {
          this.toast.success('Cartera asignada.');
          this.selectedLoanIds.clear();
          this.search(this.preview?.pagination.page || 1);
          this.loadHistory(1);
        } else if (this.job) {
          this.toast.error('Asignación terminada con incidencias. Revisa el resultado.');
        }
      }
    });
  }

  createTarget() {
    if (!this.canManageTargets || this.creatingTarget) return;
    this.creatingTarget = true;
    this.portfolioApi.createPortfolioTarget(
      portfolioTargetCreatePayload(this.newTarget)
    ).pipe(
      finalize(() => { this.creatingTarget = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: () => {
        this.toast.success('Destino creado.');
        this.newTarget = createPortfolioTargetDraft();
        this.portfolioApi.portfolioManagementOptions().subscribe(
          (options) => { this.options = options; this.cdr.markForCheck(); }
        );
      },
      error: (cause) => this.toast.error(portfolioManagementErrorMessage(cause))
    });
  }

  exportCsv() {
    if(!this.canExport || this.exporting || this.criteriaChanged || this.previewLoading)return;
    this.exporting = true;
    this.portfolioApi.exportPortfolio(this.criteria).pipe(
      finalize(() => { this.exporting = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (blob) => {
        this.browserFiles.download(blob, 'cartera-segmentada.csv');
      },
      error: (cause) => this.toast.error(portfolioManagementErrorMessage(cause))
    });
  }

  loadHistory(page: number) {
    this.historyRequest?.unsubscribe();
    this.history = null;
    this.historyLoading = true;
    this.historyError = '';
    this.historyRequest = this.portfolioApi.portfolioAssignmentHistory(page, 10, this.historyStatus).pipe(
      finalize(() => { this.historyLoading = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (history) => this.history = history,
      error: (cause) => this.historyError = portfolioManagementErrorMessage(cause)
    });
  }

  money(value: number, currency: string) { return formatMoney(value, currency); }
  statusLabel(status: string) {
    return portfolioLoanStatusLabel(status);
  }
  riskLabel(risk: string) {
    return portfolioRiskLabel(risk);
  }
  guaranteeLabel(type: string) {
    return portfolioGuaranteeLabel(type);
  }
  guaranteeSummary(loan: PortfolioSelectionItem) {
    return portfolioGuaranteeSummary(loan, formatMoney);
  }
  jobStatusLabel(status: string) {
    return portfolioJobStatusLabel(status);
  }
  assignmentStatusLabel(status: string) {
    return portfolioAssignmentStatusLabel(status);
  }
}
