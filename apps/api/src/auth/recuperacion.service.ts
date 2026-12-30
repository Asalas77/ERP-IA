import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, Logger, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService } from '../comun/db.service';
import { costoBcrypt, minutosRecuperacion } from '../comun/entorno';
import { CorreoService, urlWeb } from '../correo/correo.service';
import { Restablecer } from './auth.esquemas';
import { validarClaveNueva } from './cuenta.service';
import { olvidarEquipos } from './segundo-factor.service';
import { TokensService } from './tokens.service';

const hashEnlace = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');

/** Recuperar la contraseña olvidada con un enlace de un solo uso que llega al correo de la cuenta. */
@Injectable()
export class RecuperacionService implements OnModuleDestroy {
  private readonly log = new Logger('Recuperacion');
  private readonly enCurso = new Set<Promise<void>>();

  constructor(
    private readonly db: DbService,
    private readonly correo: CorreoService,
    private readonly tokens: TokensService,
    private readonly auditoria: AuditoriaService,
  ) {}

  estado() {
    return { disponible: this.correo.disponible, minutos: minutosRecuperacion() };
  }

  /**
   * Envía el enlace si el correo tiene cuenta. Corre aparte de la respuesta, que es la misma y tarda lo mismo exista o no
   * la cuenta: así no se puede averiguar quién usa el sistema.
   */
  solicitar(email: string): void {
    if (!this.correo.disponible) {
      throw new ServiceUnavailableException('Aquí no se puede recuperar la contraseña por correo: pide a un administrador de tu empresa que la restablezca');
    }
    // Sin el correo en el log: basta con saber que el envío falla.
    this.aparte(this.enviarEnlace(email), 'No se pudo enviar el correo de recuperación');
  }

  private async enviarEnlace(email: string): Promise<void> {
    // Hexadecimal: algunos programas de correo cortan un enlace que termina en guion.
    const token = randomBytes(32).toString('hex');
    const minutos = minutosRecuperacion();
    const [u] = await this.db.query<{ nombre: string }>(
      `WITH u AS (SELECT id, nombre, version_token FROM usuarios WHERE email = $1 AND activo),
            r AS (INSERT INTO recuperaciones_clave (usuario_id, hash, version_token, expira_en)
                  SELECT id, $2, version_token, now() + make_interval(mins => $3) FROM u
                  ON CONFLICT (usuario_id) DO UPDATE
                    SET hash = EXCLUDED.hash, version_token = EXCLUDED.version_token, creado_en = now(), expira_en = EXCLUDED.expira_en)
       SELECT nombre FROM u`,
      [email, hashEnlace(token), minutos],
    );
    if (!u) return;
    // El valor va después de «#»: el navegador no lo manda al servidor, así no queda en los registros de acceso.
    await this.correo.enviar({
      para: email,
      asunto: 'Recupera tu contraseña de ERP-IA',
      texto: [
        `Hola, ${u.nombre}:`,
        'Pidieron recuperar la contraseña de tu cuenta en ERP-IA. Para elegir una nueva, abre este enlace:',
        `${urlWeb()}/restablecer#${token}`,
        `Sirve una sola vez, durante ${minutos} minutos.`,
        'Si no fuiste tú, ignora este correo: tu contraseña sigue igual.',
      ].join('\n\n'),
    });
  }

  /** Cambia la contraseña con el enlace del correo y cierra todas las sesiones. Devuelve el correo de la cuenta. */
  async restablecer(datos: Restablecer, ip?: string): Promise<{ email: string }> {
    const vencido = () => new BadRequestException({ message: 'Este enlace ya no sirve: pide uno nuevo', codigo: 'enlace_vencido' });
    const [r] = await this.db.query<{ email: string }>(
      `SELECT u.email FROM recuperaciones_clave r JOIN usuarios u ON u.id = r.usuario_id WHERE r.hash = $1 AND r.expira_en > now()`,
      [hashEnlace(datos.token)],
    );
    if (!r) throw vencido();
    validarClaveNueva(datos.nueva, { email: r.email });
    const hash = await bcrypt.hash(datos.nueva, costoBcrypt());

    const u = await this.db.transaccion(async (t) => {
      // Borrarlo es usarlo: si llegan dos a la vez, solo uno lo encuentra.
      const [uso] = await t.q<{ usuario_id: string; version_token: number }>(
        `DELETE FROM recuperaciones_clave WHERE hash = $1 AND expira_en > now() RETURNING usuario_id, version_token`,
        [hashEnlace(datos.token)],
      );
      if (!uso) return null;
      const [f] = await t.q<{ id: string; nombre: string; email: string }>(
        `UPDATE usuarios SET password_hash = $2, debe_cambiar_clave = false, version_token = version_token + 1
          WHERE id = $1 AND activo AND version_token = $3 RETURNING id, nombre, email`,
        [uso.usuario_id, hash, uso.version_token],
      );
      if (!f) return null;
      // El segundo factor sigue puesto: solo se olvidan los equipos de confianza.
      await olvidarEquipos(t.q, f.id);
      await t.q(`UPDATE sesiones_refresco SET revocado_en = now() WHERE usuario_id = $1 AND revocado_en IS NULL`, [f.id]);
      const empresas = await t.q<{ tenant_id: string }>(`SELECT tenant_id FROM membresias WHERE usuario_id = $1 AND activa`, [f.id]);
      for (const { tenant_id: tenantId } of empresas) {
        await t.fijarTenant(tenantId);
        await this.auditoria.registrar(t.q, { tenantId, actorId: f.id, entidad: 'usuario', entidadId: f.id, accion: 'recuperar_clave', ip });
      }
      return f;
    });
    if (!u) throw vencido();
    this.aparte(
      this.correo.enviar({
        para: u.email,
        asunto: 'Tu contraseña de ERP-IA cambió',
        texto: [
          `Hola, ${u.nombre}:`,
          'La contraseña de tu cuenta en ERP-IA se cambió con un enlace enviado a este correo, y se cerraron todas tus sesiones.',
          'Si no fuiste tú, alguien puede tener acceso a tu correo: cambia primero su contraseña y después recupera la de ERP-IA.',
        ].join('\n\n'),
      }),
      'No se pudo avisar por correo del cambio de contraseña',
    );
    return { email: u.email };
  }

  private aparte(tarea: Promise<void>, fallo: string): void {
    // Solo el código: el mensaje de un servidor SMTP puede traer el correo de la persona.
    const p = tarea.catch((e) => this.log.warn(`${fallo} (${(e as { code?: string })?.code ?? 'error'})`)).finally(() => this.enCurso.delete(p));
    this.enCurso.add(p);
  }

  /** Espera los envíos en curso: al apagar y en las pruebas. */
  async terminar(): Promise<void> {
    await Promise.all(this.enCurso);
  }

  onModuleDestroy() {
    return this.terminar();
  }
}
