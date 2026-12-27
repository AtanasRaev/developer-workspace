// Keep emoji sequences intact. Escape other format characters for display only.
const format =
  /\u{1f3f4}[\u{e0020}-\u{e007e}]+\u{e007f}|\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?\u200d(?=\p{Extended_Pictographic})|\p{Cf}/gu;

export function visible(value: string) {
  return value.replace(format, (match) =>
    (match.length > 1 && match.endsWith("\u200d")) || match.startsWith("\u{1f3f4}")
      ? match
      : "\\u{" + match.codePointAt(0)!.toString(16).toUpperCase() + "}",
  );
}
