import { evidenceCapability } from '../institution-evidence/channel.js';
import { platformMailAvailable } from '../shared/platform-mail.js';

/** Disponibilidad técnica; nunca concede permisos ni amplía facultades legales. */
export async function adminFeatures() {
  const evidence = await evidenceCapability();
  return { passwordRecovery: platformMailAvailable(), institutionDocuments: evidence, institutionApproval: evidence };
}
