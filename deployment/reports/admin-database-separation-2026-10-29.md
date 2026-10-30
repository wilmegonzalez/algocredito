# AlgoCrédito Admin — separación de bases,29/10/2026

**IMPLEMENTADO y PROBADO LOCALMENTE. NO APLICADO a PostgreSQL persistente ni producción.**
Producto1.4.7 sin cambio. Frontend y backend administrativos existentes reutilizados.
La confirmación del propietario de que producción no tiene178 es el límite de partida;
no se abrió una conexión para comprobar producción.

## Arquitectura y destino de178

- Principal: schema179, con datos financieros y operación SaaS existentes.
- `algocredito_admin`: schema1/ledger/manifest/migrador propios; identidades, roles,
  sesiones, solicitudes, eventos y bitácora administrativa. Sin tablas financieras.
- Runtime público solo principal; runtime administrativo solo Admin. Un tercer rol
  de integración explícito solo conecta a principal, con concesiones por tabla/columna
  y funciones delimitadas, sin lectura de préstamos, pagos, Caja, cuentas, mayor,
  hashes de contraseña o secretos TOTP públicos. Dueños/migradores separados.
- CONNECT/TEMP retirados a PUBLIC en ambas bases; no membresías/elevación/ownership
  runtime. Pruebas con conexiones reales denegadas42501. RLS/FORCE RLS conservados.

**178 se conserva íntegra**: SQL, preflight, verify, checksum registrado y archivo
baseline original. No reset, adopción ni rebaseline retroactivo.179 retira seis tablas
administrativas heredadas solo vacías o después de cotejar copia. Conserva tokens
públicos de recuperación, UUID administrativo opaco sin FK externa, recibos de entrega
y marcadores mínimos de segregación. No cambia importes, reglas monetarias, acreedores,
identidades jurídicas, préstamos, fondos, obligaciones ni asientos históricos.

La función institucional179 conserva las guardas176/177; reemplaza únicamente la
consulta del administrador local por autoridad verificada/bloqueada en Admin a través
del puente explícito. Las lecturas transversales seguras fijan contexto RLS y excluyen
secretos. Sin segundo libro, FDW/dblink, servicio nuevo ni dependencia adicional.

## Instalación y actualización

1. **Nueva instalación:** migrador principal restaura directamente baseline179;
   `migrate-admin.sh` instala/verifica Admin1 y su checksum. Provisionar privilegios,
   aislamiento CONNECT y entorno privado con conexiones distintas. Primer uso de
   Admin directamente sobre la arquitectura definitiva; ningún panel compartido previo.
2. **Principal anterior sin Admin (p.ej.177):** migrador oficial en mantenimiento
   recorre178→179 sin arrancar el modelo anterior;178 queda registrada, vacía y se
   retira por179. Base administrativa se instala independientemente.
3. **Desarrollo178 existente:** requiere autorización posterior, ambas aplicaciones
   y workers detenidos, respaldo completo/restauración de ensayo, provisión correcta
   de dueños/runtime y clave MFA administrativa original. Herramienta de plan/copia
   preserva seis tablas, snapshots, historia y secuencias bigint; compara huellas UTC,
   rechaza destino diferente, secuencia incoherente o clave MFA incorrecta. Produce
   constancia privada para el migrador principal.179 bloquea las tablas y vuelve a
   cotejar antes de retirarlas; fuente modificada o recibo alterado detienen la operación.
   Las sesiones antiguas se conservan pero ya no autentican; se exige nuevo login/MFA.
4. **Fallo/recuperación:** antes de179 el origen sigue intacto; copia confirmada se
   puede repetir para recuperar constancia. Después de179, rollback mediante respaldo
   conjunto verificado y escritores detenidos, nunca DOWN que reconstruya historia.

El efecto entre bases utiliza intención durable en Admin, efecto/recibo atómicos en
principal y confirmación administrativa posterior. Una confirmación perdida se recupera
por la misma clave/actor sin repetir el efecto. Cancelar una acción aplicada devuelve409.
No se finge una transacción distribuida. Segregación de recuperación/reset MFA conserva
marcadores abiertos y ventana72h tras cierre. Marcadores huérfanos o ejecutor ya no
habilitado requieren revisión controlada; no existe bypass ni reasignación automática.

## Evidencia ejecutada

| Prueba | Resultado |
| --- | --- |
| PostgreSQL completo, P0/Financial E2E incluidos |1402 PASS,0 FAIL,1 SKIP (Admin corre aparte) |
| Admin PostgreSQL independiente |18 PASS,0 FAIL,0 SKIP |
| Backend global |1117 PASS,0 FAIL,220 SKIP (raíces PostgreSQL ejecutadas aparte) |
| Backend build |PASS |
| Frontend público verify:full y build |1531 PASS,0 FAIL; build PASS |
| Frontend Admin producción |PASS |
| Admin Chromium/WebKit, cinco proyectos, claro/oscuro/responsive |10/10 PASS |
| Instalación limpia / migrador vacío y repetición |PASS |
| Matriz de migraciones, linajes reales, rollback SQL e integridad |PASS |
| Historia original1 y ledger2→179, verify-only |PASS |
| Historia real177→179 |PASS |
| Transición poblada178→179 desde baseline e historia real |PASS |
|39 archivos baseline originales140–173/175–179→179 |PASS |
|23 prefijos históricos declarados153–178→179 |PASS |
| Contratos de despliegue y sintaxis |PASS |

La transición compara todas las filas y secuencias previas no administrativas, incluye
un préstamo histórico cancelado y un token público de recuperación, ID administrativo
mayor que2^53, MFA cifrado y sesiones antiguas. También prueba destinos preparados antes
y con zona horaria distinta, checksum administrativo alterado, base incorrecta, secuencia
incoherente, recibo modificado y cambio de fuente. Repetición de migradores y SQL179
sin cambios. El fallo sintético de confirmación administrativa verifica un único efecto,
recibo único, cancelación409 y confirmación recuperada. Ninguna aserción financiera se
eliminó, relajó ni convirtió en skip para aprobar.

## Límites y pendientes reales

- **NO EJECUTADO:** transición de la base persistente, roles/ownership locales,
  edición de .env, restart local, producción, Billing/AlgoBack, despliegue o Git.
- **REQUISITO PARA TRANSICIÓN:** separar el runtime local que actualmente también
  es dueño; no se cambió ownership ni se crearon roles persistentes en esta tarea.
- **FUERA DE ESTA EVIDENCIA:** SMTP real, WebAuthn administrativo, aprobación feliz
  institucional sobre vinculación real, VPN/firewall/nginx/nft/Debian. No se afirma
  preparación productiva por disponer de una arquitectura validada en local.
- **BLOQUEOS DE SEGURIDAD IMPLEMENTADOS:** copia incompatible, integridad/clave MFA,
  CONNECT cruzado, sustitución de actor y cancelación de efecto ya aplicado.

[Procedimiento completo](../../docs/ADMIN_PANEL.md),
[estado compartido](../../docs/PROJECT_STATE.md) y
[evidencia estructurada](admin-database-separation-2026-10-29.json).
