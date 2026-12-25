// Builds deploy/build/: the agent bundled for Node 22, one file per host, with every package inside.
// Both hosts are made from this one folder: CDK zips it for Lambda, and puts the same zip in S3 for AgentCore.
// Run it again after you change the code: npx tsx deploy/build.ts
import { rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const LAB = fileURLToPath(new URL('..', import.meta.url))
const OUT = fileURLToPath(new URL('build', import.meta.url))

rmSync(OUT, { recursive: true, force: true })
await build({
  entryPoints: { lambda: `${LAB}/lambda.ts`, agentcore: `${LAB}/agentcore.ts` },
  outdir: OUT,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // The AWS SDK goes in too. AgentCore runs our code with Node, and doesn't promise any packages.
  // Some packages still call require(), so the bundle gets one.
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
  // Optional packages the SDK only imports for features this agent doesn't use, like S3 Vectors search.
  external: ['@aws-sdk/client-s3vectors'],
  logLevel: 'info',
})
// AgentCore's Node runtime wants an entry point that ends in .js, so the bundles stay .js, and this file makes them ES modules.
writeFileSync(`${OUT}/package.json`, JSON.stringify({ type: 'module' }))
