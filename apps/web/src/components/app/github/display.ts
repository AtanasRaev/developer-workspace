function escapeCharacter(character: string) {
  return "\\u{" + character.codePointAt(0)!.toString(16).toUpperCase() + "}";
}

// Branches identify exact Git refs. Even a joiner in an emoji can distinguish two refs.
export function visibleBranch(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replace(/[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}\p{Z}\u2800]/gu, escapeCharacter);
}

// In descriptive text keep emoji presentation, joined pictographs and tag flags together.
const format =
  /(\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}|(?<=\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?)\u200d(?=\p{Extended_Pictographic})|\p{Emoji}[\ufe0e\ufe0f])|[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;

export function visible(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replace(format, (match, emoji) => emoji ?? escapeCharacter(match));
}
