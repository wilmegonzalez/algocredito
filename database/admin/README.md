# AlgoCrédito Admin — migraciones independientes

DDL, preflight y verify exclusivos de `algocredito_admin`. `manifest.json` fija sus
SHA-256; `admin_schema_migrations` conserva el checksum de la migración aplicada.
Cada instalación crea una identidad/corte de sesiones propios, sin dump compartido.
No ejecutar en principal ni cargar su .env. El migrador rechaza checksum distinto,
ledger desconocido y tablas de negocio. Todos los scripts publicados son inmutables; el historial anterior se conserva.
La extensión Passkeys añade solo credenciales/challenges del panel y provenance de
sesión. El ledger/manifiesto es el baseline administrativo, sin datos operativos ni
dump de identidad fija. Versión fuente y aplicada: `docs/PROJECT_STATE.md`.

Instalación/repetición: `ADMIN_MIGRATION_DATABASE_URL` del dueño administrativo y
`bash deployment/admin/scripts/migrate-admin.sh`. Runtime sin propiedad ni DDL;
privilegios y CONNECT se provisionan por separado. La transición178 no se ejecuta
al arrancar y no está autorizada sobre desarrollo persistente.

Contrato y procedimiento completo: [ADMIN_PANEL](../../docs/ADMIN_PANEL.md).
