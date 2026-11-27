import { z, ZodIssueCode } from 'zod';

/** Mensajes de validación en español para toda la API. */
z.setErrorMap((issue, ctx) => {
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      return { message: issue.received === 'undefined' || issue.received === 'null' ? 'Es obligatorio' : 'Tipo de dato inválido' };
    case ZodIssueCode.too_small:
      if (issue.type === 'string') {
        return { message: Number(issue.minimum) <= 1 ? 'Es obligatorio' : `Debe tener al menos ${issue.minimum} caracteres` };
      }
      if (issue.type === 'array') return { message: `Debe tener al menos ${issue.minimum} elementos` };
      return { message: `Debe ser mayor o igual a ${issue.minimum}` };
    case ZodIssueCode.too_big:
      if (issue.type === 'string') return { message: `Debe tener como máximo ${issue.maximum} caracteres` };
      if (issue.type === 'array') return { message: `Debe tener como máximo ${issue.maximum} elementos` };
      return { message: `Debe ser menor o igual a ${issue.maximum}` };
    case ZodIssueCode.invalid_string:
      if (issue.validation === 'email') return { message: 'Correo inválido' };
      if (issue.validation === 'uuid') return { message: 'Identificador inválido' };
      return { message: 'Formato inválido' };
    case ZodIssueCode.invalid_enum_value:
      return { message: `Debe ser uno de: ${issue.options.join(', ')}` };
    default:
      return { message: ctx.defaultError };
  }
});
