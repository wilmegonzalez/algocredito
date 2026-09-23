# Rebranding seguro: AlgoCredito

Producto visible actual: **AlgoCredito**. Identidad nueva de infraestructura:
`algocredito`. Auditoría inicial: 2,174 líneas con alguna variante de la marca
anterior dentro de fuentes autoritativas. Mayoría corresponde a migraciones,
rutas del repositorio y variables internas compatibles.

## Inventario exacto

El inventario completo se genera sin modificar archivos y entrega una fila por
ocurrencia, con archivo, línea, columna, categoría, decisión y riesgo:

```bash
python3 deployment/scripts/audit-rebranding.py > /tmp/rebranding.tsv
```

Categorías:

- A: texto público; usa `APP_DISPLAY_NAME`.
- B: infraestructura; deriva de `APP_SLUG`.
- C: contrato histórico; no se renombra sin migración explícita.
- D: API/env interna anterior; `APP_*` es primaria y el nombre previo queda
  como alias temporal.

`--check` falla si aparece una ocurrencia nueva A/B:

```bash
python3 deployment/scripts/audit-rebranding.py --check
```

## Compatibilidad histórica AlgoCredito

Permanecen deliberadamente:

- migraciones y verificaciones `app_*_NNN_*.sql`;
- variables internas Ansible `app_*`;
- aliases `APP_*` y namespaces persistidos del navegador/criptografía.

Los directorios de código (`backend/`, `frontend/`, `database/`, `deployment/`)
no llevan marca; el layout `outputs/<marca>-*` ya no existe ni se soporta.

Renombrar esos elementos rompería rutas de build, checksums, sesiones, claves
DPoP, borradores o automatizaciones. Migraciones nuevas conservan por ahora el
prefijo histórico: no se habilita prefijo dual hasta versionar parser,
checksum y transición como cambio separado.
