import type { CashRegister, CashSessionStatus } from '../models/cash.models';
import type { CashDeclarationLineForm } from './cash-page.types';
import {
  canFormalAdjust,
  CASH_SESSION_STATUSES,
  activeCashRegisters,
  canAddCashMovement,
  canApproveCashDetail,
  canCloseCashDetail,
  canReopenCashDetail,
  canReviewCashDetail,
  canSubmitCashDetail,
  cashActionTitle,
  cashDeclarationUploading,
  cashEvidencePurposeLabel,
  cashMovementLabel,
  cashPaymentMethodLabel,
  cashStatusLabel,
  createCashDeclarationLines,
  createCashMovementForm,
  createCashOpeningForm,
  assignableRegisters,
  cashRegisterFormReady,
  createCashRegisterForm,
  editCashRegisterForm,
  needsRegisterChoice,
  normalizeRegisterReason,
  createCashSettingsForm,
  isCashOwner,
  isOwnerResponsibleForCashDetail,
  latestCashDifference,
  missingCashDeclarationEvidence
} from './cash-page.logic';

describe('cash page domain', () => {
  it('crea formularios independientes con los mismos valores iniciales', () => {
    expect(createCashOpeningForm('branch-1')).toEqual({
      branchId: 'branch-1',
      openingAmount: 0,
      responsibleUserId: ''
    });
    expect(createCashRegisterForm('branch-1', 'USD')).toEqual({
      branchId: 'branch-1',
      code: '',
      name: '',
      registerType: 'PHYSICAL',
      currency: 'USD',
      isDefault: false,
      // Vacíos al crear: el mismo formulario sirve para editar, y ahí sí
      // llevan la caja y el motivo del cambio.
      registerId: '',
      reason: ''
    });
    expect(createCashSettingsForm()).toEqual({
      requireSessionForNonPrivileged: true,
      requireReview: true,
      latePaymentPolicy: 'REVIEW_REQUIRED'
    });

    const firstMovement = createCashMovementForm();
    const secondMovement = createCashMovementForm();
    firstMovement.evidenceUrls.push('evidence-1');

    expect(firstMovement.amount).toBeNull();
    expect(firstMovement.movementType).toBe('ADDITIONAL_FUND');
    expect(secondMovement.evidenceUrls).toEqual([]);
  });

  it('copia configuración y convierte el resumen en líneas editables aisladas', () => {
    const settings = createCashSettingsForm({
      requireSessionForNonPrivileged: false,
      requireReview: false,
      latePaymentPolicy: 'POST_CLOSURE_ADJUSTMENT'
    });
    expect(settings).toEqual({
      requireSessionForNonPrivileged: false,
      requireReview: false,
      latePaymentPolicy: 'POST_CLOSURE_ADJUSTMENT'
    });

    const lines = createCashDeclarationLines([
      summaryLine('CASH', 125, false, false),
      summaryLine('TRANSFER', 300, true, true)
    ]);
    lines[0].evidenceUrls.push('evidence-1');

    expect(lines[0]).toEqual(jasmine.objectContaining({
      method: 'CASH',
      declaredAmount: 125,
      reference: '',
      uploading: false
    }));
    expect(lines[1].requiresReference).toBeTrue();
    expect(lines[1].requiresEvidence).toBeTrue();
    expect(lines[1].evidenceUrls).toEqual([]);
  });

  it('conserva el orden de estados y todas las etiquetas con sus fallbacks', () => {
    expect(CASH_SESSION_STATUSES).toEqual([
      'OPEN', 'REOPENED', 'SUBMITTED', 'UNDER_REVIEW',
      'APPROVED', 'REJECTED', 'CLOSED', 'CANCELLED'
    ]);
    expect(cashStatusLabel('CLOSED_DIRECT'))
      .toBe('Cerrado directamente por el propietario');
    expect(cashStatusLabel('UNKNOWN')).toBe('UNKNOWN');
    expect(cashPaymentMethodLabel('BANK_DEPOSIT')).toBe('Depósito bancario');
    expect(cashPaymentMethodLabel('CUSTOM')).toBe('CUSTOM');
    expect(cashMovementLabel('AUTHORIZED_EXPENSE')).toBe('Gasto autorizado');
    expect(cashMovementLabel('CUSTOM')).toBe('CUSTOM');
    expect(cashEvidencePurposeLabel('DEPOSIT')).toBe('Comprobante de depósito');
    expect(cashEvidencePurposeLabel('CUSTOM')).toBe('Evidencia');
    expect(cashActionTitle('CLOSE', true)).toBe('Cerrar jornada directamente');
    expect(cashActionTitle('CLOSE', false)).toBe('Cerrar definitivamente');
    expect(cashActionTitle(null, false)).toBe('');
  });

  it('mantiene las reglas de propietario y responsable para enviar el cierre', () => {
    const open = detail('OPEN', 'responsible-1');

    expect(isCashOwner('OWNER')).toBeTrue();
    expect(isCashOwner('ADMIN')).toBeFalse();
    expect(isOwnerResponsibleForCashDetail(open, 'OWNER', 'responsible-1'))
      .toBeTrue();
    expect(isOwnerResponsibleForCashDetail(open, 'ADMIN', 'responsible-1'))
      .toBeFalse();
    expect(isOwnerResponsibleForCashDetail(null, 'OWNER', undefined))
      .toBeFalse();
    expect(canSubmitCashDetail(open, 'OWNER', 'owner-1', true)).toBeTrue();
    expect(canSubmitCashDetail(open, 'ADMIN', 'responsible-1', true)).toBeTrue();
    expect(canSubmitCashDetail(open, 'ADMIN', 'other-1', true)).toBeFalse();
    expect(canSubmitCashDetail(open, 'OWNER', 'owner-1', false)).toBeFalse();
    expect(canSubmitCashDetail(detail('CLOSED'), 'OWNER', 'owner-1', true))
      .toBeFalse();
  });

  it('mantiene la separación entre revisión, aprobación y cierre del owner', () => {
    const submitted = detail('SUBMITTED', 'owner-1');
    const underReview = detail('UNDER_REVIEW', 'owner-1');

    expect(canReviewCashDetail(submitted, 'ADMIN', 'reviewer-1', true))
      .toBeTrue();
    expect(canReviewCashDetail(submitted, 'OWNER', 'owner-1', true))
      .toBeFalse();
    expect(canApproveCashDetail(underReview, 'ADMIN', 'approver-1', true))
      .toBeTrue();
    expect(canApproveCashDetail(underReview, 'OWNER', 'owner-1', true))
      .toBeFalse();
    expect(canCloseCashDetail(submitted, 'OWNER', 'owner-1', true))
      .toBeTrue();
    expect(canCloseCashDetail(submitted, 'ADMIN', 'owner-1', true))
      .toBeFalse();
    expect(canCloseCashDetail(detail('APPROVED'), 'ADMIN', 'approver-1', true))
      .toBeTrue();
  });

  it('filtra cajas y estados permitidos sin depender del componente', () => {
    const registers = [
      register('register-1', 'ACTIVE'),
      register('register-2', 'INACTIVE'),
      register('register-3', 'ARCHIVED')
    ];

    expect(activeCashRegisters(registers).map((item) => item.id))
      .toEqual(['register-1']);
    expect(canAddCashMovement(detail('REOPENED'), true, true, false)).toBeTrue();
    expect(canAddCashMovement(detail('SUBMITTED'), true, true, false)).toBeFalse();
    // En la caja de otro solo se corrige, con el permiso de ajuste formal.
    expect(canAddCashMovement(detail('OPEN'), true, false, false)).toBeFalse();
    expect(canAddCashMovement(detail('OPEN'), true, false, true)).toBeTrue();
    expect(canAddCashMovement(detail('OPEN'), false, true, true)).toBeFalse();
    expect(canReopenCashDetail(detail('REJECTED'), true)).toBeTrue();
    expect(canReopenCashDetail(detail('CANCELLED'), true)).toBeFalse();
  });

  it('detecta cargas, diferencias y evidencia requerida con las reglas vigentes', () => {
    const lines: CashDeclarationLineForm[] = [
      declarationLine({ requiresEvidence: true, declaredAmount: 100 }),
      declarationLine({ method: 'CARD', uploading: true })
    ];

    expect(cashDeclarationUploading(lines)).toBeTrue();
    expect(missingCashDeclarationEvidence(lines)?.method).toBe('CASH');
    lines[0].evidenceUrls.push('evidence-1');
    expect(missingCashDeclarationEvidence(lines)).toBeUndefined();
    expect(latestCashDifference({
      closures: [{ differenceTotal: -25 }]
    })).toBe(-25);
    expect(latestCashDifference(null)).toBe(0);
  });
});

