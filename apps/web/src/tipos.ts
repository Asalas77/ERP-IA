export type Rubro = 'minimarket' | 'botilleria' | 'ferreteria' | 'restaurante';
export type ModoPos = 'rapido' | 'meson' | 'restaurante';

export interface Empresa {
  id: string;
  rut: string;
  razonSocial: string;
  nombreFantasia: string | null;
  giro: string | null;
  rubro: Rubro;
  ambienteSii: 'certificacion' | 'produccion';
  estado: 'puesta_en_marcha' | 'activa' | 'suspendida';
  creadoEn: string;
}

export interface Yo {
  usuario: { id: string; nombre: string; email: string };
  empresa: Empresa;
  empresas: { id: string; rut: string; razonSocial: string; nombreFantasia: string | null }[];
  rol: { id: string; nombre: string; esDueno: boolean; permisos: string[] };
}

export interface Caja {
  id: string;
  sucursalId: string;
  nombre: string;
  modoPos: ModoPos;
  activa: boolean;
}

export interface Sucursal {
  id: string;
  nombre: string;
  direccion: string | null;
  comuna: string | null;
  codigoSii: number | null;
  activa: boolean;
  cajas: Caja[];
}

export interface Miembro {
  id: string;
  nombre: string;
  email: string;
  activa: boolean;
  rol: { id: string; nombre: string; esDueno: boolean };
  desde: string;
  esUstedMismo: boolean;
}

export interface Rol {
  id: string;
  nombre: string;
  esDueno: boolean;
  predeterminado: boolean;
  permisos: string[];
  usuarios: number;
  /** Lo puede modificar quien consulta (no es Dueño y sus permisos están dentro de los suyos). */
  editable: boolean;
}

export interface PermisoCatalogo {
  clave: string;
  grupo: string;
  descripcion: string;
}

export interface EntradaAuditoria {
  id: string;
  entidad: string;
  entidadId: string | null;
  accion: string;
  cambios: Record<string, unknown>;
  ip: string | null;
  creadoEn: string;
  actor: { nombre: string; email: string } | null;
}

export type TipoProducto = 'simple' | 'pesable' | 'servicio' | 'pack';
export type Unidad = 'UN' | 'KG' | 'MT' | 'LT';

export interface Categoria {
  id: string;
  nombre: string;
  padreId: string | null;
  orden: number;
  activa: boolean;
  productos: number;
}

export interface Producto {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  categoria: { id: string; nombre: string | null } | null;
  tipo: TipoProducto;
  unidad: Unidad;
  precio: number;
  /** Solo viene si la persona puede ver costos. */
  costoPromedio?: number;
  exento: boolean;
  codigoImpuestoAdicional: number | null;
  esAlcohol: boolean;
  envaseId: string | null;
  packDe: string | null;
  packCantidad: number | null;
  stockMinimo: number;
  ubicacion: string | null;
  activo: boolean;
  codigosBarra: string[];
  stock: number | null;
}

export interface ProductoDetalle extends Producto {
  stockPorSucursal: { sucursal: { id: string; nombre: string; activa: boolean }; cantidad: number }[];
  envase: { id: string; nombre: string | null } | null;
  productoBase: { id: string; nombre: string | null } | null;
}

export interface Movimiento {
  id: string;
  tipo: string;
  cantidad: number;
  saldo: number;
  costoUnitario: number;
  motivo: string | null;
  creadoEn: string;
  sucursal: { id: string; nombre: string };
  usuario: string | null;
}

export interface AlertaStock {
  id: string;
  sku: string;
  nombre: string;
  unidad: Unidad;
  stockMinimo: number;
  stock: number;
}
