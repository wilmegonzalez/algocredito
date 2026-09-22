/**
 * Las versiones sobre las que se sostiene el producto.
 *
 * Se eligieron por su ciclo de vida, no por ser las últimas: PostgreSQL 17 con
 * soporte hasta noviembre de 2029, Node.js 24 en su línea LTS y Angular 22 en
 * la suya. La idea es no tener que migrar la base técnica mientras se planifica
 * con calma el ciclo de vida del producto.
 *
 * Estos números también viven en `deployment/scripts/lib/version-floors.sh` y
 * en los `package.json`. Una prueba de contrato compara los tres sitios: si se
 * declaran por separado, uno se queda atrás y el desfase se descubre en la
 * máquina del cliente.
 */
export const POSTGRES_MAJOR_FLOOR = 17;
export const NODE_MAJOR_FLOOR = 24;
export const ANGULAR_MAJOR_FLOOR = 22;
