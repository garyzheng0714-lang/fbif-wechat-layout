// 测试里等异步的几样小工具，全仓一份。

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export function tick(ms = 0) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 等微任务和 setTimeout(0) 都跑完：被测代码里 await 链较长，多转几轮。
export async function flush(rounds = 5) {
  for (let i = 0; i < rounds; i++) await tick(0);
}

// 等到 check() 为真（最多 timeout 毫秒）：被测代码里有 setTimeout 的步骤用它等，不猜要等多久。
export async function waitFor(check, { timeout = 3000, message = '等待超时' } = {}) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error(message);
    await tick(5);
  }
}
