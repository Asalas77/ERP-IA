import { Controller, Get } from '@nestjs/common';
import { DbService } from './db.service';
import { Publico } from './decoradores';

@Controller('salud')
export class SaludController {
  constructor(private readonly db: DbService) {}

  @Publico()
  @Get()
  async salud() {
    await this.db.query('SELECT 1');
    return { ok: true, baseDeDatos: this.db.motor };
  }
}
