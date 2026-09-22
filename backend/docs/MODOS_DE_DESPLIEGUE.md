# Modos de despliegue

La modalidad se decide exclusivamente al iniciar el backend. Angular solo
recibe capacidades públicas; nunca puede cambiar el modo ni conoce el tenant
fijo o el token de configuración.

## Cloud

```env
DEPLOYMENT_MODE=CLOUD
TENANCY_MODE=MULTI_TENANT
```

Permite registro público, selección de empresa y suscripciones. El tenant se
resuelve desde la sesión DPoP y todas las operaciones siguen usando RLS.

## Instalación local

```env
DEPLOYMENT_MODE=ON_PREMISES
TENANCY_MODE=SINGLE_TENANT
SINGLE_TENANT_ID=00000000-0000-4000-8000-000000000001
SINGLE_TENANT_NAME=Finanzas Local
ON_PREMISES_SETUP_TOKEN=un-secreto-aleatorio-de-al-menos-32-caracteres
```

Genera UUID y token una vez:

```bash
node -e "console.log(require('crypto').randomUUID())"
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Al abrir `/acceso`, si el tenant fijo aún no tiene propietario, Angular muestra
el formulario de configuración inicial. El token viaja solo para ese intento,
con rate limit y prueba DPoP; no se persiste en el navegador ni en PostgreSQL.
La inicialización usa bloqueo transaccional para impedir dos propietarios
simultáneos.

Después:

- el registro público devuelve `PUBLIC_REGISTRATION_DISABLED`;
- la selección y cambio de empresa quedan deshabilitados;
- planes y suscripciones SaaS no se exponen;
- usuarios y préstamos no dependen de límites SaaS;
- todas las tablas conservan `tenant_id`, RLS y comprobación contra el tenant
  fijo.

Cambiar estas variables requiere reiniciar el backend. No existe endpoint para
modificarlas.

## Instalación Debian automatizada

La instalación de producción para ambos modos está automatizada con Ansible,
`systemd`, Nginx, PostgreSQL y ClamAV. Consulta
[`deployment/README.md`](../../../deployment/README.md) para los comandos de
primera instalación, actualización, verificación y rollback.

## Migración 024

Ejecuta primero el reporte:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_024_deployment_usernames.sql
```

El reporte no modifica datos. Si hay cuentas sin username, asigna cada valor
decidido por una persona:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -v user_id=UUID_DEL_USUARIO \
  -v username=nombre_elegido \
  -f algocredito_complete_username_024.sql
```

Repite el preflight hasta no tener conflictos. Luego:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_024_deployment_usernames.sql
```

La migración bloquea username faltante, duplicado, reservado, con mayúsculas o
fuera del formato. No renombra, fusiona ni elimina cuentas.
