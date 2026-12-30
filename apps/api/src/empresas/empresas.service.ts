import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { TrabajosService } from '../trabajos/trabajos.service';
import { DbService, Transaccion } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { crearPlanInicial } from '../contabilidad/plan';
import { ROLES_PREDETERMINADOS } from '../permisos/catalogo';
import { ActualizarEmpresa, NuevaEmpresa } from './empresas.esquemas';
import { CATEGORIAS_POR_RUBRO, CATEGORIAS_GASTO, ESTACION_POR_CATEGORIA, MODIFICADORES_POR_RUBRO, MODO_POS_POR_RUBRO } from './rubros';

interface FilaEmpresa {
  id: string;
  rut: number;
  dv: string;
  razon_social: string;
  nombre_fantasia: string | null;
  giro: string | null;
  rubro: string;
  ambiente_sii: string;
  estado: string;
  tope_descuento: string;
  retiro_sin_autorizacion: string;
  devolucion_sin_autorizacion: string;
  compra_sin_aprobacion: string;
  formato_balanza: string;
  garantia_envases: boolean;
  facturacion_activa: boolean;
  rut_verificado_en: Date | null;
  creado_en: Date;
}

/** Candado por RUT al crear empresas: dos registros simultáneos no se saltan el aviso de RUT repetido. */
const CANDADO_RUT = 72011002;

function aRespuesta(f: FilaEmpresa) {
  return {
    id: f.id,
    rut: normalizarRut({ cuerpo: f.rut, dv: f.dv }),
    razonSocial: f.razon_social,
    nombreFantasia: f.nombre_fantasia,
    giro: f.giro,
    rubro: f.rubro,
    ambienteSii: f.ambiente_sii,
    estado: f.estado,
    topeDescuento: Number(f.tope_descuento),
    retiroSinAutorizacion: Number(f.retiro_sin_autorizacion),
    devolucionSinAutorizacion: Number(f.devolucion_sin_autorizacion),
    compraSinAprobacion: Number(f.compra_sin_aprobacion),
    formatoBalanza: f.formato_balanza,
    garantiaEnvases: f.garantia_envases,
    facturacionActiva: f.facturacion_activa,
    rutVerificado: f.rut_verificado_en !== null,
    creadoEn: f.creado_en,
  };
}

/** Dónde se nota que una sección se usa. Son las que el menú aparta en algunos rubros (`pocoComun` en componentes/menu.tsx). */
const USO_DE_SECCIONES: Record<string, string> = {
  '/exportaciones': `ventas WHERE tipo_documento = 'factura_exportacion'`,
  '/importaciones': 'importaciones',
  '/contratos/lista/venta': `contratos WHERE tipo = 'venta'`,
  '/contratos/lista/compra': `contratos WHERE tipo = 'compra'`,
  '/pedidos': 'pedidos',
  '/pedidos/preparacion': 'preparaciones',
  '/despachos': 'despachos',
  '/despachos/por-facturar': 'despachos',
  '/precios/listas': 'listas_precios',
  '/recetas': 'recetas',
  '/produccion': 'ordenes_produccion',
  '/produccion/variaciones': 'ordenes_produccion',
  '/inventario/ubicaciones': 'ubicaciones',
};

