# ERP-IA: diseño de contabilidad y finanzas

> Estado: propuesta del 2026-12-07, ampliada el mismo día para no dejar nada fuera. Todavía no hay código. Adelanta lo que `diseno-mvp.md` dejaba para las fases 2 a 4 en lo financiero: compras, contabilidad, impuestos, bancos, remuneraciones, presupuestos, producción y consolidación. Las remuneraciones, la toma de inventario y la venta consultiva las aportan RRHH, INVENTARIO y CRMV, según `diseno-integraciones.md`.

## 1. Resumen

- **Qué es:** el módulo que convierte cada venta, compra, pago, sueldo y movimiento de stock de ERP-IA en contabilidad, sin digitar asientos. Cubre todo el ciclo financiero de una empresa chilena:
  - compras y proveedores;
  - cuentas por cobrar y por pagar;
  - tesorería con bancos y cheques;
  - contabilidad general con libros financiero y tributario;
  - impuestos mensuales y anuales;
  - remuneraciones;
  - activo fijo;
  - presupuestos;
  - producción y costeo;
  - multimoneda;
  - consolidación de grupos de empresas;
  - estados financieros bajo IFRS (NIIF para las pymes o NIIF completas) con sus notas.
- **Para quién:** el dueño de la pyme, que quiere saber si gana plata y cuánto debe pagar, y su contador, que lleva varias empresas y hoy recibe planillas para digitar.
- **La meta "mejor que SAP Business One":** todo lo que SAP B1 hace en finanzas, más lo que en Chile SAP B1 necesita de add-ons locales o de un partner, con mucho menos trabajo para llegar a los números:

| Medida | SAP B1 en una pyme típica | Meta de ERP-IA |
|---|---|---|
| Configurar la contabilidad | Semanas: plan de cuentas, determinación de cuentas, impuestos y bancos, normalmente con un partner | Cero: plan de cuentas y reglas listos según el rubro, al crear la empresa |
| Digitar compras | Ingreso manual de cada factura, o un add-on local | Las facturas y boletas de honorarios llegan solas desde el SII; el usuario confirma la cuenta que propone la IA |
| Localización chilena | Add-ons de terceros para libros, F29, remuneraciones y Previred | Nativa: RCV, F29, F22 y declaraciones juradas en ERP-IA, y remuneraciones, LRE y Previred en RRHH, conectado al mismo libro |
| Cuadrar con el SII | Exportar y comparar a mano | Cuadratura automática contra el RCV, con las diferencias a la vista |
| Conciliación bancaria | Manual o semiautomática | Conexión directa con el banco y calce automático, incluidos los abonos de Transbank con su comisión |
| Libros IFRS y tributario | Ajustes manuales fuera del sistema y estados IFRS armados en Excel | Dos libros en paralelo sobre los mismos asientos, impuestos diferidos calculados solos, y estados IFRS con notas y comparativos generados por el sistema |
| Cierre de mes | Varios pasos manuales | Una lista de verificación que bloquea el período cuando todo cuadra |
| Ver resultados | Reportes de escritorio o Crystal Reports | Estados por sucursal, en tiempo real y desde el celular, con la IA explicando las variaciones |

El único límite que no depende de ERP-IA: el SII no ofrece una API para **presentar** el F29 ni el F22, ni la Dirección del Trabajo para el LRE, ni Previred para las cotizaciones. ERP-IA deja cada declaración calculada y el archivo listo para subir, y registra el folio y el pago cuando el usuario la presenta (sección 8).

## 2. Principios

1. **Todo asiento nace de un hecho.** Las ventas, devoluciones, compras, pagos, cobros, cierres de caja, ajustes de stock, liquidaciones de sueldo, órdenes de producción y depreciaciones generan su asiento en la **misma transacción** que el hecho. No hay un proceso nocturno que pueda fallar en silencio.
2. **El libro es inmutable.** Un asiento registrado no se edita ni se borra: se reversa con otro asiento y la auditoría guarda quién y por qué. Cada asiento cuadra (debe = haber) en pesos y en su moneda de origen, y la base de datos lo verifica.
3. **Dos libros, una sola verdad: IFRS y tributario.** El libro financiero sigue las **IFRS** (NIIF): por defecto la NIIF para las pymes, y las NIIF completas cuando la empresa las necesite, por ejemplo si reporta a un banco, a un inversionista o a una matriz que las exige. Cada línea de asiento indica si vale para el libro IFRS, para el tributario o para ambos. Casi todo vale para ambos. Las diferencias son, por ejemplo:
   - la depreciación tributaria (acelerada o instantánea) contra la financiera;
   - las estimaciones de deterioro;
   - las provisiones de vacaciones;
   - los arrendamientos;
   - la corrección monetaria donde el régimen la exija.

   De esas diferencias salen los dos balances, los impuestos diferidos y la conciliación de la renta líquida imponible (sección 9).
4. **Montos en pesos enteros** (`bigint`), igual que en las ventas. En moneda extranjera o UF se guarda además el monto de origen (`numeric`) y el tipo de cambio.
5. **Configuración opcional, no obligatoria.** Cada empresa nace con plan de cuentas, determinación de cuentas, centros de costo (sus sucursales) y parámetros previsionales y tributarios del período. El contador puede cambiarlo todo, pero nada exige configurarlo para empezar.
6. **Parámetros legales en tablas, no en el código.** UF, UTM, dólar observado, tasas de AFP, topes imponibles, tramos del impuesto único, tasa de retención de honorarios, tasa de PPM e ingreso mínimo se guardan por período con su fuente. Se actualizan solos desde fuentes oficiales cuando las hay, y el contador puede corregirlos.
7. **Los períodos se cierran.** Un mes cerrado no acepta asientos con esa fecha. Reabrirlo requiere un permiso propio y queda auditado.
8. **Boletas resumidas, facturas al detalle.** Las boletas de un turno generan un asiento por cierre de caja; las facturas, notas de crédito y compras, uno por documento con su auxiliar. El detalle de cada boleta sigue a un clic.
9. **El contador es un usuario de primera.** Con una sola cuenta entra a todas sus empresas y ve una bandeja con lo pendiente de cada una.
10. **Seguridad igual que el resto:** RLS por `tenant_id`, permisos atómicos y auditoría. Los sueldos se ven solo con su permiso propio.

## 3. Alcance

