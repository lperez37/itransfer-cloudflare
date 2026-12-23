import { build, createServer, defineConfig, transformWithEsbuild, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

interface OfflineModule {
  renderOfflinePage(parts: { styles: string; script: string }): string;
}

/**
 * The service worker's offline page: the app's own notice component rendered to
 * a single document, with the drawing code, styles and all languages inside.
 */
async function offlinePage(root: string, builtCss: string): Promise<string> {
  const css = (file: string) => readFileSync(resolve(root, "src", file), "utf-8");
  const index = css("index.css");
  const light = /@theme static \{([\s\S]*?)\n\}/.exec(index)?.[1];
  const dark = /prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\}/.exec(index)?.[1];
  if (!light || !dark) throw new Error("offline page: colour tokens not found in index.css");
  // The app's fonts, in case the browser still has them.
  const fonts = (builtCss.match(/@font-face\s*\{[^}]*\}/g) ?? []).filter((rule) => /-latin(-ext)?-/.test(rule) && !/italic/.test(rule));
  const styles = await transformWithEsbuild(
    [
      ...fonts,
      `:root{color-scheme:light dark;${light}}`,
      `@media (prefers-color-scheme:dark){:root{${dark}}}`,
      css("components/transfer-page.css"),
      css("components/notice/transfer-notice.css"),
      css("offline/offline.css"),
    ].join("\n"),
    "offline.css",
    { loader: "css", minify: true },
  );

  const bundled = await build({
    configFile: false,
    root,
    logLevel: "error",
    publicDir: false,
    build: {
      write: false,
      minify: true,
      lib: { entry: resolve(root, "src/offline/client.ts"), formats: ["iife"], name: "offline" },
    },
  });
  const output = (Array.isArray(bundled) ? bundled[0] : bundled) as { output: { code?: string }[] };
  const script = output.output[0].code;
  if (!script) throw new Error("offline page: no script was built");

  const server = await createServer({
    configFile: false,
    root,
    logLevel: "error",
    appType: "custom",
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const page = (await server.ssrLoadModule("/src/offline/page.tsx")) as OfflineModule;
    return page.renderOfflinePage({ styles: styles.code, script });
  } finally {
    await server.close();
  }
}

/**
 * Stamps a unique build id into the emitted service worker so its cache name
 * changes on every build, letting the SW's `activate` handler purge stale
 * caches (old hashed bundles) instead of accumulating them forever. Also puts
 * the offline page into the worker.
 */
function serviceWorkerPlugin(): Plugin {
  let builtCss = "";
  return {
    name: "service-worker",
    apply: "build",
    writeBundle(_options, bundle) {
      builtCss = Object.values(bundle)
        .map((file) => (file.type === "asset" && file.fileName.endsWith(".css") ? String(file.source) : ""))
        .join("");
    },
    async closeBundle() {
      const swPath = resolve(__dirname, "dist/sw.js");
      if (!existsSync(swPath)) return;
      const version = Date.now().toString(36);
      const placeholder = '"__OFFLINE_PAGE__"';
      const worker = readFileSync(swPath, "utf-8").replaceAll("__BUILD_VERSION__", version);
      if (!worker.includes(placeholder)) throw new Error("sw.js has no place for the offline page");
      const page = JSON.stringify(await offlinePage(__dirname, builtCss));
      writeFileSync(swPath, worker.replace(placeholder, () => page));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorkerPlugin()],
  server: {
    port: 5173,
    // The browser tests set this, so edits can't reload a page under test.
    watch: process.env.VITE_NO_WATCH ? null : undefined,
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        // Preserve the browser origin for the Worker's same-origin CSRF check.
        changeOrigin: false,
      },
    },
  },
});
