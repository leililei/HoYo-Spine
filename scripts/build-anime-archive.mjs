#!/usr/bin/env node
/**
 * Build the Anime Archive Manifest v1 tree for HoYo-Spine.
 *
 * Output layout (intended to be committed on the `pages` branch):
 *   _anime_archive.manifest.json
 *   _anime_archive/spine/_index.json
 *   _anime_archive/spine/<id>.json
 *
 * Only one category is published: `spine`. Every directory containing an
 * `.atlas` becomes one item, named after its repository-relative path with
 * `/` replaced by `_` (for example `SR/Home/4.8/example` -> `SR_Home_4.8_example`).
 * Directories that contain several independent skeletons get one item per
 * skeleton, with the skeleton name appended to the path-based id.
 *
 * The original `.json` / `.atlas` / `.png` files stay on `main`; the manifest
 * references them through `base_uri` instead of copying them onto `pages`.
 * Entries whose atlas or textures are incomplete are skipped and reported.
 *
 * Usage:
 *   node scripts/build-anime-archive.mjs --out <dir> [--base-uri <url>]
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_REPO_URL = 'https://github.com/leililei/HoYo-Spine';
const DEFAULT_BASE_URI = 'https://cdn.jsdelivr.net/gh/leililei/HoYo-Spine@main/';
const CATEGORY = 'spine';
const CATEGORY_NAME_I18N = { 'zh-CN': 'Spine', 'en-US': 'Spine' };
const GAME_NAME_I18N = { 'zh-CN': 'HoYo-Spine', 'en-US': 'HoYo-Spine' };
const SUPPORTED_LOCALES = ['zh-CN'];
const SKIP_DIR_NAMES = new Set(['.git', '.tmp-ref', 'node_modules']);

class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

function printHelp() {
  console.log(`Build the Anime Archive manifest tree for HoYo-Spine.

Usage:
  node scripts/build-anime-archive.mjs --out <dir> [--base-uri <url>]

Options:
  --out <dir>        Output directory (required), usually a checkout of the pages branch.
  --base-uri <url>   Asset base URI (default: ${DEFAULT_BASE_URI}).
  --help, -h         Show this help.

The generated tree replaces _anime_archive/ and _anime_archive.manifest.json in <dir>.
Other files in <dir> (such as .nojekyll) are preserved.`);
}

function parseArgs(argv) {
  const options = { out: null, baseUri: DEFAULT_BASE_URI, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--out') {
      const value = argv[i + 1];
      if (!value) throw new CliError('--out 需要一个目录参数');
      options.out = path.resolve(value);
      i += 1;
    } else if (arg === '--base-uri') {
      const value = argv[i + 1];
      if (!value) throw new CliError('--base-uri 需要一个 URL 参数');
      options.baseUri = value;
      i += 1;
    } else {
      throw new CliError(`未知参数：${arg}`);
    }
  }
  if (options.help) return options;
  if (!options.out) throw new CliError('缺少 --out <dir>');
  if (path.resolve(options.out) === REPO_ROOT) {
    throw new CliError('--out 不能指向仓库根目录；请指向 pages 分支的工作目录');
  }
  let parsed;
  try {
    parsed = new URL(options.baseUri);
  } catch {
    throw new CliError(`--base-uri 不是合法 URL：${options.baseUri}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CliError('--base-uri 只支持 http(s)');
  }
  if (!options.baseUri.endsWith('/')) options.baseUri += '/';
  return options;
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function encodeUriPath(segments) {
  return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

/** Exact-case file existence check, even on case-insensitive filesystems. */
function hasExactFile(dir, relative) {
  const parts = relative.split(/[\\/]/);
  let current = dir;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part || part === '.' || part === '..') return false;
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return false;
    }
    const isLast = index === parts.length - 1;
    const found = entries.some(
      (entry) => entry.name === part && (isLast ? entry.isFile() : entry.isDirectory()),
    );
    if (!found) return false;
    current = path.join(current, part);
  }
  return true;
}

/**
 * Read page names from a libgdx/Spine atlas. Each page header is an
 * unindented line followed by a `size:` line. Atlases using literal `\t`
 * text instead of real tabs are rejected because Spine cannot load them.
 */
