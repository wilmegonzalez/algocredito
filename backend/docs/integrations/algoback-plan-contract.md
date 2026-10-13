# Contrato externo de planes AlgoBack para AlgoCrédito

Este documento define el contrato HTTP que AlgoCrédito consume. No contiene
credenciales ni describe implementación interna de AlgoBack.

## GET /api/w/planes

Contrato centralizado de AlgoBack: AlgoCrédito se adapta a él y no le pide
campos propios. La ruta firmada y enviada debe conservar exactamente
`/api/w/planes`. Se espera HTTP 200 y este cuerpo:

```json
{
  "success": true,
  "data": [
    {
      "codigo": "esencial",
      "acepta_sin_rnc": true,
      "nombre": "Esencial",
      "moneda": "USD",
      "precios": { "mensual": 12, "anual": 120, "equivalente_mensual_anual": 10 },
      "limites": { "users": 2, "clients": 500, "activeLoans": 500, "branches": 1, "loanProducts": 3 },
      "modulos": []
    },
    {
      "codigo": "profesional",
      "acepta_sin_rnc": false,
      "nombre": "Profesional",
      "moneda": "USD",
      "precios": { "mensual": 24, "anual": 240, "equivalente_mensual_anual": 20 },
      "limites": { "users": 8, "clients": 5000, "activeLoans": 5000, "branches": 5, "loanProducts": 15 },
      "modulos": ["collections", "portfolio", "cash"]
    },
    {
      "codigo": "avanzado",
      "acepta_sin_rnc": false,
      "nombre": "Avanzado",
      "moneda": "USD",
      "precios": { "mensual": 39, "anual": 390, "equivalente_mensual_anual": 32.5 },
      "limites": { "users": 20, "clients": 15000, "activeLoans": 15000, "branches": 12, "loanProducts": 40 },
      "modulos": ["collections", "portfolio", "cash", "accounting", "employees", "payroll"]
    },
    {
      "codigo": "empresarial",
      "acepta_sin_rnc": false,
      "nombre": "Empresarial",
      "moneda": "USD",
      "precios": { "mensual": 69, "anual": 690, "equivalente_mensual_anual": 57.5 },
      "limites": { "users": null, "clients": null, "activeLoans": null, "branches": null, "loanProducts": null },
      "modulos": ["collections", "portfolio", "cash", "accounting", "employees", "payroll"]
    }
  ]
}
```

El catálogo debe contener una vez cada código comercial: `esencial`, `profesional`,
`avanzado` y `empresarial`. Los valores del ejemplo son solo ilustrativos:
AlgoBack es la autoridad comercial y `nombre`, precios, límites y qué módulos
trae cada plan se aceptan tal como vengan, sin compararlos con valores locales.
Puede incluir además `internal_full`, con el mismo objeto del plan Empresarial,
los tres precios en cero, cinco límites `null` y los seis módulos conocidos.
Se lee para confirmar suscripciones, pero se excluye de todos los catálogos
y recomendaciones para clientes. No requiere otra ruta ni flags del navegador.
Un cambio de precio en AlgoBack se refleja en AlgoCrédito sin desplegarlo.
`acepta_sin_rnc` viene del catálogo remoto y decide qué planes admiten
clientes sin RNC ni cédula; no se fija por código de plan.

AlgoCrédito solo valida compatibilidad técnica. El schema es estricto en todos
los niveles: un campo ausente o inesperado, un código desconocido o repetido, un
módulo desconocido o repetido, una moneda distinta de `USD`, un precio no
positivo en un plan comercial, un interno sin precios cero/FULL/ilimitados,
o un precio con más de dos decimales, o precios incoherentes entre sí
(`anual = equivalente_mensual_anual × 12`, o `equivalente_mensual_anual =
anual / 12` redondeado a céntimos, y `equivalente_mensual_anual ≤ mensual`: las
mismas restricciones que tiene `algoback_plan_catalog` desde la migración 137)
invalida
la respuesta completa (`ALGOBACK_RESPONSE_INVALID`) y se conserva el último
catálogo confirmado.

### Campos de compatibilidad

AlgoBack publica hoy, además, `plan`, `precio_mensual`, `precio_anual_por_mes`
e `incluye`. Están declarados en el schema (sigue siendo estricto) y son
opcionales. Si vienen, `plan` debe ser igual a `codigo`, `precio_mensual` a
`precios.mensual` y `precio_anual_por_mes` a `precios.equivalente_mensual_anual`;
si no, la respuesta es inválida. Después se ignoran: el mapper lee solo los
campos canónicos. `incluye` se valida como lista de textos y no se usa.

