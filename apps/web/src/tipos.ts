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
