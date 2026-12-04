/**
 * Say one sentence on the house's speakers, from the shell.
 *
 *   bun server/announce-cli.ts "Dinner is ready"
 *
 * The same path the wall's route uses: BURROW_ANNOUNCE_ENTITY names the text
 * entity the household's own automation speaks.
 */
import { announce, MAX_ANNOUNCE_CHARS } from './announce.ts';

const text = process.argv.slice(2).join(' ').trim();
if (!text) {
  console.error(`usage: bun server/announce-cli.ts "one sentence" (up to ${MAX_ANNOUNCE_CHARS} characters)`);
  process.exit(2);
}

try {
  await announce(text);
  console.log('said');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'the house did not answer');
  process.exit(1);
}
