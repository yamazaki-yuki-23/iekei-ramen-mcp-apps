/**
 * data/osm-raw.json と data/judged.json を突き合わせて data/shops.json を生成する。
 *
 * 家系かどうかの判定は judge-all.ts（TypeSafe）が済ませてある。
 * ここは整形と重複除去だけなので、API キーは要らない。
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { Shop } from "../../src/types/index.ts";
import type { OsmElement } from "./classify.ts";
import type { AreaEntry } from "./fill-areas.ts";
import type { DuplicatePair, Judgement, Verdict } from "./judgments.ts";
import type { Municipalities } from "./municipalities.ts";
import type { GeoEntry, VerifiedRecord } from "./verified-shops.ts";
import { findAmbiguous } from "./labels.ts";
import { readJson } from "./read-json.ts";
import { applyCorrections } from "./corrections.ts";
import { withOfficialCity } from "./municipalities.ts";
import {
  maybeSameShop,
  nearbyShops,
  verifiedShops,
  withOfficial,
  withVerifiedVerdict,
} from "./verified-shops.ts";
import {
  hasTown,
  nearbyPairs,
  pairFingerprint,
  resolveDuplicates,
  tagsFingerprint,
  toShop,
} from "./classify.ts";
import { PAIR_RADIUS_M, SAME_SHOP_AT } from "./judgments.ts";

const DIR = path.join(import.meta.dirname, "..", "..", "data");
const raw = JSON.parse(await fs.readFile(path.join(DIR, "osm-raw.json"), "utf-8")) as OsmElement[];
const judged = JSON.parse(await fs.readFile(path.join(DIR, "judged.json"), "utf-8")) as Record<
  string,
  Judgement | undefined
>;
// 重複判定の結果。find-duplicates.ts が書く。
/*
 * 座標から引いた市区町村・町名（data/areas.json）。
 *
 * **OSM のタグに住所がほとんど入っていない**ので、同名のチェーン店を
 * 見分けられない（東京都の町田商店 14 店は 1 件も住所を持っていない）。
 * 足りないところだけ、ここで補う。作るのは scripts/data/fill-areas.ts。
 */
const areas = (await readJson(new URL("../../data/areas.json", import.meta.url), {
  optional: true,
})) as Record<string, AreaEntry | undefined>;

const judgedPairs = await fs.readFile(path.join(DIR, "duplicates.json"), "utf-8").then(
  (t) =>
    new Map<string, DuplicatePair>(
      (JSON.parse(t) as { pairs: DuplicatePair[] }).pairs.map((p) => [p.fingerprint, p]),
    ),
  () => new Map<string, DuplicatePair>(),
);

// 今のデータから候補ペアを数え直し、すべて判定済みかを確かめる。
// 座標や店名が変わると指紋が変わるので、近くなった・遠くなった・中身が
// 変わったペアはここで漏れとして出る。dedupe を飛ばしたときも同じ。
const currentPairs = nearbyPairs(raw, PAIR_RADIUS_M);
const currentFingerprints = new Set(currentPairs.map((p) => pairFingerprint(p.a, p.b)));
const missingPairs = currentPairs.filter((p) => !judgedPairs.has(pairFingerprint(p.a, p.b)));
if (missingPairs.length > 0) {
  const sample = missingPairs
    .slice(0, 5)
    .map(
      (p) =>
        `${Math.round(p.d)}m ${p.a.tags["name:ja"] || p.a.tags.name} / ${p.b.tags["name:ja"] || p.b.tags.name}`,
    )
    .join("\n  ");
  throw new Error(
    `重複判定が無い、または古いペアが ${missingPairs.length} 組あります。先に npm run data:dedupe を実行してください。\n  ${sample}` +
      (missingPairs.length > 5 ? `\n  ...他 ${missingPairs.length - 5} 組` : ""),
  );
}

/**
 * どちらを落とすかはここで決める。重複判定そのものは家系判定に依存しないので、
 * 閾値を変えて一覧に載る店が増えても、重複除去だけ古いままにはならない。
 *
 * 効かせるのは今も候補ペアであるものだけ。2 店が離れれば別店舗として扱うべきで、
 * 過去に同一と判定した記録が残っていても適用してはいけない。
 *
 * 同一かどうかは保存済みの score から都度決める。判定の材料（score）と
 * 方針（SAME_SHOP_AT）を分けておけば、閾値を変えても再判定が要らない。
 *
 * 両方が一覧に載るときだけ効かせる。片方しか載らないなら重複は起きないし、
 * 残すつもりの記録を先に落としてしまう事故も防げる。
 */
const isKept = (id: string) => Boolean(judged[id]?.verdict);

