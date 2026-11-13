# Versiones de productos de ahorro — cierre UI, 2026-11-12

## Alcance y estado

GO técnico local del cambio de presentación. No se reconstruyó el versionado:
crear producto/nueva versión, límites, inactividad, expectedVersion, errores409,
actualización de listas, bloqueo de doble envío y conservación de cuentas/solicitudes
ya estaban implementados. Se conservan backend, APIs, permisos y PostgreSQL.

Cambios puntuales en `accounts.page.ts/html/scss`:
- Historial consultable desde cada producto sin iniciar edición ni exigir el permiso
  de modificación; el GET autorizado existente valida acceso y tenant en servidor.
- Fechas y autor reales de publicación, motivo y número de versión. Se explica que
  la publicación marca el inicio de uso para nuevas solicitudes, no una fecha
  retroactiva. No se inventan intervalos ni estados administrativos.
- Carga, error y reintento explícitos. Un error no se representa como historia vacía;
  generación de consultas invalida respuestas tardías al cerrar/cambiar producto.
- Comparación anterior/propuesta para cada condición editable, calculada del payload
  existente, excluyendo el motivo y la afiliación derivada. No convierte importes a
  números ni recalcula límites/tasas. Nombres empresariales, booleanos Sí/No, sin enums.
- Tabla con caption/encabezados, región de scroll compartida de la aplicación,
  acciones y estilos existentes, texto largo con ajuste. Sin dependencias nuevas.

## Recorrido

Configuración → Configuración de cuentas → Productos de cuentas:
1. «Historial» muestra versiones sin abrir el formulario ni publicar.
2. «Nueva versión» parte de la vigente y permite editar parámetros admitidos.
3. Revisar tabla «Condiciones modificadas», escribir motivo y publicar. La versión
   esperada protege concurrencia; un conflicto conserva datos y ofrece cargar la vigente.
4. Cuentas abiertas y solicitudes anteriores conservan su versión. Las nuevas usan
   la publicada. No se cambia producto/tipo ni se trasladan cuentas históricas.

Las tasas **no son campos editables de account_product_versions**: el backend173
exige interest_rate NULL. «Intereses» reutiliza condiciones fechadas por producto,
solicitud/aprobación independiente, términos fiscales y auditoría. Su vigencia puede
alcanzar cuentas existentes del producto según ese contrato, a diferencia de límites
versionados de apertura. Comisión también mantiene su propio flujo aprobado.
No se hace pasar una nueva versión general por aprobación de intereses/comisiones.
Modificar esa distinción sería una regla financiera nueva y queda fuera del alcance.

## Evidencia de pruebas

`artifacts/savings-product-versions/` (ignorado por Git):
- RED:52PASS/2FAIL; las dos pruebas nuevas reproducen ausencia de comparación e
  historial independiente. No se eliminaron ni debilitaron pruebas existentes.
- GREEN focal inicial:74/74, cuentas/intereses/comisiones.
- Final: `npm run verify` PASS (tipos app/spec, entitlements, arquitectura).
- Frontend completo ChromeHeadless:1794/1794PASS, cero fallos; cuatro pruebas nuevas
  de comparación, consulta sin editar, error/reintento y respuesta tardía.
- PostgreSQL desechable con runtime oficial:7/7PASS,0SKIP en
  postgres-customer-accounts-product-versions.test.ts. HTTP real:201,403,404,400,
  versión esperada409, dos publicadores concurrentes con un solo ganador, auditoría,
  cuentas y solicitudes antiguas conservadas/nuevas usan vigente, aislamiento.

No ejecutado: build de producción, empaquetado, deploy, commits, WebKit/Firefox ni
nuevo E2E de navegador contra API. El harness E2E habitual genera builds productivos
por lo que no se invocó ante la prohibición expresa. No se declara cobertura
cross-browser nueva ni certificación productiva. Una revisión visual adicional en
navegadores queda como límite, no como prueba aprobada.

No cambiaron schema190, baselines, migraciones, versión1.5.3 ni bases persistentes.
No se tocó Admin ni trabajo documental anterior. La certificación de release previa
no incorpora automáticamente este nuevo diff frontend: incluirlo y revisarlo en la
siguiente preparación autorizada. Fuente de verdad financiera sigue en backend y PG.
