/**
 * `npm run feedback` の引数から SQL を作る（#449）。**自由記述は SQL に入れない。** 入れるのは形を
 * 確かめた ID・issue 番号・日時だけ。
 */
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const select = "SELECT id, kind, body, page, received_at, status, issue, handled_at FROM feedback";
/*
 * ponytail: 100 件で切る。サイト全体で 1 日 100 件までなので、週 1 回の未処理はほぼ収まる。
 * 収まらなければ処理済みにしてから読み直す。すべてを古い順に読みたくなったら、報告と同じカーソルを足す。
 */
export const LIST_LIMIT = 100;
export const USAGE =
  "使い方: npm run feedback -- list [--all] | npm run feedback -- done <ID> [issue 番号]";

export function feedbackQuery(args: string[], now = new Date()): string {
  const [action, ...rest] = args;
  if (action === "list" && rest.length === 0)
    return `${select} WHERE status = 'open' ORDER BY received_at, id LIMIT ${LIST_LIMIT}`;
  if (action === "list" && rest.length === 1 && rest[0] === "--all")
    return `${select} ORDER BY received_at DESC, id LIMIT ${LIST_LIMIT}`;
  if (action === "done" && rest.length >= 1 && rest.length <= 2 && uuid.test(rest[0])) {
    const issue = rest[1];
    if (issue !== undefined && !/^[1-9]\d{0,6}$/.test(issue)) throw new Error(USAGE);
    return `UPDATE feedback SET status = 'done', issue = ${issue ?? "NULL"}, handled_at = '${now.toISOString()}' WHERE id = '${rest[0]}' RETURNING id, status, issue, handled_at`;
  }
  throw new Error(USAGE);
}
