// Build the desktop program: dist-desktop/AxdrelPaymentChecker.exe
// One file that opens in its own window (Electron), no command window, no browser.
//
//   node build/build-desktop.mjs            Windows .exe
//   node build/build-desktop.mjs --bundle   only app-build/ (run on this PC with: npx electron app-build)
import { build as esbuild } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;
const appDir = path.join(root, 'app-build');
fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });

const common = {
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'],
  legalComments: 'none', logLevel: 'warning',
  banner: { js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { 'import.meta.url': '__importMetaUrl' },
};
await esbuild({ ...common, entryPoints: [path.join(root, 'src/desktop/main.js')], outfile: path.join(appDir, 'main.cjs'), loader: { '.html': 'text', '.png': 'base64' } });
await esbuild({ ...common, banner: {}, define: {}, entryPoints: [path.join(root, 'src/desktop/preload.js')], outfile: path.join(appDir, 'preload.cjs') });
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
  name: 'axdrel-payment-checker', productName: 'Axdrel Payment Checker', version: pkg.version,
  description: 'Axdrel Payment Checker', author: 'Axdrel', main: 'main.cjs', license: 'UNLICENSED',
}, null, 2));
console.log(`App bundle: app-build/ (main.cjs ${(fs.statSync(path.join(appDir, 'main.cjs')).size / 1e6).toFixed(1)} MB)`);
if (process.argv.includes('--bundle')) process.exit(0);

const { build, Platform, Arch } = await import('electron-builder');
const out = await build({
  targets: Platform.WINDOWS.createTarget('portable', Arch.x64),
  projectDir: root,
  config: {
    appId: 'com.axdrel.paymentchecker',
    productName: 'Axdrel Payment Checker',
    copyright: 'Axdrel',
    electronVersion,
    npmRebuild: false,
    asar: true,
    compression: 'maximum',
    directories: { app: appDir, output: path.join(root, 'dist-desktop'), buildResources: path.join(root, 'build') },
    files: ['main.cjs', 'preload.cjs', 'package.json', '!**/node_modules/**'],
    win: { icon: path.join(root, 'build/icon.ico'), signExecutable: false },
    portable: { artifactName: 'AxdrelPaymentChecker.exe', unpackDirName: 'AxdrelPaymentChecker' },
  },
});
console.log(out.join('\n'));