@Injectable()
export class EmpresasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
  ) {}

  /**
   * Crea la empresa con sus roles, la casa matriz y la primera caja (en el modo de venta de su rubro), y deja al
   * usuario como dueño. Debe ir dentro de una transacción: o queda todo, o nada.
   */
  async crearEnTransaccion(t: Transaccion, datos: NuevaEmpresa, duenoId: string, ip?: string): Promise<string> {
    await t.q(`SELECT pg_advisory_xact_lock($1, $2)`, [CANDADO_RUT, datos.rut.cuerpo]);
    const [repetida] = await t.q<{ verificada: boolean }>(
      `SELECT bool_or(rut_verificado_en IS NOT NULL) AS verificada FROM tenants WHERE rut = $1 HAVING count(*) > 0`,
      [datos.rut.cuerpo],
    );
    if (repetida?.verificada) throw new ConflictException('Ya hay una empresa verificada con ese RUT. Si trabajas en ella, pide a su dueño que te invite');
    // Sin verificar, el RUT no es de nadie todavía: se avisa por si es la misma empresa, pero no se bloquea al verdadero dueño.
    if (repetida && !datos.confirmaRutRepetido) {
      throw new ConflictException({ message: 'Ya hay una empresa registrada con ese RUT, aún sin verificar', rutRepetido: true });
    }

    const [empresa] = await t.q<{ id: string }>(
      `INSERT INTO tenants (rut, dv, razon_social, nombre_fantasia, giro, rubro) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [datos.rut.cuerpo, datos.rut.dv, datos.razonSocial, datos.nombreFantasia, datos.giro, datos.rubro],
    );
    await t.fijarTenant(empresa.id);

    let rolDuenoId = '';
    const esRestaurante = datos.rubro === 'restaurante';
    for (const rol of ROLES_PREDETERMINADOS.filter((r) => esRestaurante || !r.soloRestaurante)) {
      const [fila] = await t.q<{ id: string }>(
        `INSERT INTO roles (tenant_id, nombre, es_dueno, predeterminado, permisos) VALUES ($1,$2,$3,true,$4) RETURNING id`,
        [empresa.id, rol.nombre, rol.esDueno, [...rol.permisos, ...(esRestaurante ? (rol.enRestaurante ?? []) : [])]],
      );
      if (rol.esDueno) rolDuenoId = fila.id;
    }
    await t.q(`INSERT INTO membresias (usuario_id, tenant_id, rol_id) VALUES ($1,$2,$3)`, [duenoId, empresa.id, rolDuenoId]);

    const [sucursal] = await t.q<{ id: string }>(
      `INSERT INTO sucursales (tenant_id, nombre) VALUES ($1, 'Casa matriz') RETURNING id`,
      [empresa.id],
    );
    await t.q(`INSERT INTO cajas (tenant_id, sucursal_id, nombre, modo_pos) VALUES ($1,$2,'Caja 1',$3)`, [
      empresa.id,
      sucursal.id,
      MODO_POS_POR_RUBRO[datos.rubro],
    ]);

    const categorias = CATEGORIAS_POR_RUBRO[datos.rubro];
    const estaciones = ESTACION_POR_CATEGORIA[datos.rubro] ?? {};
    await t.q(
      `INSERT INTO categorias (tenant_id, nombre, orden, estacion)
       SELECT $1, c.nombre, c.orden - 1, NULLIF(c.estacion, '') FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS c(nombre, estacion, orden)`,
      [empresa.id, categorias, categorias.map((c) => estaciones[c] ?? '')],
    );
    await t.q(`INSERT INTO categorias_gasto (tenant_id, nombre) SELECT $1, unnest($2::text[])`, [empresa.id, CATEGORIAS_GASTO]);
    // Tasas de impuestos con que parte la empresa; después se cambian en Impuestos › Configuración.
    await t.q(`SELECT sembrar_parametros_tributarios($1)`, [empresa.id]);
    await t.q(`SELECT sembrar_codigos_ila($1)`, [empresa.id]);
    // Niveles de los avisos de cobranza, con sus textos.
    await t.q(`SELECT sembrar_cobranza_niveles($1)`, [empresa.id]);
    // Tipos de cambio y UTM del año, desde el portal de indicadores.
    await this.trabajos.encolar(t.q, empresa.id, { tipo: 'monedas.indicadores', claveUnica: 'monedas-indicadores', maxIntentos: 20 });
    // Plan de cuentas del rubro, determinación de cuentas y centro de costo de la casa matriz.
    await crearPlanInicial(t.q, empresa.id, datos.rubro);
    for (const g of MODIFICADORES_POR_RUBRO[datos.rubro] ?? []) {
      const [grupo] = await t.q<{ id: string }>(
        `INSERT INTO grupos_modificadores (tenant_id, nombre, obligatorio, maximo) VALUES ($1,$2,$3,$4) RETURNING id`,
        [empresa.id, g.nombre, g.obligatorio, g.maximo],
      );
      await t.q(
        `INSERT INTO modificadores (tenant_id, grupo_id, nombre, precio_extra, orden)
         SELECT $1, $2, x.nombre, x.precio, x.orden - 1 FROM unnest($3::text[], $4::bigint[]) WITH ORDINALITY AS x(nombre, precio, orden)`,
        [empresa.id, grupo.id, g.opciones.map((o) => o[0]), g.opciones.map((o) => o[1])],
      );
    }

    await this.auditoria.registrar(t.q, {
      tenantId: empresa.id,
      actorId: duenoId,
      entidad: 'empresa',
      entidadId: empresa.id,
      accion: 'crear',
      cambios: { rut: normalizarRut(datos.rut), razonSocial: datos.razonSocial, rubro: datos.rubro },
      ip,
    });
    return empresa.id;
  }

  /** Otra empresa para un usuario que ya tiene cuenta (por ejemplo, un segundo RUT del mismo dueño). */
  crearAdicional(s: Pick<Sesion, 'usuarioId' | 'ip'>, datos: NuevaEmpresa): Promise<string> {
    return this.db.transaccion((t) => this.crearEnTransaccion(t, datos, s.usuarioId, s.ip));
  }

  async obtener(tenantId: string) {
    // tenants no tiene RLS: el filtro por id sale siempre de la sesión, nunca del cliente.
    const [fila] = await this.db.query<FilaEmpresa>(`SELECT * FROM tenants WHERE id = $1`, [tenantId]);
    if (!fila) throw new NotFoundException('La empresa no existe');
    return aRespuesta(fila);
  }

  /** Rutas del menú con al menos un registro en la empresa. */
  seccionesUsadas(s: Sesion): Promise<string[]> {
    return this.db.tx(s.tenantId, async (q) => {
      const [f] = await q<Record<string, boolean>>(`SELECT ${Object.entries(USO_DE_SECCIONES).map(([ruta, de]) => `EXISTS (SELECT 1 FROM ${de}) AS "${ruta}"`).join(', ')}`);
      return Object.keys(f).filter((ruta) => f[ruta]);
    });
  }

  async actualizar(s: Sesion, datos: ActualizarEmpresa) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<FilaEmpresa>(`SELECT * FROM tenants WHERE id = $1 FOR UPDATE`, [s.tenantId]);
      if (!antes) throw new NotFoundException('La empresa no existe');
      const [despues] = await q<FilaEmpresa>(
        `UPDATE tenants SET
            razon_social = COALESCE($2, razon_social),
            nombre_fantasia = CASE WHEN $3::boolean THEN $4 ELSE nombre_fantasia END,
            giro = CASE WHEN $5::boolean THEN $6 ELSE giro END,
            rubro = COALESCE($7, rubro),
            tope_descuento = COALESCE($8, tope_descuento),
            formato_balanza = COALESCE($9, formato_balanza),
            retiro_sin_autorizacion = COALESCE($10, retiro_sin_autorizacion),
            devolucion_sin_autorizacion = COALESCE($11, devolucion_sin_autorizacion),
            compra_sin_aprobacion = COALESCE($12, compra_sin_aprobacion),
            garantia_envases = COALESCE($13, garantia_envases)
          WHERE id = $1 RETURNING *`,
        [
          s.tenantId,
          datos.razonSocial ?? null,
          datos.nombreFantasia !== undefined,
          datos.nombreFantasia ?? null,
          datos.giro !== undefined,
          datos.giro ?? null,
          datos.rubro ?? null,
          datos.topeDescuento ?? null,
          datos.formatoBalanza ?? null,
          datos.retiroSinAutorizacion ?? null,
          datos.devolucionSinAutorizacion ?? null,
          datos.compraSinAprobacion ?? null,
          datos.garantiaEnvases ?? null,
        ],
      );
      const cambios = this.auditoria.diferencias(aRespuesta(antes), {
        razonSocial: datos.razonSocial,
        nombreFantasia: datos.nombreFantasia,
        giro: datos.giro,
        rubro: datos.rubro,
        topeDescuento: datos.topeDescuento,
        retiroSinAutorizacion: datos.retiroSinAutorizacion,
        devolucionSinAutorizacion: datos.devolucionSinAutorizacion,
        compraSinAprobacion: datos.compraSinAprobacion,
        formatoBalanza: datos.formatoBalanza,
        garantiaEnvases: datos.garantiaEnvases,
      });
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'empresa', entidadId: s.tenantId, accion: 'editar', cambios, ip: s.ip });
      }
      return aRespuesta(despues);
    });
  }
}
