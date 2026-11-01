import { createServer } from "node:http";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ChatNPD adaptation: a loopback preview for buildless sites and the retained
// dependency-free Worker ESM starter. Cloudflare/Vinext previews use npm dev.
const staticDirectories = new Set(["dist", "dist/client", "out", "build", ".output/public"]);
const mimeTypes = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".ico": "image/x-icon" };

function inside(root, filename) {
  const relative = path.relative(root, filename);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function startLocalPreview({ project = process.cwd(), port = 0 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port must be an integer from 0 to 65535");
  const root = await realpath(project);
  const manifest = JSON.parse(await readFile(path.join(root, ".openai/hosting.json"), "utf8"));
  let handler, kind;
  if (manifest.static != null) {
    if (!staticDirectories.has(manifest.static.directory)) throw new Error("Unsupported static directory in .openai/hosting.json");
    const assets = await realpath(path.join(root, manifest.static.directory));
    if (!inside(root, assets) || !(await lstat(assets)).isDirectory()) throw new Error("Static output must stay inside the checkout");
    handler = async (request) => {
      if (!["GET", "HEAD"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
      let pathname;
      try { pathname = decodeURIComponent(new URL(request.url).pathname); } catch { return new Response("Bad path", { status: 400 }); }
      if (pathname.includes("\0") || pathname.split(/[\\/]/).some(part => part === ".." || part.startsWith("."))) return new Response("Not found", { status: 404 });
      const relative = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
      try {
        const file = await realpath(path.join(assets, relative));
        if (!inside(assets, file) || !(await lstat(file)).isFile()) return new Response("Not found", { status: 404 });
        return new Response(request.method === "HEAD" ? null : await readFile(file), { headers: { "content-type": mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream" } });
      } catch { return new Response("Not found", { status: 404 }); }
    };
    kind = "static";
  } else {
    const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
    if (pkg.name !== "sites-worker-esm-starter" || pkg.type !== "module") throw new Error("Use the project's npm run dev preview for Vinext or other Worker runtimes");
    const entry = await realpath(path.join(root, "dist/server/index.js"));
    if (!inside(root, entry)) throw new Error("Worker output must stay inside the checkout");
    const worker = (await import(pathToFileURL(entry).href)).default;
    if (typeof worker?.fetch !== "function") throw new Error("The built Worker must export default.fetch");
    handler = request => worker.fetch(request, Object.freeze({}), { waitUntil: promise => Promise.resolve(promise).catch(() => {}) });
    kind = "worker-esm";
  }
  const server = createServer(async (incoming, outgoing) => {
    try {
      const buffers = []; let bytes = 0;
      for await (const buffer of incoming) {
        bytes += buffer.length;
        if (bytes > 1024 * 1024) { outgoing.writeHead(413); outgoing.end("Request body too large"); return; }
        buffers.push(buffer);
      }
      const request = new Request(`http://127.0.0.1:${server.address().port}${incoming.url}`, { method: incoming.method, headers: incoming.headers, ...(!["GET", "HEAD"].includes(incoming.method) ? { body: Buffer.concat(buffers) } : {}) });
      const response = await handler(request);
      if (!(response instanceof Response)) throw new Error("The preview handler did not return a Response");
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(incoming.method === "HEAD" ? undefined : Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500); outgoing.end("Local preview failed; inspect the site source"); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  return { server, url: `http://127.0.0.1:${server.address().port}`, kind, project: root };
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== "--port" || !/^\d+$/.test(args[1]))) throw new Error("Usage: local-preview.mjs [--port PORT], run from the site checkout");
    const result = await startLocalPreview({ port: args.length ? Number(args[1]) : 0 });
    console.log(JSON.stringify({ local: true, kind: result.kind, url: result.url, project: result.project }));
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { result.server.close(() => { process.exitCode = 0; }); result.server.closeIdleConnections(); });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
