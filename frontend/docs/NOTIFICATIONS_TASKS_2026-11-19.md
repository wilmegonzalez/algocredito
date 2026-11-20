# Notificaciones y «Mis tareas» — fallos corregidos (2026-11-19)

Se revisaron la campana, la bandeja `/notificaciones`, «Mis tareas», los avisos de Cobranza, Cuentas y
administración que llegan por esos canales, y su backend (outbox, worker, entrega revalidada, alcance de
sucursal y cartera, auditorías 13.x). Funcionan y se conservan sin cambios: categorías ACTION/INFO/SYSTEM,
contador solo de acción, sondeo con un solo líder entre pestañas, revalidación de permisos al abrir,
contenido oculto si ya no hay acceso, reglas de destinatarios y la agenda con bloqueo y 409.

## Fallos corregidos

| Fallo | Corrección |
|---|---|
| Respuesta tardía de otra bandeja, página o filtro pintaba la lista vigente (bandeja, campana y «Mis tareas») | Cada consulta cancela la anterior |
| La lista no traía el contador de acción y el icono quedaba desfasado hasta el siguiente sondeo | `GET /notifications` añade `actionCount` (mismo cálculo que `/unread-count`, sin depender de la bandeja elegida) |
| Las demás pestañas solo recibían el contador de no leídas | El mensaje entre pestañas lleva ambos; acción nunca supera no leídas |
| Abrir un aviso cuyo recurso ya no existe o ya no se puede ver lo dejaba leído en el servidor, pero no en la campana, y el contador no cambiaba | Queda leído en pantalla y el contador se recalcula en el servidor |
| Un aviso sin acceso (`restricted`) se mostraba igual que los demás, con icono de abrir | Se ve apagado, sin icono de destino |
| Nada distinguía en la lista lo que pide acción | Etiqueta «Requiere tu acción» |
| Estado vacío idéntico en todas las bandejas | Texto propio de cada bandeja y del filtro de no leídas |
| Completar una tarea que otra persona ya cerró (409/404) dejaba la fila con su botón | La lista se recarga; el contador global se consulta sin esperar el mínimo de un minuto |

Sin migraciones, schema, permisos, reglas financieras ni canales externos. El único cambio de API es el campo
aditivo `actionCount`.

## Pruebas

- Unitarias: 13 nuevas o ampliadas (estado entre pestañas, campana, bandeja y «Mis tareas»); RED 13 FAIL con el
  código anterior. Frontend 1931/1931 y `npm run verify` PASS.
- Backend: `postgres-notifications-security` comprueba que la lista y el icono cuentan lo mismo, en
  cualquier bandeja y sin contar avisos de otra empresa. Suites PostgreSQL de notificaciones, agenda y centro de tareas
  47/47 en clúster desechable. Unitarias 1188 PASS/251 SKIP condicionales; build PASS.
- E2E `playwright.notifications-tasks.config.ts` (datos sintéticos): la respuesta retenida llega con una fila
  marcada que no debe aparecer en la bandeja, la campana y «Mis tareas» (1440 y 390 px). Chromium 2/2,
  WebKit 2/2; RED 2/2 con el código anterior.

```bash
LOCAL_UI_DEVELOPMENT=1 ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 CASH158_UI_E2E=1 \
  VISUAL_BROWSER=chromium LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.notifications-tasks.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

## Pendiente

- El contador de «Mis tareas» no se sincroniza entre pestañas (se actualiza al navegar, volver a la pestaña
  o cada cinco minutos). Compartirlo exigiría un segundo canal como el de notificaciones; no se añadió.
