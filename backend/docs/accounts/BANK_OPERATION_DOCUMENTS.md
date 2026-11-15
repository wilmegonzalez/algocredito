# Evidencias bancarias opcionales192 —2026-11-13

**GO técnico local del módulo; no GO de liberación conjunta/productiva.**

## Implementado y reutilizado

Vínculo documental para transferencias/cheques189, confirmaciones/rechazos del mismo
depósito, importaciones190 y conciliaciones contables existentes. Acceso desde la
operación, bandeja de aprobación, extracto y conciliación; título, finalidad, autor,
fecha y estado observado al adjuntar. Visualización/descarga autorizada, archivo
lógico con motivo sin borrar originales. Adjuntar nunca cambia operación, saldo,
aprobación, comprobante ni conciliación. El CSV original permanece en190; este panel
adjunta justificantes, no sustituye el importador ni agrega formatos bancarios.

Se reutilizan secure-file-storage (tamaño/MIME/extensión/bytes, almacenamiento privado,
SHA256 y ClamAV), stored_files, RLS/cartera/sucursal, auditoría y transacciones,
BrowserFileService, AccessibleDialogDirective, confirmaciones y tokens actuales.
Un BankEvidenceComponent reutilizado, sin segundo almacén, antivirus ni motor financiero.

## Contrato y seguridad

GET/POST `/accounts/bank-documents/:targetType/:targetId`, GET
`.../:documentId/content?download=1` y POST `.../:documentId/archive`.
Tipos cerrados DEPOSIT/STATEMENT/RECONCILIATION. Metadatos codificados y UUID
Idempotency-Key; nunca se acepta tenant, sucursal, ruta ni autor del navegador.
Depósito: accounts.view; adjuntar requiere deposits.create o deposits.approve.
Extracto: autoridad190 (accounting.view + deposits.approve, sin cartera limitada).
Conciliación: accounting.view y, para adjuntar, journal.create/post. Archiva el autor
con permiso vigente o un revisor (deposits.approve; journal.post en conciliación).
Todo sigue visible/auditado; sin permisos nuevos ni cambios de SoD financiera.

192 agrega solo bank_operation_documents con FK por tenant hacia archivo/operación/
sucursal/membresía, FORCE RLS/branch initplan y unicidad por solicitud y contenido.
Inserción y auditoría atómicas, limpieza física tras error o duplicado, solicitudes
concurrentes/replay sin vínculos dobles. Metadatos/original inmutables salvo archivo
lógico trazable; no retoca snapshots financieros. Descarga por operación+documento+
tenant/alcance, SHA verificado y auditoría antes de servir, no-store/nosniff/sandbox.
No se sirve HTML/SVG. PDF con acciones/JavaScript (también nombres escapados), adjuntos,
cifrado o contenedores de objetos comprimidos se rechaza; exportar PDF sencillo o
imagen. Puede excluir PDF complejo legítimo. ClamAV existente es obligatorio por
configuración productiva; las pruebas nuevas usan modo desarrollo y no certifican
un antivirus productivo real.

## Pruebas ejecutadas

Evidencia ignorada por Git: artifacts/bank-documents192/.

- PostgreSQL completo1644PASS/0FAIL/8SKIP, con P0/Financial E2E.
- Focal depósitos/extractos/documentos11PASS/1SKIP (vencimiento requiere superusuario;
  el nuevo caso192 sí corrió): upload/replay concurrente, archivo lógico, MIME/tamaño,
  SHA alterado, RLS sucursal/tenant, IDOR, permisos y rollback de auditoría. Ampliaciones
  focales posteriores sin modificar semántica financiera.
- Backend1177PASS/248PGSKIP; tipos sin emitirPASS. Frontend verify+1821/1821.
- UI/API/DPoP/PG reales: Chromium3/3 y WebKit3/3, escritorio/tablet/móvil; PNG,
  listado, visor, descarga, archivo, revisión independiente desde bandeja y confirmación
  financiera190 con exactamente350DOP. Claro/oscuro y375/768/1440; capturas en screens/.
  Corregido foco del botón de apertura en WebKit sin otro focus trap.
- Baseline192 reconstruido/restaurado;52 rutas140–192 (174 no candidato), fresh/empty,
  historia1/2, matriz e idempotenciaPASS. Upgrade oficial191→192 y backup/restore:
  297 tablas anteriores sin cambios de datos.191 y anteriores intactos;192 congelada.

El primer E2E no llegó al extracto porque faltaba BANK_STATEMENT_E2E=1 para sembrar
el permiso de revisión en la empresa sintética. Se corrigió la invocación del arnés,
no los permisos del producto. Los fallos iniciales de inventario/arquitectura se
corrigieron siguiendo los patrones existentes, sin relajar aserciones.

## Límites y actualización

Ninguna nueva decisión de negocio pendiente para este alcance opcional. Exigir
comprobantes antes de confirmar/rechazar sería una regla posterior: no se impuso.
El archivo por sí solo no acredita autenticidad bancaria.

Sin bases persistentes ni cambios Admin. Actualización posterior: autorización,
backup/restore, migrador oficial a192 y código compatible. Admin certificado hasta191
necesita certificación192 separada para liberar el par. Versión1.5.4 intacta; sin
commit/push/tag, build productivo, empaquetado ni deploy. E2E usa copia temporal del
arnés oficial con build de desarrollo, no su variante productiva.
