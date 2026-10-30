import { platformMailAvailable } from '../shared/platform-mail.js';

/** Disponibilidad técnica; nunca concede permisos ni amplía facultades legales. */
export function adminFeatures() {
  return { passwordRecovery: platformMailAvailable(), institutionDocuments: false, institutionApproval: false };
}
