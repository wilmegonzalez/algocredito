# Auditoría de conteos frontend —2026-11-08

**Dictamen: GO técnico local de la suite frontend actual.** No hay una caída
reproducida a 1683 pruebas ni pérdida de archivos descubiertos. Se restituyen dos
aserciones concretas que habían dejado de ser explícitas durante el rediseño.
No cambia código de aplicación, Financial Core, versión, API, schema o baseline.
No se ejecutan bases persistentes, producción, commit, push ni deploy.

## Evidencia del conteo

| Fuente/estado | Resultado | Interpretación |
| --- | --- | --- |
| HEAD `7444d2cd6a76c83ce3d39e79acc486e1f33abfff`, copia Git limpia temporal | 1676/1676 PASS | Base reproducida con dependencias instaladas actuales |
| Log anterior `artifacts/portfolio-ux/verify-full.log` | 1693/1693 PASS | Corte anterior del árbol sin commit |
| Cierre del expediente documentado en `frontend/docs/LOAN_FILE_REDESIGN.md` | 1694/1694 | Añade la prueba del anexo pendiente |
| Árbol actual, inventario runtime por nombre y suite | 1694/1694 PASS, 0 skipped | Comparación exacta con HEAD |
| Árbol final tras restitución de aserciones, `npm run verify:full` | 1694/1694 PASS y build | Tipos, entitlements y arquitectura también PASS |
| 1683 como total actual | NO COMPROBADO | No hay log final ni snapshot disponible con ese total |

El log de cartera está fechado antes del cambio del expediente que añade
«un anexo elegido y no enviado se nombra, dice que falta adjuntarlo y se puede
quitar». Es un caso adicional, no un reemplazo: explica 1693 frente a 1694.
Los informes por módulo conservaban resultados de distintos momentos; su orden
en PROJECT_STATE no era una serie de ejecuciones cronológicas del mismo árbol.
No existe un commit intermedio de esos trabajos sin commit: no se inventa una
revisión Git para el corte 1693.

En los logs sí aparecen líneas `Executed 1683 of 1693` y `Executed 1683 of 1694`:
son contadores parciales del reporter progress, no totales finales. No basta
esta coincidencia para afirmar que esa fue la fuente del número comunicado por
el propietario. Sin su log/comando original no se puede atribuir una causa exacta
a un supuesto TOTAL 1683. Tampoco se presenta esa ausencia de evidencia como una
pérdida de once pruebas ni se reconstruyen pruebas artificialmente para compensarla.

## Diferencia exacta HEAD → árbol actual

Se capturó `onSpecComplete` de Karma en ambas ejecuciones, con suite, título,
éxito y skipped. El reporter temporal solo observa resultados: no filtra casos.
La copia HEAD usa `git archive` en `/tmp/algocredito-test-audit.*`, comparte solo
node_modules y no cambia el working tree. No implica reinstalación histórica de
dependencias; se usa el mismo runner instalado para aislar el efecto del código.

| Suite | HEAD | Actual | Diferencia |
| --- | ---: | ---: | ---: |
| CollectionGoalsPage | 10 | 17 | +7 |
| PortfolioManagementPage | 4 | 8 | +4 |
| Componentes del detalle de préstamo | 8 | 11 | +3 |
| Resumen del préstamo sin desembolsar, archivo nuevo | 0 | 3 | +3 |
| Componentes presentacionales de pagos | 13 | 14 | +1 |
| Resto | 1641 | 1641 | 0 |
| Total | 1676 | 1694 | +18 |

Coinciden 1674 nombres completos antiguos. Los otros dos fueron renombrados en
el rediseño del expediente y conservan casos equivalentes:

1. «presenta progreso, atraso y montos derivados sin modificar el préstamo» →
   «el atraso y los montos derivados salen una sola vez del resumen, sin modificar
   el préstamo». Se mantienen atraso, importe y próxima fecha; se añade ausencia
   de mutación. Se restituye explícitamente el número de próxima cuota = 1.
   El antiguo `LoanSummary.progress = 25` medía importe pagado/total pagadero en
   un componente retirado de esa presentación; no se impone ese valor al progreso
   por cuotas del resumen actual. `loan-overview.logic.spec.ts` conserva pruebas
   de progreso 33/100/0, próxima cuota y atraso. No se modifica fórmula alguna.
2. «mantiene etiquetas de pagos y condiciones en componente presentacional» →
   «mantiene etiquetas de pagos en componente presentacional». Las condiciones
   pasaron de Historial a Resumen. Se restituye allí la aserción visible «Mensual»;
   la aserción del método de pago «Efectivo» y del tipo de pago siguen presentes.

Son dos aserciones añadidas a pruebas existentes, por eso el total no aumenta.
No se restauran componentes obsoletos ni se cambian expectativas para ocultar fallos.

## Descubrimiento y exclusiones

- `angular.json`: `@angular/build:karma`, sin include/exclude particulares.
- Descubrimiento oficial con `**/*.spec.ts` y exclude vacío: 210 archivos;
  los 209 archivos versionados bajo src están incluidos. El archivo adicional es
  `loan-overview-panel.component.spec.ts`. No hay archivos .spec eliminados.
- `tsconfig.spec.json`: `src/**/*.spec.ts` y `src/**/*.d.ts`.
- `karma.conf.cjs`: Jasmine, reporter progress, ChromeHeadless. Sin filtros de
  nombres. Estos archivos y scripts npm no cambiaron frente a HEAD.
- Análisis AST de src: ningún `fit`, `fdescribe`, `xit` o `xdescribe`. Inventario
  runtime: cero skipped, cero fallidos. Se inspeccionan llamadas `pending`:
  las coincidencias son helpers locales de expedientes, no exclusiones Jasmine.
- 1660 llamadas estáticas a `it` producen 1694 casos: las tablas y bucles
  parametrizados generan múltiples casos. Contar líneas `it(` no equivale a
  contar pruebas ejecutadas.
- Playwright es otro runner: sus patrones/configuraciones y `.e2e.ts` no entran
  en el total Jasmine 1694. Los cambios previos de access/accounts adaptan el
  acceso a las pestañas sin quitar casos; receipt añade una prueba de integridad
  y conserva autorización. Ninguna de esas modificaciones explica una baja
  del total Angular. No se vuelve a ejecutar toda la batería E2E para esta
  auditoría, que no cambia producto ni esos contratos.
- Pruebas de seguridad, préstamos, cuentas, contabilidad, caja y demás módulos
  siguen descubiertas. Los cambios de nombres/aserciones están delimitados arriba;
  no se han tocado suites P0, migraciones ni reglas financieras.

## Evidencia conservada y límites

`artifacts/frontend-test-count-audit/` (ignorado por Git):
`verify-full.log`, `verify-full-final.log`, `head-inventory-run.log`,
`current-inventory-run.log`, `head-runtime.json`, `current-runtime.json`,
`runtime-diff.json`, `source-inventory.json` y `discovery.json`.

La auditoría contrasta identidad y ejecución de casos y revisa los diffs de
aserciones; no es una medición porcentual de cobertura de ramas ni una nueva
recertificación financiera. Build con avisos preexistentes de otros módulos,
sin errores. Para explicar un TOTAL 1683 auténtico haría falta el log/comando y
el checkout de esa ejecución; no hay evidencia para declarar esa caída.
