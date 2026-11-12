import assert from 'node:assert/strict';
import { readFile, writeFile, realpath, cp, readdir, lstat, rm, mkdir, chmod } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRawHeader } from '@electron/asar';

const run = promisify(execFile);
export const OWL_VERSION = '156.0.8078.48';
export const FRAMEWORK_SOURCE_SHA256 = '317689e7db4e669bc796ab829396049f28663c00bec3536ca45900cae9987d93';
export const FRAMEWORK_EXECUTABLE = 'Contents/Frameworks/Codex Framework.framework/Codex Framework';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const original = path.join(root, 'reference/fixed-26.1021.31345/ChatGPT.app');
const trustAddress = 0x10300360;
const fuseOffset = 228299082;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const MAIN_SOURCE_SHA256 = '5b6bb3455461d82b61cbdfd6bf3c0cfc01e84fee502d6f455f22ba7fff0fa3d9';

function signedCodeIdentity(bytes) {
  assert.ok(bytes.length >= 32 && bytes.length < 1024 * 1024);
  assert.equal(bytes.readUInt32LE(0), 0xfeedfacf);
  const copy = Buffer.from(bytes), count = copy.readUInt32LE(16), end = 32 + copy.readUInt32LE(20);
  let signature, linkedit, offset = 32;
  assert.ok(count < 256 && end <= bytes.length);
  for (let index = 0; index < count; index++) {
    const command = copy.readUInt32LE(offset), size = copy.readUInt32LE(offset + 4);
    assert.ok(size >= 8 && offset + size <= end);
    if (command === 0x1d) {
      assert.ok(!signature && size === 16);
      signature = { offset: copy.readUInt32LE(offset + 8), size: copy.readUInt32LE(offset + 12) };
      copy.fill(0, offset + 8, offset + 16);
    }
    if (command === 0x19 && copy.subarray(offset + 8, offset + 24).toString().replace(/\0.*$/s, '') === '__LINKEDIT') {
      assert.ok(!linkedit && size >= 72); linkedit = offset;
    }
    offset += size;
  }
  assert.ok(offset === end && signature && linkedit);
  assert.equal(signature.offset + signature.size, bytes.length);
  const unsignedSize = signature.offset - Number(copy.readBigUInt64LE(linkedit + 40));
  assert.ok(unsignedSize >= 0);
  copy.writeBigUInt64LE(BigInt(unsignedSize), linkedit + 48);
  copy.writeBigUInt64LE(BigInt(Math.ceil(unsignedSize / 4096) * 4096), linkedit + 32);
  return sha(copy.subarray(0, signature.offset));
}

export async function verifyOriginalMainExecutable(app) {
  const source = await readFile(path.join(original, 'Contents/MacOS/ChatGPT'));
  assert.equal(sha(source), MAIN_SOURCE_SHA256);
  assert.equal(signedCodeIdentity(await readFile(path.join(app, 'Contents/MacOS', runtimeExecutableName(await readAppInfo(app))))), signedCodeIdentity(source),
    'The original runtime main executable was not installed at the application entry path');
}

export async function readAppInfo(app) {
  const result = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(app, 'Contents/Info.plist')]);
  return JSON.parse(result.stdout);
}
export const usesOriginalRuntime = info => info.ChromiumBaseVersion === OWL_VERSION;

export function runtimeExecutableName(info) {
  const name = info.ChatNPDRuntimeExecutable ?? 'Electron';
  assert.ok(name === 'Electron' || usesOriginalRuntime(info) && name === 'ChatGPT',
    'Unsupported ChatNPD runtime executable');
  return name;
}

