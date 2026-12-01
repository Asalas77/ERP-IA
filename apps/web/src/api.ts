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

export const api = axios.create({ baseURL: '/api' });

api.interceptors.request.use((cfg) => {
  if (tokens.acceso) cfg.headers.Authorization = `Bearer ${tokens.acceso}`;
  return cfg;
});

const SIN_REFRESCO = ['/auth/login', '/auth/registro', '/auth/refrescar'];
let refrescando: Promise<void> | null = null;

// Si el token de acceso venció, se pide uno nuevo con el de refresco y se repite la petición una vez.
api.interceptors.response.use(undefined, async (err: AxiosError) => {
  const cfg = err.config as (typeof err.config & { _reintento?: boolean }) | undefined;
  if (!cfg || err.response?.status !== 401 || cfg._reintento || !tokens.refresco || SIN_REFRESCO.includes(cfg.url ?? '')) throw err;
  cfg._reintento = true;
  refrescando ??= axios
    .post<Tokens>('/api/auth/refrescar', { refreshToken: tokens.refresco })
    .then((r) => tokens.guardar(r.data))
    .catch((e: AxiosError) => {
      // Solo un refresco rechazado termina la sesión; un error de red (la API reiniciándose) la mantiene.
      if (e.response?.status === 401) {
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

interface CuerpoError {
  mensaje?: string;
  errores?: Record<string, string[]>;
}

/** Mensaje para mostrar a partir de un error de la API. */
export function mensajeError(e: unknown, porDefecto = 'Algo salió mal. Inténtalo de nuevo.'): string {
  const ax = e as AxiosError<CuerpoError>;
  if (ax?.response?.data?.mensaje) return ax.response.data.mensaje;
  if (ax?.isAxiosError && !ax.response) return 'No hay conexión con el servidor';
  return porDefecto;
}

/** Errores por campo que devolvió la API: { "empresa.rut": "RUT inválido" }. */
export function erroresDeCampos(e: unknown): Record<string, string> {
  const errores = (e as AxiosError<CuerpoError>)?.response?.data?.errores ?? {};
  return Object.fromEntries(Object.entries(errores).map(([campo, mensajes]) => [campo, mensajes.join(', ')]));
}

/** Abre el PDF de un documento (boleta, factura, nota de crédito) pasando por la API: la key de API_SII nunca llega al navegador. */
export async function abrirPdf(documentoId: string) {
  const ventana = window.open('', '_blank');
  const res = await api.get(`/documentos/${documentoId}/pdf`, { responseType: 'blob' }).catch((e) => {
    ventana?.close();
    throw e;
  });
  const url = URL.createObjectURL(res.data);
  if (ventana) ventana.location.href = url;
  else window.location.assign(url);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Contenido de un archivo en base64, para enviarlo en JSON. */
export function aBase64(archivo: File): Promise<string> {
  return new Promise((ok, mal) => {
    const lector = new FileReader();
    lector.onload = () => ok(String(lector.result).split(',')[1] ?? '');
    lector.onerror = () => mal(lector.error);
    lector.readAsDataURL(archivo);
  });
}
