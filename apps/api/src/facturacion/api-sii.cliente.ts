import { Injectable } from '@nestjs/common';

/** Error de API_SII o de la red, con el estado HTTP (0 si no hubo respuesta). */
export class ErrorApiSii extends Error {
  constructor(
    readonly estado: number,
    readonly codigo: string,
    mensaje: string,
  ) {
    super(mensaje);
  }

  /** Vale la pena reintentar: sin respuesta, límite de peticiones o falla del servidor o del SII. */
  get reintentable(): boolean {
    return this.estado === 0 || this.estado === 429 || this.estado >= 500;
  }
}

export interface DocumentoApiSii {
  id: string;
  tipoDte: number;
  folio: number;
  fechaEmision: string;
  estado: string;
  estadoSii: string | null;
  glosaSii: string | null;
  totales: { montoTotal: number };
}

export interface ItemEstadoApiSii {
  documentoId: string;
  ok: boolean;
  estado: string | null;
  estadoSii: string | null;
  glosaSii: string | null;
  esFinal: boolean | null;
  error?: { code: string; detail: string };
}

/**
 * Cliente HTTP de API_SII. Todo pasa por aquí: el navegador nunca habla con API_SII ni ve una API key.
 * La key de plataforma solo provisiona empresas; la operación diaria usa la key limitada de cada empresa.
 */
@Injectable()
export class ApiSiiCliente {
  private get base(): string {
    const url = process.env.API_SII_URL;
    if (!url) throw new ErrorApiSii(0, 'SIN_CONFIGURAR', 'Falta API_SII_URL en el servidor');
    return url.replace(/\/+$/, '');
  }

  get keyPlataforma(): string {
    const key = process.env.API_SII_PLATAFORMA_KEY;
    if (!key) throw new ErrorApiSii(0, 'SIN_CONFIGURAR', 'Falta API_SII_PLATAFORMA_KEY en el servidor');
    return key;
  }

  async pedir<T>(
    metodo: string,
    ruta: string,
    opciones: { key: string; cuerpo?: unknown; formulario?: FormData; idempotencia?: string; binario?: boolean; consulta?: Record<string, string> },
  ): Promise<T> {
    const url = new URL(`${this.base}/v1${ruta}`);
    Object.entries(opciones.consulta ?? {}).forEach(([k, v]) => url.searchParams.set(k, v));
    const encabezados: Record<string, string> = { authorization: `Bearer ${opciones.key}` };
    if (opciones.cuerpo !== undefined) encabezados['content-type'] = 'application/json';
    if (opciones.idempotencia) encabezados['idempotency-key'] = opciones.idempotencia;
    let res: Response;
    try {
      res = await fetch(url, {
        method: metodo,
        headers: encabezados,
        body: opciones.formulario ?? (opciones.cuerpo === undefined ? undefined : JSON.stringify(opciones.cuerpo)),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new ErrorApiSii(0, 'SIN_CONEXION', `No hay conexión con API_SII: ${(e as Error).message}`);
    }
    if (!res.ok) {
      const cuerpo = (await res.json().catch(() => ({}))) as { code?: string; detail?: string; title?: string; errors?: { campo: string; mensaje: string }[] };
      const detalle = cuerpo.errors?.length ? `: ${cuerpo.errors.map((e) => `${e.campo} ${e.mensaje}`).join('; ')}` : '';
      throw new ErrorApiSii(res.status, cuerpo.code ?? `HTTP_${res.status}`, `${cuerpo.detail ?? cuerpo.title ?? `API_SII respondió ${res.status}`}${detalle}`);
    }
    if (opciones.binario) return Buffer.from(await res.arrayBuffer()) as T;
    const texto = await res.text();
    return (texto ? JSON.parse(texto) : undefined) as T;
  }
}
