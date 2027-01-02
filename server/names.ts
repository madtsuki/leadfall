import { DataSet, englishDataset, englishRecommendedTransformers, pattern, RegExpMatcher } from 'obscenity';

/**
 * Names other players will read. The library knows English profanity, and sees through look-alike letters, numbers for
 * letters and repeats. It leaves hate symbols out, so those are added here.
 */
const words = new DataSet<{ originalWord: string }>().addAll(englishDataset);
for (const p of [
  pattern`hitler`,
  pattern`nazi`,
  pattern`|heil|`,
  pattern`|rapist`,
  pattern`|pedo`,
  pattern`paedo`,
  pattern`molest`,
  pattern`|isis|`,
])
  words.addPhrase(b => b.addPattern(p));
// Real names that only look like something else.
for (const fine of ['dickson', 'dickens', 'dickinson', 'mishit', 'nazir', 'nazim', 'ignazio'])
  words.addPhrase(b => b.addWhitelistedTerm(fine));
const matcher = new RegExpMatcher({ ...words.build(), ...englishRecommendedTransformers });

/** What somebody wrote in the chat, with offensive words starred out. */
export function mild(text: string) {
  if (decent(text)) return text;
  const out = text
    .split(' ')
    .map(w => (decent(w) ? w : '*'.repeat(w.length)))
    .join(' ');
  // Spread over several words, no single one is to blame.
  return decent(out) ? out : '***';
}

export function decent(name: string) {
  // Repeated letters are folded together by the library, so this one needs its own check.
  if (/(?<!\p{L})k[^\p{L}\p{N}]*k[^\p{L}\p{N}]*k(?!\p{L})/iu.test(name)) return false;
  if (/(?<!\d)14[^\p{L}\p{N}]*88(?!\d)/u.test(name)) return false;
  // Spelled out with gaps, such as "b a d": only when it really is single letters, or innocent neighbours would join up.
  const spelled = name.replace(
    /(?<=(?:^|[^\p{L}\p{N}])[\p{L}\p{N}])[^\p{L}\p{N}]+(?=[\p{L}\p{N}](?:[^\p{L}\p{N}]|$))/gu,
    '',
  );
  return !matcher.hasMatch(name) && !matcher.hasMatch(spelled);
}