| Área | Incluye |
|---|---|
| Compras y proveedores | Proveedores con RUT validado y datos bancarios; solicitudes y órdenes de compra con aprobación por monto; recepción de mercadería contra la orden. Llegan solos desde API_SII: facturas, notas de crédito y débito, facturas de compra (46), guías, liquidaciones-factura y boletas de honorarios electrónicas. Aceptación, reclamo y acuse de recibo (Ley 19.983) dentro de los 8 días; cruce de tres vías (orden, recepción y factura). Gastos sin documento electrónico, rendiciones de gastos y caja chica. Importaciones con DIN, IVA de importación, derechos y gastos de internación prorrateados al costo |
| Cuentas por pagar | Vencimientos, pagos totales, parciales y masivos (nómina de pagos para el banco), anticipos y notas de crédito aplicadas |
| Cuentas por cobrar | Ventas a crédito (cuenta corriente de la ferretería, fiado del minimarket) con límite de crédito y bloqueo por mora; cobros, abonos y antigüedad de la deuda; recordatorios automáticos; intereses por mora con nota de débito; castigo de incobrables; cesión de facturas a factoring |
| Tesorería y bancos | Cuentas bancarias, cajas y caja chica. Conexión directa con los bancos mediante un agregador de banca abierta, y además importación de cartolas. Conciliación automática; cheques recibidos y girados (cartera, depósito, protesto); depósitos de efectivo desde los cierres de caja; liquidaciones de Transbank y de otros adquirentes; depósitos a plazo y créditos bancarios con su tabla de amortización y sus intereses; flujo de caja proyectado a 30, 60 y 90 días |
| Contabilidad general | Plan de cuentas, asientos automáticos, manuales, recurrentes y de plantilla; centros de costo y dimensiones libres (proyecto, obra, canal); libros financiero y tributario; libro diario, mayor, balance de comprobación y saldos (8 columnas) e inventario y balances; períodos con cierre mensual y anual (asiento de cierre y apertura); saldos de apertura importados desde Excel; recontabilización de hechos pasados |
| Multimoneda | Documentos, cuentas bancarias, proveedores y clientes en dólares, euros o UF; tipo de cambio diario del dólar observado y valor de la UF; diferencias de cambio realizadas y ajuste mensual de las no realizadas; reportes en pesos y en la moneda de origen; facturas de exportación (110 a 112, que API_SII ya emite) |
| Impuestos mensuales | Cuadratura con el RCV del SII; propuesta de F29 (IVA débito y crédito, IVA no recuperable, proporcionalidad del IVA cuando hay ventas exentas, remanente, PPM, retenciones de honorarios e impuesto único de los trabajadores, impuestos adicionales como el ILA); libros de compras y ventas; registro del pago |
| Impuestos anuales | Renta líquida imponible desde el libro tributario y su conciliación con el resultado financiero; registros que pide el régimen (por ejemplo el de rentas empresariales); propuesta de F22; declaraciones juradas que correspondan a la empresa (como la 1879 de retenciones de honorarios y la 1887 de sueldos), con el archivo para subir al SII; corrección monetaria cuando el régimen la exija |
| Remuneraciones | Las calcula **RRHH** (el sistema tipo Buk del usuario): trabajadores, contratos, asistencia, liquidaciones, Previred, finiquitos, libro de remuneraciones y declaraciones de sueldos. ERP-IA recibe el cierre de cada mes y lo convierte en asiento por centro de costo, cuentas por pagar, nómina de pago, líneas del F29 y provisiones IFRS. Ver `diseno-integraciones.md` |
| Activo fijo | Altas desde la factura de compra; vida útil financiera y tributaria, con depreciación normal, acelerada o instantánea según el régimen; depreciación mensual automática; revalorización; bajas y ventas con su resultado; traslados entre sucursales; etiquetas con código |
| Presupuestos y control | Presupuesto anual por cuenta, centro de costo y mes (desde el año anterior, a mano o desde Excel), con versiones; real contra presupuesto con alertas; control de compromisos: una orden de compra consume el presupuesto antes de la factura, y una orden sobre el presupuesto pide aprobación |
| Producción y costeo | Recetas del restaurante y listas de materiales con mermas; descuento automático de insumos al vender un plato; órdenes de producción para lo que se elabora antes (salsas, masas, panadería), con consumo de insumos, producto terminado y costo real; costo estándar contra real y sus variaciones; compras sugeridas desde el consumo (MRP) |
| Consolidación | Grupos de empresas del mismo dueño; transacciones entre empresas del grupo marcadas al registrarse; eliminación automática de saldos y resultados entre ellas; estados consolidados; conversión de filiales en otra moneda |
| IFRS | Política contable por empresa (NIIF para las pymes o NIIF completas); estados financieros IFRS con comparativos y notas; impuestos diferidos; deterioro de cuentas por cobrar con matriz de pérdidas esperadas; valor neto realizable de inventarios; propiedades, planta y equipo por componentes con revisión de vidas útiles y deterioro; arrendamientos; beneficios a los empleados (vacaciones, indemnización por años de servicio); provisiones; ingresos diferidos (tarjetas de regalo, puntos de fidelización); moneda funcional; inversiones en asociadas; adopción por primera vez; cambios de política, de estimación y corrección de errores; hechos posteriores. Detalle en la sección 9 |
| Reportes | Estado de resultados (por sucursal, centro de costo y dimensión; contra el mes anterior, el año anterior y el presupuesto); balance general; flujo de efectivo; cambios en el patrimonio; indicadores financieros (liquidez, endeudamiento, rotación, días de cobro y de pago); margen por producto, categoría y vendedor; panel del dueño; todos exportables a Excel y PDF |
| Auditoría y cumplimiento | Huella de cada asiento hasta su documento de origen, adjuntos (foto de la boleta, el contrato), bitácora de cambios, separación de funciones (quien crea un pago no lo aprueba) y exportación completa de la contabilidad para una fiscalización |

## 4. Modelo de datos

Todas las tablas llevan `tenant_id`, RLS y FK compuestas `(tenant_id, id)`, como el resto.

### 4.1 Contabilidad general

| Tabla | Campos principales |
|---|---|
| `cuentas` | codigo, nombre, tipo (`activo`, `pasivo`, `patrimonio`, `ingreso`, `costo` o `gasto`), padre_id, imputable, exige_auxiliar (`cliente`, `proveedor`, `trabajador`, `banco` o `activo`), exige_centro_costo, moneda (si la cuenta es en moneda extranjera), activa |
| `determinacion_cuentas` | clave (`venta.afecta`, `iva.debito`, `costo_ventas`, `inventario`, `medio_pago.debito`, `remuneracion.afp`…), categoria_id o concepto opcional, cuenta_id |
| `centros_costo` y `dimensiones` | codigo, nombre, sucursal_id opcional; dimensiones libres con sus valores |
| `periodos` | anio, mes, estado (`abierto`, `cerrado`), cerrado_por, cerrado_en |
| `asientos` | numero (correlativo por año), fecha, tipo (`apertura`, `automatico`, `manual`, `recurrente`, `reversa`, `ajuste`, `cierre`), origen y origen_id, glosa, reversa_de, creado_por |
| `asiento_lineas` | asiento_id, linea, cuenta_id, debe, haber, libro (`ambos`, `ifrs` o `tributario`), moneda, monto_origen, tipo_cambio, centro_costo_id, dimensiones (jsonb), auxiliar_tipo, auxiliar_id, glosa |
| `parametros_legales` | clave (`uf`, `utm`, `dolar`, `tasa_afp.{afp}`, `tope_imponible`, `tramos_impuesto_unico`, `retencion_honorarios`…), vigente_desde, valor (jsonb), fuente |

Un trigger diferido rechaza la transacción si un asiento no cuadra o si su fecha cae en un período cerrado. Un índice único sobre `(origen, origen_id, tipo)` evita contabilizar dos veces el mismo hecho. Si con el volumen real hiciera falta, una tabla de saldos mensuales que mantiene el mismo trigger acelera los reportes.

### 4.2 Compras, cuentas por pagar y por cobrar

| Tabla | Campos principales |
|---|---|
| `proveedores` | rut, dv, razon_social, giro, contacto, banco y cuenta, dias_credito, moneda, cuenta_gasto_id sugerida |
| `ordenes_compra` y sus líneas | proveedor_id, sucursal_id, estado (`borrador`, `por_aprobar`, `aprobada`, `recibida_parcial`, `recibida`, `cerrada`), aprobaciones, monto comprometido |
| `recepciones` | orden_compra_id, líneas recibidas, stock ingresado |
| `compras` | proveedor_id, tipo_documento, folio, fechas de emisión y vencimiento, moneda, tipo_cambio, neto, exento, iva, iva_no_recuperable, otros_impuestos, retencion, total, origen (`api_sii` o `manual`), api_sii_id, estado (`por_revisar`, `aceptada`, `reclamada`, `contabilizada`), orden_compra_id, importacion_id |
| `compra_lineas` | descripcion, producto_id (si ingresa stock), cantidad, costo_unitario, cuenta_id (si es gasto), centro_costo_id, dimensiones, activo_fijo (si es un bien) |
| `importaciones` | DIN, fecha, tipo de cambio, gastos asociados y criterio de prorrateo |
| `rendiciones` | trabajador_id, fondo entregado, gastos con su respaldo, saldo |
| `ventas` (existente) | se agregan `condicion` (`contado` o `credito`), `vencimiento` y moneda |
| `clientes` (existente) | se agregan límite de crédito, días de crédito y estado de bloqueo |
| `pagos` | tipo (`pago`, `cobro` o `anticipo`), fecha, monto, moneda, medio (transferencia, cheque, efectivo, tarjeta, compensación), cuenta_tesoreria_id, contraparte, aprobado_por |
| `aplicaciones` | pago_id, documento (compra o venta), monto, diferencia de cambio |
| `cesiones` | venta_id, factoring, fecha, monto anticipado, costo |

### 4.3 Tesorería

| Tabla | Campos principales |
|---|---|
| `cuentas_tesoreria` | tipo (`banco`, `caja`, `caja_chica`, `transbank`, `inversion`, `credito`), banco, numero, moneda, cuenta_id contable, conexion_id (banca abierta) |
| `movimientos_banco` | cuenta_tesoreria_id, fecha, glosa, monto, documento, saldo, origen (`conexion` o `cartola`), huella |
| `conciliaciones` | movimiento_id, asiento_id o pago_id, regla (`exacta`, `transbank`, `rut_en_glosa`, `cheque`, `regla`, `ia`, `manual`), confirmada_por |
| `reglas_conciliacion` | patrón de glosa → cuenta y contraparte, aprendidas de lo confirmado |
| `cheques` | recibido o girado, banco, número, fecha de cobro, monto, estado (`en_cartera`, `depositado`, `cobrado`, `protestado`, `anulado`) |
| `creditos_bancarios` e `inversiones` | capital, tasa, cuotas o vencimiento; tabla de amortización e intereses devengados mensualmente |

### 4.4 Impuestos

