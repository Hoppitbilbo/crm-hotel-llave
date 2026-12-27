import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const out = "showcase-out";
await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const file of ["icon.svg", "manifest.webmanifest", "static"]) await cp("public/" + file, out + "/" + file, { recursive: true });
await cp("node_modules/sql.js/dist/sql-wasm-browser.wasm", out + "/sqlite.wasm");
const html = (await readFile("public/recepcion.html", "utf8"))
  .replace("Llave · Recepción", "Llave · Prueba tu hotel")
  .replace("</title>", '</title><meta name="description" content="Prueba Llave sin registrarte. Configura tu hotel, entrega una habitación y consulta los ingresos de tu caja."><meta property="og:title" content="Llave · Tu hotel, a tu manera"><meta property="og:description" content="Crea tu recepción en minutos con una demo interactiva y gratuita.">')
  .replace("<body>", '<body class="showcase"><div id="starting" role="status">Preparando tu demo…</div>')
  .replace("/static/recepcion.js", "/demo.js");
await writeFile(out + "/index.html", html);
const cleaning = (await readFile("public/limpieza.html", "utf8"))
  .replace("</head>", '<link rel="stylesheet" href="/static/guide.css"></head>')
  .replace("<body>", '<body class="showcase"><div id="starting" role="status">Preparando limpieza…</div>')
  .replace("/static/limpieza.js", "/demo.js");
await writeFile(out + "/limpieza.html", cleaning);
await build({
  entryPoints: ["showcase/main.js"], outfile: out + "/demo.js", bundle: true, minify: true,
  platform: "browser", format: "esm", external: ["/static/*"],
  inject: ["showcase/buffer.js"],
  plugins: [{name:"browser", setup(b) {
    b.onResolve({ filter: /^node:crypto$/ }, () => ({ path: resolve("showcase/crypto.js") }));
    b.onResolve({ filter: /\/zip\.ts$/ }, () => ({ path: resolve("showcase/zip.js") }));
    b.onResolve({ filter: /\/nubefact\.ts$/ }, () => ({ path: resolve("showcase/offline.js") }));
  }}],
});
await cp("showcase/vercel.json", out + "/vercel.json");
