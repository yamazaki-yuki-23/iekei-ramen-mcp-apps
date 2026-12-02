import { describe, expect, it } from "vitest";
import { FEEDBACK_PREFIX_MAX } from "../../../utils/feedback-messages";
import { ALL_TYPES } from "../../../utils/shindan-editions";
import { placeholderFor, shindanContext } from "./shindan-context";

describe("診断から来たときの文脈（#449）", () => {
  const key = Object.keys(ALL_TYPES)[0];
  const name = Object.values(ALL_TYPES)[0].name;

  it("タイプと当たり外れを札と接頭辞にする", () => {
    expect(shindanContext(`?from=shindan&type=${key}&verdict=hit`)).toMatchObject({
      label: `${name}の結果について・当たってた`,
      prefix: `【診断: ${name}・当たってた】`,
    });
    expect(shindanContext(`?from=shindan&type=${key}&verdict=miss`)?.prefix).toBe(
      `【診断: ${name}・ちょっと違う】`,
    );
  });

  it("知らない key・不正な verdict・診断以外からは、ふつうのページにする", () => {
    for (const search of [
      "",
      `?from=shindan&type=nope&verdict=hit`,
      `?from=shindan&type=${key}&verdict=maybe`,
      `?from=shindan&type=constructor&verdict=hit`,
      `?from=other&type=${key}&verdict=hit`,
    ])
      expect(shindanContext(search), search).toBeUndefined();
  });

  it("どのタイプでも、接頭辞はサーバーが本文に足して受け付ける長さに収まる", () => {
    for (const k of Object.keys(ALL_TYPES))
      for (const verdict of ["hit", "miss"])
        expect(
          shindanContext(`?from=shindan&type=${k}&verdict=${verdict}`)!.prefix.length,
        ).toBeLessThanOrEqual(FEEDBACK_PREFIX_MAX);
  });

  it("書き出しの例は、どこから来ても出す", () => {
    expect(placeholderFor(undefined)).toBe("例: 駅の名前から探したい");
    expect(placeholderFor(shindanContext(`?from=shindan&type=${key}&verdict=hit`))).toContain(
      "当たっていた",
    );
    expect(placeholderFor(shindanContext(`?from=shindan&type=${key}&verdict=miss`))).toContain(
      "違った",
    );
  });
});
