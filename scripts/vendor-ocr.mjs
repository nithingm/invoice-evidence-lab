import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run from any directory with Node.js 22+ and tar on PATH.
const vendor = fileURLToPath(new URL('../web/vendor/', import.meta.url));
const packages = [
  {
    name: 'pdfjs-dist', version: '6.5.438', directory: 'pdfjs',
    sha512: 'vg8Pw1x+AFKy4AMDvhuWl5cOYV8d698UoEANoFFhc79hqXDnZQqnOXoxw3HG907WHOg1JYOvLhP756boddFxpA==',
    files: [
      'LICENSE',
      ['legacy/build/pdf.min.mjs', 'pdf.min.mjs'],
      ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
    ],
    trees: ['cmaps', 'iccs', 'standard_fonts', 'wasm'],
  },
  {
    name: 'tesseract.js', version: '7.0.0', directory: 'tesseract',
    sha512: 'exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==',
    files: [
      ['LICENSE.md', 'LICENSE-tesseract.js.md'],
      ['dist/tesseract.esm.min.js', 'tesseract.esm.min.js'],
      ['dist/tesseract.min.js.LICENSE.txt', 'LICENSE-tesseract-bundle.txt'],
      ['dist/worker.min.js', 'worker.min.js'],
      ['dist/worker.min.js.LICENSE.txt', 'worker.min.js.LICENSE.txt'],
    ],
  },
  {
    name: 'tesseract.js-core', version: '7.0.0', directory: 'tesseract',
    sha512: 'WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==',
    files: [
      ['LICENSE', 'LICENSE-tesseract.js-core'],
      'tesseract-core-lstm.js',
      'tesseract-core-lstm.wasm',
    ],
  },
  {
    name: '@tesseract.js-data/eng', version: '1.0.0', directory: 'tesseract',
    sha512: 'mbTumm6KQPUHyzTPQaF3ObXYnx0SqqfV2nabqFVQBwD6Kl7PhGSLSzOlfFTWy0P3BjghaSKA2W9GB19Jk+ZcTg==',
    files: [['4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz']],
  },
];

