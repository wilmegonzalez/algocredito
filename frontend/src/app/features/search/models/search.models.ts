export type GlobalSearchType = 'CLIENT' | 'LOAN' | 'PAYMENT' | 'USER' | 'OPERATION';

/** Acción rápida ya autorizada por el servidor: si llega, se puede pulsar. */
export interface GlobalSearchAction {
  code: string;
  label: string;
  url: string;
}

export interface GlobalSearchItem {
  id: string;
  type: GlobalSearchType;
  title: string;
  subtitle: string;
  status?: string | null;
  limited?: boolean;
  /** Subtipo legible: «Solicitud», «Recibo», «Jornada», «Cajero»… */
  kind?: string | null;
  url: string;
  actions: GlobalSearchAction[];
}

export interface GlobalSearchResponse {
  query: string;
  page: number;
  limit: number;
  groups: Array<{
    type: GlobalSearchType;
    label: string;
    items: GlobalSearchItem[];
    total: number;
    hasMore: boolean;
  }>;
}

export type ClientLookupType = 'CODE' | 'CEDULA' | 'RNC' | 'LOAN' | 'ACCOUNT' | 'NAME';
export type ClientLookupPurpose = 'FIND' | 'OPEN_SAVINGS' | 'CREATE_LOAN' | 'CASH_PAYMENT' | 'COLLECTION_ACTION';

export interface ClientLookupItem {
  name: string;
  code: string | null;
  id?: string;
  loanId?: string;
  loanNumber?: string;
}
