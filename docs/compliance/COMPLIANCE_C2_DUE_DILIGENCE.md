# Cumplimiento C2 · Debida diligencia y riesgo

C2 amplía el KYC de persona natural y su seguimiento. La migración 198 conserva
el perfil ya versionado y añade ocupación capturada desde Cliente 360°,
propósito de la relación, perfil económico y actividad transaccional esperada.
Las versiones anteriores conservan sus campos originales. La revisión KYC
existente, las reglas de cuentas y los controles financieros siguen teniendo
sus autoridades y circuitos propios.

## Operación

1. Completar el perfil KYC en **Cliente 360° → Cuentas y cumplimiento**. Los
   campos añadidos admiten información pendiente y conservan compatibilidad
   con los clientes anteriores del API.
2. Abrir **Cumplimiento → Políticas → Configurar matriz de riesgos**.
   Registrar opciones y puntos para cliente, producto, canal, jurisdicción y
   actividad económica. Cada banda contiene límite superior, calificación,
   modalidad, requisitos, mínimo de evidencias de identidad e intervalo en
   días. El esquema técnico suma una opción por factor. La institución
   proporciona todos los valores. Ninguna instalación siembra una metodología.
3. Otra persona con permiso de aprobar políticas decide el borrador por el
   circuito de C1. PostgreSQL valida la definición, confirma que las bandas
   cubren todos los resultados y habilita su uso solo al entrar en vigencia.
   Revocar o sustituir la versión detiene las nuevas evaluaciones con ella,
   preservando las históricas. Aprobar una sustitución futura sigue la
   semántica de C1 y puede dejar un intervalo sin matriz utilizable.
4. Abrir **Debida diligencia y riesgo → Nueva evaluación** en Cliente 360°.
   Seleccionar factores, adjuntar referencias a documentos vigentes del
   cliente y justificar. Se guarda la versión KYC, la versión de matriz, los
   factores y puntos, el resultado y la huella documental. La revisión la hace
   otra cuenta con permiso y declaración de conflictos vigente. Solo una
   aprobación de la evaluación inicia el intervalo aprobado para esa banda;
   esta decisión forma parte del expediente de riesgo.
5. Consultar **Seguimiento de debida diligencia** en el resumen de
   Cumplimiento. Señala evaluaciones pendientes o devueltas, revisiones y
   documentos por renovar, y cambios de perfil o matriz. Son alertas dentro
   de la aplicación, sin envíos programados ni destinatarios por defecto.

## Autoridad y datos

La matriz utiliza `compliance_policies` y `compliance_policy_versions` de C1
con el código reservado `C2-RISK-MATRIX`. Los borradores y aprobaciones
anteriores a la guarda C2 carecen de habilitación estructurada. El API también protege la correspondencia entre nivel de riesgo y modalidad
(art. 42). El cálculo `compliance_risk_result_198` se ejecuta en PostgreSQL. La fecha de revisión
usa el día local de la empresa y el intervalo de la banda aprobada.
`compliance_risk_assessments` y `compliance_risk_assessment_reviews` son de
solo adición con claves por tenant y RLS forzada. Los servicios preservan
alcance de sucursal y cartera. La escritura y la bitácora encadenada C1 se
confirman juntas. Los eventos generales llevan referencias de evaluación,
versión y decisión, sin publicar los datos del perfil o los documentos.

Los permisos `clients.compliance.view/edit/review` y `clients.documents.view`
siguen delimitando el expediente. Se conservan la declaración de conflictos
y la prohibición de autorrevisión. La barrera confidencial C1 conserva su
contrato. El límite de custodia frente a administradores de PostgreSQL es el
documentado en el cierre de C1. Admin004 admite 198 sin privilegios sobre
evaluaciones, decisiones o columnas KYC.

## Fundamento y decisiones pendientes

- Los arts. 36–39 de la Ley 155-17 sustentan el registro basado en riesgo, los
  factores mínimos, el propósito de la relación y la actualización de
  documentos. La matriz implementada aporta un mecanismo de registro y
  revisión. La institución determina qué medidas le corresponden y aprueba su
  contenido. [Ley 155-17, pp. 37–39](https://sb.gob.do/media/4fod21i0/ley155-17-contra-el-lavado-de-activos-financiamiento-del-terrorismo.pdf#page=37)
- Los arts. 17–18 del Decreto 408-17 sustentan actualización por riesgo y
  diligencia ampliada para PEP cuando aplique. C2 conserva el tratamiento
  reforzado y señala la necesidad de aprobación de alta gerencia. Quedan
  pendientes la autoridad institucional que puede ejercerla y su circuito de
  acreditación. La aprobación de una evaluación C2 no registra esa autorización.
  [Decreto 408-17](https://sb.gob.do/media/wkrboumv/reglamento-de-aplicacion-de-la-ley-no-155-17-contra-el-lavado-de-activos-el-financiamiento-del-terrorismo-y-la-proliferaci.pdf)
- El catálogo documental actual de clientes admite cédula y pasaporte. La
  matriz conserva los requisitos adicionales como texto. Hace falta definir
  tipos, custodia y verificación de otros soportes, como constancias de ingresos.
- **KYB y beneficiario final quedan en C8.** El cliente financiero actual
  identifica personas naturales por cédula o pasaporte. El RNC de la
  organización operadora no representa al cliente ni acredita propiedad. El
  art. 40 requiere identificación societaria, estructura de propiedad y
  control y verificación del beneficiario final. Incorporarlos requiere diseñar
  contraparte jurídica y representación, y revisar su impacto en contratos,
  cuentas, préstamos y reportes antes de cambiar el modelo financiero.
  [Ley 155-17, art. 40](https://sb.gob.do/media/4fod21i0/ley155-17-contra-el-lavado-de-activos-financiamiento-del-terrorismo.pdf#page=39)

C2 no introduce screening, monitoreo transaccional AML, ROS, RTE, decisiones
financieras automáticas ni cambios al Billing Core. Los intervalos y umbrales
de pruebas corresponden solo a datos sintéticos.

## Contrato y pruebas

- `GET /api/clients/:clientId/compliance/risk?beforeVersion=` consulta expediente
  e historial. `POST` prepara una versión idempotente. `POST .../:assessmentId/review`
  registra la decisión independiente.
- `GET /api/compliance/risk-follow-up?page=` consulta el seguimiento paginado.
- El perfil KYC existente acepta y devuelve los campos añadidos. La matriz
  reutiliza las rutas de políticas de C1.
- Los escenarios y la evidencia ejecutada se registran en [Testing](../TESTING.md#compliance-c2).
