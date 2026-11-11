# Conciliación asistida de depósitos — propuesta 2026-11-11

**Corte histórico:** el propietario autorizó después la alternativaA. La implementación
y el estado vigente están en [BANK_STATEMENT_ASSISTANCE.md](BANK_STATEMENT_ASSISTANCE.md).
Las menciones a decisión pendiente de esta propuesta describen el momento anterior.

## Corte y autorización

Inspección del estado189 vigente, sin cambios financieros, migraciones, versión,
permisos o datos persistentes. Se solicita decisión antes de implementar la vinculación
entre extracto y confirmación. Esta propuesta no declara una funcionalidad implementada.
No se modificaron187,188,189 ni sus componentes certificados.

## Arquitectura existente que se conserva

- `account-bank-deposit.service.ts` / `account-bank-deposit.rules.ts`: registro en
  tránsito; listado autorizado, confirmación manual y reverso. La confirmación crea
  asiento, movimiento y MOV en una transacción; versión/idempotencia/locks y otra
  persona distinta al registrador, incluso OWNER. Evidencia actual: texto
  `bankConfirmation`; no identificador de fila importada.
- `algocredito_upgrade_189_customer_account_bank_deposits.sql`: inmutabilidad,
  unicidad de referencias y cheques, guardas y separación de funciones. No editar.
- `operational-accounting.service.ts`, `reconciliationReport`: conciliación bancaria
  existente de líneas del mayor ya POSTING, banco/moneda/sucursal y referencia/fecha.
  No representa depósitos pendientes sin asiento. No sustituirla ni crear otro mayor.
- `reconciliation/`: conciliación financiera de integridad existente; no es importador
  de extractos ni proveedor de confirmación bancaria.
- UI `account-bank-deposits.component.*`: operaciones189. UI
  `operational-accounting.component.*`: fecha/saldo del extracto y correspondencia
  manual de líneas del mayor. Sin cargador CSV/OFX/MT940/CAMT en ese flujo.
- Diseño189 sección7 declara explícitamente «sin importación de extractos»;
  decisiones D1–D13 conservadas. No se localizó un formato bancario de importación
  documentado para este módulo: no prometer compatibilidad con bancos específicos.

## Brecha que requiere autorización específica

Una fila bancaria importada no tiene hoy identidad persistida, vínculo reservado,
consumo único ni auditoría de importación. La clave del depósito189 impide repetir
su propia acreditación; no prueba que dos depósitos distintos no utilicen la misma
fila del banco. Una tabla en el navegador o un texto con el hash no resuelven
concurrencia entre usuarios, reimportaciones ni trazabilidad durable.

Hacer vinculante la fila exige persistencia adicional y adaptar puntualmente la
confirmación financiera para reservar/consumir la evidencia junto con su efecto.
Es un cambio de contrato protegido, aunque no cambie importes. No se infiere
esa autorización del objetivo general; se solicita expresamente. El siguiente número
de migración debe verificarse de nuevo al autorizar; no se reserva190 ni se edita189.

## Alternativas presentadas al propietario

**A. Persistencia y vínculo transaccional (recomendada).** Nueva migración secuencial
inmutable una vez probada; importaciones/filas, huella, identidad bancaria y vínculos
con restricciones tenant/banco/moneda, idempotencia y unicidad de uso. Integrar el
consumo en la confirmación189 existente, sin replicar su motor. La sugerencia nunca
acredita. Otra persona revisa y confirma cada depósito con todos los controles
actuales; conflicto de versión/consumo rechaza sin efecto. La conciliación posterior
de la línea del mayor conserva su propio contrato y no es otra acreditación.
No se concede permiso nuevo automáticamente: determinar alcance de lectura bancaria
versus depósitos con RBAC actual y pedir autorización si no son equivalentes.

**B. Solo previsualización informativa.** CSV temporal sin guardar, candidatos y
advertencias; ningún endpoint financiero nuevo ni botón de confirmación desde la
previsualización. El usuario sigue en el formulario189 existente. Sin migraciones,
pero NO garantiza deduplicación entre sesiones/importaciones ni acredita que una
fila esté consumida. No presentarlo como conciliación durable ni habilitación automática.

La elección está pendiente en el chat. No se implementó una de las alternativas
por suposición ni se activó un canal bancario externo.

## Contrato propuesto para revisar tras la elección

1. Seleccionar banco receptor autorizado (incluye sucursal y moneda canónicas);
   nunca confiar en tenant o cuenta del extracto enviados por cliente.
2. Primer formato: CSV UTF-8 explícito/documentado, adaptadores bancarios solo con
   formato y ejemplos sintéticos aprobados. No inferir separador decimal, signo,
   fechas regionales o estado del cheque; errores por fila sin conversiones silenciosas.
3. Límites de tamaño/filas/columnas, parser de texto sin fórmulas ni ejecución; rechazar
   contenido binario/activo y límites excedidos. Archivo privado con acceso autorizado,
   huella SHA-256, retención y canal de archivos existente cuando se valide su alcance.
   Un hash prueba integridad respecto a lo importado, no autenticidad del banco.
4. Candidatos solo sobre depósitos autorizados en tránsito. Referencia normalizada189,
   importe decimal exacto, moneda y banco exactos; fecha usada como criterio visible,
   sin tolerancia automática inventada. Para cheques, crédito en extracto no implica
   por sí solo compensación definitiva: continúa la revisión humana D3.
5. Estados informativos: exacta (un candidato), ambigua (varios/campos discrepantes),
   duplicada/ya utilizada y sin correspondencia. Una fila o depósito con varios
   candidatos nunca se autoelige. No atribuir identidad nueva usando solo monto/fecha.
6. Revisar → seleccionar → confirmar individualmente por contrato189 (soloA).
   Lista, detalle de evidencia, discrepancias, autor y resultado; teclado/responsive.
   Guardar vínculo y efecto atómicos, sin una transacción distribuida ficticia.
7. Si el banco no entrega identificador estable de transacción, decidir qué
   comprobación de solapes/reimportación se exige. SHA del archivo no detecta
   extractos parcialmente solapados. No prometer unicidad interextractos por número
   de fila o hash completo solamente.

## Pruebas requeridas después de aprobar

Extractos sintéticos: positivo exacto, montos/monedas/bancos/fechas discordantes,
referencia incorrecta, múltiples candidatos, filas repetidas, reimportación idéntica
y extractos solapados; identificación bancaria ausente; cheque no compensado.
Dos usuarios consumiendo una fila, dos filas para el mismo depósito, replay,
versión vencida, rollback de auditoría, fila manipulada, archivo malicioso/grande,
RBAC/RLS/tenant/sucursal/SoD y ninguna acreditación por previsualizar/importar.
ConA: migración limpia/upgrade/restore y recertificación protegida pertinente;
E2E Chromium/WebKit de revisión y autorización. No se ejecutaron esos casos de una
implementación inexistente ni se reportan como PASS.

## Verificación del contrato vigente

La suite189 se ejecuta con el arnés runtime oficial, PG17 en loopback desechable,
sin .env ni envío/consulta bancaria real. Logs:
`artifacts/bank-statement-assistance/contracts-189.log`.
Resultado: **10/10 PASS,0FAIL,0SKIP**. Incluye concurrencia, duplicados, SoD,
RLS, reversos, fecha conciliada y vencimiento. No sustituye la certificación de
importación/conciliación nueva.

**NO-GO del flujo nuevo hasta decisión e implementación probada.** El bloqueo se
limita al nuevo contrato de evidencia/confirmación. No hay defecto demostrado en
la acreditación189 por la ausencia de una funcionalidad explícitamente diferida.
