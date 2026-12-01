/**
 * ご意見・ご要望（#449）の、画面とサーバーの両方が使う値。
 * **zod を読まないファイルに置く**（report-accepted.ts と同じ理由。画面の JS に zod を入れない）。
 */

/** 送り先。ページ（/feedback/）と分けるため、下に 1 段掘る。wrangler.jsonc の run_worker_first にも書く。 */
export const FEEDBACK_PATH = "/feedback/send";

/** 本文の上限。入力欄の maxLength とサーバーの検査で同じ値を使う。 */
export const FEEDBACK_MAX = 500;

/**
 * 診断から来たとき、本文の頭に付ける「【診断: <タイプ名>・当たってた】」の長さの上限。サーバーは
 * 本文を FEEDBACK_MAX + これまで受け付ける（利用者が 500 字書いても、接頭辞で断られないように）。
 * どのタイプでも収まることは features/feedback/utils/shindan-context.test.ts が確かめる。
 */
export const FEEDBACK_PREFIX_MAX = 40;

export const FEEDBACK_KINDS = [
  { value: "request", label: "要望" },
  { value: "complaint", label: "不満・不具合" },
  { value: "other", label: "その他" },
] as const;

export const FEEDBACK_ACCEPTED = "受け取りました。ありがとうございます。";

/** サイト全体の 1 日の上限に届いたとき。 */
export const FEEDBACK_PAUSED = "今日は受付を一時停止しています。明日以降にお試しください";
