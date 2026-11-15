# Acceso centrado —2026-11-14, segunda revisión

Alcance exclusivo frontend. Marca fuera del formulario, tarjeta de ancho460px,
jerarquía más clara, campos con estados de foco/hover, alternativa passkey con icono
y separador y registro al pie. Se conserva la presentación específica de alta/setup,
los estados MFA, selección de empresa y códigos, y todos los eventos de autenticación.
TypeScript solo añade el icono KeyRound ya instalado; sin cambio de servicios.

Corrección de recuperación: el enlace se ocultaba con passwordRecoveryEnabled false
o ausente. Ahora siempre aparece en login junto a Contraseña y navega a la pantalla
existente. Esa pantalla conserva la comprobación del backend: con disponibilidad
admite solicitud; sin ella explica que se contacte al responsable y no envía peticiones.
Mostrar el enlace no habilita SMTP ni cambia permisos, tokens o seguridad.

Verificación: typecheck y typecheck:spec PASS,22 pruebas de login/recuperación PASS.
Incluye tres nuevas regresiones DOM para enlace visible con true/false/undefined.
24 combinaciones Chromium/WebKit, claro/oscuro,320/390/1440 y disponibilidad true/false:
centrado, sin desborde, enlace visible y navegación a solicitud o indisponibilidad PASS.
API sintética; no certifica envío de correo real. Build producción PASS con avisos
preexistentes de CSS de otros módulos/imports; login sin aviso CSS.
Capturas/logs: frontend/artifacts/login-redesign-2026-11-14/v2/. La revisión inicial
se conserva en su directorio anterior para comparación. GO local de presentación.

Se preserva el trabajo paralelo. Sin cambios backend, Admin, schema, bases persistentes,
versión, configuración de correo, commit, push ni despliegue.

## Tercera revisión — campos y acciones

Iconos Mail/LockKeyhole de la dependencia actual, prefijos decorativos aria-hidden,
inputs56px/radio14px, fondo y relieve sutiles, halo de foco y prefijo activo.
CTA con degradado, borde, brillo interior, elevación y flecha sobre superficie propia;
passkey con fondo tonal, borde verde y estado hover. Pulsación y movimiento reducido.
Estilos acotados al login; códigos MFA conservan el padding sin prefijo. Sin cambios
funcionales, backend ni dependencias. Recuperación sigue siempre visible.

22 pruebas de acceso/recuperación PASS;12 vistas Chromium/WebKit320/390/1440,
claro/oscuro: sin desborde, visibilidad de recuperación, mostrar/ocultar contraseña,
controles≥44px y capturas de foco PASS. API sintética. Build PASS con advertencia nueva
del CSS de auth (~13.5kB/12kB), sin relajar presupuestos; se mantienen avisos ajenos.
Capturas y logs de esta revisión en frontend/artifacts/login-redesign-2026-11-14/v3/.