function parseAtlas(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const pages = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === '' || /^\s/.test(line) || line.includes(':')) continue;
    const next = lines[i + 1] ?? '';
    if (/^\s*size\s*:/.test(next)) {
      pages.push(line.trim());
    }
  }
  if (pages.length === 0) return { ok: false, reason: 'atlas 中没有可识别的页' };
  for (const page of pages) {
    if (!page.toLowerCase().endsWith('.png')) {
      return { ok: false, reason: `atlas 页不是 PNG：${page}` };
    }
    if (page.startsWith('/') || /^[A-Za-z]:/.test(page) || page.split(/[\\/]/).includes('..')) {
      return { ok: false, reason: `atlas 页路径不安全：${page}` };
    }
  }
  return { ok: true, pages };
}

function atlasRank(unit, dirLeaf) {
  let rank = 0;
  if (unit.atlasBase === unit.jsonBase) rank += 2;
  if (unit.atlasBase === dirLeaf) rank += 1;
  return rank;
}

function collectAtlasDirs(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP_DIR_NAMES.has(entry.name)) continue;
    const child = path.join(dir, entry.name);
    collectAtlasDirs(child, out);
  }
  if (dir !== REPO_ROOT && entries.some((entry) => entry.isFile() && entry.name.endsWith('.atlas'))) {
    out.push(dir);
  }
  return out;
}

