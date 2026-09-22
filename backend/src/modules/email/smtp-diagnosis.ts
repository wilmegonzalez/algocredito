/*
 * Qué decirle a quien configura el correo cuando la prueba falla.
 *
 * «No se pudo conectar con el servidor. Verifica el host y el puerto» es
 * verdad y no sirve para nada: no distingue un nombre mal escrito de un puerto
 * cerrado, de una red que bloquea la salida o de un certificado vencido. Cada
 * uno se arregla en un sitio distinto, y sin saber cuál es, lo único que queda
 * es probar combinaciones a ciegas.
 *
 * Nada de lo que se dice aquí es información interna: habla de la dirección y
 * el puerto que la propia empresa escribió, nunca del usuario, la contraseña
 * ni de la respuesta cruda del servidor.
 */

/** Puertos de correo y cómo se cifran. */
const TLS_DIRECTO = 465;
const STARTTLS = [587, 25, 2525];

export interface SmtpPortAdvice {
  /** Si la combinación puerto/cifrado no puede funcionar. */
  mismatch: boolean;
  message: string;
}

/**
 * Revisa el puerto contra la casilla de cifrado **antes** de marcar.
 *
 * Es el fallo más común y el más desconcertante: el 465 habla TLS desde el
 * primer byte, así que conectarse en claro deja la conexión esperando un
 * saludo que nunca llega, y tras quince segundos aparece «no se pudo
 * conectar». El puerto está bien y el host está bien; lo que está mal es la
 * casilla. Decirlo al instante ahorra esa espera y esa pista falsa.
 */
export function smtpPortAdvice(port: number, secure: boolean): SmtpPortAdvice {
  if (port === TLS_DIRECTO && !secure) {
    return {
      mismatch: true,
      message: 'El puerto 465 usa conexión cifrada desde el inicio. Marca '
        + '«Conexión cifrada desde inicio» o cambia al puerto 587.'
    };
  }
  if (STARTTLS.includes(port) && secure) {
    return {
      mismatch: true,
      message: `El puerto ${port} empieza sin cifrar y se asegura con STARTTLS. `
        + 'Desmarca «Conexión cifrada desde inicio» o cambia al puerto 465.'
    };
  }
  return { mismatch: false, message: '' };
}

/**
 * Traduce un fallo de red a algo accionable.
 *
 * Devuelve cadena vacía cuando el código no es de red: entonces manda el
 * mensaje por etapa, que ya explica si el rechazo fue del saludo, de las
 * credenciales o del destinatario.
 */
export function smtpNetworkAdvice(
  code: string | undefined,
  host: string,
  port: number
): string {
  if (!code) return '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `No existe un servidor llamado «${host}». Revisa el nombre: `
      + 'suele ser algo como smtp.tudominio.com.';
  }
  if (code === 'ECONNREFUSED') {
    return `El servidor «${host}» existe pero rechazó la conexión en el puerto `
      + `${port}. Casi siempre significa que ese no es el puerto de correo: `
      + 'prueba 587 o 465.';
  }
  if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return `«${host}» no respondió por el puerto ${port} en quince segundos. `
      + 'Suele ser la red o el proveedor bloqueando la salida de correo, o el '
      + 'cifrado equivocado para ese puerto.';
  }
  if (code === 'ECONNRESET' || code === 'EPIPE') {
    return 'El servidor cortó la conexión antes de saludar. Comprueba si ese '
      + 'puerto espera conexión cifrada desde el inicio.';
  }
  /*
   * Hablarle TLS a un puerto que empieza en claro falla así: el saludo
   * `220 …` del servidor se lee como un registro TLS mal formado. Ocurre en
   * dos décimas de segundo, de modo que parece un problema de host o de
   * puerto cuando en realidad los dos son correctos.
   */
  if (
    code === 'ERR_SSL_WRONG_VERSION_NUMBER'
    || code.startsWith('ERR_SSL')
    || code === 'EPROTO'
  ) {
    return `«${host}» no habla cifrado desde el primer byte en el puerto `
      + `${port}. Desmarca «Conexión cifrada desde inicio»: ese puerto usa `
      + 'STARTTLS. El 465 es el que va cifrado de entrada.';
  }
  if (code.includes('CERT') || code.startsWith('ERR_TLS')) {
    return `El certificado de «${host}» no es válido para ese nombre o está `
      + 'vencido. El correo no se envía por una conexión que no se puede '
      + 'verificar.';
  }
  return '';
}

/**
 * Lo que se escribe en el registro del servidor.
 *
 * Host, puerto, etapa y código: lo justo para entender un fallo sin tener a la
 * persona delante. Nunca el usuario, la contraseña ni el destinatario.
 */
export function smtpLogLine(input: {
  host: string;
  port: number;
  secure: boolean;
  stage?: string;
  code?: string;
}): string {
  const cifrado = input.secure ? 'TLS directo' : 'STARTTLS';
  return `Prueba SMTP fallida: ${input.host}:${input.port} (${cifrado})`
    + ` en etapa ${input.stage ?? 'desconocida'}`
    + (input.code ? ` con código ${input.code}` : '');
}
