import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { config } from '../../core/config/environment.js';

/**
 * A qué servidores puede conectarse el correo de una empresa.
 *
 * La dirección la escribe un usuario de la empresa y la conexión sale del
 * servidor de AlgoCrédito: sin este control, ese campo serviría para sondear
 * la red interna o el servicio de metadatos de la nube (SSRF).
 *
 * En producción se rechazan direcciones internas y puertos que no son de correo.
 * Una instalación propia con servidor interno lo declara en
 * `SMTP_ALLOWED_PRIVATE_HOSTS`, separado por comas. Se valida también lo que
 * resuelve el DNS, y la conexión usa esa misma dirección para que no cambie
 * entre validar y conectar.
 */
export class SmtpTargetRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmtpTargetRefused';
  }
}

const MAIL_PORTS = new Set([25, 465, 587, 2525]);
const REFUSED = 'Ese servidor de correo no está permitido: usa la dirección pública de tu proveedor.';

const internal = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]
] as const) internal.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]] as const) {
  internal.addSubnet(network, prefix, 'ipv6');
}

export function isInternalAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const value = mapped ?? address;
  const family = isIP(value);
  if (!family) return true;
  return internal.check(value, family === 4 ? 'ipv4' : 'ipv6');
}

const INTERNAL_NAME = /(^localhost$)|(\.localhost$)|(\.local$)|(\.internal$)|(\.intranet$)|(\.lan$)|(\.home$)|(\.corp$)/i;

export interface SmtpTargetOptions {
  production?: boolean;
  allowedPrivateHosts?: string[];
  /** false: solo la validación de forma, al guardar. */
  dns?: boolean;
  resolver?: (host: string) => Promise<string[]>;
}

const systemResolver = async (host: string) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

function allowedPrivateHosts(): string[] {
  return (process.env.SMTP_ALLOWED_PRIVATE_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
}

/** Devuelve la dirección a la que conectar, o `undefined` si la decide el sistema. */
export async function resolveSmtpTarget(
  host: string,
  port: number,
  options: SmtpTargetOptions = {}
): Promise<string | undefined> {
  const production = options.production ?? config.NODE_ENV === 'production';
  if (!production) return undefined;
  const name = host.trim().toLowerCase();
  if ((options.allowedPrivateHosts ?? allowedPrivateHosts()).includes(name)) return undefined;
  if (!MAIL_PORTS.has(port)) {
    throw new SmtpTargetRefused('Ese puerto no es de correo. Usa 587 o 465, los habituales de tu proveedor.');
  }
  if (isIP(name) ? isInternalAddress(name) : INTERNAL_NAME.test(name) || !name.includes('.')) {
    throw new SmtpTargetRefused(REFUSED);
  }
  if (options.dns === false) return undefined;
  if (isIP(name)) return name;
  let addresses: string[];
  try {
    addresses = await (options.resolver ?? systemResolver)(name);
  } catch {
    throw new SmtpTargetRefused('No encontramos ese servidor de correo. Revisa que el nombre esté bien escrito.');
  }
  if (!addresses.length || addresses.some(isInternalAddress)) throw new SmtpTargetRefused(REFUSED);
  return addresses[0];
}
