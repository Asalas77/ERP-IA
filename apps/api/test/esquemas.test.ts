import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import '../src/comun/zod-es';
import { esquemaJson } from '../src/comun/documentacion';
import { parcial } from '../src/comun/parcial';

const SRC = join(__dirname, '../src');
const archivos = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));

describe('esquemas de validación', () => {
  const Base = z.object({
    nombre: z.string().min(2),
    dias: z.number().int().default(30),
    nota: z.string().nullish().transform((v) => v?.trim() || null),
  });

  it('parcial() deja ausente lo que no se envió, y valida lo que sí', () => {
    const p = parcial(Base);
    expect(p.parse({})).toEqual({});
    expect(Object.keys(p.parse({ nombre: 'Ana' }))).toEqual(['nombre']);
    expect(p.parse({ nota: '  ' })).toEqual({ nota: null });
    expect(p.parse({ dias: 5, nota: null })).toEqual({ dias: 5, nota: null });
    expect(p.safeParse({ nombre: 'A' }).success).toBe(false);
    // También después de agregar o quitar campos.
    expect(p.omit({ nombre: true }).extend({ activo: z.boolean().optional() }).parse({})).toEqual({});
    expect(esquemaJson(p).required).toBeUndefined();
  });

  it('ninguna ruta usa .partial(): en zod 4 aplica los valores por defecto a los campos ausentes', () => {
    const usan = archivos.filter((f) => !f.endsWith('parcial.ts') && /\.partial\(|deepPartial/.test(readFileSync(join(SRC, f), 'utf8')));
    expect(usan).toEqual([]);
  });

  it('ningún campo opcional esconde un valor por defecto o una transformación', async () => {
    const malos: string[] = [];
    const vistos = new Set<unknown>();
    const revisar = (e: any, ruta: string) => {
      const def = e?._zod?.def;
      if (!def || vistos.has(e)) return;
      vistos.add(e);
      if (def.type === 'optional' && e.safeParse(undefined).data !== undefined) malos.push(ruta);
      for (const [clave, campo] of Object.entries(def.shape ?? {})) revisar(campo, `${ruta}.${clave}`);
      for (const hijo of [def.innerType, def.element, def.in, def.out, def.left, def.right, def.valueType, ...(def.options ?? []), ...(def.items ?? [])]) revisar(hijo, ruta);
    };
    let esquemas = 0;
    for (const f of archivos.filter((x) => !/main\.ts$|simulad/.test(x) && /from 'zod'/.test(readFileSync(join(SRC, x), 'utf8')))) {
      for (const [nombre, valor] of Object.entries(await import(join(SRC, f)))) {
        if ((valor as any)?._zod) esquemas++;
        revisar(valor, nombre);
      }
    }
    expect(esquemas).toBeGreaterThan(150);
    expect(malos).toEqual([]);
  });
});