function detail(status: CashSessionStatus, responsibleUserId = 'responsible-1') {
  return { session: { status, responsibleUserId } };
}

function summaryLine(
  code: string,
  expectedAmount: number,
  requiresReference: boolean,
  requiresEvidence: boolean
) {
  return {
    code,
    name: code,
    paymentCount: 1,
    expectedAmount,
    paymentAmount: expectedAmount,
    openingAmount: 0,
    movementAmount: 0,
    custodyAmount: 0,
    requiresReference,
    requiresEvidence,
    requiresBankReconciliation: false
  };
}

function declarationLine(
  overrides: Partial<CashDeclarationLineForm> = {}
): CashDeclarationLineForm {
  return {
    method: 'CASH',
    declaredAmount: 0,
    reference: '',
    evidenceUrls: [],
    requiresReference: false,
    requiresEvidence: false,
    uploading: false,
    denominationLines: [],
    ...overrides
  };
}

function register(
  id: string,
  status: CashRegister['status']
): CashRegister {
  return {
    id,
    branchId: 'branch-1',
    branchName: 'Principal',
    code: id,
    name: id,
    registerType: 'PHYSICAL',
    currency: 'DOP',
    status,
    isDefault: false,
    hasActiveSession: false, hasActiveCashierAssignment: false
  };
}