// Preserve the original host's packaged basename and startup behavior. The
// application's Finder entry, bundle identity and independent profile stay
// ChatNPD. Old releases used Electron, which selects upstream developer-only
// security diagnostics whose native API is absent in this fixed host build.
export async function alignOriginalRuntimeEntry(app) {
  const info = await readAppInfo(app);
  assert.ok(usesOriginalRuntime(info) && info.CFBundleIdentifier === 'com.miaoyijun.chatnpd'
    && info.CFBundleExecutable === 'ChatNPD');
  const canonical = await realpath(app);
  assert.notEqual(canonical, await realpath(original));
  const processes = (await run('/bin/ps', ['-axo', 'command='])).stdout.split('\n');
  assert.ok(!processes.some(command => command.startsWith(canonical + '/Contents/MacOS/')),
    'Wait for ordinary application exit before aligning the runtime entry');
  await verifyOriginalMainExecutable(app);
  const originalMain = await readFile(path.join(original, 'Contents/MacOS/ChatGPT'));
  const runtime = path.join(app, 'Contents/MacOS/ChatGPT');
  const buildDirectory = path.join(root, 'source/native/rea-owl-launcher');
  const build = JSON.parse(await readFile(path.join(buildDirectory, 'native-build.json')));
  assert.equal(build.runtime, 'Contents/MacOS/ChatGPT');
  assert.equal(sha(await readFile(path.join(buildDirectory, 'main.c'))), build.sourceSha256);
  assert.equal(build.helper, 'retire-profiles.m');
  assert.equal(sha(await readFile(path.join(buildDirectory, build.helper))), build.helperSha256, 'Browser profile cleanup helper changed after compilation');
  const launcher = await readFile(path.join(buildDirectory, 'ChatNPD'));
  assert.equal(sha(launcher), build.binarySha256);
  const installedLauncher = path.join(app, 'Contents/MacOS/ChatNPD');
  const launcherChanged = signedCodeIdentity(await readFile(installedLauncher)) !== signedCodeIdentity(launcher);
  const nameChanged = runtimeExecutableName(info) !== 'ChatGPT';
  if (nameChanged) {
    // This exact original executable was already copied with the host. Refuse
    // to replace an unknown file; only the signed metadata may differ.
    assert.equal(signedCodeIdentity(await readFile(runtime)), signedCodeIdentity(originalMain));
    info.ChatNPDRuntimeExecutable = 'ChatGPT';
    await writeFile(path.join(app, 'Contents/Info.plist'), JSON.stringify(info));
    await run('/usr/bin/plutil', ['-convert', 'xml1', path.join(app, 'Contents/Info.plist')]);
  }
  if (launcherChanged) {
    const installed = JSON.parse(await readFile(path.join(root, 'manifest.json')));
    assert.equal(sha(await readFile(installedLauncher)), installed.originalRuntime?.launcherSha256,
      'Installed launcher changed outside the recorded application package');
    await writeFile(installedLauncher, launcher);
    await chmod(installedLauncher, 0o755);
  }
  return { nameChanged, launcherChanged, runtime: 'Contents/MacOS/ChatGPT',
    originalCodeRetained: true, profileChanged: false, controlsChanged: false,
    nativeMissingApiRepaired: false, diagnosticPathRestored: true };
}

function layout(bytes) {
  assert.equal(bytes.readUInt32LE(0), 0xfeedfacf, 'Original runtime must remain thin Mach-O');
  assert.equal(bytes.readUInt32LE(4), 0x100000c, 'Original runtime architecture changed');
  const count = bytes.readUInt32LE(16), total = bytes.readUInt32LE(20);
  assert.ok(count < 2048 && total < 1024 * 1024 && 32 + total <= bytes.length);
  const segments = [], sections = [];
  let offset = 32;
  for (let index = 0; index < count; index++) {
    const command = bytes.readUInt32LE(offset), length = bytes.readUInt32LE(offset + 4);
    assert.ok(length >= 8 && offset + length <= 32 + total);
    if (command === 0x19) {
      const name = bytes.subarray(offset + 8, offset + 24).toString().replace(/\0.*$/s, '');
      const segment = { name, address: Number(bytes.readBigUInt64LE(offset + 24)),
        fileOffset: Number(bytes.readBigUInt64LE(offset + 40)), fileSize: Number(bytes.readBigUInt64LE(offset + 48)) };
      assert.ok(Number.isSafeInteger(segment.address) && Number.isSafeInteger(segment.fileOffset)
        && Number.isSafeInteger(segment.fileSize) && segment.fileOffset + segment.fileSize <= bytes.length);
      segments.push(segment);
      const sectionCount = bytes.readUInt32LE(offset + 64);
      assert.ok(72 + sectionCount * 80 <= length);
      for (let number = 0; number < sectionCount; number++) {
        const position = offset + 72 + number * 80;
        const section = { name: bytes.subarray(position, position + 16).toString().replace(/\0.*$/s, ''),
          segment: name, size: Number(bytes.readBigUInt64LE(position + 40)),
          fileOffset: bytes.readUInt32LE(position + 48), flags: bytes.readUInt32LE(position + 64) };
        if ((section.flags & 0x80000400) !== 0) {
          assert.ok(Number.isSafeInteger(section.size) && section.fileOffset + section.size <= bytes.length);
          sections.push(section);
        }
      }
    }
    offset += length;
  }
  assert.equal(offset, 32 + total);
  const segment = segments.find(value => trustAddress >= value.address
    && trustAddress + 34 <= value.address + value.fileSize);
  assert.ok(segment && segment.name === '__DATA_CONST', 'Original integrity metadata mapping changed');
  const slot = segment.fileOffset + trustAddress - segment.address;
  assert.equal(slot, 271582048, 'Original integrity metadata offset changed');
  return { slot, sections };
}

