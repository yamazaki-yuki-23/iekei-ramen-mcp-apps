import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const isDevelopment = process.env.NODE_ENV === "development";

// トップの題名と説明文の「掲載 N 軒」（#339）。index.html の %VITE_SHOP_COUNT% を Vite が置き換える。
// 手で書くと data:build で軒数が変わったときにずれる。
process.env.VITE_SHOP_COUNT = String(
  JSON.parse(readFileSync(new URL("data/shops.json", import.meta.url), "utf8")).length,
);

export default defineConfig(({ mode }) => ({
  // MCP Apps は埋め込み用の単一HTML、Webは静的配信用の独立した出力にする。
  plugins: mode === "web" ? [react()] : [react(), viteSingleFile()],
  // PlaywrightはWebページを直接開き、既存の匿名MCP fixtureを同じoriginで呼ぶ。
  preview: {
    proxy:
      mode === "web"
        ? { "/mcp": "http://localhost:3131", "/whereami": "http://localhost:3131" }
        : undefined,
  },
  build: {
    sourcemap: isDevelopment ? "inline" : undefined,
    cssMinify: !isDevelopment,
    minify: !isDevelopment,
    // Web のページ: トップ・家系マッチ（#166・#181）・家系タイプ診断（#167）・家系カメラ（#190）・ご意見・ご要望（feedback/index.html、#449）。
    rollupOptions: {
      input:
        mode === "web"
          ? [
              "index.html",
              "match/index.html",
              "shindan/index.html",
              "camera/index.html",
              "feedback/index.html",
            ]
          : "mcp-app.html",
    },
    outDir: mode === "web" ? "dist/web" : "dist",
    emptyOutDir: mode === "web",
  },
}));
