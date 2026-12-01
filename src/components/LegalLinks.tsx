import { LEGAL_LINKS } from "../utils/legal-links";

/** Web の各画面の下に置く、規約とご意見・ご要望へのリンク（#198・#449）。会話の中（MCP）には出さない。 */
export function LegalLinks() {
  return (
    <nav className="legal-links" aria-label="このサイトについて">
      {LEGAL_LINKS.map((l) => (
        <a key={l.href} href={l.href}>
          {l.label}
        </a>
      ))}
    </nav>
  );
}