/**
 * 重複を畳むときに残す優先度。判定の強さが先で、同じならタグの多さ。
 *
 * タグ数だけで決めると、情報量の多い candidate が confirmed を置き換えてしまう。
 * 同じ店の 2 件で判定が割れるのは片方のタグに手がかりがあったからなので、
 * 強い判定を持つ記録のほうを残す。
 */
const VERDICT_RANK = { confirmed: 3, likely: 2, candidate: 1 };
const keepScore = new Map<string, number>(
  raw.map((el) => {
    const id = `${el.osmType}/${el.osmId}`;
    const rank = VERDICT_RANK[judged[id]?.verdict as Verdict] ?? 0;
    return [id, rank * 1000 + Object.keys(el.tags ?? {}).length];
  }),
);
const samePairs = [...judgedPairs.entries()]
  .filter(([fp, x]) => currentFingerprints.has(fp) && x.score >= SAME_SHOP_AT)
  .map(([, x]) => x)
  .filter((x) => isKept(x.a) && isKept(x.b));
const duplicates = resolveDuplicates(samePairs, keepScore);

// 判定が無い要素を黙って落とすと、一見成功したまま歯抜けのデータができる。
// 判定が古い要素を黙って使うと、今のタグに古い判定が貼られたデータができる。
// どちらも「成功したように見える誤ったデータ」なので、ここで止める。
// data:judge が途中で落ちた場合もこれで気づける。
const needsJudging = raw.filter((el) => {
  const t = el.tags ?? {};
  if (!(t["name:ja"] || t.name || t.brand)) return false;
  const prev = judged[`${el.osmType}/${el.osmId}`];
  // 指紋の比較方法は judge-all.ts の再判定条件と同じにしておくこと。
  return !prev || prev.tagsFingerprint !== tagsFingerprint(t);
});
if (needsJudging.length > 0) {
  const sample = needsJudging
    .slice(0, 5)
    .map((el) => `${el.osmType}/${el.osmId} ${el.tags["name:ja"] || el.tags.name}`)
    .join("\n  ");
  throw new Error(
    `判定が無い、または古い要素が ${needsJudging.length} 件あります。先に npm run data:judge を実行してください。\n  ${sample}` +
      (needsJudging.length > 5 ? `\n  ...他 ${needsJudging.length - 5} 件` : ""),
  );
}

const seen = new Set<string>();
const shops: Shop[] = [];

for (const el of raw) {
  const id = `${el.osmType}/${el.osmId}`;
  if (duplicates.has(id)) continue;

  const shop = toShop(el, judged[id]);
  if (!shop) continue;

  /*
   * **OSM のタグを上書きしない。** 現地で入力された住所のほうが確かなので、
   * 欠けているところだけを座標由来の地名で埋める。
   */
  const area = areas[id];
  if (area) {
    if (!shop.city && area.city) shop.city = area.city;
    if (!shop.address && area.area) shop.address = area.area;
  }

  // 名前も座標も完全に一致するものは、判定にかけるまでもなく重複。
  // 近いが少しずれる node/way の重複は duplicates.json が持っている。
  const key = `${shop.name}@${shop.lat.toFixed(4)},${shop.lon.toFixed(4)}`;
  if (seen.has(key)) continue;
  seen.add(key);

  shops.push(shop);
}

// 確度の高い順、その中は都道府県・店名順。
const ORDER = { confirmed: 0, likely: 1, candidate: 2 };
const corrections = JSON.parse(await fs.readFile(path.join(DIR, "corrections.json"), "utf-8"));
/*
 * 確かめた記録（data/verified.json）。公式で家系と確かめた今の店は「家系」にし、今のデータに無い店は
 * data:geocode が公式の住所から引いた座標（data/verified-geo.json）で、番地の精度で引けた店だけを足す。
 */
const verified = (await readJson(
  new URL("../../data/verified.json", import.meta.url),
)) as VerifiedRecord[];
const geo = (await readJson(new URL("../../data/verified-geo.json", import.meta.url), {
  optional: true,
})) as Record<string, GeoEntry | undefined>;
// 公式の店と同じ今の店は、店の ID を変えずに公式の店名・住所・位置で上書きする（#473）。
const corrected = withOfficial(
  withVerifiedVerdict(applyCorrections(shops, corrections), verified),
  verified,
  geo,
);
const candidates = verifiedShops(verified, geo);
/*
 * **同じ店かもしれない今の店が近くにあれば、足さない**（決まりは maybeSameShop）。足すと
 * 1 店が 2 回載る。どちらを残すかは人が確かめて verified.json を直す。近くの店は全部出す。
 */
