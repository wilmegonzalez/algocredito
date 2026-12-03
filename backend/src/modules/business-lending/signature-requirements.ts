/**
 * K4-A · regla de firmas para un acto de una empresa. Pura: recibe los poderes y las firmas registradas
 * y dice si el modo de firma se cumple. Una firma registrada documenta que se presentó; su validez
 * jurídica no la acredita el sistema. La usará K4-B al formalizar; hoy no habilita nada.
 */
export type SignaturePower = {
  powerId: string; relationshipId: string; effective: boolean; acts: readonly string[];
  signatureMode: 'INDIVIDUAL' | 'JOINT'; requiredSignatures: number;
};
export type RecordedSignature = { powerId: string; relationshipId: string; contractVersion: number };

export function signatureRequirement(act: string, contractVersion: number, powers: SignaturePower[], signatures: RecordedSignature[]) {
  const byPower = new Map(powers.map((p) => [p.powerId, p]));
  const reasons: string[] = [];
  const valid: { signature: RecordedSignature; power: SignaturePower }[] = [];
  for (const signature of signatures) {
    const power = byPower.get(signature.powerId);
    if (signature.contractVersion !== contractVersion) { reasons.push('SIGNATURE_OTHER_VERSION'); continue; }
    if (!power || power.relationshipId !== signature.relationshipId) { reasons.push('SIGNATURE_POWER_MISMATCH'); continue; }
    if (!power.effective) { reasons.push('SIGNATURE_POWER_NOT_EFFECTIVE'); continue; }
    if (!power.acts.includes(act)) { reasons.push('SIGNATURE_POWER_ACT_NOT_COVERED'); continue; }
    if (valid.some((v) => v.signature.relationshipId === signature.relationshipId)) { reasons.push('SIGNATURE_DUPLICATE_SIGNER'); continue; }
    valid.push({ signature, power });
  }
  if (valid.some((v) => v.power.signatureMode === 'INDIVIDUAL')) {
    return { satisfied: true, mode: 'INDIVIDUAL' as const, signers: valid.length, required: 1, reasons };
  }
  const joint = valid.filter((v) => v.power.signatureMode === 'JOINT');
  // Cada firmante mancomunado exige el número de firmas de su propio poder.
  const required = joint.length ? Math.max(...joint.map((v) => v.power.requiredSignatures)) : 1;
  const satisfied = joint.length > 0 && joint.length >= required;
  if (!satisfied) reasons.push(joint.length ? 'SIGNATURE_JOINT_INCOMPLETE' : 'SIGNATURE_MISSING');
  return { satisfied, mode: joint.length ? 'JOINT' as const : null, signers: joint.length, required, reasons };
}
