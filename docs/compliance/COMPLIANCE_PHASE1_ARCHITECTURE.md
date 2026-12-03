# AlgoCrédito Compliance — Fase 1: arquitectura y cobertura normativa

**Estado: diseño.** Fecha: 2026-11-25. La fase C1 ya está implementada localmente:
[C1 — Fundamentos](COMPLIANCE_C1_FOUNDATION.md). No se modificaron código, APIs, migraciones,
versiones, Financial Core ni Billing Core. Las referencias normativas citan textos oficiales leídos en
esta fase, salvo donde se indica que la fuente es secundaria. **Nada de este documento es asesoría
legal**: la aplicabilidad final la decide el oficial de cumplimiento o el asesor legal de cada
institución.

---

## 0. Conclusiones principales

1. **La aplicabilidad de la Ley 155-17 depende del tipo de entidad, y una prestamista común puede no
   ser sujeto obligado.**
   - Sí son sujetos obligados financieros:
     - las entidades de intermediación financiera (art. 32.1);
     - las cooperativas de ahorro y crédito (art. 32.6).
   - Sí son sujetos obligados no financieros:
     - las empresas de factoraje (art. 33.b);
     - las casas de empeño (art. 33.g).
   - Una **empresa o persona que solo otorga préstamos con fondos propios** no aparece expresamente
     en los arts. 32 ni 33.
     - El Comité Nacional contra el Lavado de Activos puede incluirla por vía reglamentaria (párrafos
       de ambos artículos).
     - AlgoCrédito no debe presumirlo ni negarlo. Debe preguntarlo en la configuración y dejar
       constancia de la respuesta.
2. **AlgoCrédito ya tiene una base sólida de KYC y control**, que se reutiliza:
   - perfil de cumplimiento versionado con revisión independiente;
   - PEP, origen de fondos, riesgo y nivel de debida diligencia;
   - documentos privados con integridad;
   - bitácora de solo añadir;
   - RLS, SoD, supervisión de funciones, conflictos de interés y detector de inconsistencias.
3. **Las brechas reales son**:
   - beneficiario final y clientes persona jurídica (KYB);
   - screening de listas ONU y PEP;
   - monitoreo transaccional AML;
   - casos e investigaciones confidenciales;
   - reportes RTE/ROS;
   - gestión del programa de cumplimiento (políticas, capacitación, auditoría independiente,
     calendario);
   - retención de 10 años de la evidencia AML. La bitácora no contable hoy se depura a los 24 meses.
4. **La confidencialidad del ROS frente al Owner es una obligación legal**, no una preferencia.
   - Prohibición de revelar el envío de información a la UAF (art. 63).
   - Confidencialidad de quien reporta (art. 69.h).
   - Requiere una barrera técnica nueva.

---

## 1. Matriz de cobertura normativa

### 1.1 Fuentes consultadas

