import { useId, useState, type SubmitEvent } from "react";
import { BrandMark } from "../../components/BrandMark";
import { LegalLinks } from "../../components/LegalLinks";
import { TabBar } from "../../components/TabBar";
import {
  FEEDBACK_ACCEPTED,
  FEEDBACK_KINDS,
  FEEDBACK_MAX,
  FEEDBACK_PATH,
} from "../../utils/feedback-messages";
import styles from "./styles/feedback.module.css";

const LEAD = "使いにくいところや、ほしい機能を教えてください。サインインは不要です。";
const PRIVATE = "返信はしません。名前・メールアドレスなどの個人情報は書かないでください。";
const PAGE_NOTE = "送ると、この画面の前に開いていたページの URL（パスだけ）も一緒に届きます。";
const FAILED = "送信できませんでした。もう一度お試しください";

/** この画面の前に開いていたページのパス（同じサイトのときだけ。? 以降は持たない）。 */
function previousPage(): string | undefined {
  try {
    const from = new URL(document.referrer);
    if (from.origin !== window.location.origin) return undefined;
    const path = from.pathname;
    return path.length <= 200 && path !== "/feedback/" ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * ご意見・ご要望を送る画面（#449）。種類と本文だけを送り、連絡先は聞かない。
 * 届いた声は `npm run feedback -- list` で読む（docs/development/pitfalls.md）。
 */
export function FeedbackApp() {
  const id = useId();
  const [page] = useState(previousPage);
  const [length, setLength] = useState(0);
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [error, setError] = useState("");

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state === "sending") return;
    const data = new FormData(event.currentTarget);
    setState("sending");
    try {
      const response = await fetch(FEEDBACK_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: String(data.get("kind") ?? ""),
          body: String(data.get("body") ?? ""),
          ...(page ? { page } : {}),
        }),
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        throw new Error(
          body && typeof body === "object" && "message" in body && typeof body.message === "string"
            ? body.message
            : FAILED,
        );
      }
      setState("sent");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : FAILED);
      setState("failed");
    }
  }

  return (
    <div className={styles.page}>
      <main className={styles.app}>
        <a className={styles.brand} href="/">
          <BrandMark size={36} />
          家系ラーメンを探す
        </a>
        <h1 className={styles.title}>ご意見・ご要望</h1>
        {state === "sent" ? (
          <div className={styles.done}>
            <p role="status">{FEEDBACK_ACCEPTED}</p>
            <a className={styles.primary} href={page ?? "/"}>
              {page ? "元のページへ戻る" : "トップへ戻る"}
            </a>
          </div>
        ) : (
          <form className={styles.form} onSubmit={(event) => void submit(event)}>
            <p className={styles.lead}>{LEAD}</p>
            <p className={styles.note}>{PRIVATE}</p>
            <fieldset className={styles.kinds} disabled={state === "sending"}>
              <legend>種類</legend>
              <div className={styles.kindRow}>
                {FEEDBACK_KINDS.map((k, i) => (
                  <label key={k.value} className={styles.kind}>
                    <input
                      type="radio"
                      name="kind"
                      value={k.value}
                      required
                      defaultChecked={i === 0}
                    />
                    {k.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className={styles.field} htmlFor={`${id}-body`}>
              内容
              <textarea
                className={styles.textarea}
                id={`${id}-body`}
                name="body"
                required
                rows={6}
                maxLength={FEEDBACK_MAX}
                aria-describedby={`${id}-count`}
                disabled={state === "sending"}
                onChange={(event) => setLength(event.currentTarget.value.length)}
              />
            </label>
            <p className={styles.count} id={`${id}-count`}>
              {length} / {FEEDBACK_MAX} 字
            </p>
            {page && <p className={styles.note}>{PAGE_NOTE}</p>}
            <button type="submit" className={styles.primary} disabled={state === "sending"}>
              {state === "sending" ? "送信中…" : "送る"}
            </button>
            {state === "failed" && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
          </form>
        )}
      </main>
      <LegalLinks />
      <TabBar />
    </div>
  );
}
