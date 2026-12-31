import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
// @ts-expect-error type error without @types/node package
import process from "node:process";
// @ts-expect-error type error without @types/node package
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const host = process.env.TAURI_DEV_HOST;

/**
 * pdf.js needs its character maps, standard fonts, colour profiles and
 * image decoders (wasm) to render every PDF offline. Copy them from the
 * package into public/pdfjs/ (git-ignored) so they ship with the app and
 * always match the installed pdf.js version.
 */
function pdfjsAssets(): Plugin {
  return {
    name: "pdfjs-assets",
    buildStart() {
      const from = "node_modules/pdfjs-dist";
      const to = "public/pdfjs";
      mkdirSync(to, { recursive: true });
      for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
        if (existsSync(`${from}/${dir}`)) cpSync(`${from}/${dir}`, `${to}/${dir}`, { recursive: true });
      }
      // The icons of sticky notes and attachments.
      cpSync(`${from}/web/images`, `${to}/images`, { recursive: true });
    },
  };
}

/**
 * OCR runs offline: tesseract's worker, its engine (the LSTM builds; the
 * worker picks relaxed-SIMD, SIMD or plain to suit the computer) and the
 * English model ("best_int": accurate and small) go to public/tesseract/.
 */
function tesseractAssets(): Plugin {
  return {
    name: "tesseract-assets",
    buildStart() {
      const to = "public/tesseract";
      mkdirSync(`${to}/core`, { recursive: true });
      mkdirSync(`${to}/lang`, { recursive: true });
      // tesseract.js 7.0.0 names a language given as { code, data } by its data
      // instead of its code when starting the engine, so downloaded packs fail with
      // "initialization failed". Fix that one spot; stop the build if the worker
      // changes so the fix is looked at again.
      const worker = readFileSync("node_modules/tesseract.js/dist/worker.min.js", "utf8");
      const bug = 'return"string"==typeof t?t:t.data}';
      if (worker.split(bug).length !== 2) throw new Error("tesseract.js worker changed: re-check the language-name fix in vite.config.ts");
      writeFileSync(`${to}/worker.min.js`, worker.replace(bug, 'return"string"==typeof t?t:t.code}'));
      for (const v of ["", "simd-", "relaxedsimd-"]) {
        cpSync(`node_modules/tesseract.js-core/tesseract-core-${v}lstm.wasm.js`, `${to}/core/tesseract-core-${v}lstm.wasm.js`);
      }
      cpSync("node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", `${to}/lang/eng.traineddata.gz`);
    },
  };
}

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), pdfjsAssets(), tesseractAssets()],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
