# Contrato externo de planes AlgoBack para AlgoCrédito

Este documento define el contrato HTTP que AlgoCrédito consume. No contiene
credenciales ni describe implementación interna de AlgoBack.

## GET /api/w/planes

La ruta firmada y enviada debe conservar exactamente `/api/w/planes`. Se espera
HTTP 200 y este cuerpo:

```json
{
  "success": true,
  "data": [
    {
      "plan": "esencial",
      "nombre": "Esencial",
      "precio_mensual": 12.00,
      "precio_anual": 120.00,
      "precio_anual_por_mes": 10.00,
      "moneda": "USD",
      "limites": { "usuarios": 2, "clientes": 500, "prestamos_activos": 500, "sucursales": 1, "productos": 3 },
      "modulos": [],
      "incluye": ["Clientes y préstamos", "Pagos y recibos", "Seguimiento de mora", "Reportes básicos", "Aplicación móvil"]
    },
    {
      "plan": "profesional",
      "nombre": "Profesional",
      "precio_mensual": 24.00,
      "precio_anual": 240.00,
      "precio_anual_por_mes": 20.00,
      "moneda": "USD",
      "limites": { "usuarios": 8, "clientes": 5000, "prestamos_activos": 5000, "sucursales": 5, "productos": 15 },
      "modulos": ["collections", "portfolio", "cash"],
      "incluye": ["Todo lo incluido en Esencial", "Cobranza avanzada", "Gestión y análisis de cartera", "Caja y conciliación"]
    },
    {
      "plan": "avanzado",
      "nombre": "Avanzado",
      "precio_mensual": 39.00,
      "precio_anual": 390.00,
      "precio_anual_por_mes": 32.50,
      "moneda": "USD",
      "limites": { "usuarios": 20, "clientes": 15000, "prestamos_activos": 15000, "sucursales": 12, "productos": 40 },
      "modulos": ["collections", "portfolio", "cash", "accounting", "employees", "payroll"],
      "incluye": ["Todo lo incluido en Profesional", "Contabilidad", "Gestión de empleados", "Nómina"]
    },
    {
      "plan": "empresarial",
      "nombre": "Empresarial",
      "precio_mensual": 69.00,
      "precio_anual": 690.00,
      "precio_anual_por_mes": 57.50,
      "moneda": "USD",
      "limites": { "usuarios": null, "clientes": null, "prestamos_activos": null, "sucursales": null, "productos": null },
      "modulos": ["collections", "portfolio", "cash", "accounting", "employees", "payroll"],
      "incluye": ["Todo lo incluido en Avanzado", "Capacidad operativa ilimitada", "Todos los módulos actuales"]
    }
  ]
}
```

El catálogo debe contener una vez cada código: `esencial`, `profesional`,
`avanzado` y `empresarial`. `nombre`, precios, moneda, límites y módulos deben
coincidir con esta matriz. Un campo ausente, código adicional, módulo
desconocido o valor diferente invalida la respuesta completa y se conserva el
último catálogo confirmado.

## Semántica técnica

- En límites, un entero positivo es el máximo. `null` significa **UNLIMITED**.
  No significa desconocido, cero, ausente ni fallback local.
- Los únicos módulos válidos son `accounting`, `payroll`, `employees`,
  `collections`, `portfolio` y `cash`.
- `modulos` concede capacidades funcionales. `incluye` es únicamente texto
  visual y jamás participa en autorización.
- Los precios CLOUD son autoridad exclusiva de AlgoBack. AlgoCrédito los
  proyecta, pero no los sustituye con la tabla local `plans`.
- El ahorro anual se deriva como `precio_mensual * 12 - precio_anual`.

## POST #2 y POST #10

`POST /api/w/suscripciones` acepta los cuatro códigos contractuales. El cliente
envía `tenant_id`, `plan`, `ciclo`, `fecha_primer_cobro` y
`referencia_externa`; nunca monto, precio ni moneda.

`POST /api/w/suscripciones/:id/plan` acepta los mismos cuatro códigos y envía
solo `plan`, `ciclo` y `aplicar`. Nunca monto, precio ni moneda.

`GET /api/w/suscripciones/:id` debe devolver uno de esos cuatro códigos como
plan actual. `emprendedor`, `STARTER`, `PRO`, `BUSINESS` y `ENTERPRISE` no son
códigos externos válidos del contrato nuevo.

## TEMPORARY ALGOBACK COMPATIBILITY

Mientras una respuesta válida de #17 todavía omita `modulos`, AlgoCrédito
aplica una matriz transitoria basada **exclusivamente** en `plan`:

- `esencial`: ninguno.
- `profesional`: `collections`, `portfolio`, `cash`.
- `avanzado` y `empresarial`: los seis módulos válidos.

Esta compatibilidad nunca usa `nombre`, `incluye` ni coincidencias difusas, y
no acepta planes desconocidos. Debe retirarse cuando: **Todos los ambientes
AlgoBack usados por AlgoCrédito entregan `modulos` contractual y han sido
verificados mediante contract/sandbox tests.**