const unlisted = new Set(verified.filter((r) => r.status === "unlisted").map((r) => r.id));
const skipped = new Set<string>();
for (const { added: a, existing: e, distanceM } of nearbyShops(candidates, corrected)) {
  const skip = maybeSameShop(a, e, unlisted);
  if (skip) skipped.add(a.id);
  console.error(
    `${distanceM}m 以内に今の店: ${a.name}（${skip ? "足さない" : "足す"}）/ ${e.name} ${e.id}`,
  );
}
const added = candidates.filter((shop) => !skipped.has(shop.id));
/*
 * **市区町村は総務省の一覧の名前にそろえる**（#349）。OSM の `addr:city` には町名まで入った
 * もの・「市」の無いもの・区だけのものがあり、1 軒だけの壊れた市区町村のページができていた。
 * 当てられない名前が残ったら書き出さずに止める（URL の英字の名前もこの一覧から作る）。
 */
const municipalities = (await readJson(
  new URL("../../data/municipalities.json", import.meta.url),
)) as Municipalities;
/*
 * **町名の無い住所（「横浜市 1398-1」）は、座標から引いた町名だけにする**（#441）。番地だけでは場所が分からない。
 * OSM の番地と、座標から引いた町名は混ぜない（境の近くでは隣の町を返し、「成瀬四丁目5-8-52」のように食い違う）。
 * 町名が引けていなければ、住所を出さずに市区町村までにする。
 */
const withTown = (shop: Shop): Shop => {
  if (!shop.address || hasTown(shop.address)) return shop;
  const { address: _, ...rest } = shop;
  const town = areas[shop.id]?.area;
  return town ? { ...rest, address: town } : rest;
};
const unknownCity: Shop[] = [];
const named = [...corrected, ...added].map((shop) => {
  const fixed = withOfficialCity(municipalities, shop);
  if (!fixed) unknownCity.push(shop);
  return withTown(fixed ?? shop);
});
if (unknownCity.length > 0) {
  for (const shop of unknownCity)
    console.error(`一覧に無い市区町村: ${shop.prefecture}「${shop.city}」 ${shop.name} ${shop.id}`);
  console.error("data/municipalities.json の名前に当てられません。OSM の住所を確かめてください。");
  process.exit(1);
}
const sorted = named.toSorted(
  (a, b) =>
    ORDER[a.confidence] - ORDER[b.confidence] ||
    a.prefecture.localeCompare(b.prefecture, "ja") ||
    a.name.localeCompare(b.name, "ja"),
);

/*
 * **地名が埋まっていない店は数えて出す。** 判定を変えて新しく載るようになった店は
 * まだ逆引きしていないので、黙って出すと同名の店を見分けられない一覧になる
 * （Codex の指摘で気付いた）。data:areas を挟めば埋まる。
 */
const withoutCity = sorted.filter((shop) => !shop.city);
if (withoutCity.length > 0) {
  console.error(
    `市区町村が入っていない店: ${withoutCity.length} 件（npm run data:areas を実行すると埋まります）`,
  );
}

/*
 * **見分けが付かない同名の店を公開しない。**
 *
 * 市区町村までしか取れなかった店が同じ市に 2 つあると、UI はどう出しても
 * 同じ文字列になる（それがこの仕組みで無くしたかったもの）。警告だけでは
 * 手順の途中で止まらず、そのまま commit まで進んでしまうので、書き出す前に
 * 止める。data:areas を実行し直すと埋まることがある（町名が取れない土地なら、
 * OSM 側に addr:* を足すしかない）。
 */
const ambiguous = findAmbiguous(sorted);
if (ambiguous.length > 0) {
  for (const { prefecture, name, label, ids } of ambiguous) {
    console.error(`見分けが付かない同名の店: ${prefecture} ${name}「${label}」 ${ids.join(" / ")}`);
  }
  console.error("npm run data:areas を実行してから、もう一度お試しください。");
  process.exit(1);
}

await fs.writeFile(path.join(DIR, "shops.json"), JSON.stringify(sorted));

const byPref: Record<string, number> = {};
const byTaste: Record<string, number> = {};
for (const s of sorted) {
  byPref[s.prefecture] = (byPref[s.prefecture] ?? 0) + 1;
  byTaste[s.taste] = (byTaste[s.taste] ?? 0) + 1;
}
const byConfidence: Record<string, number> = {};
for (const s of sorted) byConfidence[s.confidence] = (byConfidence[s.confidence] ?? 0) + 1;
console.error(
  `shops: ${sorted.length}`,
  byConfidence,
  `/ 重複除去 ${duplicates.size} 件 / 確かめた記録から ${added.length} 件`,
);
console.error("taste:", byTaste);
console.error(
  "top prefectures:",
  Object.entries(byPref)
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, 8),
);
