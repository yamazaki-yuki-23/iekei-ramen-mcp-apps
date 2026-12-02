import { LEGAL_LINKS } from "../utils/legal-links";

/** Web の各画面の下に置く、規約とご意見・ご要望へのリンク（#198・#449）。会話の中（MCP）には出さない。 */
export function LegalLinks() {
  return (
    <nav className="legal-links" aria-label="このサイトについて">
      {/* いま開いているページへのリンクは出さない（/feedback/ の下に自分へのリンクが出ていた。#449）。 */}
      {LEGAL_LINKS.filter((l) => l.href !== window.location.pathname).map((l) => (
        <a key={l.href} href={l.href}>
          {l.label}
        </a>
      ))}
    </nav>
  );
}
