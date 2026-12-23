import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Publica `/sw.js` con los archivos que necesita el punto de venta para abrir sin internet: la entrada, la página del POS y
 * todo lo que importan. Las demás páginas no se guardan.
 */
function trabajadorSinConexion(): Plugin {
  return {
    name: 'erpia-sin-conexion',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opciones, paquete) {
      const archivos = new Set<string>();
      const sumar = (nombre: string) => {
        if (archivos.has(nombre)) return;
        archivos.add(nombre);
        const trozo = paquete[nombre];
        if (trozo?.type !== 'chunk') return;
        trozo.imports.forEach(sumar);
        trozo.viteMetadata?.importedCss.forEach(sumar);
        trozo.viteMetadata?.importedAssets.forEach(sumar);
      };
      const partida = Object.values(paquete).filter((t) => t.type === 'chunk' && (t.isEntry || t.facadeModuleId?.endsWith('/paginas/pos/Pos.tsx')));
      if (partida.length !== 2) this.error('No se encontraron la entrada y la página del punto de venta para /sw.js');
      partida.forEach((t) => sumar(t.fileName));
      const lista = JSON.stringify([...archivos].sort().map((a) => `/${a}`));
      const plantilla = readFileSync(new URL('./src/sin-conexion/sw.js', import.meta.url), 'utf8');
      const version = createHash('sha256').update(plantilla).update(lista).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: plantilla.replace('__VERSION__', version).replace('...__ARCHIVOS__', `...${lista}`) });
    },
  };
}

export default defineConfig({
  plugins: [react(), trabajadorSinConexion()],
  server: { port: 5180, strictPort: true, proxy: { '/api': 'http://localhost:3110' } },
  // Para probar la versión compilada (la única con /sw.js) contra la API de desarrollo.
  preview: { port: 5180, strictPort: true, proxy: { '/api': 'http://localhost:3110' } },
});
