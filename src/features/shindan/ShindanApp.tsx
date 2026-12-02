import { TabBar } from "../../components/TabBar";
import { LegalLinks } from "../../components/LegalLinks";
import { useEffect, useState } from "react";
import { BrandMark } from "../../components/BrandMark";
import { shareLinks } from "../../utils/share";
import { type Answer, rarity, shareUrl } from "../../utils/shindan";
import {
  ALL_TYPES,
  type AnyType,
  type Edition,
  isAnyTypeKey,
  pickEdition,
} from "../../utils/shindan-editions";
import { afterPaint, isMuted, prepareWhenIdle, setMuted, sound, unlock } from "../../lib/sound";
import { Card } from "./components/Card";
import { Face } from "./components/Face";
import styles from "./styles/shindan.module.css";

const focusHeading = (el: HTMLHeadingElement | null) => el?.focus();
const VERDICT_NOTE = "押すと、ひと言を書く画面へ。サインインは不要です。";
const verdictUrl = (key: string, verdict: "hit" | "miss") =>
  `/feedback/?${new URLSearchParams({ from: "shindan", type: key, verdict })}`;

/** シェアされた URL（/shindan/<タイプ>/）から来たら、その友達のタイプ。URL に入るのはタイプだけ。 */
function friendFromUrl(): AnyType | null {
  const key = /^\/shindan\/([a-z]+)\/?$/.exec(window.location.pathname)?.[1];
  return key && isAnyTypeKey(key) ? ALL_TYPES[key] : null;
}

/**
 * 家系タイプ診断（#167）。6 問を 1 タップずつ答え、最後に結果のカードが出てくる。
 * タイプは麺・味・油の 3 問で決まり、ライス・卓上・スープは流儀として添える。
 * 回答は送らず、残さない。シェアされた URL から来ても 1 問目から始まり、最後に 2 人のカードが並ぶ。
 */
export function ShindanApp() {
  const [answers, setAnswers] = useState<Answer[]>([]);
  const [friend] = useState(friendFromUrl);
  // 使う版は開いたときに 1 度だけ決める（#410。混ぜるときも、答えている途中で変わらない）。
  const [edition] = useState(pickEdition);
  const QUESTIONS = edition.questions;
  // 開いた直後だけは焦点を動かさない。答えた・戻った・やり直した後は、出た問いの見出しへ移す。
  const [moved, setMoved] = useState(false);
  // 音の仕組みは手が空いたときに先に作る。最初の回答を重くしない（#214）。
  useEffect(prepareWhenIdle, []);
  const go = (next: Answer[]) => {
    // 音は最初の操作から鳴らせる（ブラウザは操作の前の音を止める。再開は操作の中で直接）。
    unlock();
    // 答えたら、家系マッチの払う音をさらに小さく。鳴らすのは画面を描いた後（#214）。
    if (next.length > answers.length) afterPaint(() => void sound.swipe("want", 0.25));
    setMoved(true);
    setAnswers(next);
  };
  const step = answers.length;
  return (
    <div className={styles.page}>
      <main className={styles.app}>
        <div className={styles.head}>
          <a className={styles.brand} href="/">
            <BrandMark size={36} />
            家系ラーメンを探す
          </a>
          <MuteButton />
        </div>
        <h1 className={styles.title}>家系タイプ診断</h1>
        {step === 0 && friend && (
          <p className={styles.lead}>
            友達は「{friend.name}」でした。あなたも {QUESTIONS.length} 問に答えると、2
            人のカードが並びます。
          </p>
        )}
        {step < QUESTIONS.length ? (
          <Question
            questions={QUESTIONS}
            step={step}
            focus={moved}
            onAnswer={(a) => go([...answers, a])}
            onBack={() => go(answers.slice(0, -1))}
          />
        ) : (
          <Result edition={edition} answers={answers} friend={friend} onRetry={() => go([])} />
        )}
      </main>
      <LegalLinks />
      <TabBar current="shindan" />
    </div>
  );
}

function Question({
  questions: QUESTIONS,
  step,
  focus,
  onAnswer,
  onBack,
}: {
  questions: Edition["questions"];
  step: number;
  focus: boolean;
  onAnswer(a: Answer): void;
  onBack(): void;
}) {
  const q = QUESTIONS[step];
  return (
    <>
      <div
        className={styles.progress}
        role="progressbar"
        aria-label="進み具合"
        aria-valuemin={0}
        aria-valuemax={QUESTIONS.length}
        aria-valuenow={step}
      >
        {QUESTIONS.map((item, i) => (
          <span key={item.title} data-done={i < step || undefined} />
        ))}
      </div>
      {/* 問いごとに作り直し、横から滑って入れる。 */}
      <section key={step} className={styles.question} aria-labelledby="q-title">
        <p className={styles.count}>
          {step + 1} / {QUESTIONS.length}
        </p>
        <h2 id="q-title" tabIndex={-1} ref={focus ? focusHeading : undefined}>
          {q.title}
        </h2>
        {q.note && <p className={styles.count}>{q.note}</p>}
        <div className={styles.options}>
          {(q.mildFirst ? ([2, 1, 0] as const) : ([0, 1, 2] as const)).map((answer) => (
            <button
              key={q.options[answer]}
              type="button"
              className={styles.option}
              onClick={() => onAnswer(answer)}
            >
              {q.options[answer]}
            </button>
          ))}
        </div>
        {step > 0 && (
          <button type="button" className={styles.back} onClick={onBack}>
            ひとつ戻る
          </button>
        )}
      </section>
    </>
  );
}

