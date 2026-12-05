import { appendFile, mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { legalPages, movedShopRedirects, seoPages, siteHeader } from "./seo-pages.ts";
import type { VerifiedRecord } from "./seo-pages.ts";
import type { Shop } from "../../src/types/index.ts";
import { legalLinksHtml } from "../../src/utils/legal-links.ts";
import { tabBarHtml } from "../../src/utils/tabbar.ts";
import { shareUrl } from "../../src/utils/shindan.ts";
import { ALL_TYPES } from "../../src/utils/shindan-editions.ts";
import { recordShopId } from "../data/verified-shops.ts";

const output = new URL("../../dist/web/", import.meta.url);
const shops = JSON.parse(
  await readFile(new URL("../../data/shops.json", import.meta.url), "utf8"),
) as Shop[];
const records = JSON.parse(
  await readFile(new URL("../../data/verified.json", import.meta.url), "utf8"),
) as VerifiedRecord[];
const recordOf = new Map<string, VerifiedRecord>(
  records
    .filter((record) => record.status === "open")
    .map((record) => [recordShopId(record), record]),
);
const { files, redirects, counts, home } = seoPages(shops, recordOf, records);
const legal = legalPages({
  privacy: await readFile(new URL("../../docs/legal/privacy-policy.md", import.meta.url), "utf8"),
  terms: await readFile(new URL("../../docs/legal/terms.md", import.meta.url), "utf8"),
});
for (const [path, content] of [...files, ...legal]) {
  const destination = new URL(`.${path}${path.endsWith("/") ? "index.html" : ""}`, output);
  await mkdir(new URL(".", destination), { recursive: true });
  await writeFile(destination, content);
}
await appendFile(
  new URL("_redirects", output),
  [
    ...redirects,
    ...movedShopRedirects(
      JSON.parse(await readFile(new URL("../../data/corrections.json", import.meta.url), "utf8")),
      shops,
    ),
  ]
    .map(([from, to]) => `${from} ${to} 301\n`)
    .join(""),
);
await copyFile(
  new URL("../../src/styles/global.css", import.meta.url),
  new URL("seo-tokens.css", output),
);

/*
 * トップ（index.html）の下の静的なリンク 3 つを、検索で読める本文に差し替える（#435）。
 * 中身は seo-pages.ts の homeSection（軒数・都道府県・系列・その月の開店と閉店）。アプリの画面の後ろに置くので、
 * 1 画面目と動きは変わらない。
 */
const topFile = new URL("index.html", output);
const top = await readFile(topFile, "utf8");
const topNav = /<nav class="seo-navigation"[\s\S]*?<\/nav>/;
if (!topNav.test(top))
  throw new Error("index.html の下のリンク（nav.seo-navigation）が見つかりません");
await writeFile(topFile, top.replace(topNav, home));

/*
 * 「チャットで使う方法」（/connect、#196）も、ほかの静的なページと同じヘッダーと下のタブバーにする。
 * public/connect.html は手で書いた 1 枚なので、ビルドの後でヘッダーを差し替え、タブバーを足す。
 * /connect はどのタブにも属さないので、選ばれたタブは無し。
 */
const connectFile = new URL("connect.html", output);
const connect = await readFile(connectFile, "utf8");
const connectHeader = /<header>[\s\S]*?<\/header>/;
if (!connectHeader.test(connect) || !connect.includes("</body>") || !connect.includes("</footer>"))
  throw new Error("connect.html のヘッダー・フッター・タブバーの置き場所が見つかりません");
await writeFile(
  connectFile,
  connect
    .replace(connectHeader, siteHeader("/connect"))
    // 規約へのリンク（#198）。接続して使い始める前に目に入るように、フッターに置く。
    .replace("</footer>", `${legalLinksHtml()}</footer>`)
    .replace("</body>", `${tabBarHtml()}</body>`),
);

/*
 * 家系タイプ診断のシェア用の紙（#167）。中身は診断と同じページで、開くと 1 問目から始まる。
 * OGP の題と画像だけをタイプごとに差し替える（SNS のカードにタイプの画像が出る）。
 */
const shindan = await readFile(new URL("shindan/index.html", output), "utf8");
// どの版のタイプも（#410）。すでに共有された 1 版の URL も、今までどおり開ける。
for (const type of Object.values(ALL_TYPES)) {
  const title = `家系タイプ診断｜結果は「${type.name}」`;
  const html = shindan
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace(/(property="og:title"\s+content=")[^"]*/, `$1${title}`)
    .replace(/(property="og:url"\s+content=")[^"]*/, `$1${shareUrl(type.key)}`)
    .replace(
      /(property="og:image"\s+content=")[^"]*/,
      `$1https://iekeiramen.com/og/shindan-${type.key}.png`,
    )
    .replace(
      /(name="twitter:image"\s+content=")[^"]*/,
      `$1https://iekeiramen.com/og/shindan-${type.key}.png`,
    );
  if (!html.includes(`og/shindan-${type.key}.png`))
    throw new Error(`OGP を差し替えられませんでした: ${type.key}`);
  const destination = new URL(`shindan/${type.key}/index.html`, output);
  await mkdir(new URL(".", destination), { recursive: true });
  await writeFile(destination, html);
}
console.log(
  `SEO: 都道府県${counts.prefectures} / 市区町村${counts.municipalities} / 店舗${counts.shops} / sitemap ${counts.indexed} URL`,
);
