import { FeedbackSchema, receiveFeedback } from "./feedback.ts";
import { FEEDBACK_ACCEPTED, FEEDBACK_PAUSED } from "../../src/utils/feedback-messages.ts";
import { readLimited } from "../utils/read-limited.ts";

interface FeedbackEnv {
  VISITS?: D1Database;
  FEEDBACK_LIMITER?: RateLimit;
  SIGN_IN_GATE?: DurableObjectNamespace;
}
const reply = (message: string, status: number, headers: HeadersInit = {}) =>
  Response.json({ message }, { status, headers: { "Cache-Control": "no-store", ...headers } });
const UNAVAILABLE = "現在、受け付けられません。時間をおいてお試しください";

/**
 * サイト全体の今日の分を 1 つ数える（#449。D1 の書き込みに上限をかける）。上限に届いたら false。
 * **数えられないときは断る**（サインインと違い、止めても困る人はいない。上限を外して書かせない）。
 */
async function countToday(gate: DurableObjectNamespace): Promise<boolean | undefined> {
  try {
    const response = await gate
      .get(gate.idFromName("feedback"))
      .fetch("https://sign-in-gate/feedback");
    if (response.status === 429) return false;
    return response.ok ? true : undefined;
  } catch {
    return undefined;
  }
}

/** ご意見・ご要望を受け取る（#449）。作りは店の報告（report-endpoint.ts）と同じ。 */
export async function handleFeedback(request: Request, env: FeedbackEnv): Promise<Response> {
  if (request.method !== "POST") return reply("POSTで送ってください", 405, { Allow: "POST" });
  // ブラウザは同じ origin への POST にも Origin を付ける。無いのはブラウザ以外からの送信（#269）。
  if (request.headers.get("Origin") !== new URL(request.url).origin)
    return reply("このページから送信してください", 403);
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json")
    return reply("JSONで送信してください", 415);
  if (!env.VISITS || !env.FEEDBACK_LIMITER || !env.SIGN_IN_GATE) return reply(UNAVAILABLE, 503);
  let allowed;
  try {
    allowed = await env.FEEDBACK_LIMITER.limit({
      key: request.headers.get("CF-Connecting-IP") ?? "unknown",
    });
  } catch {
    return reply(UNAVAILABLE, 503);
  }
  if (!allowed.success)
    return reply("短時間に送信が続いています。1分後にお試しください", 429, { "Retry-After": "60" });
  // Content-Lengthは信用せず、実際の読み取りを4KiBまでに制限する。
  if (!request.body) return reply("内容がありません", 400);
  try {
    const text = await readLimited(request.body, 4096);
    if (text === null) return reply("長すぎます。500文字以内で送信してください", 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return reply("形式が正しくありません", 400);
    }
    const parsed = FeedbackSchema.safeParse(body);
    if (!parsed.success) return reply("種類を選び、500文字以内で書いてください", 400);
    // 数えるのは形の正しいものだけ（形の違う送信で、その日の枠を使わせない）。
    const today = await countToday(env.SIGN_IN_GATE);
    if (today === undefined) return reply(UNAVAILABLE, 503);
    if (!today) return reply(FEEDBACK_PAUSED, 503);
    await receiveFeedback(env.VISITS, parsed.data);
    return reply(FEEDBACK_ACCEPTED, 201);
  } catch {
    // 自由記述やDBの例外をログに出さない。
    return reply("送信できませんでした。時間をおいてお試しください", 503);
  }
}
