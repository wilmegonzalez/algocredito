# DESIGN ONLY / NOT RUN: requires the actual AlgoBack server and its disposable
# database, canonical payment jobs and local gateway test double. This file has
# no step definitions and is not registered as a passing or skipped test suite.
@provider_source_required @not_run @local_only
Feature: Desvinculación autorizada sin alterar contratos financieros
  El identificador normativo del contrato es desvinculacion-v1.
  Los pasos se implementarán contra AlgoBack real local, no contra un servidor
  construido para responder lo que esta especificación espera.

  Background:
    Given una base AlgoBack desechable con dos empresas y usuarios autorizados diferentes
    And una pasarela local simulada sin credenciales ni comunicaciones productivas
    And un contrato pagado con cancelación programada y renovación deshabilitada
    And capturas previas de contrato, acceso pagado, facturas, pagos e historial
    And un instrumento propio C1 y una operación UUID K1

  @D01
  Scenario: Autorización emitida desde identidad autenticada
    When AlgoCrédito pide #12 con contrato v1, empresa, C1, K1, actor y sesión obtenidos del servidor
    Then #12 responde con el mismo alcance, autorización, modo y vencimientos explícitos
    And el emisor se deriva de la credencial HMAC, no de un campo del navegador
    And no se crea ningún cargo, reembolso, renovación ni cambio de acceso

  @D02
  Scenario: No aceptar identidad elegida por el navegador
    When un cliente intenta sobrescribir actor o empresa en la API de AlgoCrédito
    Then la petición es rechazada antes de pedir una capacidad a AlgoBack
    When ese cliente llama #12 directamente sin HMAC válido
    Then recibe 401 AUTH_INVALID sin autorización emitida

  @D03
  Scenario Outline: El token no autoriza otro objetivo ni propósito
    Given una autorización v1 para C1 y K1
    When se usa con <alteracion>
    Then recibe <error> antes de modificar instrumentos o consultar datos de otro alcance
    And no se altera la identidad de la operación original
    Examples:
      | alteracion                         | error                      |
      | otro ID en la ruta de #22           | 403 ALCANCE_INCORRECTO      |
      | otra clave Idempotency-Key en #22   | 403 ALCANCE_INCORRECTO      |
      | consulta #13 con token de borrado   | 403 PROPOSITO_INCORRECTO    |
      | agregar o seleccionar otra tarjeta | 403 PROPOSITO_INCORRECTO    |

  @D04
  Scenario: Eliminar la última tarjeta sin obligaciones
    Given C1 es la única tarjeta y no existe obligación que la requiera en ningún vínculo
    When #22 recibe autorización vigente y K1
    Then responde 200 con recibo confirmado y predeterminado_id nulo
    And #13 consultado con elegir_tarjeta devuelve lista vacía
    And todas las capturas financieras y la fecha pagada de acceso permanecen iguales

  @D05
  Scenario: Eliminar una tarjeta entre varias
    Given C1 no tiene obligaciones y existe otra tarjeta elegible
    When se confirma #22 para C1
    Then solo C1 se desvincula y la predeterminada sigue la regla vigente del proveedor
    And ningún contrato cambia automáticamente su vínculo a otra tarjeta
    And no se produce cargo ni validación bancaria nueva por desvincular

  @D06
  Scenario Outline: Una obligación autoritativa impide ejecutar
    Given AlgoBack registra <dependencia> que requiere C1
    When se intenta ejecutar #22 con K1
    Then responde <error> sin desvinculación ni recibo de éxito
    And conserva la obligación, el historial y el acceso conforme a su contrato original
    Examples:
      | dependencia                           | error                                   |
      | factura pendiente                     | 409 OBLIGACIONES_PENDIENTES              |
      | cobro aceptado en curso                | 409 COBRO_EN_CURSO                       |
      | autorización bancaria no resuelta      | 409 AUTORIZACION_BANCARIA_EN_CURSO        |
      | reintento comprometido no resuelto     | 409 REINTENTO_PENDIENTE                  |
      | renovación vigente que requiere C1    | 409 RENOVACION_ACTIVA                    |
      | otra empresa con dependencia de C1    | 409 RECURRENTE_DE_OTRAS_EMPRESAS          |

  @D07
  Scenario: Examinar todas las suscripciones y todas las páginas
    Given el vínculo visible está libre pero otro vínculo dependiente requiere C1
    And el pendiente no aparece en la primera página del historial consultable
    When se intenta #22
    Then AlgoBack lo rechaza por su registro autoritativo completo
    And no revela identificadores ni importes de la otra empresa

  @D08
  Scenario: Un check inicial no cubre una obligación creada después
    Given #12 ya emitió autorización y #13 y #21 fueron consultados
    And después se crea una intención legítima de cobro que requiere C1
    When se ejecuta #22
    Then revalida bajo los controles canónicos y responde 409 COBRO_EN_CURSO
    And no usa las lecturas previas como autorización financiera

  @D09
  Scenario: El cobro toma autoridad antes que DELETE
    Given una barrera detiene el ejecutor canónico tras registrar su intención de cobro
    When otro proceso intenta #22 para C1
    Then DELETE se rechaza sin desvincular C1
    And el cobro independiente conserva su idempotencia y conciliación vigentes
    And DELETE no registra ni inicia otro cobro

  @D10
  Scenario: DELETE confirma antes que un job con datos antiguos
    Given un job obtuvo una foto antigua de C1 antes de la cancelación programada
    When #22 confirma la desvinculación
    And el job continúa por su motor canónico
    Then revalida la renovación cancelada y el instrumento retirado antes de tomar autoridad
    And no usa la foto antigua, inicia otro cobro ni selecciona una tarjeta no autorizada

  @D11
  Scenario: Operación financiera incierta o proceso caído
    Given existe una intención financiera de C1 en reconciliación tras caída o timeout
    When se intenta #22 mientras esa intención no está resuelta
    Then la desvinculación permanece bloqueada
    And el mero vencimiento de un proceso o un lock no declara inexistente la obligación

  @D12
  Scenario: Dos DELETE concurrentes de la misma operación
    Given dos conexiones independientes usan C1 y K1 con autorización vigente
    When llegan concurrentemente a #22
    Then existe una sola desvinculación, un recibo y un evento de confirmación
    And la otra petición obtiene el recibo confirmado o 409 OPERACION_EN_CURSO
    And repetir K1 después devuelve el mismo recibo, sin nuevos efectos

  @D13
  Scenario: Dos operaciones diferentes para la misma tarjeta
    Given se emitieron capacidades propias para C1 con K1 y otra clave
    When ambas intentan desvincular C1 a la vez
    Then solo una operación confirma la desvinculación
    And las otras capacidades v1 ejecutoras de C1 quedan revocadas al confirmar
    And no se repite la selección de predeterminada ni el evento de confirmación

  @D14
  Scenario: Se pierde la respuesta después de COMMIT
    Given la transacción de #22 confirmó C1, recibo y auditoría pero se corta la respuesta
    When el cliente obtiene nueva autorización para el mismo actor, C1 y K1
    Then #12 responde con modo consultar_resultado y revoca el token previo
    When se repite #22 con esa autorización y K1
    Then devuelve el recibo original sin mutación ni cargos
    And no responde NOT_FOUND solo porque C1 ya fue desvinculada por K1

  @D15
  Scenario: Caída antes de COMMIT
    Given se interrumpe #22 antes de confirmar su transacción
    Then no existen desvinculación ni recibo parcialmente confirmados
    When se recupera y reintenta K1 con autorización vigente
    Then reevalúa obligaciones antes de ejecutar y no crea otra identidad de operación

  @D16
  Scenario: La misma clave no cambia de significado
    Given K1 ya está registrada dentro del emisor y empresa originales
    When se pide #12 con K1 y otra tarjeta o actor
    Then responde 409 IDEMPOTENCY_CONFLICT sin alterar K1
    And no devuelve el recibo original a otro actor

  @D17
  Scenario: Expiración y límite de recuperación declarados
    Given el reloj del proveedor alcanza expira_en
    When se utiliza la autorización anterior
    Then responde 401 AUTORIZACION_EXPIRADA
    When se alcanza resultado_disponible_hasta y se intenta reutilizar K1
    Then responde 410 RESULTADO_NO_DISPONIBLE y K1 nunca vuelve a ejecutarse
    And el historial financiero y la prohibición de reutilizar la clave se conservan

  @D18
  Scenario: Revocación confirmada antes de DELETE
    Given #12 confirmó la revocación de la autorización de C1
    When un proceso conserva el token anterior e intenta #22
    Then responde 401 AUTORIZACION_REVOCADA
    And no confirma desvinculación ni genera cargos

  @D19
  Scenario: DELETE y revocación concurrentes
    Given dos procesos ejecutan #22 y la revocación de #12 con una barrera controlada
    When se fuerzan ambos órdenes de confirmación
    Then revocar primero impide DELETE
    And DELETE primero conserva su recibo y la revocación responde operacion_confirmada
    And nunca se revierte una eliminación confirmada para simular el otro orden

  @D20
  Scenario: Rotación y dos sesiones de autorización
    Given existe una autorización de K1 en la sesión anterior
    When #12 confirma una autorización nueva para K1 y el mismo actor autenticado
    Then el token anterior queda revocado dentro de AlgoBack
    And solo la autorización nueva tiene autoridad dentro del mismo alcance
    And una respuesta tardía no restaura el token anterior

  @D21
  Scenario: La sesión local no equivale a revocación remota
    Given termina la sesión AlgoCrédito y no se confirma la revocación en AlgoBack
    Then la interfaz limpia su capacidad y no intenta emitir otra sin autenticación
    And no declara revocación remota confirmada ni atomicidad entre ambos servicios
    And se documenta la ventana residual hasta revocación remota o TTL

  @D22
  Scenario: Aislamiento entre empresas sin enumeración
    Given un usuario de la segunda empresa usa sus credenciales y autorizaciones legítimas
    When intenta emitir capacidad para C1 de la primera empresa
    Then #12 responde 404 NOT_FOUND igual que para un ID inexistente
    And no obtiene recibos, referencias ni datos de la primera empresa
    And una UUID coincidente en otra empresa no recupera la operación K1 original

  @D23
  Scenario: Un portador no puede sobrescribir el actor del token
    Given una autorización propia referencia un actor y una sesión firmados por el emisor
    When se intenta cambiar actor, sesión, empresa o propósito mediante cuerpo o query de DELETE
    Then la petición se rechaza y no se modifica el alcance almacenado
    And la auditoría conserva el actor original y la identidad del emisor
    # This is a scoped bearer, not proof of possession or independent user login.
    # A stolen bearer remains a capability until provider revocation or expiry.

  @D24
  Scenario Outline: Errores no se convierten en éxito ni liberan obligaciones
    Given ocurre <fallo> durante la comprobación autoritativa
    When se intenta ejecutar #22
    Then un fallo previo a COMMIT no desvincula y un fallo posterior conserva el resultado confirmado
    And no se ejecuta compensación financiera ni otra eliminación por ese error
    And la interfaz conserva resultado incierto si no hay recibo confirmado
    Examples:
      | fallo                                      |
      | dependencia de obligaciones no disponible |
      | timeout de transporte                      |
      | fallo de base antes de COMMIT               |
      | error del proveedor tras COMMIT             |

  @D25
  Scenario Outline: Precios y derechos originales inmutables
    Given el contrato histórico tiene precio legítimo <precio> y período pagado vigente
    When se desvincula C1 sin obligaciones o se rechaza el intento
    Then precio, impuestos, descuentos, facturas, pagos y fecha de acceso no cambian
    And una contratación nueva utiliza el catálogo sintético normal vigente
    And esa contratación posterior no es iniciada por la desvinculación
    Examples:
      | precio |
      | 1.00   |
      | 7.25   |

  @D26
  Scenario: Proveedor anterior y activación prematura
    Given el proveedor ignora el marcador v1 o devuelve solo token y expira_en
    When AlgoCrédito evalúa la respuesta a #12
    Then descarta la capacidad sin ejecutar DELETE ni hacer fallback a un token amplio
    And no habilita el flujo solo porque el contrato actualizado antiguo está configurado
    And no habilita producción por haber aprobado esta especificación o un simulador

  @D27
  Scenario: No exponer secretos ni crear canales alternativos
    When se revisan logs, auditoría, respuestas, cachés y almacenamiento del navegador
    Then solo existen referencias de alcance y operación autorizadas, sin token, PAN o CVC
    And #22 mantiene TLS, orígenes CORS exactos y ausencia de cookies de AlgoCrédito
    And Idempotency-Key se admite únicamente para el origen ya autorizado, sin wildcard
