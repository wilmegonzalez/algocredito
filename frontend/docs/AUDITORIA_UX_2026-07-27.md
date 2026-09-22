# Auditoría visual, de experiencia y lenguaje

Fecha de cierre: 28 de julio de 2026

## Alcance revisado

Se inspeccionaron las rutas, páginas, formularios, tablas, modales, mensajes,
estados y estilos del frontend Angular. La pantalla pública de acceso se validó
en el navegador a 390 × 844 y 1440 × 900. Con la sesión autenticada suministrada
se inspeccionaron con datos reales el resumen, clientes, préstamos, pagos,
cobranza, reportes, equipo y horarios de acceso. La sesión expiró antes de las
últimas rutas; roles, auditoría, configuración, suscripción y perfil se
terminaron mediante revisión de plantillas, estilos, permisos y compilación.

## Defectos prioritarios encontrados

1. Estados, acciones de auditoría y códigos operativos podían aparecer en inglés.
2. Errores HTTP técnicos podían llegar directamente a notificaciones y formularios.
3. La auditoría mostraba metadatos como JSON sin una explicación comprensible.
4. Varios botones se deshabilitaban sin indicar el requisito pendiente.
5. Formularios permitían enviar datos inválidos o parecían no responder.
6. Los modales no compartían un manejo uniforme de foco, Escape y restauración del foco.
7. Existían textos técnicos visibles: backend, tokens, TOTP, bypass y webhooks.
8. Había tamaños tipográficos de 7 a 10 px y controles táctiles menores de 44 px.
9. El historial formal de préstamos mostraba estados y tipos internos sin traducir.
10. El cierre manual de algunas notificaciones no era accesible como botón.

## Cambios aplicados

- Se centralizaron estados, frecuencias, tipos de pago, requisitos, entidades,
  acciones y campos de auditoría en `ui-language.ts`.
- Se añadió una presentación segura y uniforme de errores en `ui-error.ts`;
  conserva el código de referencia y oculta consultas, columnas y trazas.
- El interceptor HTTP aplica la presentación amigable también después de reintentos.
- Se añadieron componentes reutilizables para estados y requisitos pendientes.
- Se añadió una directiva reutilizable para diálogos: foco inicial, ciclo de Tab,
  cierre con Escape y restauración del foco.
- Auditoría general y del préstamo muestran acción, actor, recurso, fecha,
  cambios y motivo en español. El JSON técnico dejó de ser la vista principal.
- Los detalles técnicos de auditoría general solo se ofrecen al propietario.
- Se añadieron explicaciones visibles para requisitos de desembolso, creación de
  préstamo, pagos y activación de planes.
- Los principales formularios bloquean doble envío y consideran el estado
  inválido del formulario.
- Se reemplazaron textos técnicos por instrucciones orientadas al usuario.
- Se mejoró el piso de legibilidad, foco visible, reducción de movimiento,
  modales móviles, desplazamiento de tablas y tamaños táctiles.
- Se aumentó la legibilidad de reportes, cobranza, pagos, préstamos, equipo,
  horarios, roles, productos, suscripción y políticas.
- Se configuró `es-DO` como locale global de Angular y se tradujeron las
  abreviaturas mensuales que el resumen recibe del backend.
- Se corrigió la descripción de clientes activos para distinguir clientes de
  préstamos activos.
- Los paginadores de cobranza, selectores de horario y bypass tienen nombres
  accesibles; los controles bloqueados explican la causa.
- Las tablas financieras conservan desplazamiento horizontal contenido para no
  perder columnas ni desbordar la página en móvil.
- La pantalla de acceso quedó sin desbordamiento horizontal a 390 y 1440 px.

## Componentes comunes

- `core/status-badge.component.ts`
- `core/pending-requirements.component.ts`
- `core/accessible-dialog.directive.ts`
- `core/ui-language.ts`
- `core/ui-error.ts`

## Ejemplos de traducción

| Código interno | Presentación |
| --- | --- |
| `PENDING_APPROVAL` | Pendiente de aprobación |
| `APPROVED_PENDING_DOCUMENTS` | Aprobado, pendiente de documentos |
| `READY_FOR_DISBURSEMENT` | Listo para desembolso |
| `READY_TO_APPLY` | Listo para aplicar |
| `PAYMENT_REVERSED` | Pago revertido |
| `DOCUMENT_UPLOADED` | Documento cargado |
| `previousStatus` | Estado anterior |
| `PRODUCT_GUARANTEES` | Garantías requeridas por el producto |

## Verificación

- `npx tsc -p tsconfig.spec.json --noEmit`: correcto.
- `npm run build`: correcto.
- Tamaño inicial de producción: 353.31 kB; transferencia estimada: 98.19 kB.
- Navegador, 390 × 844: sin desbordamiento horizontal.
- Navegador, 1440 × 900: paneles completos, sin desbordamiento horizontal.
- Karma compila todas las pruebas, pero el entorno restringido impide abrir
  `0.0.0.0:9876` (`EPERM`); no es un fallo de las pruebas.

## Decisiones funcionales pendientes

1. Definir un permiso backend específico para consultar detalles técnicos de
   auditoría si debe incluir a alguien además del propietario.
2. Definir el canal real de activación de suscripciones; la interfaz ya no
   promete una compra en línea inexistente.

No se cambiaron reglas financieras, permisos ni códigos almacenados.