export function integrityDictionaryDigest(dictionary) {
  const names = Object.keys(dictionary).sort();
  assert.deepEqual(names, ['Resources/app.asar'], 'Only the one application ASAR is expected');
  const item = dictionary[names[0]];
  assert.equal(item.algorithm, 'SHA256');
  assert.match(item.hash, /^[a-f0-9]{64}$/);
  return sha(names[0] + item.algorithm + item.hash);
}

// Called only after ordinary application exit by the packaging coordinator.
// This refreshes the self-owned package's expected digest; validation controls,
// original machine code and fuses stay enabled and byte-identical.
export async function refreshOriginalRuntimeIntegrity(app, archive, { freshCopy = false } = {}) {
  const info = await readAppInfo(app);
  assert.ok(usesOriginalRuntime(info));
  assert.equal(info.CFBundleIdentifier, 'com.miaoyijun.chatnpd');
  const canonicalApp = await realpath(app), target = await realpath(path.join(app, FRAMEWORK_EXECUTABLE));
  assert.ok(target.startsWith(canonicalApp + path.sep));
  assert.notEqual(target, await realpath(path.join(original, FRAMEWORK_EXECUTABLE)));
  const processes = await run('/bin/ps', ['-axo', 'command=']);
  assert.ok(!processes.stdout.split('\n').some(command => command.startsWith(canonicalApp + '/Contents/MacOS/')),
    'Wait for ordinary application exit before refreshing runtime metadata');
  const source = await readFile(path.join(original, FRAMEWORK_EXECUTABLE)), before = await readFile(target);
  assert.equal(sha(source), FRAMEWORK_SOURCE_SHA256);
  const sourceLayout = layout(source), targetLayout = layout(before);
  const oldExpected = freshCopy ? source.subarray(sourceLayout.slot + 2, sourceLayout.slot + 34).toString('hex')
    : integrityDictionaryDigest(info.ElectronAsarIntegrity);
  assert.equal(before.subarray(targetLayout.slot, targetLayout.slot + 2).toString('hex'), '0101');
  assert.equal(before.subarray(targetLayout.slot + 2, targetLayout.slot + 34).toString('hex'), oldExpected,
    'Previous installed integrity metadata differs; do not overwrite unknown changes');
  const nextDictionary = { 'Resources/app.asar': { algorithm: 'SHA256', hash: sha(getRawHeader(archive).headerString) } };
  const nextDigest = integrityDictionaryDigest(nextDictionary), patched = Buffer.from(before);
  Buffer.from(nextDigest, 'hex').copy(patched, targetLayout.slot + 2);
  const code = [];
  for (const section of sourceLayout.sections) {
    const targetSection = targetLayout.sections.find(value => value.name === section.name && value.segment === section.segment);
    assert.ok(targetSection && targetSection.size === section.size);
    const sourceHash = sha(source.subarray(section.fileOffset, section.fileOffset + section.size));
    assert.equal(sha(patched.subarray(targetSection.fileOffset, targetSection.fileOffset + targetSection.size)), sourceHash);
    code.push({ section: section.name, bytes: section.size, sha256: sourceHash });
  }
  assert.deepEqual(patched.subarray(fuseOffset, fuseOffset + 40), source.subarray(fuseOffset, fuseOffset + 40));
  await writeFile(target, patched);
  info.ElectronAsarIntegrity = nextDictionary;
  await writeFile(path.join(app, 'Contents/Info.plist'), JSON.stringify(info));
  await run('/usr/bin/plutil', ['-convert', 'xml1', path.join(app, 'Contents/Info.plist')]);
  return { originalFrameworkSha256: FRAMEWORK_SOURCE_SHA256, integrityDigest: nextDigest,
    headerSha256: nextDictionary['Resources/app.asar'].hash, controls: '0101', exactMetadataBytes: 32,
    code, originalFusesRetained: true, signaturePending: true, sourceModified: false };
}

