import { isIP } from 'node:net';

/**
 * Lista de redes permitidas del panel administrativo (ADMIN_ALLOWED_CIDRS).
 *
 * Solo IPv4/IPv6 literales en notación CIDR; nunca nombres de host. Una
 * entrada inválida rechaza la lista entera: un error tipográfico no puede
 * convertirse en una red abierta. Las direcciones IPv4 mapeadas en IPv6
 * (::ffff:a.b.c.d) se comparan como IPv4.
 */
export interface AdminCidr {
  readonly text: string;
  readonly family: 4 | 6;
  readonly network: bigint;
  readonly prefix: number;
}

export class AdminCidrError extends Error {
  constructor(readonly entry: string, reason: string) {
    super(`ADMIN_ALLOWED_CIDRS inválido (${entry.slice(0, 64)}): ${reason}`);
  }
}

function ipv4ToBigInt(address: string): bigint {
  const parts = address.split('.');
  if (parts.length !== 4) throw new Error('IPv4 inválida');
  let value = 0n;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) throw new Error('IPv4 inválida');
    const octet = Number(part);
    if (octet > 255) throw new Error('IPv4 inválida');
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function ipv6ToBigInt(address: string): bigint {
  let text = address.toLowerCase();
  if (text.includes('%')) throw new Error('IPv6 con zona no admitida');
  let tail: bigint[] = [];
  const dotted = /:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const v4 = ipv4ToBigInt(dotted[1]!);
    tail = [(v4 >> 16n) & 0xffffn, v4 & 0xffffn];
    text = text.slice(0, -dotted[1]!.length) + '0:0';
  }
  const halves = text.split('::');
  if (halves.length > 2) throw new Error('IPv6 inválida');
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) throw new Error('IPv6 inválida');
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (groups.length !== 8) throw new Error('IPv6 inválida');
  let value = 0n;
  groups.forEach((group, index) => {
    if (!/^[0-9a-f]{1,4}$/.test(group)) throw new Error('IPv6 inválida');
    let part = BigInt(parseInt(group, 16));
    if (tail.length && index >= 6) part = tail[index - 6]!;
    value = (value << 16n) | part;
  });
  return value;
}

/** Dirección normalizada: IPv4 mapeada en IPv6 se trata como IPv4. */
export function parseAddress(raw: string): { family: 4 | 6; value: bigint } | null {
  const address = raw.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  try {
    if (mapped) return { family: 4, value: ipv4ToBigInt(mapped[1]!) };
    const family = isIP(address);
    if (family === 4) return { family: 4, value: ipv4ToBigInt(address) };
    if (family === 6) return { family: 6, value: ipv6ToBigInt(address) };
  } catch {
    return null;
  }
  return null;
}

export function parseCidr(entry: string): AdminCidr {
  const text = entry.trim();
  const match = /^([0-9A-Fa-f:.]+)\/(\d{1,3})$/.exec(text);
  if (!match) throw new AdminCidrError(entry, 'se espera dirección/prefijo');
  const address = parseAddress(match[1]!);
  if (!address || match[1]!.toLowerCase().startsWith('::ffff:')) {
    throw new AdminCidrError(entry, 'dirección IP no válida');
  }
  const prefix = Number(match[2]);
  const bits = address.family === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits || String(prefix) !== match[2]) {
    throw new AdminCidrError(entry, 'prefijo fuera de rango');
  }
  const hostBits = BigInt(bits - prefix);
  const mask = ((1n << BigInt(bits)) - 1n) ^ ((1n << hostBits) - 1n);
  if ((address.value & mask) !== address.value) {
    throw new AdminCidrError(entry, 'la dirección tiene bits de host; usa la dirección de red');
  }
  return { text, family: address.family, network: address.value, prefix };
}

/**
 * Interpreta la lista separada por comas o espacios. Vacía o con cualquier
 * entrada inválida: error. Un /0 se rechaza salvo que se pida expresamente:
 * abrir el panel a todo Internet no puede ser un valor por omisión.
 */
export function parseCidrList(value: string, options: { allowAnyNetwork?: boolean } = {}): AdminCidr[] {
  const entries = value.split(/[\s,]+/).map((entry) => entry.trim()).filter(Boolean);
  if (!entries.length) throw new AdminCidrError('', 'la lista está vacía');
  if (entries.length > 256) throw new AdminCidrError('', 'demasiadas entradas (máximo 256)');
  const parsed = entries.map(parseCidr);
  if (!options.allowAnyNetwork && parsed.some((cidr) => cidr.prefix === 0)) {
    throw new AdminCidrError('/0', 'una red universal no está permitida');
  }
  const unique = new Map<string, AdminCidr>();
  for (const cidr of parsed) unique.set(`${cidr.family}:${cidr.network}/${cidr.prefix}`, cidr);
  return [...unique.values()];
}

export function addressAllowed(address: string | undefined | null, cidrs: readonly AdminCidr[]): boolean {
  if (!address) return false;
  const parsed = parseAddress(address);
  if (!parsed) return false;
  return cidrs.some((cidr) => {
    if (cidr.family !== parsed.family) return false;
    const bits = cidr.family === 4 ? 32 : 128;
    const hostBits = BigInt(bits - cidr.prefix);
    return (parsed.value >> hostBits) === (cidr.network >> hostBits);
  });
}

export function isLoopbackAddress(address: string): boolean {
  const parsed = parseAddress(address);
  if (!parsed) return false;
  return parsed.family === 4 ? (parsed.value >> 24n) === 127n : parsed.value === 1n;
}

/**
 * Dirección del cliente. Nunca se lee X-Forwarded-For. Solo cuando el par TCP
 * es exactamente el proxy de confianza configurado (Nginx en loopback) se usa
 * X-Real-IP, que ese Nginx sobrescribe con $remote_addr; desde cualquier otro
 * origen la cabecera se ignora.
 */
export function clientAddress(
  socketAddress: string | undefined,
  realIpHeader: string | undefined,
  trustedProxy: string | null
): string | null {
  if (!socketAddress) return null;
  if (trustedProxy && realIpHeader) {
    const peer = parseAddress(socketAddress);
    const proxy = parseAddress(trustedProxy);
    if (peer && proxy && peer.family === proxy.family && peer.value === proxy.value) {
      const forwarded = realIpHeader.trim();
      return parseAddress(forwarded) ? forwarded : null;
    }
  }
  return socketAddress;
}