### Traducción al modelo interno

`algoback-catalog.mapper.ts` traduce cada plan; AlgoBack no devuelve estos
nombres y no se le exigen:

| AlgoBack | AlgoCrédito |
|---|---|
| `codigo` | `plan` |
| `precios.mensual` / `anual` / `equivalente_mensual_anual` | `precio_mensual` / `precio_anual` / `precio_anual_por_mes` |
| `limites.users` / `clients` / `activeLoans` / `branches` / `loanProducts` | `usuarios` / `clientes` / `prestamos_activos` / `sucursales` / `productos` |
| `nombre`, `moneda`, `modulos` | iguales |
| — | `incluye`: texto visual propio por código de plan (`INCLUDED_FEATURES_BY_EXTERNAL_PLAN`) |

## Semántica técnica

- En límites, un entero positivo es el máximo. `null` significa **UNLIMITED**.
  No significa desconocido, cero, ausente ni fallback local.
- Los únicos módulos válidos son `accounting`, `payroll`, `employees`,
  `collections`, `portfolio` y `cash`.
- `modulos` describe qué ofrece cada plan en venta. No concede nada a un
  tenant por sí mismo: los módulos efectivos salen del entitlement confirmado
  de su suscripción (o de la prueba local). `incluye` es texto visual de
  AlgoCrédito, no viene de AlgoBack y jamás participa en autorización.
- Los precios CLOUD son autoridad exclusiva de AlgoBack. AlgoCrédito los
  proyecta, pero no los sustituye con la tabla local `plans`.
- El ahorro anual se deriva como `precios.mensual * 12 - precios.anual`.

La API de AlgoCrédito agrega `subscription.entitlements` versión 1 a sesión y
detalle; no es un campo nuevo exigido al proveedor. Los guards y cupos usan
`getEffectiveEntitlements`; Angular consume flags/cupos. Las claves técnicas y
fronteras provienen de un contrato compartido, sin matrices comerciales locales.
Véase [modelo canónico y compatibilidad](effective-entitlements.md).

## POST #2 y POST #10

`POST /api/w/suscripciones` acepta los cuatro códigos contractuales. El cliente
envía `tenant_id`, `plan`, `ciclo` y `referencia_externa`; nunca monto, precio
ni moneda. `fecha_primer_cobro` es opcional: se omite para la contratación con
cobro inicial inmediato conforme al contrato operativo confirmado. No se toma
de trialEndsAt. No está demostrada una nueva alta desde un contrato CANCELADA;
la ruta web la mantiene bloqueada hasta contar con contrato verificable.

`POST /api/w/suscripciones/:id/plan` acepta los mismos cuatro códigos y envía
solo `plan`, `ciclo` y `aplicar`. Nunca monto, precio ni moneda.

`GET /api/w/suscripciones/:id` puede devolver esos cuatro códigos o
`internal_full`. Este último exige monto cero y `proximo_cobro: null`. Los
schemas de POST de contratación/cambio mantienen únicamente los comerciales. `emprendedor`, `STARTER`, `PRO`, `BUSINESS` y `ENTERPRISE` no son
códigos externos válidos del contrato nuevo.

## Suscripción interna y confirmación administrativa

La política de este checkout distingue lectura de contratación. `internal_full`
es proyectado a `INTERNAL_FULL`; habilita los módulos/límites remotos mediante
el entitlement habitual, sin excepciones en guards. Los comandos comerciales
rechazan tanto seleccionarlo como modificar una suscripción interna actual.
Billing publica `billingMode: INTERNAL` para ocultar la gestión comercial.

El endpoint autenticado de máquina
`POST /internal/platform/tenants/:tenantId/subscription/algoback-link` confirma
una suscripción ya creada por AlgoBack, con `externalSubscriptionId` y `reason`.
Exige actor firmado, idempotencia y pertenencia comprobada mediante `tenant_id`
remoto y el vínculo del cliente externo. Audita la confirmación y los cambios.
No crea ni asigna un plan remoto. Véase
[modelo, autorización, auditoría y pruebas](algoback-internal-plan-design.md).

El objeto interno descrito es el contrato soportado por este checkout;
publicación, asignación administrativa y rechazo de la contratación de clientes
en el servidor AlgoBack siguen pendientes de validación externa.
