import { HttpException } from '@nestjs/common';

/**
 * Limitador de intentos con ventana deslizante, en memoria: guarda la hora de cada intento por clave y cuenta los de
 * la ventana. Con varias instancias de la API el límite es por instancia (como LimitadorPorMinuto de las llaves).
 */
export class LimitadorVentana {
  private readonly intentos = new Map<string, number[]>();

  constructor(
    readonly limite: number,
    readonly ventanaMs: number,
  ) {}

  /** 0 si hay cupo; si no, los segundos que faltan para que se libere el intento más antiguo. No consume. */
  espera(clave: string, ahora = Date.now()): number {
    const lista = this.vigentes(clave, ahora);
    if (lista.length < this.limite) return 0;
    return Math.max(1, Math.ceil((lista[0] + this.ventanaMs - ahora) / 1000));
  }

  registrar(clave: string, ahora = Date.now()): void {
    const lista = this.vigentes(clave, ahora);
    lista.push(ahora);
    this.intentos.set(clave, lista);
    if (this.intentos.size > 50_000) this.limpiar(ahora);
  }

  /** espera() y, si hay cupo, registrar(). */
  consumir(clave: string, ahora = Date.now()): number {
    const s = this.espera(clave, ahora);
    if (!s) this.registrar(clave, ahora);
    return s;
  }

  /** Quita el último intento anotado: se reservó antes de revisar y resultó correcto. */
  devolver(clave: string): void {
    this.intentos.get(clave)?.pop();
  }

  reiniciar(clave?: string): void {
    if (clave === undefined) this.intentos.clear();
    else this.intentos.delete(clave);
  }

  private vigentes(clave: string, ahora: number): number[] {
    const lista = (this.intentos.get(clave) ?? []).filter((t) => ahora - t < this.ventanaMs);
    if (lista.length) this.intentos.set(clave, lista);
    else this.intentos.delete(clave);
    return lista;
  }

  private limpiar(ahora: number) {
    for (const clave of [...this.intentos.keys()]) this.vigentes(clave, ahora);
  }
}

/** 429 con Retry-After (lo agrega FiltroErrores) y el formato de error del proyecto. */
export class DemasiadosIntentos extends HttpException {
  constructor(
    mensaje: string,
    readonly reintentarEnSegundos: number,
  ) {
    super(mensaje, 429);
  }
}
