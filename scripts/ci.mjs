import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const platform = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]
const arch = process.env.CI_TARGET_ARCH || process.arch
if (process.env.CI_COMMIT_SHA && execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== process.env.CI_COMMIT_SHA) {
  throw new Error('Checkout does not match the validated commit')
}
if (!platform || !['x64', 'arm64'].includes(arch) || arch !== process.arch) {
  throw new Error(`Tests need a native runner: host=${process.platform}/${process.arch}, target=${arch}`)
}
const output = join(root, 'artifacts', 'ci-package')
const reports = join(root, 'artifacts', 'reports')
await mkdir(reports, { recursive: true })

function runNode(args, env) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
    child.once('error', fail)
    child.once('exit', (code, signal) => code === 0 ? done() : fail(new Error(`Node command failed (${signal || code})`)))
  })
}

function packagedExecutable() {
  const suffix = arch === 'x64' ? '' : `-${arch}`
  const product = metadata.build.productName
  if (platform === 'win') return join(output, `win${suffix}-unpacked`, `${product}.exe`)
  if (platform === 'mac') return join(output, `mac${suffix}`, `${product}.app`, 'Contents', 'MacOS', product)
  return join(output, `linux${suffix}-unpacked`, metadata.build.linux.executableName)
}

async function test(packaged) {
  const variant = packaged ? 'packaged' : 'source'
  const env = { ...process.env, HTML_PREVIEW_TEST_VARIANT: variant }
  delete env.HTML_PREVIEW_EXECUTABLE
  delete env.ELECTRON_RUN_AS_NODE
  if (packaged) {
    env.HTML_PREVIEW_EXECUTABLE = packagedExecutable()
    await stat(env.HTML_PREVIEW_EXECUTABLE)
  }
  const tests = (await readdir(join(root, 'tests'))).filter(name => name.endsWith('.test.mjs')).sort()
  if (!tests.length) throw new Error('No integration tests were found')
  await runNode([
    '--test', '--test-reporter=spec', '--test-reporter-destination=stdout',
    '--test-reporter=junit', `--test-reporter-destination=${join(reports, `${variant}-tests.xml`)}`,
    ...tests.map(name => join(root, 'tests', name))
  ], env)
}

async function pack() {
  const { build, Platform, archFromString } = await import('electron-builder')
  const files = await build({
    projectDir: root,
    targets: Platform.current().createTarget(undefined, archFromString(arch)),
    publish: 'never',
    config: {
      directories: { output },
      publish: null,
      win: { signExecutable: false },
      // Local ad-hoc signing lets the rebuilt Apple Silicon app run in tests.
      // This uses no Developer ID certificate, keychain secrets, or notarization.
      mac: { identity: '-', hardenedRuntime: false, notarize: false }
    }
  })
  // The target controls its architecture spelling (AppImage uses x86_64).
  // Record the actual outputs instead of reconstructing their names later.
  const names = files.map(file => relative(output, resolve(root, file)))
  await writeFile(join(output, 'ci-artifact-files.json'), JSON.stringify(names, null, 2) + '\n')
}

async function collect() {
  const extension = { win: 'exe', mac: 'dmg', linux: 'AppImage' }[platform]
  const files = JSON.parse(await readFile(join(output, 'ci-artifact-files.json'), 'utf8'))
  const candidates = files.filter(file => typeof file === 'string' && file.endsWith(`.${extension}`))
  if (candidates.length !== 1) throw new Error(`Expected one ${extension} package, got ${JSON.stringify(candidates)}`)
  const source = resolve(output, candidates[0])
  const relativeSource = relative(output, source)
  if (relativeSource.startsWith('..') || isAbsolute(relativeSource)) throw new Error('Package is outside the CI output directory')
  const name = basename(source)
  const info = await stat(source)
  if (!info.isFile() || !info.size) throw new Error(`Missing or empty package: ${name}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(source)) hash.update(chunk)
  const sha256 = hash.digest('hex')
  const destination = join(root, 'artifacts', 'ci-download')
  await mkdir(destination, { recursive: true })
  await copyFile(source, join(destination, basename(source)))
  await writeFile(join(destination, 'SHA256SUMS.txt'), `${sha256}  ${name}\n`)
  const details = {
    name: metadata.productName, version: metadata.version, platform, arch,
    commit: process.env.CI_COMMIT_SHA || process.env.GITHUB_SHA || null, run: process.env.GITHUB_RUN_ID || null,
    node: process.version, electron: metadata.devDependencies.electron,
    signing: platform === 'mac' ? 'ad-hoc (test build)' : 'unsigned',
    notarized: false, file: name, bytes: info.size, sha256
  }
  await writeFile(join(destination, 'BUILD-INFO.json'), JSON.stringify(details, null, 2) + '\n')
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `### ${platform} / ${arch}\n\nSource and packaged integration tests passed.\n\n` +
      `- Package: \`${name}\`\n- Commit: \`${details.commit}\`\n` +
      `- Signing: ${details.signing}; no notarization. This build job does not publish Releases.\n` +
      `- SHA-256: \`${sha256}\`\n`)
  }
  console.log(JSON.stringify(details, null, 2))
}

try {
  switch (process.argv[2]) {
    case 'test': await test(false); break
    case 'test-packaged': await test(true); break
    case 'package': await pack(); break
    case 'collect': await collect(); break
    default: throw new Error('Usage: node scripts/ci.mjs <test|test-packaged|package|collect>')
  }
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
