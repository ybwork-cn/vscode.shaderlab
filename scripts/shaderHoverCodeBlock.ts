/** 使用专用语言 ID，让悬浮片段走独立的 TextMate 语法。 */
export const shaderHoverCodeBlock = (code: string): string => '```shaderlab-hover\n' + code + '\n```';