| Tabla | Campos principales |
|---|---|
| `declaraciones` | formulario (`F29`, `F22`, `DJ1879`, `DJ1887`…), periodo, líneas calculadas (jsonb con código, monto y documentos de origen), estado (`borrador`, `presentada`, `pagada`, `rectificada`), folio, fecha de pago |
| `rcv_cuadraturas` | periodo, tipo (`compras` o `ventas`), documentos solo en ERP-IA, solo en el SII y con montos distintos |

### 4.5 Remuneraciones (desde RRHH)

Los trabajadores, contratos y liquidaciones viven en RRHH. ERP-IA guarda solo lo que necesita para contabilizar:

| Tabla | Campos principales |
|---|---|
| `trabajadores_ref` | rrhh_id, rut, nombre, centro de costo; auxiliar contable para anticipos, préstamos, rendiciones y remuneraciones por pagar |
| `cierres_remuneraciones` | periodo, rrhh_proceso_id, resumen por concepto y centro de costo, totales por pagar (líquidos, cotizaciones, impuesto único), días de vacaciones pendientes, asiento_id, recibido_en |
| `conceptos_cuentas` | concepto de RRHH → cuenta contable (debe o haber); se envía a RRHH para que su estructura contable use el plan de ERP-IA |

### 4.6 Activo fijo, presupuestos, producción y consolidación

| Tabla | Campos principales |
|---|---|
| `activos` | codigo, descripcion, compra_id, fecha de alta, valor, vida útil financiera y tributaria, método, sucursal, estado; `depreciaciones` por mes y libro |
| `presupuestos` y sus líneas | año, versión, cuenta, centro de costo, mes, monto; `compromisos` desde las órdenes de compra |
| `recetas` | producto_id, insumos con cantidad y merma, rendimiento |
| `ordenes_produccion` | receta, cantidad planificada y producida, consumos reales, costo estándar y real |
| `grupos_empresas` | empresas del grupo, moneda de consolidación, cuentas entre empresas, eliminaciones por período |

### 4.7 IFRS

| Tabla | Campos principales |
|---|---|
| `politicas_contables` | norma (`niif_pymes` o `niif_completas`), moneda funcional y de presentación, presentación de gastos (por función o por naturaleza), método del flujo de efectivo (directo o indirecto), modelo de propiedades, planta y equipo (costo o revaluación), fórmula de costo de inventarios, vigente_desde; cada cambio queda con su fecha y su efecto |
| `lineas_eeff` | estado (situación financiera, resultados integrales, cambios en el patrimonio, flujos de efectivo), código, nombre, orden, clasificación corriente o no corriente; parte de la taxonomía IFRS |
| `mapeo_eeff` | cuenta_id → línea del estado; el plan por rubro trae el mapeo hecho |
| `diferencias_temporarias` | origen (cuenta, activo, provisión), base IFRS, base tributaria, diferencia, tasa, activo o pasivo por impuesto diferido, período |
| `deterioro_cxc` | matriz de tasas de pérdida esperada por tramo de antigüedad (calculadas desde la historia de cobros de la empresa), provisión calculada por período |
| `vnr_inventario` | producto, costo, precio de venta estimado menos costos de venta, ajuste por período |
| `componentes_activo` | activo_id, componente, valor, vida útil, valor residual; revisiones de vida útil y pruebas de deterioro con su importe recuperable |
| `arrendamientos` | contrato (local, bodega, vehículo), plazo, opciones de renovación, pagos, reajuste en UF, tasa incremental, activo por derecho de uso y pasivo por arrendamiento con su tabla; con la NIIF para las pymes se registran como gasto si la norma vigente lo permite |
| `provisiones` | tipo (vacaciones, indemnización por años de servicio, garantías, juicios, desmantelamiento), base de cálculo, supuestos (tasa de descuento, rotación), monto por período |
| `ingresos_diferidos` | tarjetas de regalo, puntos de fidelización y anticipos de clientes, con su reconocimiento al canjearse o vencer |
| `notas_eeff` | período, nota (políticas, efectivo, deudores, inventarios, propiedades, arrendamientos, impuestos, provisiones, patrimonio, hechos posteriores…), contenido generado y texto editado por el contador |
| `transicion_ifrs` | fecha de transición, exenciones elegidas, ajustes del balance de apertura contra resultados acumulados |


## 5. Asientos automáticos

Cuentas de ejemplo; los códigos reales salen del plan por rubro y de la determinación.

| Hecho | Debe | Haber |
|---|---|---|
| Cierre de turno (boletas) | Caja, Transbank por cobrar, Banco (transferencias) | Ventas afectas y exentas, IVA débito, ILA por pagar, Propinas por pagar, Garantías de envases |
| Costo de ventas | Costo de ventas (por categoría) | Inventario (o insumos, según la receta) |
| Diferencia de caja | Faltante de caja | Caja (o al revés si sobra) |
| Factura de venta a crédito | Clientes | Ventas, IVA débito |
| Venta en moneda extranjera (exportación) | Clientes en dólares | Ventas de exportación |
| Nota de crédito emitida | Ventas, IVA débito | Caja o Clientes; el reingreso de stock reversa el costo |
| Intereses por mora (nota de débito) | Clientes | Intereses ganados, IVA débito |
| Castigo de incobrable | Deudores incobrables (gasto) | Clientes |
| Cesión de factura | Banco, Gastos de factoring | Clientes (o factoring por pagar, si es con responsabilidad) |
| Compra de mercadería | Inventario, IVA crédito | Proveedores |
| Compra de gasto | Cuenta de gasto propuesta (centro de costo y dimensiones), IVA crédito (o el gasto, si es no recuperable) | Proveedores |
| Compra de activo fijo | Activo fijo, IVA crédito | Proveedores |
| Importación | Inventario (con derechos y gastos prorrateados), IVA crédito de importación | Proveedores extranjeros, Agente de aduanas, Banco |
| Boleta de honorarios | Honorarios | Retención por pagar, Proveedores |
| Rendición de gastos | Gastos rendidos, IVA crédito si hay factura | Fondos por rendir |
| Pago a proveedor | Proveedores | Banco, Caja o Cheques girados; diferencia de cambio si corresponde |
| Cobro a cliente | Banco, Caja o Cheques en cartera | Clientes; diferencia de cambio si corresponde |
| Cheque protestado | Clientes (o cheques protestados) | Banco |
| Depósito de efectivo conciliado | Banco | Efectivo en tránsito |
| Abono de Transbank conciliado | Banco, Comisiones de tarjetas, IVA crédito de la comisión | Transbank por cobrar |
| Cuota de crédito bancario | Crédito bancario, Intereses pagados | Banco |
| Ajuste de tipo de cambio (fin de mes) | Diferencia de cambio (pérdida) o la cuenta en moneda extranjera | La cuenta en moneda extranjera o Diferencia de cambio (ganancia) |
| Merma o ajuste de stock | Mermas | Inventario (o al revés) |
| Orden de producción terminada | Inventario de producto terminado | Inventario de insumos; variación contra el costo estándar |
| Liquidación de sueldos | Sueldos, gratificación, aportes del empleador (por centro de costo) | AFP, salud, cesantía, mutual e impuesto único por pagar, Remuneraciones por pagar, Anticipos y préstamos |
| Pago de sueldos y de Previred | Remuneraciones por pagar, Cotizaciones por pagar | Banco |
| Reparto de propinas | Propinas por pagar | Remuneraciones por pagar |
| Finiquito | Indemnizaciones, Vacaciones | Remuneraciones por pagar |
| Depreciación mensual | Depreciación (libro financiero y libro tributario por separado) | Depreciación acumulada |
| Venta o baja de activo | Depreciación acumulada, Banco o Clientes, Pérdida | Activo fijo, IVA débito, Ganancia |
| Pago del F29 | IVA débito, Retenciones por pagar, Impuesto único por pagar | IVA crédito, PPM por recuperar, Banco |
| Impuesto diferido (mensual) | Activo por impuesto diferido o Gasto por impuesto diferido | Pasivo por impuesto diferido o Ingreso por impuesto diferido (solo libro IFRS) |
| Deterioro de deudores (mensual) | Pérdida por deterioro de deudores | Estimación de deudores incobrables (solo libro IFRS; el castigo tributario sigue sus propias reglas) |
| Ajuste a valor neto realizable | Costo de ventas o Pérdida por VNR | Estimación de VNR de inventarios |
| Provisión de vacaciones (mensual) | Gasto de vacaciones | Provisión de vacaciones |
| Indemnización por años de servicio pactada | Gasto por beneficios a los empleados (y otros resultados integrales por las ganancias o pérdidas actuariales) | Provisión de indemnizaciones |
| Inicio de un arrendamiento | Activo por derecho de uso | Pasivo por arrendamiento (solo libro IFRS; en el tributario el arriendo sigue como gasto al pagarse) |
| Cuota de arriendo | Pasivo por arrendamiento, Gasto por intereses | Banco; y la depreciación del derecho de uso |
| Venta de una tarjeta de regalo o puntos acumulados | Caja o Ventas | Ingreso diferido (hasta el canje o el vencimiento) |
| Deterioro de un activo | Pérdida por deterioro | Deterioro acumulado |
| Revaluación de propiedades (si la política la usa) | Propiedades, planta y equipo | Superávit de revaluación (otros resultados integrales) |
| Ajustes de primera adopción | Las partidas del balance que cambian | Resultados acumulados |
| Cierre anual | Cuentas de resultado | Resultado del ejercicio |

