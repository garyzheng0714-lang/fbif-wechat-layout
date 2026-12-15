import assert from 'node:assert/strict';

// 从源码里切出一个函数的完整文本。signature 给函数名时找 `function 名`，
// 给 `async function 名(` 这类整段开头时按原样找。函数体从签名后第一个 `) {` 起算，
// 默认参数里的 `{}` 不会被当成函数体。
export function extractFunction(source, signature) {
  const needle = /^(async\s+)?function\s/.test(signature) ? signature : `function ${signature}`;
  const start = source.indexOf(needle);
  assert.notEqual(start, -1, `${signature} should exist`);
  const signatureEnd = source.indexOf(') {', start);
  assert.notEqual(signatureEnd, -1, `${signature} signature should be complete`);
  let depth = 0;
  for (let i = signatureEnd + 2; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    if (depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`${signature} function body should be complete`);
}
