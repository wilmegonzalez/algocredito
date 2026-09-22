import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';

export function isPortfolioSettingsReasonValid(reason: string): boolean {
  return reason.trim().length >= REASON_MIN_LENGTH;
}
