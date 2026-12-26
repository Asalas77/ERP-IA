import { Injectable } from '@nestjs/common';
import { DemasiadosIntentos, LimitadorVentana } from '../comun/limitador';

const MINUTO = 60_000;

/**
 * Límites de intentos de las rutas públicas de autenticación, contra fuerza bruta y abuso:
 * - login: 10 por minuto por IP, y 5 fallidos cada 15 minutos por correo (un login correcto limpia los fallidos);
 * - registro: 5 por hora por IP;
 * - refrescar y cerrar sesión: 30 por minuto por IP;
 * - cambiar la contraseña: 5 intentos con la contraseña actual incorrecta cada 15 minutos por usuario (con un token
 *   robado no se puede adivinar la contraseña para quedarse con la cuenta).
 * - recuperar la contraseña: 10 por hora por IP, y 3 correos por hora a la misma dirección (los demás no se envían, sin
 *   decirlo). Usar el enlace cuenta en el límite por IP.
 * Se desactivan con LIMITES_AUTH=off (las pruebas hacen muchos logins); las pruebas de límites los activan con `activo`.
 */
@Injectable()
export class LimitesAuth {
  activo = process.env.LIMITES_AUTH !== 'off';
  loginPorIp = new LimitadorVentana(10, MINUTO);
  fallidosPorCorreo = new LimitadorVentana(5, 15 * MINUTO);
  registroPorIp = new LimitadorVentana(5, 60 * MINUTO);
  refrescoPorIp = new LimitadorVentana(30, MINUTO);
  cambioClavePorUsuario = new LimitadorVentana(5, 15 * MINUTO);
  recuperacionPorIp = new LimitadorVentana(10, 60 * MINUTO);
  recuperacionPorCorreo = new LimitadorVentana(3, 60 * MINUTO);

  antesDeLogin(ip: string, email: string): void {
    if (!this.activo) return;
    const porIp = this.loginPorIp.consumir(ip);
    if (porIp) throw new DemasiadosIntentos('Demasiados intentos de inicio de sesión: espera un momento e inténtalo de nuevo', porIp);
    const porCorreo = this.fallidosPorCorreo.espera(email);
    if (porCorreo) {
      throw new DemasiadosIntentos(
        `Demasiados intentos fallidos con este correo: inténtalo de nuevo en ${Math.ceil(porCorreo / 60)} minuto(s)`,
        porCorreo,
      );
    }
  }

  loginFallido(email: string): void {
    if (this.activo) this.fallidosPorCorreo.registrar(email);
  }

  loginCorrecto(email: string): void {
    this.fallidosPorCorreo.reiniciar(email);
  }

  antesDeRegistro(ip: string): void {
    if (!this.activo) return;
    const s = this.registroPorIp.consumir(ip);
    if (s) throw new DemasiadosIntentos('Demasiados registros desde esta conexión: inténtalo más tarde', s);
  }

  antesDeRefrescar(ip: string): void {
    if (!this.activo) return;
    const s = this.refrescoPorIp.consumir(ip);
    if (s) throw new DemasiadosIntentos('Demasiadas peticiones de sesión: espera un momento', s);
  }

  /** Pedir o usar un enlace de recuperación. */
  antesDeRecuperar(ip: string): void {
    if (!this.activo) return;
    const s = this.recuperacionPorIp.consumir(ip);
    if (s) throw new DemasiadosIntentos('Demasiados intentos de recuperación desde esta conexión: inténtalo más tarde', s);
  }

  /** ¿Se le puede enviar otro correo a esta dirección? Evita que alguien le llene la bandeja a otra persona. */
  puedeEnviarRecuperacion(email: string): boolean {
    return !this.activo || !this.recuperacionPorCorreo.consumir(email);
  }

  antesDeCambiarClave(usuarioId: string): void {
    if (!this.activo) return;
    const s = this.cambioClavePorUsuario.espera(usuarioId);
    if (s) throw new DemasiadosIntentos(`Demasiados intentos con la contraseña actual incorrecta: inténtalo en ${Math.ceil(s / 60)} minuto(s)`, s);
  }

  cambioClaveFallido(usuarioId: string): void {
    if (this.activo) this.cambioClavePorUsuario.registrar(usuarioId);
  }

  /** Vacía todas las cuentas (pruebas). */
  reiniciar(): void {
    for (const l of [this.loginPorIp, this.fallidosPorCorreo, this.registroPorIp, this.refrescoPorIp, this.cambioClavePorUsuario, this.recuperacionPorIp, this.recuperacionPorCorreo]) l.reiniciar();
  }
}