export async function prepareOriginalRuntimeContents(contents, currentInfo) {
  // This destination contains runtime resources, not another working app.
  // Application replacement is a later, ordinary-quit-controlled operation.
  const canonical = await realpath(contents);
  assert.ok(canonical !== path.join(original, 'Contents') && !canonical.startsWith(original + path.sep));
  assert.equal(currentInfo.CFBundleIdentifier, 'com.miaoyijun.chatnpd');
  const sourceInfo = await readAppInfo(original);
  assert.ok(usesOriginalRuntime(sourceInfo));
  assert.equal(sha(await readFile(path.join(original, FRAMEWORK_EXECUTABLE))), FRAMEWORK_SOURCE_SHA256);
  for (const name of ['Frameworks', 'MacOS']) {
    await cp(path.join(original, 'Contents', name), path.join(contents, name),
      { recursive: true, force: false, errorOnExist: true, dereference: false, verbatimSymlinks: true });
  }
  const sourceExecutable = sourceInfo.CFBundleExecutable;
  assert.equal(sourceExecutable, 'ChatGPT');
  const sourceMain = path.join(original, 'Contents/MacOS', sourceExecutable);
  assert.equal(sha(await readFile(sourceMain)), MAIN_SOURCE_SHA256);
  // Keep the original runtime basename; the separate Finder shim supplies the
  // independent profile and then execs these original bytes.
  const helpers = [];
  const visit = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name), stat = await lstat(file);
      if (stat.isSymbolicLink()) {
        assert.ok((await realpath(file)).startsWith(canonical + path.sep), 'Runtime link escapes staging');
      } else if (stat.isDirectory()) await visit(file);
      else if (entry.name === 'embedded.provisionprofile') await rm(file);
      else if (entry.name === 'Info.plist' && path.basename(path.dirname(file)) === 'Contents'
        && path.dirname(path.dirname(file)).endsWith('.app')) {
        const helper = path.dirname(path.dirname(file)), info = await readAppInfo(helper);
        info.CFBundleIdentifier = 'com.miaoyijun.chatnpd.helper' + helpers.length;
        info.CrProductDirName = 'com.miaoyijun.chatnpd';
        info.CFBundleDisplayName = 'ChatNPD Helper';
        await writeFile(file, JSON.stringify(info));
        await run('/usr/bin/plutil', ['-convert', 'xml1', file]);
        helpers.push(path.relative(contents, helper));
      }
    }
  };
  await visit(path.join(contents, 'Frameworks'));
  assert.equal(helpers.filter(file => file.startsWith('Frameworks/Codex Framework.framework/')).length, 8);
  assert.deepEqual(helpers.filter(file => !file.startsWith('Frameworks/Codex Framework.framework/')),
    ['Frameworks/Sparkle.framework/Versions/B/Updater.app']);
  const launcherDirectory = path.join(root, 'source/native/rea-owl-launcher');
  const launcherBuild = JSON.parse(await readFile(path.join(launcherDirectory, 'native-build.json')));
  assert.equal(sha(await readFile(path.join(launcherDirectory, 'main.c'))), launcherBuild.sourceSha256);
  assert.equal(launcherBuild.helper, 'retire-profiles.m');
  assert.equal(sha(await readFile(path.join(launcherDirectory, launcherBuild.helper))), launcherBuild.helperSha256, 'Browser profile cleanup helper changed after compilation');
  assert.equal(sha(await readFile(path.join(launcherDirectory, 'ChatNPD'))), launcherBuild.binarySha256);
  await cp(path.join(launcherDirectory, 'ChatNPD'), path.join(contents, 'MacOS/ChatNPD'), { errorOnExist: true, force: false });
  await chmod(path.join(contents, 'MacOS/ChatNPD'), 0o755);
  const info = { ...currentInfo };
  for (const key of ['NSPrincipalClass', 'ChromiumBaseVersion', 'ChromiumBaseBundleVersion', 'SCMRevision',
    'BundleSigningBaseName', 'CFBundleShortVersionString', 'CFBundleVersion'])
    if (sourceInfo[key] !== undefined) info[key] = sourceInfo[key];
  for (const key of ['LSUIElement', 'SUPublicEDKey', 'NSDockTilePlugIn', 'CodexDmgBackgroundFileName']) delete info[key];
  info.CFBundleExecutable = 'ChatNPD';
  info.ChatNPDRuntimeExecutable = 'ChatGPT';
  info.CFBundleName = info.CFBundleDisplayName = 'ChatNPD';
  info.CrProductDirName = 'com.miaoyijun.chatnpd';
  await writeFile(path.join(contents, 'Info.plist'), JSON.stringify(info));
  await run('/usr/bin/plutil', ['-convert', 'xml1', path.join(contents, 'Info.plist')]);
  await mkdir(path.join(contents, 'Resources'), { recursive: true });
  return { info, helpers, originalRuntimeCopied: true, originalFrameworkSha256: FRAMEWORK_SOURCE_SHA256,
    launcherSourceSha256: launcherBuild.sourceSha256, launcherSha256: launcherBuild.binarySha256,
    formalAppChanged: false, nativeExecuted: false, signaturePending: true };
}

