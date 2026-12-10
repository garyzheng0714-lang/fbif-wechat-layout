/** 把类名拼起来，假值跳过。 */
export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')
