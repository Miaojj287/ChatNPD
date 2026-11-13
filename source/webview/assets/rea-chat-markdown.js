// Original Markdown/renderer stays authoritative. This narrowly fills the
// CJK punctuation delimiter gap without rewriting stored text or code fences.
export const chatMarkdownExtension = {
  extensions: [{ name: "strong", level: "inline", start(source) { return source.indexOf("**"); },
    tokenizer(source) {
      const match = /^\*\*([^*\n]+)\*\*/.exec(source);
      if (!match || !/[\p{Script=Han}]/u.test(match[1])) return;
      return { type: "strong", raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) };
    },
  },
  // Local file links/images whose absolute path contains spaces (macOS
  // "Application Support") are not CommonMark link destinations unless
  // wrapped in <>. Models write them bare, so read them as the same link and
  // image tokens the original renderer already turns into file references,
  // inline images and the original media players.
  { name: "chatnpdLocalPathLink", level: "inline", start(source) { const i = source.search(/!?\[[^\]\n]*\]\(\s*\/[^)\n]* /); return i < 0 ? undefined : i; },
    tokenizer(source) {
      const match = /^(!?)\[([^\]\n]*)\]\(\s*(\/[^()\n<>]* [^()\n<>]*?)\s*\)/.exec(source);
      if (!match) return;
      const href = match[3];
      if (match[1]) return { type: "image", raw: match[0], href, title: null, text: match[2] };
      return { type: "link", raw: match[0], href, title: null, text: match[2], tokens: this.lexer.inlineTokens(match[2]) };
    },
  }],
};
