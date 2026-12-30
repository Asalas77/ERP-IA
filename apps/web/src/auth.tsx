import { createContext, ReactNode, useContext, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, revocarSesion, Tokens, tokens } from './api';
import { olvidarRecientes } from './componentes/persistente';
import { confiarEquipo, equipoDe, olvidarEquipo } from './equipos';
import { olvidarCopias } from './sin-conexion/almacen';
import { conCopia } from './sin-conexion/red';
import type { Rubro, Yo } from './tipos';

export interface DatosEmpresa {
  rut: string;
  razonSocial: string;
  nombreFantasia?: string;
  giro?: string;
  rubro: Rubro;
  /** Crear la empresa aunque haya otra sin verificar con el mismo RUT. */
  confirmaRutRepetido?: boolean;
}

export interface DatosRegistro {
  empresa: DatosEmpresa;
  usuario: { nombre: string; email: string; password: string };
}

/** Respuesta del ingreso de quien no tiene ninguna empresa activa: el pase sirve 15 minutos para aceptar una invitación o crear su empresa. */
export interface AccesoSinEmpresa {
  sinEmpresa: true;
  pase: string;
  invitaciones: { id: string; empresa: string; rol: string; invitadoPor: string | null }[];
}

/** La contraseña está bien, pero la cuenta tiene segundo factor: falta el código. El pase dura unos minutos y solo sirve para eso. */
export interface PasoSegundoFactor {
  requiereSegundoFactor: true;
  pase: string;
  /** Cuántos días se puede confiar en este equipo; 0 si la instalación no lo permite. */
  diasConfianza?: number;
}

/** Con qué se completa el ingreso: el código de la app o uno de respaldo. */
export interface CodigoIngreso {
  pase: string;
  codigo?: string;
  respaldo?: string;
  confiar: boolean;
}

interface ContextoAuth {
  yo: Yo | undefined;
  cargando: boolean;
  /** Entra, o devuelve lo que falta: el código del segundo factor, o una empresa activa. */
  iniciarSesion(email: string, password: string): Promise<AccesoSinEmpresa | PasoSegundoFactor | null>;
  /** Completa el ingreso con el código. Entrega lo mismo que `iniciarSesion`. */
  confirmarIngreso(email: string, datos: CodigoIngreso): Promise<AccesoSinEmpresa | null>;
  /** Abre la sesión con tokens que ya entregó la API. */
  entrarCon(t: Tokens): Promise<void>;
  registrar(datos: DatosRegistro): Promise<void>;
  crearEmpresa(datos: DatosEmpresa): Promise<void>;
  cambiarEmpresa(tenantId: string): Promise<void>;
  cerrarSesion(): void;
  cerrarTodasLasSesiones(): Promise<void>;
  /** Cambia la contraseña: la API cierra las demás sesiones y entrega tokens nuevos para esta. */
  cambiarClave(actual: string, nueva: string): Promise<void>;
  /** El dueño recibe todos los permisos desde la API, así que basta con revisar la lista. */
  puede(permiso: string): boolean;
}

const Contexto = createContext<ContextoAuth>(null!);

export function ProveedorAuth({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  // Contador de sesión: al cambiar, se descartan los datos de la sesión anterior y se vuelve a pedir /auth/yo.
  const [sesion, setSesion] = useState(tokens.acceso ? 1 : 0);
  const pedirYo = () => conCopia('yo', async (timeout) => (await api.get<Yo>('/auth/yo', { timeout })).data);
  const { data: yo, isLoading } = useQuery({
    queryKey: ['yo', sesion],
    queryFn: pedirYo,
    enabled: sesion > 0,
    retry: false,
    staleTime: 60_000,
    networkMode: 'always',
  });

  const nuevaSesion = async (t: Tokens) => {
    // Al cambiar o crear empresa llega una sesión nueva: la anterior se revoca para que su token no quede vivo.
    if (tokens.refresco && tokens.refresco !== t.refreshToken) revocarSesion();
    tokens.guardar(t);
    qc.removeQueries();
    const siguiente = sesion + 1;
    await qc.fetchQuery({ queryKey: ['yo', siguiente], queryFn: pedirYo });
    setSesion(siguiente);
  };

  const abrir = async (r: Tokens | AccesoSinEmpresa) => {
    if ('sinEmpresa' in r) return r;
    await nuevaSesion(r);
    return null;
  };
  /** Al cerrar todas las sesiones o cambiar la contraseña, el servidor deja de confiar en los equipos de la persona. */
  const dejarDeConfiar = () => yo && olvidarEquipo(yo.usuario.email);

  const valor: ContextoAuth = {
    yo,
    cargando: sesion > 0 && isLoading,
    async iniciarSesion(email, password) {
      const equipo = equipoDe(email);
      const { data } = await api.post<Tokens | AccesoSinEmpresa | PasoSegundoFactor>('/auth/login', { email, password, ...(equipo ? { equipo } : {}) });
      if (!('requiereSegundoFactor' in data)) return abrir(data);
      // Lo que este equipo tenía guardado ya no sirve.
      olvidarEquipo(email);
      return data;
    },
    async confirmarIngreso(email, datos) {
      const { data } = await api.post<(Tokens | AccesoSinEmpresa) & { equipo?: string }>('/auth/segundo-factor', datos);
      if (data.equipo) confiarEquipo(email, data.equipo);
      return abrir(data);
    },
    entrarCon: nuevaSesion,
    async registrar(datos) {
      await nuevaSesion((await api.post<Tokens>('/auth/registro', datos)).data);
    },
    async crearEmpresa(datos) {
      await nuevaSesion((await api.post<Tokens>('/empresas', datos)).data);
    },
    async cambiarEmpresa(tenantId) {
      await nuevaSesion((await api.post<Tokens>('/auth/cambiar-empresa', { tenantId })).data);
    },
    cerrarSesion() {
      // Primero se revoca el token de refresco en el servidor (sin esperar: si falla la red, se cierra igual).
      revocarSesion();
      tokens.borrar();
      olvidarRecientes();
      qc.clear();
      void olvidarCopias().finally(() => window.location.assign('/login'));
    },
    async cerrarTodasLasSesiones() {
      await api.post('/auth/cerrar-sesiones');
      dejarDeConfiar();
      tokens.borrar();
      olvidarRecientes();
      qc.clear();
      await olvidarCopias();
      window.location.assign('/login');
    },
    async cambiarClave(actual, nueva) {
      const { data } = await api.post<Tokens>('/auth/cambiar-clave', { actual, nueva });
      dejarDeConfiar();
      await nuevaSesion(data);
    },
    puede(permiso) {
      return Boolean(yo?.rol.permisos.includes(permiso));
    },
  };
  return <Contexto.Provider value={valor}>{children}</Contexto.Provider>;
}

export const useAuth = () => useContext(Contexto);