// English model and native libraries linked into tesseract.js-core's WASM.
// The core dependency revisions come from its registry release's gitHead.
const licenses = [
  [
    'LICENSE-eng',
    'https://raw.githubusercontent.com/naptha/tessdata/806cd9adc8c6e8abc11c782db1818c990576bebc/LICENSE',
    'dc6b68d13b8cf959644b935f1192b02c71aa7a5cf653bd43b4480fa89eec8d4d3f16a2278ec8c3b40ab1fdb233b3173a78fd83590d6f739e0c9e8ff56c282557',
  ],
  [
    'LICENSE-giflib',
    'https://raw.githubusercontent.com/mirrorer/giflib/fa37672085ce4b3d62c51627ab3c8cf2dda8009a/COPYING',
    'a6e5051be145d5da0274c598eba8a47b62d7260f0518a34a3eddb13aec67d728623f2368921b6ac421cba181cea53b7390b1bc281462b53974e758da92b1bbf1',
  ],
  [
    'LICENSE-leptonica',
    'https://raw.githubusercontent.com/DanBloomberg/leptonica/4af068b56a9674da915debea4ed7e1b9885b17e8/leptonica-license.txt',
    'd33a7e2cbb20f1fe98a12f81bb9f6b45b205e641b828f52fa0b48380c72eaf51beccc92dea53104c6b57b56fbab9a9584fe82cfa52f80ce5697faa72253c1193',
  ],
  [
    'LICENSE-libjpeg',
    'https://raw.githubusercontent.com/LuaDist/libjpeg/6c0fcb8ddee365e7abc4d332662b06900612e923/README',
    '76a9f074f04b4aad0708023bc0bd35772f97609cf4168ca82ef59740ed286c7074ce8a0513fc1ad681ddaf6cefef60b45aaa2cce2142c196bec51fe84bf91721',
  ],
  [
    'LICENSE-libpng',
    'https://raw.githubusercontent.com/glennrp/libpng/a37d4836519517bdce6cb9d956092321eca3e73b/LICENSE',
    '8be2d9d8ff52632cca9079624c5ea880b4140d982dfb186be30616d5b997396215abb0b7da96a17dbc8907c8201dfba77f0ef5351a22e6096ff4cde08d54b2d8',
  ],
  [
    'LICENSE-libtiff',
    'https://gitlab.com/libtiff/libtiff/-/raw/b51bb157123264e26d34c09cc673d213aea61fc7/COPYRIGHT',
    'a550bf004806c7b3da2e6dfc187b0d5fcfc8fb1c965440471925de496c44cc3712fcca9e901162516bf3fb48078a7348f5c1e6f69bd46b9f338d5a5a9252fdc9',
  ],
  [
    'LICENSE-libwebp',
    'https://raw.githubusercontent.com/webmproject/libwebp/20ef03ee351d4ff03fc5ff3ec4804a879d1b9d5c/COPYING',
    '04702240d3d891cacea23641652fa8e001733538e5671360b411ca5af94813968f992268142e054b34478c3b1bccb22e76c32f09b88130c2f5bad32c50f7e065',
  ],
  [
    'PATENTS-libwebp',
    'https://raw.githubusercontent.com/webmproject/libwebp/20ef03ee351d4ff03fc5ff3ec4804a879d1b9d5c/PATENTS',
    '32f601f6b54ea6347909f4e874326bcf1fc236a9347903cfb9651c2f6d5b3a7cadf447685d57c5b56d162f97c377ec0ae03b5faf04ed132afbf42d240ee65d56',
  ],
  [
    'LICENSE-openlibm',
    'https://raw.githubusercontent.com/JuliaMath/openlibm/ae2d91698508701c83cab83714d42a1146dccf85/LICENSE.md',
    'd3331f546343dbb3997113081774a2b18b766df872ce9d5a697af32fcf35d173269710cfd10b47004d0484a044ab4cbf3cab3fb5c79528a343a5c21fb319ff47',
  ],
  [
    'LICENSE-tesseract',
    'https://raw.githubusercontent.com/Balearica/tesseract/2a9c1c49c360462733c386d2a44fcd22c4e21411/LICENSE',
    '98f6b79b778f7b0a15415bd750c3a8a097d650511cb4ec8115188e115c47053fe700f578895c097051c9bc3dfb6197c2b13a15de203273e1a3218884f86e90e8',
  ],
  [
    'LICENSE-zlib',
    'https://raw.githubusercontent.com/madler/zlib/21767c654d31d2dccdde4330529775c6c5fd5389/README',
    '54b75625618de07703d1301b137218d7fe6f410b3f5fdb1580d72bf27e9c3be56179a7080b3d45d407253927c92f8c38790bf9fb321ebf5e626ca88c19cc9a40',
  ],
];

async function download(url, hash, encoding = 'base64') {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha512').update(bytes).digest(encoding) !== hash) {
    throw new Error(`SHA-512 verification failed: ${url}`);
  }
  return bytes;
}

const temp = await mkdtemp(join(tmpdir(), 'invoice-vendor-'));
try {
  const staged = join(temp, 'vendor');
  for (const [i, spec] of packages.entries()) {
    const archiveDir = join(temp, String(i));
    const archive = join(archiveDir, 'package.tgz');
    const name = spec.name.split('/').at(-1);
    const url = 'https://registry.npmjs.org/' + spec.name + '/-/' + name + '-' + spec.version + '.tgz';
    await mkdir(archiveDir);
    await writeFile(archive, await download(url, spec.sha512));
    execFileSync('tar', ['-xf', archive, '-C', archiveDir]);
    const source = join(archiveDir, 'package');
    const output = join(staged, spec.directory);
    const files = [...spec.files];
    for (const tree of spec.trees ?? []) {
      const names = await readdir(join(source, tree));
      files.push(...names.map((name) => join(tree, name)));
    }
    for (const file of files) {
      const [input, outputName] = Array.isArray(file) ? file : [file, file];
      const path = join(output, outputName);
      await mkdir(dirname(path), { recursive: true });
      await copyFile(join(source, input), path);
    }
  }

  const licensesDir = join(staged, 'tesseract', 'licenses');
  await mkdir(licensesDir, { recursive: true });
  await Promise.all(licenses.map(async ([name, url, sha512]) => {
    await writeFile(join(licensesDir, name), await download(url, sha512, 'hex'));
  }));

  async function install(source, destination) {
    await mkdir(destination, { recursive: true });
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (entry.isDirectory()) await install(join(source, entry.name), join(destination, entry.name));
      else await copyFile(join(source, entry.name), join(destination, entry.name));
    }
  }
  await install(staged, vendor);
} finally {
  await rm(temp, { recursive: true, force: true });
}
