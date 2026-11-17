# Alta de tarjeta: desafío 3DS pendiente — 2026-11-16

## Causa reproducida

El registro aportado muestra HTTP 201 de la sesión temporal y HTTP 200 de continuar,
con `data.estado=desafio_pendiente` y `data.challengeUrl`. No prueba aprobación ni registro
final. La frontera frontend solo aceptaba aprobada/rechazada/pendiente, descartaba la
respuesta de continuar (salvo verificado=true) y dependía de un challenge inicial. El
contrato method-only entrega inicialmente solo Method; por tanto se perdía el siguiente
paso entregado por continuar. Reproducción local: dos pruebas RED con RESPONSE_INVALID.

## Corrección mínima

- Se admite ese estado explícito en continuar y polling. La respuesta de continuar con
  desafío se procesa sin sobrescribirla mediante una segunda lectura.
- La URL usa la validación existente: HTTPS, mismo origen del proveedor configurado,
  sin credenciales. No se construye desde sid ni se habilitan orígenes arbitrarios.
- El modal abre el desafío y conserva el mismo iframe al recibir polling repetido;
  no reinicia lo que el usuario está completando ni duplica continuar.
- Pendiente/desafío/load/HTTP 200 nunca significan aprobación. El registro continúa
  exigiendo el estado aprobado y la confirmación del método real. TTL, generaciones,
  descarte de respuestas tardías, recuperación, sandbox y tokenización permanecen.
- Sin cambios en Billing Core, AlgoBack, precios, contratos monetarios, versiones,
  migraciones o permisos. Manifiestos 1.5.8 conservados, trabajo ajeno preservado.

## Evidencia local

- RED: dos casos fallan con el estado observado; no se archivaron tokens del usuario.
- GREEN focal de Suscripción: 197/197; frontend completo 1870/1870; verify PASS.
- WebKit con app/API/PostgreSQL reales y proveedor simulado loopback: 12/12 E2E.
  Caso nuevo: method-only → continuar devuelve desafio_pendiente → iframe visible →
  polling no lo recarga → banco simulado confirma → Visa enmascarada registrada.
  Una sola continuación y ningún cobro adicional. También pasan cancelación,
  vencimiento/recuperación y cambios de plan del arnés.
- PostgreSQL Billing del mismo arnés: 101 PASS, 0 FAIL, 0 SKIP.
- Logs /tmp/payment-challenge-{red,green,frontend,verify,webkit}.log.

Comando E2E utilizado: `BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1
BILLING_E2E_BROWSER=webkit bash deployment/tests/billing-local-e2e.test.sh`.
Se compila development en temporal; no build productivo, paquete, commit, push ni deploy.

## Límite del dictamen

GO técnico local de esta compatibilidad frontend. No se contactó al proveedor real ni
se reutilizaron sesiones, tarjetas, cookies o credenciales aportadas. La ausencia de
respuesta de un recurso antifraude en Safari no demuestra por sí sola su causa ni que
el banco rechazó la tarjeta. El resultado real del banco y la política de framing de la
página challenge deberán observarse en el flujo real una vez publicado por el propietario;
no se relajaron CSP, sandbox ni verificaciones para aparentar éxito.
