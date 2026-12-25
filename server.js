import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const compiledServerPath = path.resolve(__dirname, 'dist', 'server.mjs');
const tsServerPath = path.resolve(__dirname, 'server.ts');

async function boot() {
  // Primary production path: load pre-bundled pure JS server directly in the same process
  if (fs.existsSync(compiledServerPath)) {
    await import(pathToFileURL(compiledServerPath).href);
    return;
  }

  // In-process TypeScript fallback via tsImport (same process, low memory, clean signal handling)
  if (fs.existsSync(tsServerPath)) {
    const { tsImport } = await import('tsx/esm/api');
    await tsImport(pathToFileURL(tsServerPath).href, import.meta.url);
    return;
  }

  throw new Error(
    `[SYOMAX] Neither ${compiledServerPath} nor ${tsServerPath} was found. Run "npm run build" first.`
  );
}

boot().catch((error) => {
  console.error('[SYOMAX] Fatal startup error:', error);
  process.exit(1);
});