import axios, { AxiosError } from 'axios';

const ACCESO = 'erpia.acceso';
const REFRESCO = 'erpia.refresco';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

export const tokens = {
  get acceso() {
    return localStorage.getItem(ACCESO);
  },
  get refresco() {
    return localStorage.getItem(REFRESCO);
  },
  guardar(t: Tokens) {
    localStorage.setItem(ACCESO, t.accessToken);
    localStorage.setItem(REFRESCO, t.refreshToken);
  },
  borrar() {
    localStorage.removeItem(ACCESO);
    localStorage.removeItem(REFRESCO);
  },
};

/** De quién es la sesión, según su token: otra pestaña puede haber cambiado de empresa. */
export function sesionDelToken(): { usuarioId: string; empresaId: string } | null {
  try {
    const datos = JSON.parse(atob(tokens.acceso!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return { usuarioId: datos.sub, empresaId: datos.tid };
  } catch {
    return null;
  }
}

export const api = axios.create({ baseURL: '/api' });

api.interceptors.request.use((cfg) => {
  if (tokens.acceso) cfg.headers.Authorization = `Bearer ${tokens.acceso}`;
  return cfg;
});

const SIN_REFRESCO = ['/auth/login', '/auth/registro', '/auth/refrescar', '/auth/cerrar-sesion'];
/** Un 401 de estas rutas es su respuesta (una clave o un código que no calza), no una sesión vencida. */
const esIngreso = (cfg: { url?: string; method?: string }) => SIN_REFRESCO.includes(cfg.url ?? '') || (cfg.url === '/auth/segundo-factor' && cfg.method === 'post');
let refrescando: Promise<void> | null = null;

/**
 * Canjea el token de refresco por un par nuevo y guarda los dos (el servidor rota el de refresco: el anterior ya no
 * sirve). Un token de refresco usado dos veces se toma como robado y cierra la sesión, así que nunca debe haber dos
 * canjes del mismo token: en esta pestaña hay una sola petición en vuelo (`refrescando`) y, entre pestañas, un candado
 * (Web Locks). Si mientras se esperaba el candado otra pestaña ya refrescó, se usa lo que dejó en localStorage.
 */
function refrescarTokens(): Promise<void> {
  const conocido = tokens.refresco;
  const canjear = async () => {
    const actual = tokens.refresco;
    if (!actual) throw new Error('La sesión se cerró en otra pestaña');
    if (actual !== conocido) return;
    const r = await axios.post<Tokens>('/api/auth/refrescar', { refreshToken: actual });
    tokens.guardar(r.data);
  };
  if (typeof navigator === 'undefined' || !navigator.locks) return canjear();
  return navigator.locks.request('erpia.refresco', canjear).then(() => undefined);
}

// Si el token de acceso venció, se pide uno nuevo con el de refresco y se repite la petición una vez.
api.interceptors.response.use(undefined, async (err: AxiosError) => {
  const cfg = err.config as (typeof err.config & { _reintento?: boolean }) | undefined;
  if (!cfg || err.response?.status !== 401 || cfg._reintento || !tokens.refresco || esIngreso(cfg)) throw err;
  cfg._reintento = true;
  refrescando ??= refrescarTokens()
    .catch((e: AxiosError) => {
      // Solo un refresco rechazado termina la sesión; un error de red (la API reiniciándose) la mantiene.
      if (e.response?.status === 401 || !tokens.refresco) {
        tokens.borrar();
        window.location.assign('/login');
      }
      throw e;
    })
    .finally(() => {
      refrescando = null;
    });
  await refrescando;
  return api(cfg);
});

/**
 * Revoca en el servidor el token de refresco de esta sesión. No espera la respuesta ni falla: `keepalive` deja que la
 * petición termine aunque la página navegue al login, y si no hay red el token vence solo.
 */
export function revocarSesion(): void {
  const refreshToken = tokens.refresco;
  if (!refreshToken) return;
  try {
    void fetch('/api/auth/cerrar-sesion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Sin fetch o sin red: el cierre local sigue igual.
  }
}

/** Lo que la API pide autorizar: otra persona, con el permiso, presta su autorización para esta operación. */
export interface PedidoAutorizacion {
  permiso: string;
  valor: number;
  referencia: string | null;
  detalle: string;
  mensaje: string;
}

/** Autorizaciones ya dadas (duran unos minutos y sirven una vez): se envían en cada cambio, y el servidor usa la que calce. */
let autorizadas: { id: string; hasta: number }[] = [];
let pedirAutorizacion: ((p: PedidoAutorizacion) => Promise<string | null>) | null = null;

/** El diálogo que pide la autorización. Entrega el id, o null si la persona desiste. */
export function alPedirAutorizacion(f: typeof pedirAutorizacion) {
  pedirAutorizacion = f;
}

api.interceptors.request.use((cfg) => {
  autorizadas = autorizadas.filter((a) => a.hasta > Date.now()).slice(-5);
  if (autorizadas.length && cfg.method !== 'get') cfg.headers['X-Autorizacion'] = autorizadas.map((a) => a.id).join(',');
  return cfg;
});

// Si a la operación le falta un permiso que otra persona puede prestar, se pide ahí mismo y la petición se repite.
api.interceptors.response.use(undefined, async (err: AxiosError<PedidoAutorizacion & { codigo?: string }>) => {
  const d = err.response?.data;
  if (!err.config || d?.codigo !== 'requiere_autorizacion' || !pedirAutorizacion) throw err;
  const id = await pedirAutorizacion(d);
  if (!id) throw err;
  autorizadas.push({ id, hasta: Date.now() + 5 * 60_000 });
  return api(err.config);
});

let alFaltar: (() => void) | null = null;

/** Qué hacer cuando la API deja de atender esta sesión hasta que la persona active el segundo factor que exige su rol. */
export function alFaltarSegundoFactor(f: typeof alFaltar) {
  alFaltar = f;
}

export const esSegundoFactorPendiente = (e: unknown) => (e as AxiosError<{ codigo?: string }>)?.response?.data?.codigo === 'segundo_factor_pendiente';

api.interceptors.response.use(undefined, (err) => {
  if (esSegundoFactorPendiente(err)) alFaltar?.();
  throw err;
});

let alGuardar: (() => void) | null = null;

/** Qué hacer cada vez que la API acepta un cambio (cualquier petición que no sea de lectura). */
export function alGuardarCambios(f: typeof alGuardar) {
  alGuardar = f;
}

api.interceptors.response.use((r) => {
  if (r.config.method !== 'get') alGuardar?.();
  return r;
});

interface CuerpoError {
  mensaje?: string;
  errores?: Record<string, string[]>;
  /** El RUT ya lo registró otra empresa sin verificar: se puede crear igual, confirmándolo. */
  rutRepetido?: boolean;
}

/** Mensaje para mostrar a partir de un error de la API. */
export function mensajeError(e: unknown, porDefecto = 'Algo salió mal. Inténtalo de nuevo.'): string {
  const ax = e as AxiosError<CuerpoError>;
  if (ax?.response?.data?.mensaje) return ax.response.data.mensaje;
  if (ax?.isAxiosError && !ax.response) return 'No hay conexión con el servidor';
  return porDefecto;
}

export const esRutRepetido = (e: unknown) => Boolean((e as AxiosError<CuerpoError>)?.response?.data?.rutRepetido);

/** Errores por campo que devolvió la API: { "empresa.rut": "RUT inválido" }. */
export function erroresDeCampos(e: unknown): Record<string, string> {
  const errores = (e as AxiosError<CuerpoError>)?.response?.data?.errores ?? {};
  return Object.fromEntries(Object.entries(errores).map(([campo, mensajes]) => [campo, mensajes.join(', ')]));
}

/** Un error al pedir un archivo también llega como archivo: se lee para mostrar lo que dijo la API. */
async function errorLegible(e: AxiosError) {
  if (e.response?.data instanceof Blob) {
    try {
      e.response.data = JSON.parse(await e.response.data.text());
    } catch {}
  }
  return e;
}

/** Abre un PDF de la API en otra pestaña. La ventana se abre antes de pedirlo: después, el navegador la bloquea. */
export async function abrirPdfDe(ruta: string, params?: Record<string, string>) {
  const ventana = window.open('', '_blank');
  const res = await api.get<Blob>(ruta, { responseType: 'blob', params }).catch(async (e) => {
    ventana?.close();
    throw await errorLegible(e);
  });
  const url = URL.createObjectURL(res.data);
  if (ventana) ventana.location.href = url;
  else window.location.assign(url);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Abre el PDF de un documento (boleta, factura, nota de crédito) pasando por la API: la key de API_SII nunca llega al navegador. */
export const abrirPdf = (documentoId: string) => abrirPdfDe(`/documentos/${documentoId}/pdf`);

/** Contenido de un archivo en base64, para enviarlo en JSON. */
export function aBase64(archivo: File): Promise<string> {
  return new Promise((ok, mal) => {
    const lector = new FileReader();
    lector.onload = () => ok(String(lector.result).split(',')[1] ?? '');
    lector.onerror = () => mal(lector.error);
    lector.readAsDataURL(archivo);
  });
}
