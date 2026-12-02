import { z } from "zod";
import {
  FEEDBACK_KINDS,
  FEEDBACK_MAX,
  FEEDBACK_PREFIX_MAX,
} from "../../src/utils/feedback-messages.ts";

const KINDS = FEEDBACK_KINDS.map((k) => k.value) as [
  (typeof FEEDBACK_KINDS)[number]["value"],
  ...(typeof FEEDBACK_KINDS)[number]["value"][],
];

export const FeedbackSchema = z.strictObject({
  kind: z.enum(KINDS),
  // 診断から来たときは、画面が本文の頭に「【診断: …】」を付けて送る（#449）。
  body: z
    .string()
    .trim()
    .min(1)
    .max(FEEDBACK_MAX + FEEDBACK_PREFIX_MAX),
  // 送った画面。パスだけ（検索の語などが入る ? 以降は持たない）。
  page: z
    .string()
    .max(200)
    .regex(/^\/[^?#\s]*$/)
    .optional(),
});
type Feedback = z.infer<typeof FeedbackSchema>;

/** 1 件を保存する。接続元は保存しない。処理済みの声も消さない（#449）。 */
export async function receiveFeedback(db: D1Database, feedback: Feedback, now = new Date()) {
  const id = crypto.randomUUID();
  await db
    .prepare("INSERT INTO feedback (id, kind, body, page, received_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, feedback.kind, feedback.body, feedback.page ?? null, now.toISOString())
    .run();
  return id;
}
