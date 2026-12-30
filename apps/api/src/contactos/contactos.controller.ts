import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Requiere, Sesion, SesionActual, SoloSesion } from '../comun/decoradores';
import { Cuerpo } from '../comun/documentacion';
import { parsearId } from '../comun/id';
import { ContactosSchema, ContactosService, DireccionesSchema } from './contactos.service';

/** Contactos y direcciones de entrega, con los mismos permisos de cada ficha. */
@ApiTags('Contactos y direcciones')
@Controller()
export class ContactosController {
  constructor(private readonly contactos: ContactosService) {}

  @SoloSesion()
  @Get('clientes/:id/contactos')
  deCliente(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contactos.listar(s, 'cliente', parsearId(id));
  }

  @Requiere('clientes.editar')
  @Put('clientes/:id/contactos')
  @Cuerpo(ContactosSchema)
  guardarDeCliente(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contactos.guardar(s, 'cliente', parsearId(id), ContactosSchema.parse(cuerpo));
  }

  @Requiere('compras.ver')
  @Get('proveedores/:id/contactos')
  deProveedor(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contactos.listar(s, 'proveedor', parsearId(id));
  }

  @Requiere('compras.editar')
  @Put('proveedores/:id/contactos')
  @Cuerpo(ContactosSchema)
  guardarDeProveedor(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contactos.guardar(s, 'proveedor', parsearId(id), ContactosSchema.parse(cuerpo));
  }

  @SoloSesion()
  @Get('clientes/:id/direcciones')
  direcciones(@SesionActual() s: Sesion, @Param('id') id: string) {
    return this.contactos.direcciones(s, parsearId(id));
  }

  @Requiere('clientes.editar')
  @Put('clientes/:id/direcciones')
  @Cuerpo(DireccionesSchema)
  guardarDirecciones(@SesionActual() s: Sesion, @Param('id') id: string, @Body() cuerpo: unknown) {
    return this.contactos.guardarDirecciones(s, parsearId(id), DireccionesSchema.parse(cuerpo));
  }
}
