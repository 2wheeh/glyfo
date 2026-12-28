import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, '.fixtures', 'fonts');

const MIN_BYTES = 100 * 1024;

const FONTS = [
  {
    filename: 'Pretendard-Regular.ttf',
    category: 'TrueType static',
    source: {
      type: 'url',
      url: 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/packages/pretendard/dist/public/static/alternative/Pretendard-Regular.ttf',
    },
  },
  {
    filename: 'Pretendard-Regular.otf',
    category: 'OpenType CFF static',
    source: {
      type: 'url',
      url: 'https://raw.githubusercontent.com/orioncactus/pretendard/main/packages/pretendard/dist/public/static/Pretendard-Regular.otf',
    },
  },
  {
    filename: 'NotoSansCJKkr-Regular.otf',
    category: 'CID-keyed CFF OpenType (16 MB)',
    source: {
      type: 'local',
      path: '/Users/wonhee/Library/Fonts/NotoSansCJKkr-Regular.otf',
    },
  },
  {
    filename: 'PretendardVariable.ttf',
    category: 'TrueType Variable (6.4 MB)',
    source: {
      type: 'local',
      path: '/Users/wonhee/Library/Fonts/PretendardVariable.ttf',
    },
  },
  {
    filename: 'SourceHanSansKR-VF.otf',
    category: 'CFF2 Variable KR subset',
    source: {
      type: 'url',
      url: 'https://github.com/adobe-fonts/source-han-sans/raw/release/Variable/OTF/Subset/SourceHanSansKR-VF.otf',
    },
  },
  {
    filename: 'SourceHanSans-VF.otf',
    category: 'CFF2 Variable Pan-CJK (20 MB+ memory stress)',
    source: {
      type: 'url',
      url: 'https://github.com/adobe-fonts/source-han-sans/raw/release/Variable/OTF/SourceHanSans-VF.otf',
    },
  },
  {
    filename: 'SF-Pro.ttf',
    category: 'TrueType Variable (23 MB memory stress)',
    source: {
      type: 'local',
      path: '/Library/Fonts/SF-Pro.ttf',
    },
  },
  {
    filename: 'FiraCode-Regular.ttf',
    category: 'TrueType static with rich OpenType features (liga/calt/tnum/kern)',
    source: {
      type: 'zip',
      url: 'https://github.com/tonsky/FiraCode/releases/download/6.2/Fira_Code_v6.2.zip',
      entry: 'ttf/FiraCode-Regular.ttf',
    },
  },
];

async function sha256File(filePath) {
  const buf = await readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

async function fetchUrl(url, destPath) {
  console.log(`Downloading ${path.basename(destPath)} from ${url}`);
  await execFileAsync('curl', ['-fSL', '--retry', '3', '-o', destPath, url], {
    maxBuffer: 1024 * 1024 * 10,
  });
}

async function fetchZipEntry(url, entry, destPath) {
  const tmpZip = `${destPath}.tmp.zip`;
  console.log(`Downloading zip for ${path.basename(destPath)} from ${url}`);
  await execFileAsync('curl', ['-fSL', '--retry', '3', '-o', tmpZip, url], {
    maxBuffer: 1024 * 1024 * 10,
  });
  try {
    const { stdout } = await execFileAsync('unzip', ['-p', tmpZip, entry], {
      encoding: 'buffer',
      maxBuffer: 1024 * 1024 * 50,
    });
    await writeFile(destPath, stdout);
  } finally {
    await execFileAsync('rm', ['-f', tmpZip]);
  }
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const manifest = {
    generatedAt: new Date().toISOString(),
    directory: outDir,
    fonts: [],
  };

  for (const font of FONTS) {
    const destPath = path.join(outDir, font.filename);
    let needFetch = !existsSync(destPath);
    if (!needFetch) {
      const st = await stat(destPath);
      if (st.size < MIN_BYTES) {
        needFetch = true;
      }
    }

    if (needFetch) {
      if (font.source.type === 'local') {
        console.log(`Copying ${font.filename} from ${font.source.path}`);
        await copyFile(font.source.path, destPath);
      } else if (font.source.type === 'url') {
        await fetchUrl(font.source.url, destPath);
      } else if (font.source.type === 'zip') {
        await fetchZipEntry(font.source.url, font.source.entry, destPath);
      }
    } else {
      console.log(`Already present: ${font.filename}`);
    }

    const st = await stat(destPath);
    if (st.size < MIN_BYTES) {
      throw new Error(`Font ${font.filename} is too small (${st.size} bytes)`);
    }
    const sha256 = await sha256File(destPath);
    manifest.fonts.push({
      filename: font.filename,
      category: font.category,
      bytes: st.size,
      sha256,
    });
    console.log(`Verified ${font.filename}: ${(st.size / (1024 * 1024)).toFixed(2)} MB (${sha256.slice(0, 12)})`);
  }

  const manifestPath = path.join(outDir, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${manifestPath} (${manifest.fonts.length} fonts).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
