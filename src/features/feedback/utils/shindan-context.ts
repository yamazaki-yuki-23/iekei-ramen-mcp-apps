import { ALL_TYPES, isAnyTypeKey } from "../../../utils/shindan-editions";

const VERDICTS = { hit: "当たってた", miss: "ちょっと違う" } as const;
type Verdict = keyof typeof VERDICTS;

export interface ShindanContext {
  typeName: string;
  verdict: Verdict;
  /** 画面の札（「<タイプ名>の結果について・当たってた」）。 */
  label: string;
  /** 送るときに本文の頭に付ける（画面の欄には入れない）。 */
  prefix: string;
}

/**
 * 診断の結果の札（「この結果、当たってた？」）から来たときの文脈（#449）。
 * `?from=shindan&type=<key>&verdict=hit|miss`。知らない key・不正な verdict なら undefined（ふつうのページにする）。
 */
export function shindanContext(search: string): ShindanContext | undefined {
  const params = new URLSearchParams(search);
  const key = params.get("type") ?? "";
  const verdict = params.get("verdict") ?? "";
  if (params.get("from") !== "shindan" || !isAnyTypeKey(key) || !Object.hasOwn(VERDICTS, verdict))
    return undefined;
  const typeName = ALL_TYPES[key].name;
  const word = VERDICTS[verdict as Verdict];
  return {
    typeName,
    verdict: verdict as Verdict,
    label: `${typeName}の結果について・${word}`,
    prefix: `【診断: ${typeName}・${word}】`,
  };
}

/** 書き出しの例（常に出す。オーナーの指示）。 */
export function placeholderFor(context: ShindanContext | undefined): string {
  if (context?.verdict === "hit")
    return "どこが当たっていたか、ひと言でどうぞ（例: 巻く派なのがバレていた）";
  if (context?.verdict === "miss") return "どこが違ったか、ひと言でどうぞ（例: 本当はそのまま派）";
  return "例: 駅の名前から探したい";
}
