# Sesiones vinculadas mediante DPoP

## Situación anterior

La aplicación utilizaba un JWT de varias horas dentro de una cookie `HttpOnly`
y una fila revocable en `auth_sessions`. La revocación funcionaba, pero una
copia de la cookie podía reutilizarse desde otro navegador mientras la sesión
continuara activa. No existían refresh tokens ni una prueba de posesión.

La versión 016 invalida de forma deliberada esas sesiones antiguas. Después de
aplicar la migración cada usuario debe iniciar sesión nuevamente.

## Diseño implementado

- Angular genera ECDSA P-256 mediante Web Crypto al iniciar una sesión nueva.
- La clave privada se crea con `extractable: false` y se guarda como objeto
  `CryptoKey` en IndexedDB. Nunca se serializa ni se almacena en localStorage.
- El backend recibe solamente la JWK pública, calcula su thumbprint y guarda la
  relación con la sesión.
- El access token dura cinco minutos por defecto, se conserva solo en memoria y
  contiene `cnf.jkt`, `iss`, `aud`, `exp` y `jti`.
- Cada solicitud utiliza `Authorization: DPoP <access-token>` y una prueba
  ES256 en `DPoP`. Se comprueban firma, clave, `htm`, `htu`, `iat`, `jti`,
  `ath` y el nonce emitido por el servidor.
- PostgreSQL reserva cada `jti` por sesión. Repetirlo produce
  `DPOP_REPLAY_DETECTED`.
- El refresh token es opaco, rotativo y de un solo uso. Solo existe en una
  cookie `HttpOnly`, `Secure` en producción, `SameSite` y limitada a
  `/api/auth/refresh`.
- La base guarda únicamente el HMAC del refresh token. Reutilizar una versión
  rotada revoca la familia completa y la sesión, y genera auditoría.
- IP, User-Agent y nombre descriptivo se guardan para investigación, pero no
  sustituyen la prueba criptográfica.

Se utilizaron APIs mantenidas de plataforma: Web Crypto/IndexedDB en Angular y
`node:crypto` en Node.js. No se agregó criptografía artesanal ni una librería
externa para guardar la clave.

## Flujo de renovación

1. El interceptor detecta que el access token falta o vencerá en menos de 20
   segundos.
2. Un servicio realiza `POST /api/auth/refresh` mediante `fetch`, para no crear
   recursión en el interceptor.
3. El navegador agrega la cookie `HttpOnly`; JavaScript no puede leerla.
4. La solicitud incluye una prueba DPoP firmada por la clave de IndexedDB.
5. Node bloquea la fila, consume el refresh token, crea el siguiente, rota el
   nonce y entrega un access token corto.
6. Las solicitudes concurrentes comparten una única renovación. Web Locks
   coordina pestañas del mismo origen y `BroadcastChannel` entrega el nuevo
   access token únicamente a la memoria de esas pestañas; nunca transmite el
   refresh token.

Si la clave de IndexedDB desaparece, la renovación no puede firmarse. Se limpia
la sesión local y se solicita un nuevo login; la clave antigua no se reconstruye.

## Gestión y aislamiento

`Mi perfil` permite ver y revocar una sesión, cerrar las demás o cerrar todas.
El owner puede consultar y revocar las sesiones de un miembro desde `Usuarios`.
Las respuestas exponen solo datos descriptivos, nunca tokens, hashes, JWK
privadas ni secretos. Todas las consultas incluyen tenant y las tablas nuevas
usan RLS forzado.

## Configuración

```env
ACCESS_TOKEN_EXPIRES_IN=5m
REFRESH_COOKIE_NAME=app_refresh
REFRESH_COOKIE_MAX_AGE_MS=28800000
DPOP_PROOF_MAX_AGE_SECONDS=60
REFRESH_TOKEN_PEPPER=secreto-aleatorio-independiente
```

`JWT_EXPIRES_IN` sigue siendo el límite duro de la sesión, combinado con la
política individual, el horario y el cierre empresarial. Para rotar secretos,
configure temporalmente `JWT_SECRET_PREVIOUS` y
`REFRESH_TOKEN_PEPPER_PREVIOUS`; los tokens nuevos utilizan siempre el valor
actual.

## Aplicación móvil (AlgoCredito Flutter)

El contrato del backend no depende de IndexedDB. Android genera P-256 en
Android Keystore e iOS en Keychain/Secure Enclave. Ambos envían una JWK
pública, conservan la privada como no exportable y producen la misma prueba
ES256 que usa Angular. El aislamiento de tenant es idéntico al de la web.

Migración 072 (`algocredito_upgrade_072_mobile_client_sessions.sql`) agrega
`client_type` ('web' | 'mobile') a `auth_sessions` y `mfa_preauth_challenges`.
`login`, `select-organization`, `register` y `bootstrap` aceptan un campo
opcional `clientType` (por defecto `'web'`, sin romper clientes existentes).
Un desafío MFA conserva el `clientType` del intento original hasta que se
verifica.

La única diferencia de comportamiento vive en `sendSession()`
(`auth-flow.service.ts`): con `clientType: 'web'` el refresh token sigue
viajando en la cookie `HttpOnly` de siempre; con `clientType: 'mobile'` viaja
en el cuerpo JSON de la respuesta, porque un cliente nativo no tiene el
cookie jar de un navegador. El dispositivo debe guardarlo en Keychain/
Keystore, igual que la clave DPoP. `POST /api/auth/refresh` acepta el token
por cualquiera de los dos canales (`resolveRawRefreshToken()` en
`token-refresh.service.ts`): primero intenta la cookie, luego
`req.body.refreshToken`. El canal no relaja la validación: la prueba DPoP de
la clave del dispositivo sigue siendo obligatoria en ambos casos, así que un
token robado sin la clave privada correspondiente no sirve por ninguna vía.

`switch-organization` no requiere que el cliente reenvíe `clientType`: lo
hereda de la sesión autenticada actual (viene firmado dentro del access
token, campo `SessionUser.clientType`).

## Limitaciones residuales

- DPoP evita reutilizar tokens fuera del navegador vinculado, pero no elimina
  una vulnerabilidad XSS activa en el mismo origen: código malicioso ejecutado
  dentro de la aplicación podría pedir al `CryptoKey` que firme aunque no
  pueda exportarlo. Por eso siguen siendo obligatorios CSP, sanitización,
  dependencias auditadas y ausencia de scripts arbitrarios.
- Copiar el perfil completo del navegador podría copiar IndexedDB según el
  sistema operativo y el navegador. La garantía web es vinculación al perfil,
  no a hardware físico.
- Una pérdida de red exactamente después de consumir un refresh token puede
  obligar a iniciar sesión de nuevo. Se eligió rotación estricta de un solo uso
  para priorizar la detección de reutilización.
- El rate limiting actual vive en memoria. Con varias instancias debe
  trasladarse al proxy o a un almacén compartido.

## Pruebas

`npm test` cubre firma válida, clave diferente, token copiado, `ath`, nonce,
método, URL, expiración, replay de `jti`, token opaco, rotación y reutilización.
Las restricciones de tenant/RLS se comprueban al arrancar el backend y en las
pruebas existentes de transacciones y aislamiento.
