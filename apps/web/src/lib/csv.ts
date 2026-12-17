/** Quotes a text cell and prevents spreadsheets from treating it as a formula. */
export function csvTextCell(value: string): string {
  const startsWithTrigger = /^[\s\p{Cc}\p{Cf}]*[=+@＝＋－＠\t\r\n-]/u.test(value);
  const text = startsWithTrigger ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}