El inventario es **permanente**: el costo de ventas sale del costo promedio del kardex (o del costo de la receta), así que el estado de resultados muestra el margen real cada día.

Las propinas no son ingreso del negocio: son un pasivo con los trabajadores que remuneraciones reparte. Las garantías de envases son un pasivo que se rebaja cuando el cliente devuelve el envase. Un contador debe validar ambos tratamientos antes del piloto.

## 6. Tesorería y conciliación bancaria

1. **Movimientos del banco:**
   - **Conexión directa** mediante un agregador de banca abierta: los movimientos llegan solos cada día.
   - **Cartola** en Excel o CSV, como respaldo, con los formatos de los bancos más usados (BancoEstado, Banco de Chile, Santander, BCI, Scotiabank e Itaú) reconocidos solos. La huella de cada movimiento evita importarlo dos veces.
2. **Calce automático**, en este orden:
   - **Exacto:** mismo monto y fecha cercana a un pago, cobro, depósito o cheque ya registrado.
   - **Transbank y otros adquirentes:** el abono diario se calza con las ventas con tarjeta de los días anteriores; la diferencia se registra como comisión y su IVA.
   - **RUT en la glosa:** una transferencia con el RUT de un cliente se propone como cobro de sus facturas más antiguas.
   - **Reglas aprendidas:** una glosa ya clasificada se clasifica igual.
   - **IA:** para lo que queda, propone cuenta y contraparte con su grado de confianza.
3. **Revisión:** el usuario confirma en bloque lo calzado con certeza y revisa uno a uno solo lo que propuso la IA.
4. **Informe de conciliación:** cuadra el saldo del banco con el contable y lista las partidas pendientes.
5. **Pagos:** la nómina de pagos a proveedores y de sueldos se genera en el formato de carga masiva de cada banco; con la aprobación de quien corresponde, se sube al banco y la conciliación la cierra sola.

## 7. Remuneraciones

Las calcula **RRHH**. Duplicar en ERP-IA un motor de remuneraciones sería mantener dos veces las reglas más cambiantes de la legislación chilena. El detalle de la conexión está en la sección 4 de `diseno-integraciones.md`.

Lo que hace ERP-IA con el cierre de cada mes:
- genera el asiento por centro de costo, con el mapeo de conceptos a cuentas que mantiene el contador en ERP-IA;
- crea las cuentas por pagar: líquidos, cotizaciones, impuesto único y finiquitos;
- arma la nómina de pago al banco y la concilia;
- suma el impuesto único y las retenciones a la propuesta de F29;
- calcula las provisiones IFRS de vacaciones y, si corresponde, de indemnizaciones;
- envía a RRHH las propinas del restaurante y las horas de turno de los cajeros.

## 8. Impuestos

- **Libros de compras y ventas:** salen de las ventas y compras registradas; API_SII genera los libros electrónicos.
- **Cuadratura con el RCV:**
  - compara documento por documento lo de ERP-IA con el Registro de Compras y Ventas del SII y muestra lo que falta en cada lado y los montos distintos;
  - evita perder crédito fiscal y detecta facturas que la empresa no reconoce;
  - el RCV llega vía API_SII (brecha nueva, sección 10); mientras tanto, se sube el CSV del sitio del SII.
- **Propuesta de F29:**
  - el día 1 de cada mes calcula todas sus líneas: IVA débito y crédito, IVA no recuperable, proporcionalidad, remanente, PPM, retenciones de honorarios (con la tasa del año: 15,25 % en 2026 y 16 % en 2027), impuesto único de los trabajadores e impuestos adicionales;
  - cada línea se abre hasta sus documentos;
  - el usuario la presenta en el SII y anota el folio y el pago; el período queda listo para cerrarse.
- **Anual:**
  - renta líquida imponible desde el libro tributario, con su conciliación contra el resultado financiero;
  - registros que exige el régimen;
  - propuesta de F22;
  - declaraciones juradas con el archivo para el SII;
  - corrección monetaria cuando el régimen la exija.
- **Régimen tributario:** la empresa elige el suyo (por ejemplo, Pro Pyme General o Pro Pyme Transparente) y el sistema aplica sus reglas: depreciación instantánea o acelerada, base de PPM y registros anuales. Aunque el régimen permita una contabilidad simplificada, el sistema lleva la completa igual, sin trabajo extra para el dueño.

**Presentación:** el SII no ofrece una API para presentar el F29 ni el F22, y la Dirección del Trabajo y Previred tampoco para sus cargas. ERP-IA no guarda la clave tributaria del usuario ni opera el sitio del SII en su nombre. Deja la declaración calculada y el archivo listo, y el usuario la presenta en un par de minutos. Si alguno de esos servicios publica una API oficial, la presentación se automatiza.

## 9. IFRS

**Norma por empresa:**
- por defecto, la **NIIF para las pymes**, en su edición vigente;
- las **NIIF completas** si la empresa las elige;
- la política queda en `politicas_contables`, y un cambio de política se aplica de forma retroactiva, con los comparativos reexpresados.

**Cómo se cumple sin trabajo extra:**

| Tema | Cómo lo resuelve ERP-IA |
|---|---|
| Presentación | Cada cuenta del plan está mapeada a una línea de los estados IFRS: situación financiera (corriente y no corriente), resultados integrales (por función o por naturaleza), cambios en el patrimonio y flujos de efectivo (directo o indirecto). Con comparativos del año anterior y sin armar nada en Excel |
| Notas | Se generan desde los datos: políticas contables, cuadros de movimiento de propiedades, planta y equipo, antigüedad de deudores, inventarios, arrendamientos, provisiones, impuestos y partes relacionadas. El contador edita el texto, y el sistema guarda la versión emitida de cada período |
| Impuestos diferidos | Salen solos de los dos libros: cada diferencia entre la base IFRS y la tributaria de un activo, una provisión o una estimación queda en `diferencias_temporarias`, y el asiento del mes se genera con la tasa vigente. Incluye la conciliación de la tasa efectiva |
| Ingresos | La venta en el POS es una obligación cumplida en el momento. Las tarjetas de regalo, los puntos de fidelización, los anticipos y los envases en garantía se difieren hasta que se cumplen |
| Deudores | Una matriz de pérdidas esperadas por tramo de antigüedad, calculada desde la historia real de cobros de la empresa, actualiza la estimación cada mes |
| Inventarios | Costo promedio ponderado (el del kardex). Al cierre se compara con el valor neto realizable de cada producto; los productos con margen negativo o sin rotación se ajustan |
| Propiedades, planta y equipo | Por componentes, con valor residual, revisión anual de vidas útiles y prueba de deterioro cuando hay indicios. Elige el modelo del costo o de revaluación |
| Arrendamientos | Los locales y bodegas arrendados, casi siempre en UF, son el caso más común en estas pymes. Con NIIF completas se registra el activo por derecho de uso y el pasivo con su tabla, que se reajusta con la UF. Con la NIIF para las pymes se aplica lo que exija su edición vigente |
| Beneficios a los empleados | Provisión de vacaciones devengadas desde remuneraciones, y la indemnización por años de servicio cuando está pactada, con supuestos de rotación y tasa de descuento |
| Provisiones | Juicios, garantías y desmantelamiento, con su revisión en cada cierre |
| Moneda funcional | Se define por empresa. La conversión de filiales con otra moneda funcional va a otros resultados integrales en la consolidación |
| Consolidación | Control y eliminación de saldos y resultados entre empresas del grupo, interés no controlador, y asociadas por el método de la participación |
| Errores y estimaciones | Corregir un error de un período cerrado se hace con un asiento contra resultados acumulados y reexpresión de los comparativos. Los cambios de estimación van al período. Cada ajuste queda documentado |
| Hechos posteriores | En el cierre anual, una lista de verificación pide registrar o revelar lo ocurrido entre el cierre y la emisión |
| Primera adopción | Una empresa que viene de una contabilidad tributaria parte con un balance de apertura IFRS. El asistente propone los ajustes: vacaciones, deterioro de deudores, valor neto realizable, componentes y vidas útiles, arrendamientos e impuestos diferidos. Muestra la conciliación del patrimonio y elige las exenciones |
| Valor razonable | Para inversiones, instrumentos financieros y revaluaciones, con su jerarquía de datos |
| Envío a terceros | Exportación a Excel y PDF, y en formato XBRL con la taxonomía IFRS para quien deba enviarlos a la CMF o a un banco que lo pida |

