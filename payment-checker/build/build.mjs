// Build the Windows program: dist/AxdrelPaymentChecker.exe
//
//   node build/build.mjs            bundle + Windows .exe
//   node build/build.mjs --bundle   only the bundle (dist/payment-checker.cjs, run with `node`)
//   node build/build.mjs --icon     also set the Axdrel icon and version info on the .exe
//
// The .exe is Node.js's own node.exe with the program inside it (Node "single
// executable application"). Everything is offline: pdf.js, the screens and
// the code are all inside the one file.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.mkdirSync(dist, { recursive: true });

const NODE_VERSION = process.version; // the blob must be made by the same Node version as the .exe
const bundle = path.join(dist, 'payment-checker.cjs');

await build({
  entryPoints: [path.join(root, 'src/app/main.js')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  loader: { '.html': 'text' },
  banner: { js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;' },
  define: { 'import.meta.url': '__importMetaUrl' },
  legalComments: 'none',
  logLevel: 'warning',
});
console.log(`Bundle: ${path.relative(root, bundle)} (${(fs.statSync(bundle).size / 1e6).toFixed(1)} MB)`);
if (process.argv.includes('--bundle')) process.exit(0);

// 1. Windows node.exe of the same version, checked against nodejs.org's published SHA-256.
const cache = path.join(root, 'build', '.cache');
fs.mkdirSync(cache, { recursive: true });
const nodeExe = path.join(cache, `node-${NODE_VERSION}-win-x64.exe`);
if (!fs.existsSync(nodeExe)) {
  console.log(`Downloading node.exe ${NODE_VERSION} (win-x64)…`);
  const bin = Buffer.from(await (await fetch(`https://nodejs.org/dist/${NODE_VERSION}/win-x64/node.exe`)).arrayBuffer());
  const sums = await (await fetch(`https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt`)).text();
  const want = sums.split('\n').find(l => l.endsWith(' win-x64/node.exe'))?.split(/\s+/)[0];
  const got = crypto.createHash('sha256').update(bin).digest('hex');
  if (!want || want !== got) throw new Error(`node.exe checksum mismatch (${got} vs ${want})`);
  fs.writeFileSync(nodeExe, bin);
}

// 2. Program blob.
const blob = path.join(dist, 'sea-prep.blob');
const seaConfig = path.join(dist, 'sea-config.json');
fs.writeFileSync(seaConfig, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false }));
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });

// 3. Copy node.exe without its signature (it would no longer match), then put the program inside.
const out = path.join(dist, 'AxdrelPaymentChecker.exe');
fs.writeFileSync(out, stripSignature(fs.readFileSync(nodeExe)));
execFileSync(process.execPath, [path.join(root, 'node_modules/postject/dist/cli.js'), out, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--overwrite'], { stdio: 'inherit' });

// 4. Optional (--icon): Axdrel icon and version info. Off by default until it has been tried on a
//    Windows PC: it rewrites the .exe's resource section, the plain build follows Node's documented steps.
if (process.argv.includes('--icon')) {
const ResEdit = await import('resedit');
const exeFile = ResEdit.NtExecutable.from(fs.readFileSync(out), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exeFile);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(root, 'build', 'icon.ico')));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const iconGroupId = groups[0]?.id ?? 1;
const lang = groups[0]?.lang ?? 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, iconGroupId, lang, ico.icons.map(i => i.data));
const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const [major, minor, patch] = pkg.version.split('.').map(Number);
vi.setFileVersion(major, minor, patch, 0, 1033);
vi.setProductVersion(major, minor, patch, 0, 1033);
vi.setStringValues({ lang: 1033, codepage: 1200 }, {
  FileDescription: 'Axdrel Payment Checker',
  ProductName: 'Axdrel Payment Checker',
  CompanyName: 'Axdrel',
  OriginalFilename: 'AxdrelPaymentChecker.exe',
  InternalName: 'AxdrelPaymentChecker',
  LegalCopyright: '',
  FileVersion: pkg.version,
  ProductVersion: pkg.version,
});
vi.outputToResourceEntries(res.entries);
res.outputResource(exeFile);
fs.writeFileSync(out, Buffer.from(exeFile.generate()));
}
verifyExe(out, fs.readFileSync(blob));
fs.rmSync(blob); fs.rmSync(seaConfig);
const sha = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
console.log(`Program: ${path.relative(root, out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)\nSHA-256: ${sha}`);

// Remove the Authenticode certificate table of a PE file (it would no longer match after our changes).
function stripSignature(buf) {
  const pe = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(pe) !== 0x00004550) throw new Error('Not a PE file');
  const opt = pe + 24;
  const magic = buf.readUInt16LE(opt);
  const dirs = opt + (magic === 0x20b ? 112 : 96);
  const secDir = dirs + 4 * 8;
  const off = buf.readUInt32LE(secDir);
  const size = buf.readUInt32LE(secDir + 4);
  if (!off || !size) return buf;
  const copy = Buffer.from(buf);
  copy.writeUInt32LE(0, secDir); copy.writeUInt32LE(0, secDir + 4);
  return off + size === copy.length ? copy.subarray(0, off) : copy;
}

// Check the finished .exe: the program is inside, byte for byte, and switched on.
function verifyExe(file, blobBytes) {
  const exe = fs.readFileSync(file);
  if (exe.indexOf(blobBytes) === -1) throw new Error('The program blob is not inside the .exe');
  const fuse = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1');
  if (exe.indexOf(fuse) === -1) throw new Error('The program switch (SEA fuse) is not set');
  const ResEditCheck = exe.readUInt16LE(0) === 0x5a4d;
  if (!ResEditCheck) throw new Error('Not a Windows program');
  console.log('Verified: program inside the .exe and switched on.');
}
