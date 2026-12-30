// Frozen verbatim from main a1e1f8ef1d83d49343c269a65beda3a95e117069:
// server/restore-drill.ts parsePeople. Only the export keyword/imports are added.
// Keeps the rollback test runnable in shallow CI checkouts.
import { normalizeLine, TextNormalization } from '../../server/lib/text.ts';

/** The `## Heading` / body sections an export markdown file is written in. */
function parseSections(markdown: string): { heading: string; body: string }[] {
  return markdown
    .split(/^## /m)
    .slice(1)
    .map((part) => {
      const nl = part.indexOf('\n');
      return { heading: part.slice(0, nl).trim(), body: part.slice(nl).trim() };
    })
    .filter((s) => s.heading && s.body);
}
import type { Role } from '../../server/auth.ts';

export function parsePeople(md: string, normalization: TextNormalization) {
  const heading = /^(## )([\s\S]*?)(?=\n\n- role:)/gm;
  const originals = new Map<string, string[]>();
  for (const match of md.matchAll(heading)) {
    const name = match[2].trim();
    const key = normalizeLine(name).trim();
    originals.set(key, [...(originals.get(key) ?? []), name]);
  }
  md = normalization.headings(md, heading, 'people');
  return parseSections(md).map((s) => {
    const field = (k: string) => s.body.match(new RegExp(`^- ${k}: (.+)$`, 'm'))?.[1]?.trim() ?? null;
    const encodedBlurb = field('blurb');
    let blurb = s.body.match(/^- (?!(?:role|username|birthday|standing|access|disabled): )(.+)$/m)?.[1] ?? null;
    if (encodedBlurb !== null) {
      // Before the JSON field existed, "blurb: ..." could itself be bare prose.
      try {
        const parsed: unknown = JSON.parse(encodedBlurb);
        if (typeof parsed === 'string') blurb = parsed;
      } catch { /* Keep the legacy bare line. */ }
    }
    const birthday = field('birthday');
    const access = field('access');
    return {
      name: s.heading,
      originalName: originals.get(s.heading)?.shift() ?? s.heading,
      blurb,
      role: (field('standing') === 'guest' ? 'guest' : field('role') ?? 'member') as Role,
      username: field('username'),
      birthday: birthday === '—' ? null : birthday,
      disabled_at: field('disabled'),
      grants:
        !access || access === '—'
          ? []
          : access.split(',').map((moduleId) => moduleId.trim()).filter(Boolean),
    };
  });
}