/** 2 人の関係の一言。相方どうしなら相方の理由、同じタイプならそう言う。 */
function pairLine(me: AnyType, friend: AnyType): string | null {
  if (me.key === friend.key) return "同じタイプ。注文を言う前から、話が通じる二人。";
  if (me.partner === friend.key) return `相方どうし。${me.partnerWhy}`;
  if (friend.partner === me.key) return `相方どうし。${friend.partnerWhy}`;
  return null;
}

function Compare({ me, friend }: { me: AnyType; friend: AnyType }) {
  const line = pairLine(me, friend);
  return (
    <section className={styles.compare} aria-labelledby="c-title">
      <h2 id="c-title">友達と比べる</h2>
      <div className={styles.pair}>
        <div>
          <p className={styles.who}>友達</p>
          <Card type={friend} small />
        </div>
        <div>
          <p className={styles.who}>あなた</p>
          <Card type={me} small />
        </div>
      </div>
      {line && <p className={styles.pairLine}>{line}</p>}
    </section>
  );
}

function Result({
  edition,
  answers,
  friend,
  onRetry,
}: {
  edition: Edition;
  answers: Answer[];
  friend: AnyType | null;
  onRetry(): void;
}) {
  const type = edition.typeFor(answers);
  const spell = edition.spell(answers);
  const url = shareUrl(type.key);
  const text = edition.shareText(type, spell);
  const { threads, x } = shareLinks(text, url);
  const partner = ALL_TYPES[type.partner];
  const level = rarity(type);
  // 結果の音。全員: 食券が出るときに家系マッチの発券の「ゴトッ」。激レア: 取り出し口が光るのと同時に
  // 家系マッチのレア札と同じ低い和音。レア: 銀の光が横切るのに合わせて短く柔らかい音。
  // 時刻は shindan.module.css のカードの出る遅れ・銀の光の遅れに合わせる。高い音は出さない（1.4kHz のローパス）。
  useEffect(() => {
    const issue = window.setTimeout(
      () => sound.issue(),
      level === "激レア" ? 650 : level === "レア" ? 250 : 0,
    );
    const accent = window.setTimeout(
      () => {
        if (level === "激レア") sound.rare();
        else if (level === "レア") sound.shimmer();
      },
      level === "激レア" ? 0 : 1000,
    );
    return () => {
      window.clearTimeout(issue);
      window.clearTimeout(accent);
    };
  }, [level]);
  return (
    <section className={styles.result} aria-labelledby="r-title">
      {/* 券売機の取り出し口から、結果のカードが出てくる。 */}
      <div className={styles.slot} data-rarity={level} aria-hidden="true" />
      <div className={styles.ticketWrap}>
        <Card type={type} spell={spell} headingId="r-title" />
      </div>
      {friend && <Compare me={type} friend={friend} />}
      <div className={styles.block}>
        <h3>このタイプのあるある</h3>
        <ul className={styles.aruaru}>
          {type.aruaru.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      </div>
      <div className={styles.block}>
        <h3>相方</h3>
        <div className={styles.partner}>
          <span className={styles.partnerFace}>
            <Face type={partner} size={72} />
          </span>
          <p>
            <strong>{partner.name}</strong>
            <br />
            {type.partnerWhy}
          </p>
        </div>
      </div>
      <div className={styles.block}>
        <h3>流儀</h3>
        <ul className={styles.chips}>
          {edition.styleWords(answers).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </div>
      {/* 卓上の豆知識は 1 版だけ（2 版の文言には無い。#410）。 */}
      {edition.tableTip && (
        <div className={styles.block}>
          <h3>卓上の調味料</h3>
          <p>{edition.tableTip(answers)}</p>
        </div>
      )}
      <p className={styles.note}>{edition.words.note}</p>
      <a className={styles.primary} href="/match/">
        近くの家系を探す
      </a>
      <div className={styles.row}>
        <a className={styles.btn} href={x} target="_blank" rel="noopener noreferrer">
          X でシェア
        </a>
        <a className={styles.btn} href={threads} target="_blank" rel="noopener noreferrer">
          Threads でシェア
        </a>
      </div>
      <button type="button" className={styles.back} onClick={onRetry}>
        もう一度診断する
      </button>
      {/*
       * 結果への声（#449、デザイナーの案）。押すとひと言を書く画面へ移るだけで、ここでは何も送らない。
       * URL に入れるのはタイプと当たり外れだけ（回答は入れない）。
       */}
      <section className={styles.verdict} aria-labelledby={`${type.key}-verdict`}>
        <h3 id={`${type.key}-verdict`}>この結果、当たってた？</h3>
        <div className={styles.verdictRow}>
          <a className={styles.verdictBtn} href={verdictUrl(type.key, "hit")}>
            当たってた
          </a>
          <a className={styles.verdictBtn} href={verdictUrl(type.key, "miss")}>
            ちょっと違う
          </a>
        </div>
        <p className={styles.verdictNote}>{VERDICT_NOTE}</p>
      </section>
    </section>
  );
}

/** 音を消す（家系マッチと同じ設定。この端末に残る）。 */
function MuteButton() {
  const [muted, setMutedState] = useState(isMuted);
  return (
    <button
      type="button"
      className={styles.mute}
      aria-pressed={muted}
      aria-label={muted ? "音を出す" : "音を消す"}
      onClick={() => {
        setMuted(!muted);
        setMutedState(!muted);
      }}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
        {muted ? (
          <path d="M16 9l6 6M22 9l-6 6" />
        ) : (
          <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
        )}
      </svg>
    </button>
  );
}