Un contador con experiencia en IFRS debe validar las políticas por defecto y los modelos de deterioro, valor neto realizable y beneficios antes del primer cierre anual (decisión abierta 1).

## 10. Integración con API_SII

| Para qué | Endpoint | Estado |
|---|---|---|
| Recibir documentos de proveedores | `GET /v1/empresas/{rut}/dte-recibidos` | Ya existe |
| Aceptar, reclamar y dar acuse de recibo de mercaderías | `POST /v1/dte-recibidos/{id}/aceptar`, `/rechazar`, `/recibo-mercaderias` | Ya existe |
| Libros de compras, ventas y guías | `POST /v1/empresas/{rut}/libros/compras`, `/ventas`, `/guias` | Ya existe |
| Notas de débito por intereses | `POST /v1/empresas/{rut}/documentos` (tipo 56) | Ya existe |
| Facturas de exportación | `POST /v1/empresas/{rut}/documentos` (tipos 110 a 112) | Ya existe |
| Leer el RCV del SII | No existe | **Brecha:** consultar el RCV con el certificado de la empresa |
| Boletas de honorarios electrónicas recibidas | No existe | **Brecha:** leerlas desde el SII |
| Ceder una factura (factoring) | No existe | **Brecha:** generar y enviar la cesión electrónica (AEC) |

Las tres brechas se agregan a API_SII como parte de los hitos C3 y C4. Mientras no estén, ERP-IA acepta la carga del archivo del SII.

## 11. Pantallas

- **Bandeja de compras:** lo recibido desde el SII, con cuenta y centro de costo propuestos, cruce con la orden de compra y plazo para reclamar. Aceptar en bloque.
- **Por pagar y por cobrar:** vencimientos de la semana, antigüedad de la deuda, pagos y cobros masivos y nómina para el banco.
- **Bancos:** movimientos con lo calzado en verde, lo propuesto en amarillo y lo pendiente en blanco.
- **Remuneraciones:** los cierres recibidos desde RRHH con su asiento, lo que cambió contra el mes anterior y lo pendiente de pago. El detalle por trabajador se abre en RRHH.
- **Cierre de mes:** una lista de verificación:
  - cajas cerradas y compras revisadas;
  - bancos conciliados y RCV cuadrado;
  - sueldos calculados y depreciación hecha;
  - tipo de cambio ajustado y F29 propuesto.
  
  Con todo en verde, cierra el período con un botón.
- **Estados financieros:** navegación al detalle: de la cuenta al mayor, del mayor al asiento y del asiento a la venta, la factura o la liquidación de origen.
- **Presupuesto:** real contra presupuesto por cuenta y centro de costo, con semáforo.
- **Panel del dueño:** caja disponible hoy, vencimientos de la semana, IVA estimado del mes, margen y su comparación, y alertas de la IA.
- **Bandeja del contador:** todas sus empresas con lo pendiente de cada una.

## 12. Roles, permisos e IA

**Permisos nuevos:**
- compras y pagos: `compras.ver`, `compras.editar`, `compras.aprobar`, `pagos.crear`, `pagos.aprobar` y `cobros.crear`;
- tesorería y contabilidad: `tesoreria.conciliar`, `contabilidad.ver`, `contabilidad.asientos`, `contabilidad.cerrar` y `contabilidad.reabrir`;
- impuestos: `impuestos.declarar`;
- remuneraciones: `remuneraciones.ver`, que permite ver los cierres recibidos de RRHH y el mapeo de conceptos;
- presupuestos y consolidación: `presupuestos.editar` y `consolidacion.ver`.

**Roles nuevos o ampliados:**
- **Contador:** pasa a llevar la contabilidad, los impuestos y las remuneraciones.
- **Administración:** paga y aprueba.
- **Comprador:** solicita y emite órdenes de compra.
- La **separación de funciones** impide que una misma persona cree y apruebe un pago.

**La IA ayuda así, siempre como propuesta que alguien confirma:**
1. Clasificar compras y rendiciones: cuenta, centro de costo y dimensión.
2. Conciliar los movimientos bancarios que las reglas no calzaron.
3. Leer documentos sin formato electrónico, como la foto de una boleta o un DIN en PDF.
4. Detectar anomalías: gastos duplicados, montos inusuales de un proveedor nuevo, márgenes que caen, sueldos que cambian sin un movimiento que lo explique.
5. Explicar el resultado del mes en palabras.
6. Proyectar el flujo de caja con la estacionalidad de las ventas.
7. Responder preguntas del dueño ("¿cuánto le debo a proveedores esta semana?") con herramientas de solo lectura que respetan sus permisos.

## 13. Plan de trabajo

| Hito | Contenido | Está listo cuando |
|---|---|---|
| C1. Compras (**listo**) | Proveedores, órdenes de compra con aprobación, recepción, bandeja de documentos recibidos desde API_SII, aceptación y reclamo, acuse de recibo, cruce de tres vías, gastos por categoría, honorarios con retención, y cuentas por pagar con antigüedad y pagos. Las rendiciones y la caja chica pasan a C3, porque necesitan las cuentas de caja y banco de tesorería | Una factura de proveedor llega sola, se cruza con su orden, ingresa el stock y queda por pagar hasta que se paga |
| C2. Núcleo contable (**listo**) | Plan de cuentas y determinación por rubro, asientos automáticos de todo lo existente, asientos manuales, recurrentes y reversas, libros financiero y tributario, centros de costo y dimensiones, períodos, libros diario y mayor, balance de 8 columnas, saldos de apertura y recontabilización | Un mes de ventas y compras de prueba produce un balance que cuadra, y cada saldo se abre hasta el documento de origen |
| C3. Tesorería y cobranza (**listo**, salvo lo indicado en sus notas) | Caja chica y rendiciones de gastos (movidas desde C1), ventas a crédito con límite, cobros, cheques, conexión con bancos y cartolas, conciliación automática (incluida Transbank), nóminas de pago, créditos e inversiones, intereses por mora, castigos, factoring (con la cesión en API_SII) y flujo de caja proyectado | Con un mes real de movimientos, el sistema calza solo al menos el 80 % y el saldo conciliado cuadra |
| C4. Impuestos mensuales (**listo**, salvo lo indicado en sus notas) | Cuadratura con el RCV (archivo y luego API_SII), honorarios electrónicos recibidos, propuesta de F29 completa y libros | La propuesta de F29 de un mes de prueba coincide con la que calcula un contador |
| C5. Cierre, IFRS y reportes (C5.1, C5.2 y C5.3 **listos**) | Cierre mensual y anual, activo fijo por componentes con depreciación IFRS y tributaria, políticas contables, mapeo a los estados IFRS, impuestos diferidos, deterioro de deudores, valor neto realizable, provisión de vacaciones, ingresos diferidos, estados IFRS con notas y comparativos, primera adopción, indicadores, margen por producto, panel del dueño y bandeja del contador | Un contador cierra un mes de una empresa piloto sin salir de ERP-IA, y sus estados IFRS con notas salen sin ajustes fuera del sistema |
| C6. Remuneraciones vía RRHH | El hito I3 de `diseno-integraciones.md`: cierre de remuneraciones desde RRHH con su asiento, cuentas por pagar, nómina de pago, F29 y provisiones; propinas y horas de caja hacia RRHH | El asiento de remuneraciones de un mes coincide al peso con el libro de remuneraciones de RRHH |
| C7. Multimoneda e importaciones (C7.1 y C7.2 **listos**) | Monedas y UF, tipos de cambio diarios, documentos en moneda extranjera, diferencias de cambio, importaciones con DIN y costeo, y exportaciones | Una importación de la ferretería queda con el costo correcto por producto y la diferencia de cambio del pago se contabiliza sola |
| C8. Presupuestos y producción | Presupuestos con versiones, real contra presupuesto, compromisos de órdenes de compra, recetas, descuento de insumos, órdenes de producción, costo estándar contra real y compras sugeridas (C8.1 y C8.2 **listos**) | El restaurante piloto ve el costo real de cada plato y su margen, y el presupuesto bloquea una orden que lo excede |
| C9. Anual, consolidación e IFRS avanzado (C9.1, C9.2 y C9.3 **listos**) | Renta líquida imponible, registros del régimen, propuesta de F22, declaraciones juradas, corrección monetaria; grupos de empresas con eliminaciones, interés no controlador, conversión de moneda funcional y asociadas; arrendamientos con derecho de uso, indemnización por años de servicio, deterioro de activos, revaluación, valor razonable, hechos posteriores y exportación XBRL | El F22 de prueba de una empresa coincide con el del contador, y dos empresas del mismo dueño muestran su resultado consolidado sin las ventas entre ellas |

