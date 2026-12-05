import { geoKey, recordShopId } from "../../src/lib/record-id.ts";
import type { Shop } from "../../src/types/index.ts";
import { distanceM } from "./classify.ts";

export { geoKey, recordShopId };

/**
 * data/verified.json の 1 件のうち、今のデータにある店（id で指す）。
 * 公式の店名・住所を持つ記録は、**店の ID を変えずに**今の店の店名・住所・位置を公式のもので上書きする（#473、オーナーの方針 2026-12-06）。
 * ID が変わらないので、店のページの URL と訪問記録がそのままつながる。
 */
interface ListedRecord {
  id: string;
  status: string;
  chain?: string;
  hours?: OfficialHours;
  name?: string;
  prefecture?: string;
  address?: string;
  geocodeQuery?: string;
}

/** 公式に書いてある営業時間（#454）。文は公式の記載どおり。確かめた先と日を一緒に持つ。 */
interface OfficialHours {
  text: string;
  url: string;
  checked: string;
}

/** data/verified.json の 1 件のうち、今のデータに無い店。座標は住所から引く。 */
export interface AddedRecord {
  id?: undefined;
  name: string;
  prefecture: string;
  address: string;
  status: string;
  chain?: string;
  osmId?: string;
  hours?: OfficialHours;
  /**
   * 座標を引くときだけ使う住所の書き方（#473）。公式の住所の町名が国土地理院の書き方と違う店
   * （「古市場」と「古市場町」など）で、オーナーが確かめた書き方。画面に出す住所は `address` のまま。
   */
  geocodeQuery?: string;
}

/** 公式の住所を持つ記録（今のデータに無い店と、今の店を上書きする記録）。 */
type PlacedRecord = { prefecture: string; address: string; geocodeQuery?: string; name?: string };

/** 座標を引き、番地の精度を確かめるときの住所。`geocodeQuery` があればそちら（#473）。 */
export const geocodeTarget = <T extends PlacedRecord>(record: T): T =>
  record.geocodeQuery ? { ...record, address: record.geocodeQuery } : record;

export type VerifiedRecord = ListedRecord | AddedRecord;

/** data/verified-geo.json の 1 件（鍵は geoKey）。 */
export type GeoEntry =
  | { source?: undefined; precise: false; title: string | null }
  | {
      source?: undefined;
      precise: true;
      title: string;
      lat: number;
      lon: number;
      city?: string | null;
    }
  | {
      source: "chain-list";
      precise?: undefined;
      url: string;
      lat: number;
      lon: number;
      city?: string | null;
    }
  /*
   * オーナーが国土地理院の地図（地理院地図）で指した店の位置（#462）。住所検索で番地まで当たらない店だけに使う。
   * Google マップなど地図サービスの値は使わない。`note` に出どころ、`checked` に指した日を書く。
   */
  | {
      source: "owner-map";
      precise?: undefined;
      note: string;
      checked: string;
      lat: number;
      lon: number;
      city?: string | null;
    };

const KANJI_DIGITS = "〇一二三四五六七八九";
const digitsOf = (text: string) =>
  [...text].reduce((sum, c) => sum * 10 + KANJI_DIGITS.indexOf(c), 0);
/** 「二十三」→ 23。丁目や条の漢数字だけを相手にするので 99 まで。 */
const kanjiNumber = (text: string) => {
  const [tens, ones] = text.includes("十") ? text.split("十") : ["〇", text];
  return String((text.includes("十") ? digitsOf(tens) || 1 : 0) * 10 + digitsOf(ones));
};
/**
 * 比べるための形: 数字は半角の算用数字、ヶ・ケ・が は同じ、字は無視。文字どうしの間の空白は消すが、
 * **数字の隣の空白は残す。** 番地と建物名の境目なので（消すと「2-2-7 八景坂ビル」が 78、
 * 「3-3-2 第1旅客ターミナル」が 3-3-2-1 に見える）。
 */
const normalize = (text: string) =>
  text
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[〇一二三四五六七八九十]+/g, kanjiNumber)
    .replace(/[ヶケが]/g, "ケ")
    .replace(/大字|字/g, "")
    .replace(/(?<=\D)\s+(?=\D)/g, "")
    .replace(/\s+/g, " ");

/**
 * 国土地理院の住所検索が、番地（または街区）の精度で当たったか。
 *
 * 当たらなかったときは町や字までの名前（「岩手県一関市山目泥田」）で返るので、名前が
 * 「〜番」「〜番地」「〜番〜号」で終わるかで分かる。**名前の末尾の数字の並び（「一丁目１番」なら 1, 1）が、
 * 公式の住所の数字に同じ順で続けて出るか**まで見る。数字が 1 つ住所にあるだけで通すと、
 * 「1-20-5」に「一丁目１番」が当たったものを番地の精度として扱ってしまう（丁目と街区の取り違え）。
 */
