import { describe, expect, it } from "vitest";
import shops from "../data/shops.json";
import verified from "../data/verified.json";
import { ALL_PREFECTURES } from "../src/utils/prefectures";

type Record = { [key: string]: unknown };
const records = verified as Record[];
const shopIds = new Set(shops.map((s) => s.id));
const confidenceOf = new Map(shops.map((s) => [s.id, s.confidence]));
const OSM_ID = /^(?:node|way|relation)\/\d+$/;
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;

describe("確かめた記録（data/verified.json）", () => {
  it.each(records.map((r, i) => [i, r] as const))("%i: 形が決まりどおり", (_, r) => {
    // owner: 公式に家系の名乗りは無く、家系かどうかはオーナーの判断（#389）。営業は公式の情報で確かめる。
    expect(["self", "chain", "owner"]).toContain(r.basis);
    if (r.basis === "chain") expect(text(r.chain)).toBe(true);
    expect(["open", "closed", "unlisted"]).toContain(r.status);
    expect(r.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(r.checked as string).toISOString().slice(0, 10)).toBe(r.checked);
    expect([
      "official-site",
      "official-sns",
      "official-release",
      "chain-list",
      "owner-visit",
    ]).toContain(r.source);
    if (r.source !== "owner-visit") expect(String(r.url)).toMatch(/^https?:\/\//);
    // 開店（#345）。公式に開店日が書いてあれば日付、書いていなければ true。開いた後に確かめた店だけ。
    if ("opened" in r) {
      expect(r.status).toBe("open");
      if (r.opened !== true) {
        expect(r.opened).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(r.opened <= (r.checked as string)).toBe(true);
      }
    }
    // 閉店日（#457）。公式に書いてある閉店の記録だけが持ち、確かめた日より後にはならない。
    if ("closedOn" in r) {
      expect(r.status).toBe("closed");
      expect(r.closedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(r.closedOn as string).toISOString().slice(0, 10)).toBe(r.closedOn);
      expect(r.closedOn <= (r.checked as string)).toBe(true);
    }
    // 営業時間（#454）。公式の記載どおりの文と、確かめた先と日。営業中の店だけが持つ。
    if ("hours" in r) {
      const hours = r.hours as Record;
      expect(r.status).toBe("open");
      expect(Object.keys(hours).toSorted()).toEqual(["checked", "text", "url"]);
      expect(text(hours.text) && (hours.text as string).length <= 100).toBe(true);
      expect(String(hours.url)).toMatch(/^https?:\/\//);
      expect(hours.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(hours.checked as string).toISOString().slice(0, 10)).toBe(hours.checked);
    }
    if ("id" in r) {
      // 今のデータの店。店名・座標は OSM 側にあるので写さない（ODbL の集合データベースとして分けておく）。
      expect(shopIds.has(r.id as string)).toBe(true);
      // 公式で家系と確かめた店は「家系」（#439）。モデルの推定のまま「未判定」で noindex にしない。
      if (r.status !== "closed") expect(confidenceOf.get(r.id as string)).toBe("confirmed");
      for (const k of ["name", "prefecture", "address", "osmId", "lat", "lon"])
        expect(r).not.toHaveProperty(k);
    } else {
      // 今のデータに無い店。店名と場所は公式の情報から持つ。
      expect(text(r.name)).toBe(true);
      expect(ALL_PREFECTURES).toContain(r.prefecture);
      expect(text(r.address)).toBe(true);
      if ("osmId" in r) {
        expect(r.osmId).toMatch(OSM_ID);
        // 判定や対応表が変わって OSM の店が載るようになったら、id の形に直す。残すと 1 店が 2 回載る（#439）。
        expect(shopIds.has(r.osmId as string)).toBe(false);
      }
    }
  });

  it("同じ店を 2 回記録しない", () => {
    const keys = records.map((r) => (r.id as string) ?? `${r.prefecture}${r.address}`);
    expect(keys.length - new Set(keys).size).toBe(0);
  });
});
