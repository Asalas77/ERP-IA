import type { Provider, Type } from '@nestjs/common';
import { AvisosController } from '../cobranza/avisos.controller';
import { AvisosService } from '../cobranza/avisos.service';
import { CorreosController, DocumentosPdfController } from './correos.controller';
import { CorreosService } from './correos.service';
import { DocumentosPdfService } from './documentos-pdf.service';
import { MarcaController, MarcaService } from './marca';

/** Documentos por correo, su PDF con la marca de la empresa y los avisos de cobranza. */
export const controladores: Type[] = [MarcaController, CorreosController, DocumentosPdfController, AvisosController];
export const proveedores: Provider[] = [MarcaService, DocumentosPdfService, CorreosService, AvisosService];