export function isPrecise(title: string, record: Pick<AddedRecord, "prefecture" | "address">) {
  if (!title.startsWith(record.prefecture)) return false;
  const name = normalize(title.slice(record.prefecture.length));
  const tail = name.match(/(?:\d+\D{1,2})*\d+番地?(?:\d+号)?$/);
  if (!tail) return false;
  /*
   * **町の名前も合わせる。** 同じ県の別の町に当たっても、数字の並びは合うことがある
   * （「盛岡市大通1-20-5」に「盛岡市別町一丁目２０番」）。公式の住所で町の名前のすぐ後に
   * 続く数字が、同じ並びで始まるときだけ通す。
   */
  const town = name.slice(0, tail.index);
  const address = normalize(record.address);
  const at = address.indexOf(town);
  if (!town || at === -1) return false;
  const wanted = tail[0].match(/\d+/g)!;
  /*
   * 町の名前のすぐ後に続く数字の塊（「1-6-1」なら 1, 6, 1）。建物名の数字は空白の後なので含めない。
   * **当たらずに残るのは 1 つまで**（「1-1-16」に「一丁目１番」の号、「109-2」に「１０９番地」の枝番）。
   * 2 つ以上残るなら、手前の番号にしか当たっていない（「大島田1-6-1」に「大島田１番地」）。
   */
  const following =
    address
      .slice(at + town.length)
      .match(/^\d+(?:[^\d\s]{1,2}\d+)*/)?.[0]
      .match(/\d+/g) ?? [];
  return wanted.every((n, i) => following[i] === n) && following.length - wanted.length <= 1;
}

const same = (a: string, b: string) => normalize(a) === normalize(b);

/**
 * 市区町村と、その残りの住所。市区町村は座標から Nominatim で引いたもの（一覧のまとめ方を
 * 今の店と揃えるため）だが、**公式の住所の頭と合わなければ使わない。** 境の近くでは隣の
 * 市区町村を返すことがある（実測: 練馬区旭町が「板橋区」、豊明市が「名古屋市」）。そのときは
 * 公式の住所の頭から取る。
 */
export function splitCity(address: string, reversed: string | null | undefined) {
  const withoutGun = address.replace(/^[^\d\s]+?郡\s*/, "");
  // 郡は市区町村ではない（Nominatim は町名が無いと county で郡を返す）。
  const usable = reversed && !reversed.endsWith("郡") ? reversed : undefined;
  for (const text of [address, withoutGun]) {
    if (usable && same(text.slice(0, usable.length), usable))
      return { city: usable, address: text.slice(usable.length).trim() };
  }
  const head = withoutGun.split(/[\d０-９]/)[0];
  for (const suffix of ["市", "区", "町", "村"]) {
    const city = head.match(new RegExp(`^\\S+?${suffix}`))?.[0];
    if (city) return { city, address: withoutGun.slice(city.length).trim() };
  }
  return { city: undefined, address };
}

/** 座標を引いて足す対象: 今のデータに無い、営業中の店。 */
export const toAdd = (records: VerifiedRecord[]) =>
  records.filter((r): r is AddedRecord => !("id" in r) && r.status === "open");

/** 今の店を公式の情報で上書きする記録（#473）。公式の住所を持つ、営業中か一覧に無いだけの記録。 */
const toOverride = (records: VerifiedRecord[]) =>
  records.filter(
    (r): r is ListedRecord & PlacedRecord =>
      "id" in r &&
      !!r.id &&
      !!r.address &&
      !!r.prefecture &&
      ["open", "unlisted"].includes(r.status),
  );

/** 座標を引く記録: 足す店と、今の店を上書きする記録。 */
export const toGeocode = (records: VerifiedRecord[]): PlacedRecord[] => [
  ...toAdd(records),
  ...toOverride(records),
];

/** 公式の住所から引いた位置。番地の精度で当たっていなければ undefined（町の中心に置かない）。 */
function officialPlace(record: PlacedRecord, geo: Record<string, GeoEntry | undefined>) {
  const g = geo[geoKey(record)];
  if (!g || (!g.source && (!g.precise || !isPrecise(g.title, geocodeTarget(record)))))
    return undefined;
  // 市区町村は住所の頭と重なるので、残りだけを住所として出す（「盛岡市 盛岡市津志田南…」にしない）。
  return { ...splitCity(record.address, g.city), lat: g.lat, lon: g.lon };
}

/**
 * **今の店を、店の ID を変えずに公式の情報で上書きする**（#473、オーナーの方針 2026-12-06）。OSM の店と公式の店が同じとき、
 * 店名・住所・位置（公式の住所から番地の精度で引けたとき）・系列を公式のものにする。移転した店は位置も新しい住所に移る。
 * 番地の精度で引けなかった店は、位置を OSM のまま、店名と住所だけを公式にする。OSM のデータは記録に写さない。
 */
export function withOfficial(
  shops: Shop[],
  records: VerifiedRecord[],
  geo: Record<string, GeoEntry | undefined>,
): Shop[] {
  const byId = new Map(toOverride(records).map((r) => [r.id, r]));
  return shops.map((shop) => {
    const record = byId.get(shop.id);
    if (!record) return shop;
    const place = officialPlace(record, geo);
    const { city, address } = place ?? splitCity(record.address, undefined);
    return {
      ...shop,
      ...(record.name ? { name: record.name } : {}),
      ...(record.chain ? { brand: record.chain } : {}),
      prefecture: record.prefecture,
      ...(city ? { city } : {}),
      address,
      ...(place ? { lat: place.lat, lon: place.lon } : {}),
    };
  });
}

