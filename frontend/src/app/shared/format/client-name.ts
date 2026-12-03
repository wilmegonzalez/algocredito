import { Pipe, type PipeTransform } from '@angular/core';

/**
 * Nombre visible de un cliente (K0). Único lugar del frontend que lo compone,
 * como `client-display-name.ts` en el backend. Persona: nombre y apellido sin
 * espacios sobrantes. Empresa (K1): su razón social (`legalName`).
 * Acepta las variantes de las respuestas (`firstName`, `holderFirstName`,
 * `clientFirstName`) para no cambiar los contratos HTTP.
 */
export interface ClientNameSource {
  legalName?: string | null;
  firstName?: string | null; lastName?: string | null;
  holderFirstName?: string | null; holderLastName?: string | null;
  clientFirstName?: string | null; clientLastName?: string | null;
}

export function clientDisplayName(source: ClientNameSource | null | undefined): string {
  if (!source) return '';
  if (typeof source.legalName === 'string' && source.legalName.trim()) return source.legalName.trim();
  const first = source.firstName ?? source.holderFirstName ?? source.clientFirstName;
  const last = source.lastName ?? source.holderLastName ?? source.clientLastName;
  return [first, last].map((part) => (typeof part === 'string' ? part.trim() : '')).filter(Boolean).join(' ');
}

/**
 * Iniciales del avatar: persona, inicial del nombre y del apellido; empresa,
 * de las dos primeras palabras de su razón social.
 */
export function clientInitials(source: (ClientNameSource & { partyType?: string | null }) | null | undefined): string {
  if (!source) return '';
  const words = source.partyType === 'COMPANY'
    ? clientDisplayName(source).split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word))
    : [source.firstName ?? '', source.lastName ?? ''];
  return words.slice(0, 2).map((word) => [...word.trim()][0] ?? '').join('').toUpperCase();
}

/** `{{ client | clientName }}` en las plantillas. */
@Pipe({ name: 'clientName', standalone: true, pure: true })
export class ClientNamePipe implements PipeTransform {
  transform(source: ClientNameSource | null | undefined): string {
    return clientDisplayName(source);
  }
}
