# MFA TOTP en AlgoCredito

## Flujo

La contraseña solo crea un desafío de preautenticación cuando la membresía
tiene MFA activo o la empresa lo exige. Ese desafío dura cinco minutos, está
vinculado al thumbprint de la clave DPoP y no autoriza rutas operativas.

El backend crea `auth_sessions`, access token y refresh token únicamente
después de validar el TOTP, un recovery code o el primer código del
enrolamiento. Cada sesión definitiva conserva `mfa_verified_at`; el middleware
la revoca si la política o el estado individual exige MFA y esa marca falta.

## Secretos y rotación

`MFA_ENCRYPTION_KEY` debe ser una clave aleatoria de 32 bytes codificada en
Base64URL. El secreto TOTP se cifra con AES-256-GCM usando IV aleatorio y
authentication tag. La base guarda también `MFA_ENCRYPTION_KEY_VERSION`.

Para rotar:

1. Conserva la clave vigente como `MFA_ENCRYPTION_KEY_PREVIOUS`.
2. Configura una clave nueva en `MFA_ENCRYPTION_KEY`.
3. Incrementa `MFA_ENCRYPTION_KEY_VERSION`.
4. Despliega y recifra progresivamente los secretos cuando se validen.
5. Retira la clave anterior solo cuando no existan filas con su versión.

Nunca registres secretos, URI `otpauth`, QR ni recovery codes. Los recovery
codes se muestran una vez y PostgreSQL recibe únicamente hashes bcrypt.

## Recuperación del propietario

El propietario puede usar un recovery code o una sesión existente autenticada
para regenerar sus códigos. Si pierde el autenticador, todos los recovery codes
y todas las sesiones, AlgoCredito no ofrece correo, preguntas de seguridad ni
un reset por otro administrador del tenant.

El flujo de recuperación de plataforma con verificación reforzada, doble
aprobación, espera y auditoría inmutable queda deliberadamente pendiente. Hasta
que exista, la recuperación debe manejarse fuera del producto y nunca mediante
una puerta trasera temporal.

## Producción

- Sincroniza los servidores con NTP.
- Guarda claves en un secret manager.
- Usa HTTPS, cookies `Secure` y CORS restrictivo.
- Supervisa `MFA_VALIDATION_FAILED`, `MFA_ATTEMPT_BLOCKED`,
  `MFA_RECOVERY_CODE_USED` y `MFA_ADMINISTRATIVE_RESET`.
