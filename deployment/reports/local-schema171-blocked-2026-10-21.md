# Actualización local171 — detenida antes del upgrade (2026-10-21)

> **Superado el 2026-10-22.** Con autorización posterior se corrigió el worker
> (guarda de schema), se eliminó solo la fila accidental y se aplicó 171:
> [local-schema171-applied-2026-10-22.md](local-schema171-applied-2026-10-22.md).
> Lo de abajo se conserva como evidencia del bloqueo.

Autorización del propietario: exclusivamente algocredito local, sin respaldo ni
restore, sin cambios de roles/propietarios/conexiones, sin débitos ni datos de prueba.
Instrucción explícita: ante error detenerse, sin forzar ni editar migración histórica.

## Resultado

- Destino confirmado en READ ONLY: algocredito, ::1:5432, usuario habitual;
  NODE_ENV=development. Producto1.4.5, HEADf12e8698130d4cc478947adfbd4473e6c6ff111b.
- Anterior y posterior: **170→170**. Única pendiente171. No hay fila171 en ledger.
- Se encontró evidencia de un intento previo en
  `/tmp/algocredito-local171-20261021/preflight.log`:
  `Preflight 171: the technical executor identity is already taken`.
- La condición se confirmó ahora con SELECT: existe el usuario técnico reservado
  a1710000-0000-4000-8000-000000000171, inactivo y con username svc-autodebito-171.
  No se revelan datos de usuarios humanos. El preflight171 rechaza cualquier fila
  con ese ID; no distingue esta identidad técnica de una colisión ajena.
- **Preflight: bloqueado por condición vigente**. El error corresponde al intento
  previo conservado; en esta inspección no se repitió ni se reintentó el upgrade.
- Upgrade/verify/sellado171: **NOT RUN**. No migración aplicada ni checksum añadido
  al ledger por esta tarea.
- SHA-256 del upgrade actual y observado en el intento previo:
  `745a608d4968838a08616fbf3b8e75731d7d15823e2f0302a81a74530880300a`.
- Coherencia estática PASS: inventario SQL/preflight/verify coincide con catálogo;
  política publicada igual a activa; registro de fingerprints y manifiesto171
  coinciden; SHA del backup171 igual al publicado; evidencia apunta al mismo
  manifiesto. No se editó ningún artefacto.
- Cronología formal de ajustes/congelación: el informe2G describe correcciones
  antes de publicación; no se certifica independientemente esa cronología ni
  aplicaciones persistentes fuera de este entorno en esta inspección detenida.
  No se debe editar171 para superar el bloqueo.
- Pendientes: **1 (171)**. Backend responde, pero readiness **HTTP503**,
  not-ready, schema170/expected171; database y scanner OK.

## Worker

`runAutoDebits` llama primero a `ensureAutoDebitExecutor`, que inserta precisamente
ese usuario técnico global con ON CONFLICT DO NOTHING, antes de consultar settings.
Esto ofrece una explicación compatible con la identidad ya existente; no se
atribuye quién la creó sin evidencia de auditoría. La verificación es de código y
consultas de solo lectura; no se invocó el runner.

La tabla de mandatos todavía no existe (to_regclass NULL); el scheduler2G no puede
completar su inicialización sobre schema170. No se declara worker171 sin errores.
No se crearon mandatos, roles, membresías ni pagos. No se ejecutaron débitos.
El intento fallido previo quedó conservado, sin sobrescribir sus archivos.

## Continuación y límites

**NO-GO local para aplicar171** hasta una corrección autorizada del proceso de
actualización que resuelva el conflicto entre el preflight y el arranque del worker,
con revisión explícita de la inmutabilidad/congelación y prueba desechable. Esta
autorización no incluye eliminar identidades, renombrarlas, omitir preflight,
marcar manualmente schema_migrations ni modificar Financial Core. No se hizo nada
de ello, ni se preparó un bypass.

La siguiente tarea debe usar este diagnóstico y la evidencia original, mantener
171 intacta y proponer una vía compatible con las versiones ya congeladas. No
asumir que añadir172 por sí sola evita el preflight171: el migrador ejecutaría
primero la pendiente171. No se cambió producción, Billing, AlgoBack, producto,
roles, propietarios o conexiones. No commit, push, tag ni deploy.
