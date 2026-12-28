/** 把 web/src/ 的面板源码打包成宿主加载的单个预构建文件 web/client.js。 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [join(root, 'web', 'src', 'index.js')],
  outfile: join(root, 'web', 'client.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  charset: 'utf8',
  legalComments: 'none',
  banner: { js: '/** Concierge 面板（预构建产物；源码在 web/src/，改完运行 npm run build:client） */' },
});