**Notas del hito C2, para revisar con el contador:**
- El balance de 8 columnas es siempre acumulado del ejercicio (1 de enero a la fecha elegida). Los saldos de años anteriores entran con el asiento de apertura hasta que exista el cierre anual (C5).
- Un ingreso manual de stock (stock inicial o mercadería sin su factura) no es ganancia: va a *Mercadería ingresada sin documento* (pasivo transitorio), que el contador regulariza contra el capital o contra la factura.
- **ILA de las compras** (2026-12-23): el impuesto a las bebidas de una factura de proveedor es costo de la mercadería, en el kardex y en el asiento (*Inventario*), línea por línea. El SII indica que quien vende solo a consumidores finales no determina ese crédito ([001.130.1899](https://www.sii.cl/preguntas_frecuentes/impuestos_mensuales/001_130_1899.htm)). La recepción de una orden de compra ya entra con el impuesto estimado según el producto. Los impuestos con otro tratamiento no tocan ese costo (ver el punto siguiente).
- **Tasas e impuestos configurables** (2026-12-24, migración 039): ninguna tasa está en el código. El IVA, la retención de honorarios, los derechos de aduana y los impuestos adicionales están en `tasas_impuestos` e `impuestos_adicionales`, por empresa y con la fecha desde la que rigen. Se cambian en Impuestos › Configuración. Cada documento usa la tasa de su fecha; una devolución, la de la venta original. En cada impuesto adicional se elige su tratamiento: se suma al costo, es anticipo de IVA o solo se informa. **API_SII emite con el IVA fijo en 19 %**: si cambia por ley, también hay que cambiarlo ahí.
- **Parámetros de la empresa** (2026-12-24, migración 040): los plazos, topes y tolerancias de caja, compras, inventario, bancos, cobranza, presupuesto y avisos se cambian en Configuración › Parámetros. El catálogo (qué es cada uno, sus límites y con cuál parte una empresa) está en `packages/dominio/src/parametros.ts`; la tabla `parametros` guarda solo lo que la empresa cambió. En el servidor se leen con `parametros(q)` y en la web con `useParametros()`. **Un plazo, tope o tolerancia nuevo se agrega al catálogo, no al código que lo usa.**
- **Tasa de renta por año** (migración 040): el impuesto de primera categoría de cada régimen y la restitución del crédito del semi integrado también son tasas con fecha. Pro Pyme general: 25 % en 2024, 12,5 % de 2025 a 2027, 15 % en 2028 ([Circular 53 del SII de 2025](https://www.sii.cl/normativa_legislacion/circulares/2025/circu53.pdf)) y 23 % desde 2029. Semi integrado: 27 % hasta 2026, 25,5 % en 2027, 24 % en 2028 y 23 % desde 2029 (Ley 21.850). El factor del crédito de los retiros lleva 6 decimales, como lo publica el SII. La tasa de PPM la escribe la empresa. Los impuestos diferidos usan la tasa de la política contable: el contador debe confirmar cuál corresponde mientras las tasas cambian.
- **IVA anticipado** (2026-12-24): el de harina (código 19, 12 %), carne (18, 5 %) y faenamiento (17, 5 %) va a la cuenta 1.1.03.003 y se descuenta en el F29: 556 del período + 557 remanente − 558 devolución = 543; 598 es lo que se imputa al IVA determinado (89), y 573 pasa al mes siguiente, reajustado por la UTM. Reglas del [formulario](https://www.sii.cl/formularios/imagen/F29.pdf) y su [suplemento](https://www.sii.cl/iva/suplemento/2004/pg_30.pdf). **Debe validarlo un contador.** La devolución solo se resta del anticipo disponible: su cobro se registra a mano.
- **Garantías de envases** (2026-12-24, migración 045): por defecto el envase retornable se vende como un producto, con IVA, y entra a ventas. El [artículo 28 del reglamento del IVA](https://www.sii.cl/normativa_legislacion/ds_55_reglamento.pdf) incluye los depósitos en el precio, salvo para los fabricantes de cervezas, jugos, aguas minerales y bebidas, o con autorización del SII.
  - La empresa que puede excluirlos elige «Cobra una garantía» en Configuración › Empresa. Entonces la caja la cobra con la venta, fuera del documento y sin IVA, como la propina: Haber *Garantías de envases* (2.1.03.002).
  - El envase sigue siendo de la empresa: sale de inventario a *Envases en poder de clientes* (1.1.05.002), al costo, y no pasa por el costo de ventas.
  - Al devolverlo, asiento `garantia_devuelta`: Debe *Garantías de envases* / Haber *Caja*, y el envase vuelve al inventario.
  - Límites: solo en ventas de caja al contado, no en cotizaciones, pedidos ni crédito. El documento electrónico no informa la garantía (`IndExe` 3 y `GrntDep`), porque API_SII no lo admite. Los envases que nunca vuelven se regularizan con un asiento manual.
- Los asientos automáticos no exigen auxiliar ni centro de costo (usan el de la sucursal); los manuales sí.

**Notas del hito C3:**
- Quedan pendientes la conexión directa con los bancos (banca abierta), la propuesta de conciliación con IA, los formatos de nómina propios de cada banco (hoy sale un CSV genérico documentado) y la cesión electrónica de facturas en API_SII: la cesión se registra, pero el AEC se envía fuera del sistema.
- La nota de débito por intereses se registra como una venta a crédito del cliente, para que entre a su deuda y se cobre como cualquier otra factura.
- El saldo según cartola es el último saldo que informa el banco, más los movimientos agregados a mano después.
- Deshacer una conciliación por RUT en la glosa no anula el cobro que creó, porque el dinero sí llegó: el cobro se anula en Cobranza si corresponde.

**Notas del hito C4, para revisar con el contador:**
- Los códigos del F29 están en `apps/api/src/impuestos/f29-codigos.ts`. Deben validarse antes del piloto: el 519/520, porque incluye las facturas de compra (46), y el 39, la retención de IVA de esas facturas.
- **ILA de las ventas a otros comerciantes** (2026-12-24, migración 044): la factura a un cliente marcado «Compra para revender» suma el impuesto (Haber *ILA por pagar*, 2.1.02.004, en todos los rubros). La boleta y la factura a un consumidor final no lo llevan.
  - En el F29, el ILA de las compras da crédito en la proporción entre lo vendido con ILA y el total vendido de esos productos en el mes, por su neto ([001.130.1899](https://www.sii.cl/preguntas_frecuentes/impuestos_mensuales/001_130_1899.htm)). Se puede ingresar otro porcentaje. Quien también vende a consumidores finales no genera remanente ([001.130.1606](https://www.sii.cl/preguntas_frecuentes/impuestos_mensuales/001_130_1606.htm)): su crédito llega hasta igualar los débitos.
  - Al presentar, asiento `ila_credito`: Debe *ILA por pagar* / Haber *Costo de ventas*. El pago del F29 cierra el resto (código 506).
  - Límites: el crédito rebaja el costo de ventas aunque parte de la mercadería siga en stock; el reajuste del remanente por UTM no se contabiliza; el ILA pagado en importaciones no entra al crédito. Los códigos y el criterio debe validarlos el contador.
- El impuesto único de los trabajadores (48) llega desde RRHH en C6; hoy es 0.
- La UTM se ingresa por empresa en la configuración tributaria. Sin ella, el remanente pasa sin reajuste y con advertencia.
- Las devoluciones de ventas sin documento electrónico no rebajan los libros ni el F29.
- Leer el RCV desde API_SII sigue siendo una brecha: hoy se sube el CSV del sitio del SII. Las empresas conectadas a API_SII antes de C4 deben reconectarse para generar libros electrónicos.

**Notas del hito C5.1, para revisar con el contador:**
- C5 se divide en tres partes:
  - **C5.1:** cierre, activo fijo, políticas, mapeo y estados.
  - **C5.2:** deterioro de deudores, VNR, vacaciones, ingresos diferidos, impuestos diferidos, notas y primera adopción.
  - **C5.3:** indicadores, margen por producto, panel del dueño y bandeja del contador.
- Las vidas útiles tributarias de las clases de activo vienen de la tabla del SII y deben validarse. La depreciación parte el mes siguiente al alta y no se calcula en el mes de la baja.
- Una factura con líneas de activo y de otro tipo va entera a la línea 525/524 del F29 si la mayor parte del neto es activo.
- La venta de un activo con factura aún no existe; solo la baja.
- La línea de dividendos y retiros del flujo de efectivo es aproximada. Desde C5.2, el flujo separa las transacciones que no usaron efectivo (aportes en especie y activos comprados a crédito). El método directo y el modelo de revaluación se aceptan en las políticas, pero aún no se aplican.
- Solo se cierran ejercicios de años anteriores al actual. Reabrir un ejercicio reversa sus asientos de cierre y apertura, y los meses siguen cerrados.

**Notas del hito C9.3, para revisar con el contador:**

- Todo va solo al libro IFRS; los impuestos diferidos recogen las diferencias con el tributario cuenta por cuenta. El impuesto diferido de la revaluación y de las ganancias y pérdidas actuariales queda en resultado, no en otros resultados integrales.
- **Arrendamientos:** por defecto, derecho de uso con NIIF completas y gasto lineal con NIIF para las pymes (sección 20 vigente) o con plazo de 12 meses o menos. Tabla en la moneda del contrato (UF, USD o pesos) con tasa incremental; cada mes el ajuste reconoce depreciación, interés y reajuste, saca la cuota del gasto y reclasifica la porción corriente del pasivo. Las cuotas se convierten al valor del último día del mes. No hay remedición por cambios del contrato: se termina y se crea uno nuevo.
- **Indemnización por años de servicio:** unidad de crédito proyectada simplificada con rotación, crecimiento salarial, tasa de descuento y topes (11 años y 90 UF en la legal). Los trabajadores se ingresan a mano hasta integrar RRHH. Lo actuarial por cambio de supuestos va a otros resultados integrales con NIIF completas y a resultado con NIIF para las pymes.
- **Revisiones de activos:** deterioro (recuperable = máximo entre valor razonable menos costos y valor en uso por flujos descontados), reversión con tope, revaluación (solo con el modelo de revaluación; el superávit va a otros resultados integrales) y revisión de vida útil. La depreciación IFRS parte de la última revisión. En la baja, el superávit de revaluación queda en el patrimonio.
- **Inversiones a valor razonable:** cada valorización ajusta contra resultado u otros resultados integrales (solo acciones), con su nivel de jerarquía. Al vender, los ajustes y la reserva se limpian con un asiento manual.
- **Hechos posteriores:** lista de verificación de 13 preguntas, fecha de autorización y hechos que ajustan o se revelan; la nota se arma desde ahí.
- **XBRL:** instancia con la taxonomía IFRS completa 2024 y el RUT como identificador. Resultado por unidades de reajuste sale como extensión propia; la CMF o un banco pueden exigir su propia extensión.

**Notas del hito C9.2, para revisar con el contador:**

- La consolidación es un cálculo de presentación sobre los libros IFRS de cada empresa: no contabiliza nada. El grupo pertenece a la empresa matriz (`grupos_consolidacion`, `grupo_miembros`, `eliminaciones_manuales`, migración 018); se consulta desde ella con el permiso `consolidacion.ver`, que la persona debe tener en **cada** empresa del grupo. Cada empresa se lee en su propia transacción con su RLS y la consulta queda auditada en la matriz con las empresas leídas.
- Filiales (más del 50 %) se suman línea a línea; asociadas (20 % a 50 %) van por el método de la participación (fila «Participación en resultados de asociadas»).
- Eliminaciones automáticas por RUT: saldos por cobrar y por pagar (se elimina el menor de los dos lados y se informa la diferencia) y ventas netas del año contra la línea donde la compradora registró la compra (costo de ventas si quedó en inventario o activo). Se supone que lo comprado ya se vendió a terceros: la utilidad no realizada en inventarios se elimina a mano.
- Inversión contra patrimonio de la filial al cierre del año anterior (no a la fecha de adquisición, ni a valor razonable); la diferencia va a plusvalía o a resultados acumulados. Participaciones no controladoras en el patrimonio y en el resultado.
- Conversión a USD o EUR con los tipos de cambio de la matriz: activos y pasivos al cierre, resultados al promedio del año, capital al histórico, resultados acumulados y otras reservas al cierre del año anterior; la diferencia va a «Diferencia de conversión» (otros resultados integrales). Los libros de ERP-IA siempre están en pesos.
- El comparativo es una consolidación completa a la misma fecha del año anterior.

**Notas del hito C9.1, para revisar con el contador:**
- **División de C9:** C9.1 impuestos anuales (este hito), C9.2 consolidación (grupos, eliminaciones, interés no controlador, conversión y asociadas) y C9.3 IFRS avanzado (arrendamientos, indemnización por años de servicio, deterioro, revaluación, valor razonable, hechos posteriores y XBRL).
- **Todo está por validar:** cada regla es una propuesta para comparar con el F22 del contador, y la pantalla lo dice. Las reglas están en `apps/api/src/renta/calculo.ts`, y los códigos sugeridos del F22, en `apps/api/src/impuestos/f22-codigos.ts`, todos marcados «por validar».
- **Renta líquida imponible:**
  - parte del resultado del libro tributario del año, sin cierres y sin las cuentas de impuesto a la renta ni de corrección monetaria;
  - suma los gastos rechazados y resta los ingresos no renta según el tratamiento tributario de cada cuenta (por defecto, las multas e intereses fiscales son agregados);
  - en Pro Pyme agrega los ajustes de base percibida y pagada (variación de clientes y proveedores ÷ 1,19, y de existencias);
  - en semi integrado suma la corrección monetaria;
  - luego imputa la pérdida de arrastre.
  - El contador puede agregar líneas y reemplazar montos automáticos con un motivo, que queda en la auditoría y sobrevive al recalcular.
- **Aproximaciones conocidas:**
  - El ajuste de existencias de Pro Pyme cuenta todo aumento del inventario, también el stock inicial ingresado sin factura: el contador lo corrige con un reemplazo.
  - El capital propio tributario es el patrimonio del libro tributario.
  - La pérdida de arrastre no se reajusta.
  - La depreciación no se recalcula sobre el activo corregido, y los activos dados de baja en el año no entran a la corrección monetaria.
  - Las existencias (costo de reposición) y el DDAN se ingresan a mano.
- **IPC y factores:** el IPC se ingresa por empresa en Configuración tributaria. El factor es IPC de noviembre ÷ IPC del mes anterior al movimiento − 1. Sin IPC el factor es 0 y se avisa. Los PPM se reajustan desde el F29 de cada mes (código 62); sin F29 presentados se usa el saldo de la cuenta PPM, sin reajuste.
- **Flujo:** borrador → aprobada (congela el cálculo y escribe los registros RAI, REX, SAC y DDAN) → contabilizada.
  - La **provisión** va a los dos libros el 31-12: Debe impuesto a la renta / Haber PPM / impuesto por pagar con signo.
  - La **corrección monetaria** va solo al libro tributario.
  - Contabilizar exige diciembre abierto. Reabrir reversa los asientos.
  - Cerrar un ejercicio sin la determinación contabilizada no se bloquea, pero avisa.
- **Régimen transparente:** sin impuesto de primera categoría; la renta se atribuye a los socios según su participación.
- **Registros:** RAI = capital propio final + retiros − capital reajustado − REX, con mínimo 0. Los retiros se imputan primero al RAI y luego al REX. El crédito SAC asignado es tasa ÷ (100 − tasa).
- **Declaraciones:** el F22 se genera desde una determinación aprobada y se anota su folio; su pago aún no se registra. La DJ 1879 sale de las boletas de honorarios no anuladas, por su mes tributario, con un CSV de formato por validar. La DJ 1887 (sueldos) llega con RRHH (I3).

**Notas del hito C8.2, para revisar con el contador:**
- **Recetas:** cada producto tiene a lo más una receta vigente, con versiones para que los costos pasados no cambien. Las de venta (platos y tragos) descuentan sus insumos al vender y el plato no lleva stock; las de producción (salsas, masas, pan) se fabrican con órdenes de producción. El consumo por unidad es cantidad ÷ (1 − merma) ÷ rendimiento, y una receta puede usar elaborados como insumos.
- **Costo de ventas de un plato:** es la suma de sus insumos al costo del kardex, en la categoría del plato (Debe costo de ventas) contra el inventario de cada insumo. Los modificadores pueden sumar o restar insumos. Una devolución reingresa los mismos insumos al costo de la venta. El margen por producto usa ese mismo costo.
- **Producción:** al terminar una orden se descuentan los insumos realmente usados y el elaborado entra al inventario a su costo real (NIC 2), con un asiento Debe inventario del elaborado / Haber inventario de los insumos. La variación contra el costo estándar (consumo, precio y rendimiento) es de gestión: queda en la orden y en el reporte, sin cuenta contable propia.
- **Compras sugeridas:** consumo diario de los últimos días × días de cobertura + lo comprometido en producción + stock mínimo − stock − lo que viene en órdenes de compra. Las órdenes se crean una por proveedor y pasan por la aprobación y el presupuesto de C8.1; a lo que nunca se ha comprado se le elige el proveedor en la pantalla.
- **Limitaciones:** las facturas de exportación no descuentan insumos de receta; el precio neto de las recetas no descuenta impuestos adicionales (ILA); la web no tiene todavía la pantalla para asignar insumos a los modificadores (la API sí); el POS no avisa cuando falta stock de un insumo.

**Notas del hito C8.1, para revisar con el contador:**
- **Versiones:** un presupuesto por año puede tener varias versiones; solo una está vigente y aprobar otra reemplaza la anterior. Una versión nace vacía, copiando otra o desde el real del año anterior con un % de ajuste, y se puede pegar desde Excel.
- **Real:** en cuentas de resultados es el movimiento neto del mes en el sentido de la cuenta, sin el cierre anual y en el libro tributario por defecto. En cuentas de activo (para presupuestar compras) son solo los cargos del mes, sin costo de ventas, ajustes de stock, diferencias de cambio, ajustes IFRS, cierres ni aperturas.
- **Compromisos:** una orden aprobada compromete (cantidad − recibida) × costo en la cuenta de inventario de su categoría, el centro de costo de su sucursal y el mes de entrega (o de creación). Baja cuando la mercadería se recibe o se factura, así que no se cuenta dos veces; cerrada o anulada deja de comprometer.
- **Control de órdenes:** el disponible es presupuesto × (1 + tolerancia) − real − compromisos del mes. Con «advertir» la orden sigue y queda marcada; con «bloquear» queda por aprobar aunque la cree el dueño, y solo la aprueba quien tiene «Aprobar órdenes que exceden el presupuesto», con un motivo que queda en la auditoría. Sin presupuesto vigente, o para cuentas no presupuestadas, nada cambia.
- **Limitaciones:** las compras de una importación cuentan como real recién al costear; una sucursal sin centro de costo se controla solo contra las líneas de toda la empresa; una cuenta presupuestada por centro y también para toda la empresa cuenta todo el real en la fila de toda la empresa.

**Notas del hito C7.2, para revisar con el contador:**
- **Importaciones:** las facturas del proveedor extranjero y los gastos de internación vinculados cargan «Mercaderías en tránsito». El pago de la DIN carga los derechos al tránsito y el IVA de importación al IVA crédito fiscal (clave `iva.credito_importacion`, línea 535 del F29). Al costear, el tránsito pasa al inventario y cada producto entra al kardex con su costo final, prorrateado por valor, cantidad o peso; la suma cuadra al peso.
- **Diferencias de cambio fuera del costo:** la del pago al proveedor extranjero es financiera (NIC 21, sección 30 de la NIIF para las pymes) y no cambia el costo de la mercadería.
- **Gasto que llega tarde:** una importación costeada no admite más documentos; un gasto posterior se registra como gasto normal.
- **Exportaciones:** factura 110 por API_SII en USD o EUR, exenta, con los datos de Aduana. Clientes extranjeros sin RUT (en los libros van con 55555555-5). La venta va a «Ventas de exportación» y a la línea 20 del F29 (cantidad 585), y suma a la base del PPM. El cobro va en la moneda de la factura y el ajuste mensual de diferencias de cambio incluye a los clientes.
- **Limitaciones:** no hay notas de crédito ni de débito de exportación (112 y 111), así que una factura de exportación emitida no se anula; no se exportan servicios; las líneas 20 y 535 del F29 quedan por validar con el contador.

**Notas del hito C7.1, para revisar con el contador:**
- **Tipos de cambio:** por empresa, como la UTM. Se ingresan a mano, se pegan desde Excel o se descargan solos cada día desde mindicador.cl o desde la API de la CMF, si existe la variable `CMF_API_KEY`; la descarga no sobrescribe un valor manual. Una operación usa el valor de su fecha o el último anterior; con más de 5 días de antigüedad, avisa.
- **Criterio tributario:** las diferencias de cambio, realizadas y no realizadas, y el reajuste de la UF van hoy a los dos libros. El contador debe revisar el tratamiento en el libro tributario (art. 41 de la LIR y régimen Pro Pyme); si corresponde, el ajuste mensual pasará a ir solo al libro IFRS.
- **Valor registrado de un documento:** el valor de origen al tipo del documento, menos lo pagado y más los ajustes mensuales vigentes. Al pagar se rebaja ese valor, y la diferencia con lo que sale de la tesorería es la diferencia realizada; así no se cuenta dos veces.
- **Proveedores extranjeros:** no tienen RUT y nunca entran al RCV, al libro de compras del SII ni al F29. Sus documentos son «factura extranjera» o «sin documento», sin IVA.
- **Limitaciones:** las cartolas no se importan en cuentas en moneda extranjera; las nóminas de pago y las notas de crédito no aceptan documentos en moneda extranjera; no se paga en una moneda distinta a la del documento.

**Notas del hito C5.3:**
- **Indicadores:** salen de los mismos saldos que los estados financieros. Los semáforos son orientativos y están documentados en `reportes/indicadores.ts`. «Compras de gastos» se aproxima con los gastos de operación sin depreciación ni remuneraciones. Con poca actividad, los indicadores de días lo advierten.
- **Margen por producto:** el costo es el del kardex al vender, repartido como en el asiento de costo de ventas, para que cuadre al peso con el libro. Las boletas de un turno abierto ya están en el margen, pero entran al costo de ventas contable al cerrar el turno; la pantalla lo advierte.
- **Panel del dueño:** cada bloque se calcula por separado y, si falla, muestra su error sin romper el resto. La «anomalía» de gasto de un proveedor (más de 3 veces su promedio de 6 meses) es una regla simple; la detección con IA queda para después.
- **Bandeja del contador:** recorre en serie las empresas del usuario donde tiene `contabilidad.ver`, cada una en su propia transacción con RLS, con tope de 50. Con muchas empresas puede ser lenta.

**Notas del hito C5.2, para revisar con el contador:**
- **Libros de los ajustes:** todos van solo al libro IFRS, salvo el reconocimiento de ingresos diferidos, que va a los dos libros. La provisión de vacaciones se trata como no deducible.
- **Deterioro de deudores:** las tasas salen de los castigos de los últimos 24 meses por tramo. Con menos de 6 meses de historia se usan tasas por defecto (0,5 / 2 / 5 / 15 / 40 / 100 %), que el contador puede reemplazar.
- **Valor neto realizable:** se calcula con el costo promedio actual del producto. Los productos sin rotación se marcan, pero se ajustan solo a mano.
- **Vacaciones:** la base se ingresa a mano hasta C6. En la transición, a falta de una base anterior, se usa una posterior de hasta 12 meses, con advertencia.
- **Impuestos diferidos:** se calculan cuenta por cuenta con la tasa de la política vigente. El impuesto corriente queda para C9.
- **Ingresos diferidos:** registrar un anticipo no emite el documento tributario.

**Orden sugerido:**
- C1 y C2 antes de los pilotos del MVP (hito 6), porque un negocio real necesita registrar sus compras desde el primer día.
- C3 a C6 durante los pilotos, porque el primer F29 y los primeros sueldos llegan al mes de partir.
- C7 a C9 a continuación. C9 debe estar listo antes de la primera operación renta de los pilotos (abril del año siguiente).

## 14. Decisiones abiertas

1. ¿Qué contador valida las reglas antes del piloto? Las reglas son los códigos del F29, el tratamiento de propinas y envases, los regímenes Pro Pyme, el cálculo de remuneraciones y las políticas y modelos IFRS. Conviene que tenga experiencia en IFRS.
2. ¿La norma por defecto es la NIIF para las pymes, y las NIIF completas quedan como opción por empresa? Recomendación: sí.
3. ¿Qué régimen tributario tienen los negocios piloto? Define con qué reglas anuales se parte.
4. ¿Qué agregador de banca abierta se usa para la conexión directa con los bancos? Cobra por cuenta conectada.
5. ¿De dónde salen los parámetros legales de cada mes? Puede ser una fuente pagada o la carga mensual desde las publicaciones oficiales. Los parámetros son UF, UTM, dólar, tasas de AFP y topes.
6. ¿Hay que migrar saldos, documentos pendientes y trabajadores desde otro sistema (por ejemplo, desde SAP B1), o basta con la carga desde Excel?
