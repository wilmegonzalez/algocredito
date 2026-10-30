import {dateTimeText} from '../../shared/zod-compat.js';
import { z } from 'zod';
export const steps = ['WELCOME', 'COMPANY', 'BRANCHES', 'TEAM', 'SETTINGS', 'SUMMARY'] as const;
export type OnboardingStep = typeof steps[number];
const stepSchema = z.enum(steps);
export const progressSchema = z.object({
  version: z.literal(1), revision: z.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1000000000), step: stepSchema,
  reviewed: z.array(stepSchema).max(6), skipped: z.array(z.enum(['TEAM', 'SETTINGS'])).max(2),
  completedAt: dateTimeText().nullable()
}).strict();
export type OnboardingProgress = z.infer<typeof progressSchema>;
export const commandSchema = z.object({
  action: z.enum(['START', 'GO', 'NEXT', 'SKIP', 'COMPLETE']),
  step: stepSchema.optional(), revision: z.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(1000000000)
}).strict();
export type OnboardingCommand = z.infer<typeof commandSchema>;
export interface OnboardingFacts {
  operatorSetupReady?: boolean;
  name: string;
  legalName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  address: string | null;
  taxId: string | null;
  mainBranchName: string | null;
  activeBranches: number;
  activeMembers: number;
  activeOwners: number;
  roles: number;
}
export const initialProgress = (): OnboardingProgress => ({ version: 1, revision: 0, step: 'WELCOME', reviewed: [], skipped: [], completedAt: null });
const present = (value: string | null) => Boolean(value?.trim());
export function requirements(facts: OnboardingFacts) {
  return {
    company: facts.operatorSetupReady!==false && present(facts.name) && present(facts.legalName) && present(facts.address) && present(facts.contactEmail) && present(facts.contactPhone),
    branches: present(facts.mainBranchName), team: facts.activeOwners > 0 && facts.activeMembers > 0 && facts.roles > 0
  };
}
function reject(code: string, message: string): never { throw Object.assign(new Error(message), { status: 409, code }); }
export function advanceProgress(state: OnboardingProgress, command: OnboardingCommand, facts: OnboardingFacts): OnboardingProgress {
  if(state.completedAt || command.action === 'START')
    return state;
  const index = command.step ? steps.indexOf(command.step) : -1;
  const nextStep = steps[index + 1];
  // An identical retry acknowledges the saved result; it never advances twice.
  if((command.action === 'NEXT' && command.step && state.reviewed.includes(command.step) && state.step === nextStep)
    || (command.action === 'SKIP' && command.step && state.skipped.some(step => step === command.step) && state.step === nextStep)
    || (command.action === 'GO' && state.step === command.step))
    return state;
  if(command.revision !== state.revision)
    reject('ONBOARDING_CONFLICT', 'La configuración se actualizó en otra ventana. Vuelve a consultarla.');
  const result = { ...state, reviewed: [...state.reviewed], skipped: [...state.skipped], revision: state.revision + 1 };
  if(command.action === 'GO') {
    if(!command.step)
      reject('ONBOARDING_STEP_REQUIRED', 'Selecciona un paso.');
    result.step = command.step;
    return result;
  }
  const ready = requirements(facts);
  if(facts.operatorSetupReady===false&&(command.action==='COMPLETE'||command.action==='NEXT'&&command.step==='COMPANY'))
    reject('ONBOARDING_OPERATOR_SETUP_REQUIRED','Revisa la institución operadora y los requisitos pendientes antes de continuar. No necesitas habilitar ahorro para utilizar préstamos.');
  if(command.action === 'COMPLETE') {
    if(!['WELCOME', 'COMPANY', 'BRANCHES'].every(step => state.reviewed.includes(step as OnboardingStep))
      || !ready.company || !ready.branches || !ready.team)
      reject('ONBOARDING_INCOMPLETE', 'Revisa los datos obligatorios de empresa, sucursal y propietario.');
    if(!(['TEAM', 'SETTINGS'] as const).every(step => state.reviewed.includes(step) || state.skipped.includes(step)))
      reject('ONBOARDING_INCOMPLETE', 'Revisa u omite los pasos opcionales antes de finalizar.');
    result.step = 'SUMMARY';
    result.completedAt = new Date().toISOString();
    return result;
  }
  if(!command.step || command.step !== state.step || !nextStep)
    reject('ONBOARDING_STEP_REQUIRED', 'Vuelve al paso actual para continuar.');
  if(command.action === 'SKIP') {
    if(command.step !== 'TEAM' && command.step !== 'SETTINGS')
      reject('ONBOARDING_REQUIRED_STEP', 'Solo puedes omitir un paso opcional.');
    if(!result.skipped.includes(command.step))
      result.skipped.push(command.step);
  }
  else {
    if((command.step === 'COMPANY' && !ready.company) || (command.step === 'BRANCHES' && !ready.branches))
      reject('ONBOARDING_INCOMPLETE', 'Completa los datos obligatorios en la pantalla de configuración y vuelve al asistente.');
    result.reviewed = [...new Set([...result.reviewed, command.step])];
    result.skipped = result.skipped.filter(step => step !== command.step);
  }
  result.step = nextStep;
  return result;
}
