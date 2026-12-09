import { Consulta } from '../comun/documentacion';
import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Requiere, Sesion, SesionActual } from '../comun/decoradores';
import { AuditoriaService } from './auditoria.service';

const FiltroSchema = z.object({
  antesDe: z.string().regex(/^\d{1,18}$/, 'Debe ser un número').optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
});

@ApiTags('Auditoría')
@Controller('auditoria')
export class AuditoriaController {
  constructor(private readonly auditoria: AuditoriaService) {}

  @Requiere('auditoria.ver')
  @Get()
  @Consulta(FiltroSchema)
  listar(@SesionActual() s: Sesion, @Query() query: unknown) {
    return this.auditoria.listar(s.tenantId, FiltroSchema.parse(query));
  }
}