export async function verifyOriginalDependencyReceipt(sourceDirectory) {
  const research = path.join(root, 'research/2026-11-02-personal-workbench-resume/browser-transfer-runtime');
  const result = JSON.parse(await readFile(path.join(research, 'native-dependency-gate-result.json')));
  const inputs = JSON.parse(await readFile(path.join(research, 'dependency-gate-inputs.json')));
  assert.equal(result.exitCode, 0, 'Original runtime dependency check did not exit successfully');
  assert.equal(result.signal, null);
  assert.equal(result.mainExited, true);
  const native = result.raw;
  assert.ok(native?.modules === '143' && native.nativeAddons?.status === 'native-runtime-compatible'
    && native.nativeAddons.abi === '143' && native.nativeAddons.sqliteInMemory === true
    && native.nativeAddons.ptyProcessVerified === true && native.nativeAddons.objcDisposeVerified === true,
    'Original native addon compatibility is incomplete');
  assert.equal(native.sourceFrameworkSha256, FRAMEWORK_SOURCE_SHA256);
  assert.ok(native.namespace?.sameUserDataAccepted === true && native.namespace?.separateSessionDataAccepted === true,
    'Existing independent browser namespace is not compatible');
  assert.ok(Array.isArray(inputs.inputs) && inputs.inputs.length > 0 && inputs.inputs.length <= 64);
  for (const item of inputs.inputs) {
    assert.ok(['better-sqlite3', 'node-pty', 'objc-js', 'bindings', 'file-uri-to-path'].includes(item.package));
    assert.ok(typeof item.member === 'string' && !path.isAbsolute(item.member) && !item.member.split('/').includes('..'));
    const file = path.join(sourceDirectory, 'node_modules', item.package, item.member);
    assert.equal(sha(await readFile(file)), item.preparedSha256, 'Native dependency changed after its runtime check: ' + file);
  }
  return { status: 'native-runtime-compatible', electron: OWL_VERSION, abi: '143',
    evidence: path.relative(root, path.join(research, 'native-dependency-gate-result.json')),
    receiptSha256: sha(await readFile(path.join(research, 'native-dependency-gate-result.json'))),
    recordedInputsMatched: inputs.inputs.length, freshRuntimeExecution: false,
    cryptoCompatibilityProven: false, originalGateOverallPassed: result.passed };
}