function inspectDir(dir) {
  const relDir = toPosix(path.relative(REPO_ROOT, dir));
  const leaf = path.posix.basename(relDir);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  const atlasNames = files.map((entry) => entry.name).filter((name) => name.endsWith('.atlas')).sort(compareText);
  const jsonNames = files.map((entry) => entry.name).filter((name) => name.endsWith('.json')).sort(compareText);
  const fileSet = new Set(files.map((entry) => entry.name));
  const skipped = [];
  const unitsByKey = new Map();

  for (const atlasName of atlasNames) {
    const parsed = parseAtlas(fs.readFileSync(path.join(dir, atlasName), 'utf8'));
    if (!parsed.ok) {
      skipped.push(`${relDir}：${atlasName} ${parsed.reason}`);
      continue;
    }
    const atlasBase = atlasName.slice(0, -'.atlas'.length);
    let jsonName = `${atlasBase}.json`;
    if (!fileSet.has(jsonName)) jsonName = `${leaf}.json`;
    if (!fileSet.has(jsonName) && jsonNames.length === 1) jsonName = jsonNames[0];
    if (!fileSet.has(jsonName)) {
      skipped.push(`${relDir}：${atlasName} 找不到对应的骨架 JSON`);
      continue;
    }
    const jsonBase = jsonName.slice(0, -'.json'.length);
    const key = `${jsonName}\u0000${parsed.pages.join('\u0000')}`;
    const candidate = {
      atlasName,
      atlasBase,
      jsonName,
      jsonBase,
      pages: parsed.pages,
    };
    const previous = unitsByKey.get(key);
    if (!previous || atlasRank(candidate, leaf) > atlasRank(previous, leaf)) {
      unitsByKey.set(key, candidate);
    } else if (atlasRank(candidate, leaf) === atlasRank(previous, leaf) && compareText(atlasName, previous.atlasName) < 0) {
      unitsByKey.set(key, candidate);
    }
  }

  const candidates = [...unitsByKey.values()].sort((a, b) => compareText(a.atlasName, b.atlasName));
  const units = [];
  for (const candidate of candidates) {
    const missing = candidate.pages.filter((page) => !hasExactFile(dir, page));
    if (missing.length > 0) {
      skipped.push(`${relDir}/${candidate.atlasName}：atlas 引用的贴图不存在（${missing.join(', ')}）`);
      continue;
    }
    let skeleton;
    try {
      skeleton = JSON.parse(fs.readFileSync(path.join(dir, candidate.jsonName), 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      skipped.push(`${relDir}/${candidate.jsonName}：JSON 解析失败（${error.message}）`);
      continue;
    }
    const version = skeleton?.skeleton?.spine;
    if (typeof version !== 'string' || version.trim() === '') {
      skipped.push(`${relDir}/${candidate.jsonName}：缺少 skeleton.spine 版本`);
      continue;
    }
    units.push({ ...candidate, version: version.trim() });
  }
  return { relDir, leaf, units, skipped };
}

function buildItem(relDir, leaf, unit, multipleUnitsInDir) {
  const segments = relDir.split('/');
  const baseId = segments.join('_');
  const id = multipleUnitsInDir ? `${baseId}_${unit.atlasBase}` : baseId;
  const displayName = multipleUnitsInDir ? `${leaf} / ${unit.atlasBase}` : leaf;
  const nameI18n = { 'zh-CN': displayName };
  const attributes = {
    游戏: segments[0],
    路径: relDir,
    'Spine 版本': unit.version,
  };
  if (segments.length > 1) attributes.类型 = segments[1];

  const imageUri = encodeUriPath([...segments, unit.pages[0]]);
  const textureUris = unit.pages.map((page) => encodeUriPath([...segments, page]));
  const spineUri = encodeUriPath([...segments, unit.jsonName]);
  const atlasUri = encodeUriPath([...segments, unit.atlasName]);
  const sourceUrl = `${SOURCE_REPO_URL}/tree/main/${encodeUriPath(segments)}`;

  return {
    id,
    summary: {
      id,
      category: CATEGORY,
      name_i18n: nameI18n,
      thumbnail_uri: imageUri,
      attributes,
    },
    detail: {
      id,
      links: [],
      name_i18n: nameI18n,
      asset: [
        {
          type: 'image',
          uri: imageUri,
          thumbnail_uri: imageUri,
        },
        {
          type: 'spine',
          uri: spineUri,
          atlas_uri: atlasUri,
          texture_uris: textureUris,
          format: 'json',
          spine_version: unit.version,
          thumbnail_uri: imageUri,
        },
      ],
      attributes,
      source_url: sourceUrl,
    },
  };
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`参数错误：${error.message}`);
      process.exit(2);
    }
    throw error;
  }
  if (options.help) {
    printHelp();
    return;
  }

  const dirs = collectAtlasDirs(REPO_ROOT).sort((a, b) => compareText(toPosix(path.relative(REPO_ROOT, a)), toPosix(path.relative(REPO_ROOT, b))));
  const items = [];
  const skipped = [];
  const seenIds = new Set();
  let visitedDirs = 0;
  let dirsWithItems = 0;

  for (const dir of dirs) {
    visitedDirs += 1;
    const info = inspectDir(dir);
    skipped.push(...info.skipped);
    if (info.units.length === 0) continue;
    dirsWithItems += 1;
    const multiple = info.units.length > 1;
    for (const unit of info.units) {
      const item = buildItem(info.relDir, info.leaf, unit, multiple);
      if (seenIds.has(item.id)) {
        throw new Error(`条目 id 冲突：${item.id}（${info.relDir}）`);
      }
      seenIds.add(item.id);
      items.push(item);
    }
  }

  const outDir = options.out;
  fs.mkdirSync(outDir, { recursive: true });
  const shardDir = path.join(outDir, '_anime_archive', CATEGORY);
  fs.rmSync(path.join(outDir, '_anime_archive'), { recursive: true, force: true });
  fs.rmSync(path.join(outDir, '_anime_archive.manifest.json'), { force: true });
  fs.mkdirSync(shardDir, { recursive: true });
  const nojekyll = path.join(outDir, '.nojekyll');
  if (!fs.existsSync(nojekyll)) fs.writeFileSync(nojekyll, '');

  const rootManifest = {
    game_name_i18n: GAME_NAME_I18N,
    locales: SUPPORTED_LOCALES,
    base_uri: options.baseUri,
    shards: [
      {
        category: CATEGORY,
        category_name_i18n: CATEGORY_NAME_I18N,
      },
    ],
  };
  const shardManifest = {
    category: CATEGORY,
    category_name_i18n: CATEGORY_NAME_I18N,
    items: items.map((item) => item.summary),
  };

  for (const item of items) {
    writeJson(path.join(shardDir, `${item.id}.json`), item.detail);
  }
  writeJson(path.join(shardDir, '_index.json'), shardManifest);
  writeJson(path.join(outDir, '_anime_archive.manifest.json'), rootManifest);

  console.log(`扫描含 .atlas 的目录：${visitedDirs}`);
  console.log(`生成条目：${items.length}（来自 ${dirsWithItems} 个目录，1 个分类 spine）`);
  console.log(`跳过：${skipped.length} 条`);
  for (const reason of skipped) console.log(`  - ${reason}`);
  console.log(`输出目录：${outDir}`);
  console.log(`资源基址：${options.baseUri}`);
}

try {
  main();
} catch (error) {
  console.error(`构建失败：${error.message}`);
  process.exitCode = 1;
}
