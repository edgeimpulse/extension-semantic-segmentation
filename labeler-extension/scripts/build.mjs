// Bundles src/main.ts into site/dist/app.js.
//
//   node scripts/build.mjs                    one-off build
//   node scripts/build.mjs --watch            rebuild on change
//   node scripts/build.mjs --watch --serve    rebuild on change and run server.js
//
// The Studio API bindings are not bundled: index.html loads them as a classic
// script (they set window.EdgeImpulseApi), exactly like Studio's own examples.

import * as esbuild from 'esbuild';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const watch = process.argv.includes('--watch');
const serve = process.argv.includes('--serve');

const options = {
    entryPoints: [path.join(root, 'src/main.ts')],
    outfile: path.join(root, 'site/dist/app.js'),
    bundle: true,
    format: 'iife',
    target: ['chrome110', 'firefox115', 'safari16'],
    sourcemap: true,
    minify: !watch,
    logLevel: 'info',
};

if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    if (serve) {
        const child = spawn(process.execPath, [path.join(root, 'server.js')], { stdio: 'inherit' });
        process.on('SIGINT', () => { child.kill(); process.exit(0); });
    }
} else {
    await esbuild.build(options);
}
