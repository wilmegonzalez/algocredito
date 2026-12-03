# Reserva 214 · Metodologías de reportes R2.2-A

Candidato local aditivo respecto de principal 213. Contiene el upgrade, preflight,
verify y baseline reconstruido de historia canónica. El historial vigente continúa
en 213. Ninguna metodología se inserta o habilita durante la instalación.

R2.2-A reserva el número **214** para gobierno de las clasificaciones de rentabilidad.
R2.2-B conserva su trabajo independiente de conciliación bancaria. Para integrar la
línea de migraciones, coordinar el avance del manifiesto canónico y certificar
el contrato Admin sobre el destino conjunto. Admin004 del checkout hermano
admite principal hasta 213 y todavía rechaza 214.

El backup binario sigue el mecanismo local de artefactos PostgreSQL del repositorio.
El directorio comparte contrato de hash y metadatos con el arnés de instalación
limpia. Validación local sobre clústeres desechables.

- Upgrade desde una restauración 213 con preflight, verificación e idempotencia.
- Restauración limpia del backup y arranque local con EXPECTED_SCHEMA_VERSION=214.
- El visor funciona sobre 213. El panel informa allí que la persistencia de
  metodologías requiere el candidato 214.
- La clasificación solo se utiliza para producir indicadores de Reportes.
