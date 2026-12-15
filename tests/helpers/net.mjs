// 本机起 HTTP 服务的小工具，全仓一份。
import { createServer } from 'node:http';

export async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, port, base: `http://127.0.0.1:${port}` };
}

export async function freePort() {
  const { server, port } = await listen(() => {});
  await new Promise(resolve => server.close(resolve));
  return port;
}
