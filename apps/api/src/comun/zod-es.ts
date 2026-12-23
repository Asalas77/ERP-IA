import { z } from 'zod';

/** Mensajes de validación en español para toda la API. Lo que no está aquí usa la traducción que trae zod. */
z.config({
  ...z.locales.es(),
  customError: (issue) => {
    switch (issue.code) {
      case 'invalid_type':
        return issue.input === undefined || issue.input === null ? 'Es obligatorio' : 'Tipo de dato inválido';
      case 'too_small':
        if (issue.origin === 'string') return Number(issue.minimum) <= 1 ? 'Es obligatorio' : `Debe tener al menos ${issue.minimum} caracteres`;
        if (issue.origin === 'array') return `Debe tener al menos ${issue.minimum} elementos`;
        return `Debe ser mayor ${issue.inclusive ? 'o igual a' : 'que'} ${issue.minimum}`;
      case 'too_big':
        if (issue.origin === 'string') return `Debe tener como máximo ${issue.maximum} caracteres`;
        if (issue.origin === 'array') return `Debe tener como máximo ${issue.maximum} elementos`;
        return `Debe ser menor ${issue.inclusive ? 'o igual a' : 'que'} ${issue.maximum}`;
      case 'invalid_format':
        if (issue.format === 'email') return 'Correo inválido';
        if (issue.format === 'uuid') return 'Identificador inválido';
        return 'Formato inválido';
      case 'invalid_value':
        return issue.input === undefined ? 'Es obligatorio' : `Debe ser uno de: ${issue.values.map(String).join(', ')}`;
      default:
        return undefined;
    }
  },
});
