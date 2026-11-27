import esbuild from 'esbuild'
import process from 'node:process'

const mode = process.argv[2] ?? 'once'
const prod = mode === 'production'

await esbuild.build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian', 'electron'],
  format: 'cjs',
  target: 'es2018',
  platform: 'browser',
  logLevel: 'info',
  sourcemap: prod ? false : 'inline',
  treeShaking: true,
  outfile: 'main.js',
  minify: prod,
})

console.log(`built main.js (${mode})`)
