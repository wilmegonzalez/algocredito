import type { ListEntry, SourceCode } from './screening-sources.js';

const latin: Record<string, string> = Object.fromEntries([
  ...[...'абвгдежзийклмнопрстуфхцчшщъыьэюя'].map((letter, i) => [letter, 'a b v g d e zh z i i k l m n o p r s t u f kh ts ch sh shch - y - e yu ya'.split(' ')[i]!]),
  ...[...'αβγδεζηθικλμνξοπρσςτυφχψω'].map((letter, i) => [letter, 'a v g d e z i th i k l m n x o p r s s t y f ch ps o'.split(' ')[i]!])
]);

function normalize(value: string, transliterate = false) {
  const plain = value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  return (transliterate ? [...plain].map((character) => latin[character] ?? character).join('') : plain)
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/ +/).sort().join(' ');
}
const docKey = (value: string) => normalize(value).replaceAll(' ', '');

function trigrams(value: string) {
  return new Set(Array.from({ length: Math.max(0, value.length - 2) }, (_, i) => value.slice(i, i + 3)));
}

function alike(a: Set<string>, b: Set<string>) {
  let common = 0;
  for (const item of a) if (b.has(item)) common++;
  return (2 * common) / (a.size + b.size) >= 0.67;
}

function dateKey(value: string): string | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (iso) return value;
  const textual = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(value);
  if (!textual) return;
  const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(textual[2]!.toLowerCase()) + 1;
  if (month) return `${textual[3]}-${String(month).padStart(2, '0')}-${textual[1]!.padStart(2, '0')}`;
}

export type ScreeningSubject = { name: string; document: string | null; country: string | null; dob: string | null };
export type Candidate = { source: SourceCode; version: string; reference: string; name: string; signals: string[] };

export function prepareEntry(entry: ListEntry) {
  return { entry, names: entry.names.map((name) => {
    const key = normalize(name, true);
    return { name, exact: normalize(name), key, grams: trigrams(key) };
  }), documents: new Set(entry.documents.map(docKey).filter((key) => key.length >= 5)),
  dates: new Set(entry.dates.map(dateKey).filter(Boolean)) };
}

export function screeningCandidates(subject: ScreeningSubject, sources: {
  source: SourceCode; version: string; entries: ReturnType<typeof prepareEntry>[];
}[], maximum = 100): { items: Candidate[]; truncated: boolean } {
  const exact = normalize(subject.name);
  const name = normalize(subject.name, true);
  const grams = trigrams(name);
  const document = subject.document ? docKey(subject.document) : '';
  const country = subject.country?.toUpperCase();
  const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const countryName = country && /^[A-Z]{2}$/.test(country) ? regionNames.of(country) : null;
  const items: Candidate[] = [];
  for (const source of sources) {
    for (const { entry, names, documents, dates } of source.entries) {
      const documentMatch = document.length >= 5 && documents.has(document);
      const nameMatch = names.find((candidate) => candidate.exact === exact)
        ?? names.find((candidate) => candidate.key === name)
        ?? names.find((candidate) => name.length >= 8 && candidate.key.length >= 8 && alike(grams, candidate.grams));
      if (!documentMatch && !nameMatch) continue;
      if (items.length === maximum) return { items, truncated: true };
      const signals = [];
      if (nameMatch) signals.push(nameMatch.exact === exact ? 'EXACT_NAME' : nameMatch.key === name ? 'TRANSLITERATION' : 'SIMILAR_NAME');
      if (documentMatch) signals.push('DOCUMENT');
      if (country && entry.countries.some((value) => value.toUpperCase() === country || value.toLowerCase() === countryName?.toLowerCase())) signals.push('NATIONALITY');
      if (subject.dob && dates.has(subject.dob)) signals.push('DOB');
      items.push({ source: source.source, version: source.version, reference: entry.id, name: nameMatch?.name ?? entry.names[0]!, signals });
    }
  }
  return { items, truncated: false };
}