/**
 * 確かめた記録から、一覧に足す店を作る。番地の精度で座標が取れた店だけ。
 *
 * **記録に無いことは埋めない。** 味は `unknown`（情報なし）、OSM のリンクは OSM に
 * その店がある（`osmId`）ときだけ。判定は `confirmed`: 系列の公式の一覧に載っていることが、
 * 「既知の家系ブランド」という判定の定義そのものなので。
 *
 * ID は都道府県と住所から作る。訪問記録がこの ID を指すので、住所を直さない限り変わらない。
 */
export function verifiedShops(
  records: VerifiedRecord[],
  geo: Record<string, GeoEntry | undefined>,
): Shop[] {
  /*
   * **引いていない記録があれば止める。** 黙って飛ばすと、data:geocode を忘れたり途中で
   * 止めたりしたときに、店の欠けた shops.json が正常終了で書き出される。
   * 番地まで当たらなかった店（precise: false）は引いた結果なので、止めずに飛ばす。
   */
  const missing = toGeocode(records).filter((record) => !geo[geoKey(record)]);
  if (missing.length > 0) {
    throw new Error(
      `座標を引いていない記録が ${missing.length} 件あります。先に npm run data:geocode を実行してください。\n  ` +
        missing
          .slice(0, 5)
          .map((record) => `${record.name ?? ""}（${geoKey(record)}）`)
          .join("\n  "),
    );
  }
  const shops: Shop[] = [];
  for (const record of toAdd(records)) {
    /*
     * 判定の決まりを直したら、引き直さずに効くよう、残した名前で毎回確かめる。
     * 系列の公式の店舗データの座標（source: chain-list、#250）と、オーナーが地理院地図で指した位置
     * （source: owner-map、#462）は住所から引いていないので、確かめない。
     */
    const place = officialPlace(record, geo);
    if (!place) continue;
    const { city, address } = place;
    shops.push({
      id: recordShopId(record),
      name: record.name,
      brand: record.chain,
      taste: "unknown",
      confidence: "confirmed",
      prefecture: record.prefecture,
      ...(city ? { city } : {}),
      address,
      lat: place.lat,
      lon: place.lon,
      ...(record.osmId ? { osmUrl: `https://www.openstreetmap.org/${record.osmId}` } : {}),
    });
  }
  return shops;
}

/**
 * 足す店から 100m 以内にある今の店。**系列を問わずに全部**挙げる。OSM の店名が
 * 「横浜家系ラーメン」だけだったり古かったりして、店名や系列では同じ店に見えないことがある
 * （実測: 町田商店 荻窪店の 5m 先に、店名が「横浜家系ラーメン」だけの店）。
 */
export function nearbyShops(added: Shop[], shops: Shop[], radiusM = 100) {
  return added.flatMap((a) =>
    shops
      .filter((s) => distanceM(a, s) <= radiusM)
      .map((s) => ({ added: a, existing: s, distanceM: Math.round(distanceM(a, s)) })),
  );
}

/**
 * 近くの今の店が、同じ店かもしれないので足さない方がよいか。
 *
 * - 同じ系列で、公式の一覧に無い（`unlisted`）: 位置か店名が古いだけの同じ店のことが多い（実測: 5m・22m）
 * - 店名が「横浜家系ラーメン」のような一般名だけ: どの店か分からないので、同じ店でないと言えない
 *
 * 店名を持つ別の店（道玄家・山本家など）は、近くても別の店として足す。
 */
export function maybeSameShop(
  added: Pick<Shop, "brand">,
  existing: Pick<Shop, "id" | "name" | "brand">,
  unlisted: ReadonlySet<string | undefined>,
) {
  // 店自身が名乗る記録（basis: self）は系列を持たない。無い同士を「同じ系列」と見ない。
  const sameChain =
    Boolean(added.brand) &&
    (existing.brand === added.brand || existing.name.includes(added.brand!));
  const generic = existing.name.replace(/横浜|家系|ラーメン|らーめん|\s/g, "") === "";
  return (sameChain && unlisted.has(existing.id)) || generic;
}

/**
 * **公式で家系と確かめた今の店（`open`・`unlisted`）は「家系」にする**（#437・#439）。確かめた事実が
 * モデルの推定に勝つ（対応表の事実が勝つ `decide()` と同じ考え）。`unlisted` は系列の公式の一覧に
 * 無いだけで、家系と確かめたことは変わらない。
 */
export function withVerifiedVerdict(shops: Shop[], records: VerifiedRecord[]) {
  const ids = new Set(
    records.filter((r) => r.id && ["open", "unlisted"].includes(r.status)).map((r) => r.id),
  );
  return shops.map((shop) =>
    ids.has(shop.id) && shop.confidence !== "confirmed"
      ? { ...shop, confidence: "confirmed" as const }
      : shop,
  );
}
