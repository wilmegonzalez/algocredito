import { SaxesParser } from 'saxes';

export const screeningSources = {
  'OFAC-SDN': 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML',
  'OFAC-NON-SDN': 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/CONSOLIDATED.XML',
  UN: 'https://scsanctions.un.org/resources/xml/en/consolidated.xml',
  EU: 'https://webgate.ec.europa.eu/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content'
} as const;
export type SourceCode = keyof typeof screeningSources;

export type ListEntry = {
  id: string;
  names: string[];
  documents: string[];
  countries: string[];
  dates: string[];
};

const roots = {
  'OFAC-SDN': 'sdnList',
  'OFAC-NON-SDN': 'sdnList',
  UN: 'CONSOLIDATED_LIST',
  EU: 'export'
};
const ofacNamespace = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/XML';
const maximumBytes = 64 * 1024 * 1024;

const publicationStore = 'https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com';
const xmlMediaType = /^(?:application|text)\/(?:[a-z\d.+-]+\+)?xml(?:\s*;|$)/i;

export function screeningRedirect(code: SourceCode, location: string) {
  const file = code === 'OFAC-SDN' ? 'SDN.XML' : code === 'OFAC-NON-SDN' ? 'CONSOLIDATED.XML' : null;
  try {
    const url = new URL(location);
    if (url.username || url.password) return;
    if (code === 'UN' && url.origin === 'https://unsolprodfiles.blob.core.windows.net'
      && url.pathname === '/publiclegacyxmlfiles/EN/consolidatedLegacyByPRN.xml') return url;
    if (!file) return;
    const segments = url.pathname.split('/');
    if (url.origin === publicationStore && segments.length === 6
      && segments[1] === 'Published' && /^[a-f0-9-]{36}$/.test(segments[2]!)
      && /^\d{4}-\d{2}-\d{2}$/.test(segments[3]!) && /^[a-f0-9-]{36}$/.test(segments[4]!)
      && segments[5] === file) return url;
  } catch { return undefined; }
}

export async function fetchScreeningList(code: SourceCode, url: URL, signal: AbortSignal): Promise<Uint8Array> {
  const options = { signal, redirect: 'manual', credentials: 'omit', headers: {accept:'application/xml,text/xml'} } as const;
  let response = await fetch(url, options);
  if (response.status === 302 || response.status === 307) {
    const destination = screeningRedirect(code, response.headers.get('location') ?? '');
    await response.body?.cancel();
    if (!destination) throw new Error('SOURCE_REDIRECT_INVALID');
    response = await fetch(destination, options);
  }
  if (!response.ok || !response.body || !xmlMediaType.test(response.headers.get('content-type') ?? '') || Number(response.headers.get('content-length')) > maximumBytes) {
    await response.body?.cancel();
    throw new Error('SOURCE_RESPONSE_INVALID');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximumBytes) throw new Error('SOURCE_TOO_LARGE');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export function parseScreeningList(code: SourceCode, bytes: Uint8Array): ListEntry[] {
  if (bytes.length > maximumBytes) throw new Error('SOURCE_TOO_LARGE');
  const ofac = code.startsWith('OFAC');
  const parser = new SaxesParser({ xmlns: true });
  const levels: { name: string; value: string; parts: string[] }[] = [];
  const entries = new Map<string, ListEntry>();
  let entry: ListEntry | undefined;
  let declaredCount: number | undefined;
  const invalid = () => { throw new Error('SOURCE_XML_INVALID'); };
  const add = (list: string[], value: string) => {
    const clean = value.trim();
    if (clean.length > 500 || list.length >= 256) invalid();
    if (clean && !list.includes(clean)) list.push(clean);
  };
  parser.on('doctype', invalid);
  parser.on('opentag', ({ local, uri, attributes }) => {
    const parent = levels.at(-1)?.name;
    if (levels.length >= 32 || (!parent && (local !== roots[code] || (ofac && uri !== ofacNamespace)))) invalid();
    levels.push({ name: local, value: '', parts: [] });
    const attribute = (key: string) => attributes[key]?.value ?? '';
    if ((ofac && local === 'sdnEntry' && parent === roots[code])
      || (code === 'UN' && ['INDIVIDUAL', 'ENTITY'].includes(local) && ['INDIVIDUALS', 'ENTITIES'].includes(parent ?? ''))
      || (code === 'EU' && local === 'sanctionEntity' && parent === roots[code])) {
      entry = { id: attribute('euReferenceNumber'), names: [], documents: [], countries: [], dates: [] };
    }
    if (entry && code === 'EU' && parent === 'sanctionEntity') {
      if (local === 'nameAlias') add(entry.names, attribute('wholeName') || ['firstName', 'middleName', 'lastName'].map(attribute).filter(Boolean).join(' '));
      if (local === 'identification') add(entry.documents, attribute('number'));
      if (local === 'citizenship') add(entry.countries, attribute('countryIso2Code'));
      if (local === 'birthdate') add(entry.dates, attribute('birthdate'));
    }
  });
  const onText = (value: string) => {
    const node = levels.at(-1);
    if (node) {
      node.value += value;
      if (node.value.length > 1_000_000) invalid();
    }
  };
  parser.on('text', onText);
  parser.on('cdata', onText);
  parser.on('closetag', () => {
    const node = levels.pop()!;
    const parent = levels.at(-1);
    const value = node.value.trim();
    if (ofac && node.name === 'Record_Count') declaredCount = Number(value);
    if (!entry) return;
    if (ofac) {
      if (node.name === 'uid' && parent?.name === 'sdnEntry') entry.id = value;
      if (['firstName', 'lastName'].includes(node.name) && parent && ['aka', 'sdnEntry'].includes(parent.name) && value) parent.parts.push(value);
      if (['aka', 'sdnEntry'].includes(node.name)) add(entry.names, node.parts.join(' '));
      if (parent?.name === 'id' && node.name === 'idNumber') add(entry.documents, value);
      if (parent?.name === 'nationality' && node.name === 'country') add(entry.countries, value);
      if (node.name === 'dateOfBirth') add(entry.dates, value);
    }
    if (code === 'UN') {
      if (node.name === 'DATAID') entry.id = value;
      if (['FIRST_NAME', 'SECOND_NAME', 'THIRD_NAME', 'FOURTH_NAME'].includes(node.name) && value) parent?.parts.push(value);
      if (['ALIAS_NAME', 'NAME_ORIGINAL_SCRIPT'].includes(node.name)) add(entry.names, value);
      if (node.name === 'NUMBER') add(entry.documents, value);
      if (parent?.name === 'NATIONALITY' && node.name === 'VALUE') add(entry.countries, value);
      if (parent?.name === 'INDIVIDUAL_DATE_OF_BIRTH' && node.name === 'DATE') add(entry.dates, value);
    }
    if ((ofac && node.name === 'sdnEntry') || (code === 'UN' && ['INDIVIDUAL', 'ENTITY'].includes(node.name))
      || (code === 'EU' && node.name === 'sanctionEntity')) {
      add(entry.names, node.parts.join(' '));
      if (!entry.id || entry.id.length > 100 || !entry.names.length || entries.has(entry.id) || entries.size >= 100_000) invalid();
      entries.set(entry.id, entry);
      entry = undefined;
    }
  });
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close();
  if (entries.size === 0 || (ofac && declaredCount !== entries.size)) invalid();
  return [...entries.values()];
}