| Fuente | Tipo | Estado de verificación |
| --- | --- | --- |
| [Ley 155-17](https://www.sb.gob.do/media/oepagpnr/ley-no-155-17-contra-el-lavado-de-activos-y-el-financiamiento-del-terrorismo.pdf) (publicada por la Superintendencia de Bancos) | Ley | Texto leído; artículos citados abajo |
| [Reglamento de aplicación, Decreto 408-17](https://sb.gob.do/media/wkrboumv/reglamento-de-aplicacion-de-la-ley-no-155-17-contra-el-lavado-de-activos-el-financiamiento-del-terrorismo-y-la-proliferaci.pdf) | Reglamento | Texto leído |
| IDECOOP Norma 001-17, *Régimen de prevención del LA/FT/FP para el sector cooperativo* (rev. jul-2019) | Norma sectorial | **Fuente secundaria**: copias publicadas por cooperativas ([ejemplo](https://www.coopemsenado.com/wp-content/uploads/2022/03/Norma-001-17-IDECOOP.pdf)). No hallada en idecoop.gob.do. Hay que verificar la versión vigente |
| DGII — Prevención de lavado ([portal](https://dgii.gov.do/legislacion/prevencionLavado)), Normas 01-18, 03-18 y 05-18 | Normas sectoriales para no financieros | Identificadas; no leídas en detalle |
| Superintendencia de Bancos — normativa sectorial para EIF | Norma sectorial | No revisada en esta fase |
| UAF — instructivos de formato y vía de ROS/RTE (Reglamento art. 26) | Instructivo | No obtenido; el sitio de la UAF no apareció en las búsquedas |
| [Recomendaciones del GAFI](https://www.fatf-gafi.org/en/publications/Fatfrecommendations/Fatf-recommendations.html) | Estándar internacional | Página oficial; enmiendas de 2025 a R.1 y R.16 |
| [ISO 37301:2021](https://www.iso.org/standard/75080.html) | Norma voluntaria de gestión | Ficha oficial |
| ISO 31000:2018 | Norma voluntaria de gestión de riesgo | No verificada en iso.org en esta fase |

### 1.2 Obligaciones legales (Ley 155-17 y Reglamento 408-17)

Clasificación:
- **LEGAL**: obligación de ley o reglamento para el sujeto obligado.
- **SECTORIAL**: su alcance y forma los fija el supervisor (Reglamento art. 3).

| # | Obligación | Fuente | Tipo | Cobertura en AlgoCrédito |
| --- | --- | --- | --- | --- |
| L1 | Programa de cumplimiento basado en riesgo (políticas, contratación y capacitación, sanciones disciplinarias, código de ética, etc.) | Ley art. 34 | LEGAL | **Falta** gestión del programa |
| L2 | Evaluar y mitigar riesgos con DD simplificada, ampliada o reforzada; datos actualizados según riesgo | Ley art. 36, 42 | LEGAL | **Parcial**: niveles `SIMPLIFIED/STANDARD/ENHANCED` y `next_review_on` en el perfil 160 |
| L3 | Metodología de riesgo con al menos clientes, productos o servicios, geografías y canales | Ley art. 37 | LEGAL | **Parcial**: solo calificación del cliente; sin matriz ni factores de producto, canal o geografía |
| L4 | Identificar y verificar al cliente, a su representante y al beneficiario final | Ley art. 38; Reg. art. 15-16 | LEGAL | **Parcial**: persona natural con documento; representante sin flujo propio |
| L5 | DD de personas jurídicas: razón social, RNC, estructura de control y beneficiario final | Ley art. 40 | LEGAL | **Falta**: los clientes son solo personas naturales |
| L6 | Beneficiario final: control efectivo o al menos 20 % del capital; identificar la cadena | Ley art. 2.5; Reg. art. 4, 38-39 | LEGAL | **Falta** |
| L7 | Monitoreo continuo de la relación y de las transacciones frente al perfil; documentar origen y destino de fondos | Ley art. 39 | LEGAL | **Falta** monitoreo; el perfil sí guarda el origen de fondos y la banda mensual esperada |
| L8 | Riesgo de productos, servicios y canales nuevos o existentes | Ley art. 45 | LEGAL | **Falta** |
| L9 | PEP y jurisdicciones GAFI como factores de alto riesgo; familiares hasta 2.º grado y asociados cercanos | Ley art. 46; art. 2.19 (PEP: últimos 3 años) | LEGAL | **Parcial**: `pep_status` con `PEP_RELATED` y DD reforzada obligatoria por CHECK; sin verificación contra fuente |
| L10 | PEP: aprobación de la alta gerencia antes de iniciar o continuar la relación | Reg. art. 18-19 | LEGAL | **Falta** aprobación de alta gerencia; los cargos PEP son los obligados a declaración jurada (Ley 311-14) |
| L11 | Conservar registros de transacciones, DD y análisis al menos 10 años | Ley art. 43; Reg. art. 40 | LEGAL | **Parcial**: tablas sin depuración; la bitácora no contable se depura a los 24 meses (147) |
| L12 | Oficial de cumplimiento de alto nivel, enlace con la UAF | Ley art. 44; Reg. art. 28 | LEGAL | **Falta** la designación formal |
| L13 | RTE: registrar y reportar transacciones en efectivo de US$15,000 o más | Ley art. 52 | LEGAL | **Falta**: Caja registra el efectivo, pero no hay reporte |
| L14 | Agregar transacciones múltiples en efectivo que en 24 horas sumen US$15,000 o más | Ley art. 54 | LEGAL | **Falta** |
| L15 | Remitir a la UAF los registros del mes anterior en los primeros 10 días calendario | Ley art. 53 | LEGAL | **Falta** |
| L16 | ROS: comunicar a la UAF dentro de 5 días hábiles de la operación, realizada o intentada | Ley art. 55 | LEGAL | **Falta** |
| L17 | ROS obligatorio si el potencial cliente se niega a identificarse | Ley art. 62 | LEGAL | **Falta** |
| L18 | No revelar que se envió información a la UAF ni que se examina una operación (*tipping off*) | Ley art. 63 | LEGAL | **Falta** la barrera técnica |
| L19 | Confidencialidad de la identidad de quien reporta | Ley art. 69.h | LEGAL | **Falta** |
| L20 | Verificar clientes y beneficiarios finales en las listas ONU (RCSNU 1267, 1988, 1718, 1373 y sucesoras) | Ley art. 82 | LEGAL | **Falta** |
| L21 | Congelamiento preventivo sin demora, aviso al Ministerio Público y a la UAF; solo se levanta con notificación judicial | Ley art. 83-84 | LEGAL | **Falta**. Existen retenciones administrativas en Cuentas (162), pero no un congelamiento AML |
| L22 | Entregar información a la UAF en 10 días laborables o menos | Reg. art. 25 | LEGAL | **Falta** el flujo |
| L23 | Auditoría externa independiente del programa | Reg. art. 23 | LEGAL / SECTORIAL (alcance) | **Falta** |
| L24 | Formato, vía y contenido de ROS/RTE definidos por instructivo de la UAF | Reg. art. 26 | SECTORIAL | **Falta**; depende de un insumo externo |
| L25 | Prohibición de relación con bancos pantalla y de cuentas anónimas | Ley art. 60-61 | LEGAL | **Parcial**: no hay cuentas anónimas por diseño; sin control explícito de bancos pantalla, poco relevante para prestamistas |
| L26 | Transferencias nacionales e internacionales: datos de remitente y beneficiario | Ley art. 48-49; Reg. art. 20-21 | LEGAL (EIF, remesadoras) | **No aplica** salvo instituciones con transferencias; las transferencias internas de Cuentas ya identifican a ambos titulares |
| L27 | Liquidaciones y pagos: límites al uso de efectivo en ciertos actos | Ley art. 64; Reg. art. 29-33 | LEGAL | **Fuera de alcance**; afecta sobre todo a notarios y registradores |

**Supervisor según el tipo de entidad** (Ley art. 2.17):
- Superintendencia de Bancos: intermediación financiera o cambiaria.
- IDECOOP: cooperativas.
- DGII: sujetos obligados sin regulador específico.
- Además, Valores, Seguros y la Dirección de Casinos.

**Sanciones administrativas** (Ley art. 66-80):
- La omisión de ROS es infracción muy grave (art. 69.a).
- Multas para el sector financiero (art. 74) y para el no financiero (art. 75).
- Prescripción: 5, 3 y 1 años (art. 80).

### 1.3 Norma sectorial cooperativa (IDECOOP 001-17)

Según la fuente secundaria:
- debida diligencia de asociados;
- controles internos;
- manual de procedimientos;
- supervisión por la Dirección PLAFT de IDECOOP.

**Acción**: verificar el texto vigente antes de modelar requisitos propios. No se incorpora ningún
umbral de esta norma hasta confirmarlo.

### 1.4 Recomendaciones del GAFI (estándar internacional, no ley local)

| Grupo | Recomendaciones | Rol en el diseño |
| --- | --- | --- |
| Enfoque basado en riesgo | R.1 (enmendada en feb. 2025: inclusión financiera y proporcionalidad) | Fundamenta la matriz de riesgo configurable y la DD simplificada |
| Medidas preventivas | R.10 (DD), R.11 (registros), R.12 (PEP), R.15 (nuevas tecnologías), R.16 (transferencias; revisada en jun. 2025, con vigencia hacia 2030), R.18 (controles internos), R.20 (ROS), R.21 (no revelación), R.22-23 (APNFD) | Componentes de KYC, monitoreo, casos y ROS |
| Transparencia | R.24-25 (beneficiario final de personas y estructuras jurídicas) | KYB y beneficiario final |
| Sanciones financieras | R.6 (FT), R.7 (FP) | Screening ONU y congelamiento |

La Ley 155-17 incorpora las 40 Recomendaciones (considerandos del Reglamento), y su interpretación debe
tenerlas en cuenta (Reg. art. 45). Aun así, **lo exigible es lo que dicen la ley, el reglamento y la
norma sectorial**.

### 1.5 Buenas prácticas (voluntarias)

| Referencia | Uso en el diseño |
| --- | --- |
| ISO 37301:2021, sistema de gestión de cumplimiento, Tipo A | Ciclo de obligaciones, controles, evaluación, no conformidades y mejora: inventario de obligaciones, calendario, hallazgos y remediación |
| ISO 31000:2018 (por verificar) | Proceso de identificar, analizar, evaluar, tratar y monitorear el riesgo: estructura de la matriz de riesgo y su revisión periódica |

Son opcionales y **nunca se presentan como certificación**.

### 1.6 Aplicabilidad por tipo de institución (configuración, no presunción)

| Tipo de institución en AlgoCrédito | Situación legal en RD | Supervisor AML | Configuración por defecto propuesta |
| --- | --- | --- | --- |
| Cooperativa de ahorro y crédito | Sujeto obligado financiero (art. 32.6) | IDECOOP | Perfil «RD-Cooperativa»: todas las obligaciones legales activas |
| Entidad de intermediación financiera | Sujeto obligado financiero (art. 32.1) | Superintendencia de Bancos | Perfil «RD-EIF»: obligaciones legales; la normativa SB queda por mapear |
| Casa de empeño / factoraje | Sujeto obligado no financiero (art. 33.g / 33.b) | DGII | Perfil «RD-No financiero» |
| Prestamista con fondos propios (no EIF) | **No figura** expresamente en los arts. 32-33 | Sin determinar | Perfil «Buenas prácticas»: controles disponibles, sin afirmar obligación. La institución declara su condición con respaldo |

---

## 2. Inventario de capacidades existentes y brechas

**Reutilizar** significa usar la capacidad tal cual o extenderla.

| Componente de Compliance | Ya existe (reutilizar) | Ampliar | Falta | Dependencias |
| --- | --- | --- | --- | --- |
| Dashboard e indicadores | Panel con snapshot de lectura (Audit14); bandeja de cumplimiento con facetas | Indicadores de cumplimiento | Dashboard de Compliance | Casos, alertas, calendario |
| KYC persona natural | `client_compliance_profiles` versionado (160): nacionalidad, residencia, PEP, actividad, origen de fondos, banda esperada, riesgo, nivel de DD, `next_review_on`. Revisión independiente `client_compliance_reviews`; autorrevisión prohibida (catálogo v1, 2026-11-19); cola KYC (185); documentos de identidad | Aprobación de alta gerencia para PEP (Reg. art. 18); vencimiento de revisión que genera tarea | — | Matriz de riesgo |
| KYB y beneficiario final | Identidad de la empresa operadora (176/177) y RNC validado (`is_valid_dominican_rnc_064`) | — | Cliente persona jurídica; cadena de titularidad; beneficiario final al 20 % o con control | Modelo de clientes (Customers); los préstamos a personas jurídicas requieren análisis de impacto en préstamos y contratos |
| DD periódica | `next_review_on`; worker de recordatorios del outbox con revalidación (13.x) | Recordatorios de revisión KYC según el riesgo | Política de frecuencia por riesgo, configurable (no inventada) | Matriz de riesgo |
| Matrices y perfiles de riesgo | `risk_rating` manual LOW/MEDIUM/HIGH | Calificación asistida y explicable | Matriz versionada de factores (cliente, producto, geografía, canal: art. 37), con aprobación | Configuración por país |
| PEP | `pep_status` (NOT_PEP, PEP, PEP_RELATED, UNKNOWN) y CHECK de DD reforzada | Vigencia de 3 años tras el cargo (art. 2.19); relacionados hasta 2.º grado (art. 46) | Fuente PEP (lista de declarantes, Ley 311-14) y verificación | Integración externa |
| Sanciones y listas | — | — | Screening de clientes, beneficiarios finales y garantes contra listas ONU; rescreening al actualizarse la lista; congelamiento preventivo (art. 83) | Fuente de listas; Cuentas (retenciones) |
| Monitoreo transaccional | Hechos financieros atómicos: pagos, desembolsos, Caja, cuentas, transferencias; outbox y workers idempotentes con guarda de schema; detector de integridad 067 (no AML) | Consumir esos hechos | Motor de reglas AML versionado, alertas y RTE (art. 52-54) | Eventos financieros |
| Reglas, alertas y escalamiento | Alertas operativas (172), bandejas, notificaciones con revalidación de alcance | Patrón de alerta con historia de solo añadir (172) | Alertas AML con escalamiento a caso | Motor de reglas |
| Investigaciones y casos | Expediente de documentos; hallazgos de conciliación con historial | — | Casos confidenciales, con barrera frente a Owner y gerencia | Permisos nuevos y RLS |
| ROS / RTE | — | — | Generación, revisión, aprobación del oficial, envío o registro de envío y acuse | Instructivo de la UAF; credenciales de la UAF |
| Políticas, procedimientos y excepciones | Políticas versionadas del tenant (`tenant_policy_versions`); catálogo de autorrevisión | — | Biblioteca de políticas con versiones y aprobación; excepciones con caducidad | — |
| Calendario regulatorio | Recordatorios del outbox | — | Obligaciones con vencimiento (RTE mensual, auditoría anual…) | Configuración por país |
| Capacitación y declaraciones | Declaraciones de conflictos de interés (161) | Ampliar a declaraciones de cumplimiento | Registro de capacitaciones y constancias | Usuarios y empleados |
| Controles, hallazgos y remediación | Supervisión de funciones C-07 (observación); hallazgos de conciliación | — | Inventario de controles, pruebas, hallazgos y planes | ISO 37301 |
| Auditoría y evidencias | `audit_logs` de solo añadir para el runtime (147); documentos privados con SHA-256 y antivirus; retención contable de 10 años | Retención de 10 años para eventos AML (art. 43) | Paquete de evidencia para auditoría externa (Reg. art. 23) | Política de retención |
| RBAC, RLS y SoD | Permisos `clients.compliance.*`; RLS de empresa y sucursal; cartera asignada; maker-checker; prohibición de autorrevisión; conflictos de interés | Permisos `compliance.*` | Rol de oficial de cumplimiento designado; barrera frente al Owner | — |

---

## 3. Arquitectura funcional

**Módulo «Compliance»** (backend `modules/compliance/*`; frontend `features/compliance`; ruta
`/cumplimiento`).

- **Separación**: no se mezcla con Customers, Loans ni Cash.
- **Lectura**: lee sus hechos sin escribir en ellos.
- **Fuente de verdad del KYC**: el perfil de cumplimiento actual sigue siéndolo.

```
Cumplimiento
├── Panel (indicadores, vencimientos, carga de casos)
├── Clientes y DD
│   ├── KYC (perfil versionado actual, reutilizado)
│   ├── KYB y beneficiarios finales (nuevo)
│   └── Revisiones periódicas (cola KYC actual, ampliada por vencimiento)
├── Riesgo
│   ├── Matriz de riesgo (versionada, aprobada)
│   └── Riesgo de productos y canales (art. 45)
├── Listas
│   ├── Screening (ONU, PEP, listas internas)
│   └── Coincidencias y congelamientos (art. 83)
├── Monitoreo
│   ├── Reglas (versionadas)
│   └── Alertas → escalamiento
├── Casos (confidencial)
│   └── ROS (confidencial; solo el oficial)
├── Reportes regulatorios
│   ├── RTE mensual
│   └── Registro de envíos y acuses
└── Programa
    ├── Políticas y procedimientos
    ├── Excepciones
    ├── Calendario de obligaciones
    ├── Capacitación y declaraciones
    ├── Controles, hallazgos y remediación
    └── Auditoría y evidencias
```

**Flujo central**:
1. Un hecho financiero confirmado se proyecta, de forma asíncrona e idempotente, como evento de
   monitoreo.
2. Las reglas vigentes lo evalúan y, si corresponde, generan una alerta, que se puede investigar y
   escalar.
3. El caso confidencial puede terminar en un borrador de ROS.
4. El oficial lo aprueba y lo envía, o registra el envío manual por la plataforma de la UAF, con
   acuse.
5. En paralelo, la agregación diaria de efectivo alimenta el RTE mensual.

---

## 4. Arquitectura técnica y seguridad

### 4.1 Integración con eventos financieros sin alterarlos

- **Patrón**: outbox, como las notificaciones (13.x).
  - El hecho ya confirmado se proyecta en `compliance_events`.
  - La proyección ocurre en la misma transacción que la bitácora y nunca bloquea ni revierte la
    operación financiera.
  - Si la proyección falla, se reintenta con el worker.
- **Alternativa**: un *backfill* por lectura periódica de las tablas de hechos (`payments`,
  `loan_disbursements`, `cash_movements`, `customer_account_movements`), con cursor por tabla.
  - **Recomendada para la fase inicial**: no toca los productores protegidos del Financial Core.
- **Clave de deduplicación**: `(tenant_id, source_table, source_id, event_kind)` única.
  - Las anulaciones y reversos generan un evento compensatorio enlazado; no se edita el original.
- **Monitoreo de solo lectura**: nada en Compliance escribe en pagos, saldos, asientos ni Caja.
  - **Excepción**: el congelamiento preventivo (art. 83), que reutiliza las retenciones
    administrativas existentes en Cuentas (162) con un motivo AML. Requiere autorización del
    Financial Core antes de implementarse.

### 4.2 Motor de reglas AML

- **Reglas como datos**, versionadas e inmutables una vez publicadas. Campos:
  - `compliance_rule_versions`: `rule_key`, versión, tipo (`THRESHOLD`, `AGGREGATION`, `VELOCITY`,
    `PROFILE_DEVIATION`, `LIST_MATCH`, `GEOGRAPHY`);
  - parámetros JSON validados por esquema;
  - vigencia desde y hasta;
  - aprobado por (otra persona) y motivo.
- **Plantillas legales con parámetros fijados por ley**, solo los verificados:
  - RTE ≥ US$15,000 (art. 52);
  - agregación de 24 horas (art. 54).
  - **El tipo de cambio aplicable al equivalente en pesos no lo define la ley consultada**: queda
    como decisión pendiente. No se inventa.
- **Reglas de criterio propio**: desviación del perfil, velocidad, etc. Las configura la institución,
  **sin valores por defecto inventados**; se publican con su justificación.
- **Evaluación determinista y explicable**:
  - cada alerta guarda la versión de regla, los parámetros, los hechos de entrada (IDs) y el
    resultado;
  - el mismo evento con la misma versión no produce dos alertas, gracias a la clave única
    `(tenant, rule_version, subject_window_key)`.
- **Simulación**: probar una regla nueva contra datos históricos, en modo lectura, antes de
  publicarla.

### 4.3 Procesamiento

- **Workers**: los existentes, con guarda de schema, `SKIP LOCKED` y reintentos acotados (patrón 171
  y 172).
- **Ventanas**: las agregaciones por día local usan la zona horaria de la empresa (REP-10).
- **Escalabilidad**:
  - tablas particionables por mes en eventos y alertas;
  - índices por tenant, sujeto y fecha;
  - cuotas por tenant en la admisión de base de datos (3C.1).

### 4.4 Permisos, confidencialidad y SoD

**Permisos nuevos** (catálogo `compliance.*`; ninguno concedido por defecto fuera del oficial):

| Permiso | Alcance |
| --- | --- |
| `compliance.view` | Panel, matriz, políticas, calendario (sin casos) |
| `compliance.kyc.manage` | KYB y beneficiarios finales (el KYC actual conserva `clients.compliance.*`) |
| `compliance.risk.manage` / `compliance.risk.approve` | Proponer y aprobar la matriz o las reglas; sin autoaprobación |
| `compliance.screening.view` / `.resolve` | Ver y resolver coincidencias (falso positivo o confirmada) |
| `compliance.alerts.view` / `.triage` | Bandeja de alertas |
| `compliance.cases.view` / `.manage` | **Confidencial**: solo personas designadas |
| `compliance.reports.prepare` / `.approve` | ROS y RTE; aprobar requiere al oficial designado |
| `compliance.program.manage` | Políticas, capacitación, controles, hallazgos |
| `compliance.officer.designate` | Designar al oficial; con doble control |

**Barrera frente al Owner** (arts. 63 y 69.h):
- **Comodín sin efecto**: el permiso `*` del Owner **no** concede `compliance.cases.*` ni
  `compliance.reports.*`. Esto es una excepción explícita en `hasPermission`, análoga a la
  autorrevisión KYC.
- **Acceso por designación**: el acceso se otorga solo por una designación vigente en
  `compliance_officer_designations`.
- **Doble control en la designación**: la crea una persona y la confirma otra; queda en bitácora y se
  notifica a todos los Owners. Así se reduce el riesgo de que el Owner se designe a sí mismo para leer
  un caso sobre él.
- **Defensa en profundidad**: RLS restrictiva en `compliance_cases` y `regulatory_reports` (política
  `RESTRICTIVE`) que exige `compliance_designated(current_user_id)`.
- **Limitación honesta**: en una instalación on-premises, quien controla la base de datos puede saltar
  cualquier barrera. Se documenta y se mitiga con firma de integridad y alerta de acceso.
- **Caso sobre un usuario interno**: si el sujeto del caso es usuario de la empresa, se excluye
  automáticamente de su acceso (patrón de conflictos de interés 161, sin excepción Owner).

**SoD**:
- quien prepara un ROS no lo aprueba;
- quien resuelve una coincidencia de sanciones no es el sujeto ni el preparador del KYC;
- reglas y matrices: propone una persona, aprueba otra.

### 4.5 Retención e integridad

- **10 años desde el fin de la relación o la transacción** (art. 43): eventos, alertas, casos,
  reportes y evidencias de Compliance.
  - Tablas propias, sin depuración ordinaria.
  - Catálogo de retención como el contable (144).
- **Bitácora**:
  - las acciones de Compliance van a una tabla propia de solo añadir (`compliance_audit_events`), no
    a `audit_logs`, que se depura a los 24 meses;
  - alternativa: ampliar el catálogo de retención de la bitácora para entidades de cumplimiento.
- **Evidencias**: almacenamiento privado existente, con SHA-256 y antivirus; documentos inmutables y
  versionados; hash encadenado por caso.

### 4.6 Integraciones externas

| Integración | Uso | Estado |
| --- | --- | --- |
| Listas consolidadas del Consejo de Seguridad de la ONU | Screening (art. 82) | Pendiente: elegir fuente oficial y cadencia de actualización |
| Fuente PEP de RD (declarantes, Ley 311-14) | Verificación PEP | Pendiente: determinar disponibilidad oficial |
| Proveedor comercial de screening (opcional) | PEP y sanciones de otras jurisdicciones | Decisión de negocio; contrato y privacidad |
| Plataforma de la UAF | Envío de ROS y RTE (Reg. art. 26; registro previo y credenciales) | Pendiente: instructivo y posibilidad de envío automatizado. Mientras tanto, **exportación en el formato del instructivo + registro de envío manual** |
| Tipo de cambio | Equivalente de US$15,000 en DOP | Pendiente: fuente oficial aplicable |

---

## 5. Modelo de datos (propuesto; migraciones futuras, numeradas al implementarse)

**Reglas comunes a todas las tablas**:
- `tenant_id`, FK compuestas, RLS con `FORCE` y política `tenant_isolation`;
- sucursal donde aplique;
- solo añadir para hechos; versiones para configuración.

| Tabla | Propósito | Notas |
| --- | --- | --- |
| `compliance_regulatory_profiles` | Perfil regulatorio de la institución: país, tipo de institución, supervisor, condición de sujeto obligado declarada y respaldo | Versionada; la declaración de prestamista no obligado queda con evidencia |
| `compliance_obligations` | Catálogo de obligaciones por perfil: fuente (ley, artículo), tipo LEGAL, SECTORIAL o PRÁCTICA, y aplica o no | Global, versionado, inmutable al publicarse |
| `compliance_officer_designations` | Oficial titular y suplente, vigencia, designó y confirmó | Doble control |
| `client_legal_entities`, `client_ownership_links` | KYB y cadena de titularidad hasta el beneficiario final | Requiere el modelo de cliente persona jurídica (análisis aparte en Customers) |
| `beneficial_owners` | Persona natural, porcentaje, tipo de control y documento | Reg. art. 39 |
| `compliance_risk_matrix_versions`, `compliance_risk_factors` | Matriz y factores (cliente, producto, geografía, canal) con pesos definidos por la institución | Aprobación independiente |
| `compliance_client_risk_assessments` | Calificación calculada y explicada | Enlaza la versión del perfil KYC |
| `screening_lists`, `screening_list_entries` | Listas importadas con versión, fecha y hash | Globales (ONU) o por tenant (internas) |
| `screening_matches` | Coincidencias por sujeto con decisión y motivo | Solo añadir |
| `compliance_events` | Proyección de hechos financieros, deduplicada | Particionada |
| `compliance_rule_versions` | Reglas versionadas | Inmutables al publicarse |
| `compliance_alerts`, `compliance_alert_events` | Alertas e historia | Patrón 172 |
| `compliance_cases`, `compliance_case_events`, `compliance_case_links` | Casos confidenciales y su vínculo con alertas, clientes y operaciones | RLS restrictiva |
| `regulatory_reports`, `regulatory_report_submissions` | ROS y RTE: contenido congelado, hash, envío y acuse | Confidencial (ROS) |
| `compliance_policies`, `compliance_policy_versions`, `compliance_exceptions` | Programa | Excepciones con caducidad y aprobación |
| `compliance_calendar_items` | Obligaciones con vencimiento | Recordatorios por el outbox |
| `compliance_trainings`, `compliance_attestations` | Capacitación y constancias | — |
| `compliance_controls`, `compliance_findings`, `compliance_remediations` | Controles, hallazgos, planes | ISO 37301 |
| `compliance_audit_events` | Bitácora propia de 10 años | Solo añadir |

### 5.1 Matriz de permisos por rol (propuesta)

Leyenda: V = ver, G = gestionar, A = aprobar.

| Recurso | Owner | Oficial de cumplimiento | Analista de cumplimiento | Gerente de sucursal | Auditor externo (temporal) |
| --- | --- | --- | --- | --- | --- |
| Panel y programa | V | G | V | — | V |
| KYC / KYB | Según permisos actuales | G / A | G (prepara) | Según `clients.compliance.*` | V |
| Matriz y reglas | V | A | G (propone) | — | V |
| Screening | — | A | G | — | V |
| Alertas | Solo conteos agregados | G | G | — | V (anonimizado) |
| Casos | **—** | G | G (si está asignado) | — | Bajo autorización caso por caso |
| ROS | **—** | A | G (prepara) | — | **—** |
| RTE | V (agregado) | A | G | — | V |
| Designación del oficial | Propone o confirma (doble control) | — | — | — | — |

---

## 6. Configuración y comercialización

- **Perfil regulatorio por tenant** (país, tipo de institución y supervisor) que activa el catálogo
  de obligaciones correspondiente.
  - Nuevos países: añadir catálogos sin cambiar el código.
  - Requisito: que los parámetros legales vengan del catálogo publicado y nunca del código.
- **Controles obligatorios existentes**: no se condicionan comercialmente.
  - Siguen disponibles en todos los planes: KYC y su revisión independiente, documentos, SoD,
    conflictos de interés y bitácora.
  - Lo mismo vale para lo que una institución obligada necesite para cumplir la ley:
    - RTE;
    - registro de ROS;
    - screening ONU básico;
    - retención de 10 años.
  - Condicionarlo pondría a la institución en incumplimiento.
- **Plan Empresarial** (capacidades avanzadas):
  - motor de reglas configurable con simulación;
  - integración con proveedores comerciales de screening;
  - gestión completa del programa (ISO 37301);
  - paneles avanzados;
  - envío automatizado a la UAF si se habilita.
- **Decisión comercial pendiente**: la frontera exacta entre núcleo obligatorio y avanzado.

---

## 7. Dependencias externas y decisiones regulatorias pendientes

1. **Condición de sujeto obligado de los prestamistas con fondos propios**.
   - Necesita confirmación legal y verificar si el Comité Nacional dictó una inclusión (párrafos de los
     arts. 32 y 33).
   - Mientras tanto, la condición la declara la institución.
2. **Texto vigente de IDECOOP 001-17** y **normativa SB para EIF**: obtenerlos de fuentes oficiales.
3. **Instructivo de la UAF** para ROS y RTE: formato, vía y posibilidad de API (Reg. art. 26).
4. **Tipo de cambio** para el equivalente de US$15,000.
5. **Fuente oficial PEP** (declarantes, Ley 311-14) y fuente de listas ONU.
6. **Retención**: confirmar si basta ampliar la bitácora o se requiere la bitácora propia.
7. **Clientes persona jurídica**: decisión de producto, con impacto en préstamos y contratos; requiere
   análisis del Financial Core.
8. **Congelamiento preventivo**: reutilizar las retenciones de Cuentas requiere autorización del
   Financial Core. Para préstamos (desembolsos pendientes) hay que definir el bloqueo.
9. **Barrera frente al Owner**: aprobación explícita del propietario del producto, porque cambia el
   significado del permiso `*`.
10. **Frontera comercial** entre núcleo obligatorio y Empresarial.

---

## 8. Roadmap por fases

| Fase | Alcance | Criterios de aceptación |
| --- | --- | --- |
| **C1 — Fundamentos** | Perfil regulatorio, catálogo de obligaciones (RD), designación del oficial con doble control, bitácora de 10 años, permisos `compliance.*`, barrera Owner (RLS restrictiva), panel básico | Perfil por tenant con respaldo; el Owner no lee casos (PostgreSQL directo y API); designación con dos personas; retención probada con datos sintéticos; sin cambios en Financial Core |
| **C2 — DD ampliada** | Revisiones periódicas por riesgo (configurable), aprobación de alta gerencia para PEP, matriz de riesgo versionada y explicable | Revisión vencida genera tarea; PEP sin aprobación bloquea **solo** nuevas relaciones si la institución lo configura; matriz con aprobación independiente |
| **C3 — Screening** | Importación de listas ONU versionadas, screening de alta y rescreening, coincidencias con decisión; congelamiento (con autorización del Financial Core) | Lista con hash y fecha; rescreening idempotente; falso positivo con motivo y SoD; congelamiento probado sin alterar saldos fuera de la retención |
| **C4 — Monitoreo y RTE** | `compliance_events` (lectura de hechos), plantillas legales RTE y agregación de 24 horas, reporte mensual exportable en el formato de la UAF | Sin escrituras en tablas financieras (huella antes y después); idempotencia ante reintentos y reversos; RTE del mes cuadra con Caja y pagos en efectivo |
| **C5 — Alertas y casos** | Reglas configurables con simulación, alertas, escalamiento y casos confidenciales | Misma regla y evento producen una sola alerta; caso invisible para Owner y para el sujeto interno; historia de solo añadir |
| **C6 — ROS** | Borrador desde caso, aprobación del oficial, registro de envío y acuse, plazo de 5 días hábiles visible | SoD preparar y aprobar; contenido congelado con hash; sin rastro visible para no designados (art. 63) |
| **C7 — Programa** | Políticas, excepciones, calendario, capacitación, controles, hallazgos, remediación, paquete para auditoría externa | Calendario con recordatorios; constancias de capacitación; paquete de evidencias verificable por hash |
| **C8 — KYB y beneficiario final** | Cliente persona jurídica y cadena de titularidad (tras la decisión de producto) | Beneficiario final al 20 % o con control efectivo; datos mínimos del Reg. art. 39 |

**Orden recomendado**: C1 → C2 → C3 → C4 → C5 → C6 → C7, con C8 en paralelo cuando se decida el modelo
de persona jurídica. **Cada fase sigue las reglas del proyecto**:
- migración nueva secuencial;
- pruebas PostgreSQL con el rol runtime;
- E2E en Chromium y WebKit;
- documentación en su documento dueño.

---

## 9. Restricciones respetadas en esta fase

- Solo investigación y diseño: sin cambios de código, APIs, migraciones, versiones, Financial Core ni
  Billing.
- No se inventaron umbrales: los únicos valores numéricos citados provienen de la Ley 155-17 o del
  Reglamento 408-17, con su artículo.
- Los controles KYC y SoD actuales se mantienen y se reutilizan como base.
