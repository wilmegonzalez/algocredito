# Evolución del Inicio general — 2026-11-19

El Inicio general reutiliza los bloques configurables y el contrato de
`GET /api/dashboard`. Los indicadores muestran saldo de calendario de
préstamos activos, importe pendiente de cuotas vencidas, cobros confirmados
del mes y clientes activos. Sus importes conservan la separación por moneda.
Las tarjetas enlazan a los módulos autorizados, incluida Cobranza con
`filtro=vencidas`. La sucursal se sigue seleccionando en la cabecera del
producto. La fecha de corte se toma del servidor.

«Cobros por mes» muestra la serie existente en la moneda indicada por el
servidor. Las ventanas de 3 y 6 meses comparten escala visual y respuesta.
Cada mes muestra su importe y el último indica que está en curso. No se
presentan variaciones, desembolsos por período ni distribución financiera
sin un contrato de datos aplicable. Los reintentos de indicadores y pendientes
son independientes. Los espacios de trabajo por función conservan su diseño.

Frontend `verify` y 1919/1919 unitarias. E2E 2/2 en Chromium y WebKit con
datos desechables, serie sintética para la variante positiva y una lectura
real para el estado vacío. PostgreSQL 82/82 en rol runtime, incluyendo
exactitud, moneda, fecha operativa, permisos y alcance. Logs temporales en
`/tmp/ac-dashboard-{verify,pg,e2e}.log`. La compilación de navegador fue
de desarrollo en el arnés local. API, reglas financieras y archivos de
Reportes quedan fuera de los cambios de esta tarea.