/**
 * Administración de las cajas.
 *
 * Separa tres cosas que en una operación de caja nunca son la misma:
 * definir la ventanilla, sentar a alguien en ella y entregarle el dinero.
 */
describe('administración de cajas', () => {
  const register = (over: Partial<{
    id: string; branchId: string; status: string;
    isDefault: boolean; name: string; hasActiveCashierAssignment: boolean;
  }> = {}) => ({
    id: 'r1',
    branchId: 'branch-1',
    status: 'ACTIVE',
    isDefault: false,
    hasActiveCashierAssignment: false,
    name: 'Caja 2',
    ...over
  });

  it('solo ofrece cajas activas de la sucursal elegida', () => {
    const registers = [
      register({ id: 'r1' }),
      register({ id: 'r2', status: 'ARCHIVED' }),
      register({ id: 'r3', status: 'INACTIVE' }),
      register({ id: 'r4', branchId: 'branch-2' })
    ];
    expect(assignableRegisters(registers, 'branch-1').map((r) => r.id))
      .toEqual(['r1']);
  });

  it('pone la predeterminada primero', () => {
    const registers = [
      register({ id: 'r1', name: 'Ventanilla B' }),
      register({ id: 'r2', name: 'Ventanilla A', isDefault: true })
    ];
    expect(assignableRegisters(registers, 'branch-1').map((r) => r.id))
      .toEqual(['r2', 'r1']);
  });

  it('no ofrece una caja con asignación activa', () => {
    expect(assignableRegisters([
      register({ id: 'ocupada', hasActiveCashierAssignment: true }),
      register({ id: 'libre' })
    ], 'branch-1').map((item) => item.id)).toEqual(['libre']);
  });

  it('sin sucursal no ofrece ninguna', () => {
    expect(assignableRegisters([register()], '')).toEqual([]);
  });

  it('no pregunta por la caja cuando la sucursal tiene una sola', () => {
    expect(needsRegisterChoice([register()], 'branch-1')).toBeFalse();
    expect(
      needsRegisterChoice([register({ id: 'r1' }), register({ id: 'r2' })], 'branch-1')
    ).toBeTrue();
  });

  it('crear una caja no exige motivo; editarla sí', () => {
    const nueva = createCashRegisterForm('branch-1', 'DOP');
    nueva.code = 'CAJA-02';
    nueva.name = 'Ventanilla 2';
    expect(cashRegisterFormReady(nueva)).toBeTrue();

    const edicion = editCashRegisterForm({
      id: 'r1',
      branchId: 'branch-1',
      code: 'CAJA-02',
      name: 'Ventanilla 2',
      registerType: 'PHYSICAL',
      currency: 'DOP',
      isDefault: false
    });
    expect(cashRegisterFormReady(edicion)).toBeFalse();
    edicion.reason = 'Se renombra por apertura de la segunda ventanilla';
    expect(cashRegisterFormReady(edicion)).toBeTrue();
  });

  it('rechaza códigos, nombres y monedas inválidos', () => {
    const form = createCashRegisterForm('branch-1', 'DOP');
    form.code = 'C';
    form.name = 'Ventanilla';
    expect(cashRegisterFormReady(form)).toBeFalse();
    form.code = 'CAJA-02';
    form.currency = 'DO';
    expect(cashRegisterFormReady(form)).toBeFalse();
  });

  it('la edición conserva la sucursal de origen', () => {
    const edicion = editCashRegisterForm({
      id: 'r1',
      branchId: 'branch-9',
      code: 'CAJA-01',
      name: 'Principal',
      registerType: 'VIRTUAL',
      currency: 'USD',
      isDefault: true
    });
    expect(edicion.branchId).toBe('branch-9');
    expect(edicion.registerId).toBe('r1');
  });

  it('un motivo cancelado equivale a no escribir nada', () => {
    expect(normalizeRegisterReason(null)).toBe('');
    expect(normalizeRegisterReason('   ')).toBe('');
    expect(normalizeRegisterReason('  cierre de ventanilla ')).toBe('cierre de ventanilla');
  });
});

describe('ajuste formal (C-07 / F2)', () => {
  it('se ofrece en caja ajena con permiso; en la propia, solo al propietario', () => {
    expect(canFormalAdjust(true, false, false)).toBeTrue();
    expect(canFormalAdjust(true, true, false)).toBeFalse();
    expect(canFormalAdjust(true, true, true)).toBeTrue();
    expect(canFormalAdjust(false, false, false)).toBeFalse();
    expect(canFormalAdjust(false, true, true)).toBeFalse();
  });
});
