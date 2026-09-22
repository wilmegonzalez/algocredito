# Pruebas de extremo a extremo

```bash
npm run e2e            # headless
npm run e2e:headed     # viendo el navegador
```

Necesitan el backend en `http://localhost:3000` y el frontend en
`http://localhost:4200`, con la base de datos de un entorno controlado.

## Cómo funcionan

Usan **la API y la base de datos reales**, no simulaciones: un `mock` aquí
escondería justo los fallos de integración que estas pruebas existen para
encontrar.

- `global-setup.ts` crea una empresa desechable con cliente, préstamo,
  producto y desembolso, suscrita al plan `ADVANCED` para que todos los
  módulos (Cobranza, Caja, Empleados, Nómina) estén habilitados. No guarda
  ninguna sesión.
- `navigation.ts` abre una sección del menú desplegando su grupo si está
  plegado y buscando solo en la barra lateral: los accesos rápidos del panel
  repiten nombres del menú.
- `responsive.e2e.ts` recorre las pantallas principales a 375 px y 1 280 px:
  sin desplazamiento horizontal, con título visible y sin errores de consola.
- `global-teardown.ts` borra la empresa al terminar.
- La contraseña se **genera en cada ejecución**. No hay ninguna credencial
  fija en el repositorio, y la empresa no sobrevive a la corrida.

## Por qué se comparte un navegador vivo, no un `storageState`

AlgoCredito **rota el token de refresco en cada uso** y detecta la
reutilización. Guardar el estado de cookies y reinyectarlo en cada prueba
parece lo natural, pero la segunda prueba presentaría un token ya consumido y
la sesión caería: cinco de ocho pruebas terminaban en la pantalla de acceso.

No es un fallo que haya que rodear: es la defensa funcionando. Por eso todas
las pruebas de un archivo comparten **el mismo contexto de navegador con una
sesión viva**, que rota sus tokens con normalidad, y el archivo se ejecuta en
serie (`test.describe.configure({ mode: 'serial' })`).

## Por qué la sesión se abre una sola vez

La API limita los intentos de acceso a 20 cada 15 minutos. Es una defensa
real: si cada prueba iniciara sesión por su cuenta, una suite de veinte
pruebas la agotaría y empezaría a recibir `429`.

Repetir el acceso en cada prueba habría obligado a subir ese límite o a
saltárselo, que es exactamente lo que no debe hacerse para que las pruebas
pasen. En su lugar se abre una sesión al arrancar y las pruebas parten de
ella.

Las dos pruebas que necesitan estar **sin** sesión —ruta protegida y acceso
fallido— abren su propio contexto limpio con `storageState: undefined`.

## Si aparece `429` al arrancar

El límite quedó agotado por una corrida anterior. Espera a que pase la ventana
de 15 minutos; no subas el límite para que la suite pase.
