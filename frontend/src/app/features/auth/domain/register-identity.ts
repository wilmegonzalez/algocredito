/**
 * Identidad del titular al crear la cuenta.
 *
 * Quien contrata es una persona física (cédula) o una empresa (RNC). El
 * tipo decide qué se pide, y el documento se manda normalizado a dígitos
 * para que «001-1234567-8» y «00112345678» sean el mismo. Los mensajes dicen
 * qué falta y para quién; la validez del verificador la confirma el servidor.
 */
export type CustomerType = 'PERSON' | 'COMPANY';
export type DocumentType = 'CEDULA' | 'RNC';

export interface RegisterIdentityForm {
  customerType: CustomerType | '';
  firstName: string;
  lastName: string;
  legalName: string;
  tradeName: string;
  documentNumber: string;
  phone: string;
}

export function emptyRegisterIdentity(): RegisterIdentityForm {
  return { customerType: '', firstName: '', lastName: '', legalName: '', tradeName: '', documentNumber: '', phone: '' };
}

export const CUSTOMER_TYPE_OPTIONS: ReadonlyArray<{ value: CustomerType; label: string; hint: string }> = [
  { value: 'PERSON', label: 'Persona física', hint: 'La suscripción queda a tu nombre y con tu cédula, incluso si pagas en representación de una institución.' },
  { value: 'COMPANY', label: 'Empresa', hint: 'Una sociedad u organización. Se identifica con su RNC.' }
];

export function documentTypeFor(customerType: CustomerType | ''): DocumentType | '' {
  return customerType === 'PERSON' ? 'CEDULA' : customerType === 'COMPANY' ? 'RNC' : '';
}

export function normalizeDocumentNumber(value: string): string {
  return value.replace(/\D/g, '');
}

/** Errores por campo, en palabras del negocio. Vacío si todo está. */
export function registerIdentityErrors(form: RegisterIdentityForm): Record<string, string> {
  const errors: Record<string, string> = {};
  const digits = normalizeDocumentNumber(form.documentNumber);
  if (!form.customerType) {
    errors['customerType'] = 'Selecciona el tipo de cliente.';
    return errors;
  }
  if (form.customerType === 'PERSON') {
    if (!form.firstName.trim()) errors['firstName'] = 'El nombre es obligatorio para una persona física.';
    if (!form.lastName.trim()) errors['lastName'] = 'Los apellidos son obligatorios para una persona física.';
    if (!digits) errors['documentNumber'] = 'La cédula es obligatoria para una persona física.';
    else if (digits.length !== 11) errors['documentNumber'] = 'La cédula tiene 11 dígitos (000-0000000-0).';
  } else {
    if (!form.legalName.trim()) errors['legalName'] = 'La razón social es obligatoria para una empresa.';
    if (!digits) errors['documentNumber'] = 'El RNC es obligatorio para una empresa.';
    else if (digits.length !== 9) errors['documentNumber'] = 'El RNC tiene 9 dígitos (000-00000-0).';
  }
  return errors;
}

/** Lo que viaja al servidor: tipo, documento normalizado y los nombres del tipo elegido. */
export function registerIdentityPayload(form: RegisterIdentityForm): Record<string, string> {
  const payload: Record<string, string> = {
    customerType: form.customerType,
    documentType: documentTypeFor(form.customerType),
    documentNumber: normalizeDocumentNumber(form.documentNumber)
  };
  if (form.customerType === 'PERSON') {
    payload['firstName'] = form.firstName.trim();
    payload['lastName'] = form.lastName.trim();
  } else {
    payload['legalName'] = form.legalName.trim();
    if (form.tradeName.trim()) payload['tradeName'] = form.tradeName.trim();
  }
  if (form.phone.trim()) payload['phone'] = form.phone.trim();
  return payload;
}

/** Nombre con el que se presenta la cuenta en la confirmación. */
export function registerDisplayName(form: RegisterIdentityForm): string {
  return form.customerType === 'PERSON'
    ? `${form.firstName.trim()} ${form.lastName.trim()}`.trim()
    : (form.tradeName.trim() || form.legalName.trim());
}
