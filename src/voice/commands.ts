/**
 * Short spoken requests the bot handles itself, without asking the language model.
 * Patterns are deliberately strict (whole short utterance), so normal sentences
 * like "I walk slower than my brother" never trigger them.
 */
export type VoiceCommand = "repeat" | "slower" | "normal-speed" | "stop-quiz";

const clean = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z' ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// Optional politeness around a request: "sorry, could you ... please?"
const PRE = String.raw`^(?:(?:sorry|excuse me|um|uh|oh|ok|okay|hey|teacher|tutor)\s+)*(?:(?:can|could|would|will) (?:you|we)\s+|let'?s\s+|i (?:want|would like|'d like) to\s+)?(?:please\s+)?`;
const POST = String.raw`(?:\s+(?:please|again|for me|a bit|a little|a little bit|more|thanks|thank you))*$`;
const re = (core: string) => new RegExp(PRE + core + POST);

const PATTERNS: [VoiceCommand, RegExp[]][] = [
  [
    "stop-quiz",
    [
      re(String.raw`(?:stop|end|finish|quit|cancel)(?: the| this)? (?:quiz|test|level test|drill|practice|exercise|shadowing)`),
      re(String.raw`no more (?:quiz(?:zes)?|questions|exercises?)`),
    ],
  ],
  [
    "slower",
    [
      re(String.raw`(?:speak|talk|say (?:it|that)|go|say it)?\s*(?:more )?(?:slower|slowly|more slowly)`),
      re(String.raw`(?:you(?:'re| are)? (?:speaking |talking )?)?too fast`),
      re(String.raw`slow down`),
    ],
  ],
  [
    "normal-speed",
    [
      re(String.raw`(?:speak|talk|go)?\s*(?:at )?(?:normal|normally|faster|regular) ?(?:speed|pace)?`),
      re(String.raw`(?:you can )?speak (?:normally|faster|at normal speed)`),
    ],
  ],
  [
    "repeat",
    [
      re(String.raw`(?:say|repeat) (?:that|it|this|what you said)(?: again)?`),
      re(String.raw`repeat`),
      re(String.raw`(?:i beg your )?pardon`),
      re(String.raw`sorry`),
      re(String.raw`what did you (?:just )?say`),
      re(String.raw`(?:once )?(?:one more time|again)`),
      re(String.raw`i didn'?t (?:catch|hear|understand) (?:that|it|you)`),
    ],
  ],
];

export function matchVoiceCommand(text: string): VoiceCommand | null {
  const t = clean(text);
  if (!t || t.split(" ").length > 12) return null;
  for (const [command, patterns] of PATTERNS) {
    if (patterns.some((p) => p.test(t))) return command;
  }
  return null;
}
