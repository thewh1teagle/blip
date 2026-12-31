// After `wrangler deploy --dry-run --outdir dist`: writes the config that deploys the finished file with Node alone.
const toml = await Bun.file("wrangler.toml").text();
await Bun.write("dist/wrangler.toml", toml.replace('main = "src/index.ts"', 'main = "index.js"\nno_bundle = true'));
