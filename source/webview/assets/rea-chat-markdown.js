// Original Markdown/renderer stays authoritative. This narrowly fills the
// CJK punctuation delimiter gap without rewriting stored text or code fences.
export const chatMarkdownExtension = {
  extensions: [{ name: "strong", level: "inline", start(source) { return source.indexOf("**"); },
    tokenizer(source) {
      const match = /^\*\*([^*\n]+)\*\*/.exec(source);
      if (!match || !/[\p{Script=Han}]/u.test(match[1])) return;
      return { type: "strong", raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) };
    },
  }],
};
