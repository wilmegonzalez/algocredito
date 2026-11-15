# Transferencias entre titulares y sucursales —194 /2026-11-14

## Resultado

Implementada la combinación distinta sucursal/distinto titular mediante el motor
canónico. No hay nueva comisión, límite, permiso, registro de beneficiarios ni
cambio contable. Los dos escenarios anteriores se conservan y prueban.
Autorización concreta: solicitud del propietario de2026-11-14; no se tomó ninguna
decisión financiera adicional. No se tocaron Admin ni bases persistentes.

## Cambios

- Migración nueva194 (preflight193, upgrade y verify) retira únicamente la condición
  ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH de la guarda169 vigente193. No se edita193.
- Backend retira el mismo rechazo de assertTransferable y transferDestination;
  tenant, moneda, titulares, alcance, límites, saldo, umbral y SoD se conservan.
- Interfaz muestra «mismo/otro titular», sucursal e identificación enmascarada y
  actualiza su explicación. Mantiene revisión explícita, importe, comprobante y
  errores. No expone datos personales nuevos ni añade búsqueda por nombre.
- Nuevo baseline194 generado por historia canónica y restaurado. Catálogos acumulativos
  extendidos; entradas históricas intactas. Política193 archivada byte por byte.
- Catálogo de errores añade diagnóstico de contratos193/194 (la regresión unitaria
  detectó ambos ausentes), sin modificar lógica económica ni mensajes SQL en bruto.
- El chequeo frontend detectó TS6133 en una declaración auxiliar de Cumplimiento;
  se conserva su registro onDestroy en constructor, sin guardar el retorno no usado.
  Es un ajuste mínimo de compilación; no cambia filtros/revisión ni reglas del módulo.

## Evidencia ejecutada

Logs y capturas locales: `artifacts/transfers194/` (ignorados por Git).

| Verificación | Resultado |
| --- | --- |
| RED193, nueva operación distinta sucursal/titular |Rechazo422 ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH |
| Transferencias PostgreSQL final, mismos y distintos titulares/sucursales |27/27,0FAIL/0SKIP |
| PostgreSQL canónico completo (P0 y Financial E2E incluidos) |1651PASS/0FAIL/10SKIP |
| Panel y reportes, rol runtime real y supervisor de fixture desechable |22/22,0FAIL/0SKIP |
| Backend unitario final |1177PASS/0FAIL/249SKIP condicionales |
| Tipos backend sin emitir |PASS |
| Frontend verify (sin build productivo) |PASS |
| Frontend unitario |1837/1837 |
| Chromium, mismo/otro titular, escritorio1440/tableta768/móvil390 |6/6 |
| WebKit, mismos recorridos y resoluciones |6/6 |
| Upgrade193→194, repetición y restore |298 tablas previas sin cambios; función de contabilización idéntica |
| Historia v1/v2 hasta194, migrador oficial |PASS |
| Instalación baseline y base vacía/repetición |PASS; sin datos operativos |
| Matriz de baselines, runtime/RLS, negativos e idempotencia |54 rutasPASS |

La suite completa se ejecutó tras el cambio de guarda/servicio. Después se añadió
20f para concurrencia/reserva/aprobador con alcance parcial: la suite focal final
27/27 incluye ese caso. No se repitió la batería global por ese añadido de pruebas;
no hubo otro cambio financiero posterior. Los diez SKIP globales no se cuentan
como aprobados: requieren el fixture elevado/volumen. Cinco corresponden a historia
/volumen del Panel y reporte de movimientos y sí se ejecutaron en las22 comprobaciones
runtime focalizadas; permanecen omitidos en el runner global casos de vencimiento
bancario, inactividad, comisiones concurrentes y rendimiento general ajenos al cambio.
Las249 omisiones unitarias son suites condicionales; PostgreSQL se ejecutó aparte.

El primer intento focal con security-sweep no podía importar la autorización
regulatoria usando el runtime; no era evidencia del cambio. Se reutilizó en un
script temporal la identidad de fixture propietaria (sin BYPASSRLS) que emplea el
runner canónico, sin modificar permisos ni aserciones del producto. Ese recorrido
sí produjo el RED193 y GREEN194. Los navegadores usan runtime separado, importador
regulatorio dedicado, API/DPoP/RLS reales y PostgreSQL desechable.

Se comprobaron saldo/reserva, una sola ejecución ante reintentos simultáneos,
aprobación propia denegada, aprobador sin ambas sucursales denegado, beneficiario
válido, tenant/moneda/estado/restricciones, asiento en ambas sucursales, reverso,
comprobante, movimientos de ambas cuentas, pasivo total y conciliación. Panel y
reportes mantienen transferencias como movimientos internos, no captación/retiro.

Capturas principales finales:
- `artifacts/transfers194/chromium/desktop-other-transfer-component.png`
- `artifacts/transfers194/webkit/mobile-other-transfer-component.png`
- En esas carpetas también: comprobantes y Panel tras cada operación.

## Límites y liberación

GO técnico local del módulo, no productivo ni de liberación conjunta.194 preparada,
probada e inmutable; no aplicada a persistente. Admin sigue certificado hasta193
según su proyecto independiente: necesita certificación194 aparte. No quedan
nuevas decisiones comerciales pendientes dentro de este alcance.

Se respetan versión1.5.4 y trabajo paralelo. Sin commit, push, tag, empaquetado,
build de producción o deploy. El único build UI fue de desarrollo en/tmp para
las pruebas reales de navegador; no reemplaza artefactos del producto.
