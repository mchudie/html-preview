import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const releaseTargets = [
  { id: 'windows-x64', platform: 'win', arch: 'x64', extension: '.exe' },
  { id: 'macos-arm64', platform: 'mac', arch: 'arm64', extension: '.dmg' },
  { id: 'macos-x64', platform: 'mac', arch: 'x64', extension: '.dmg' },
  { id: 'linux-x64', platform: 'linux', arch: 'x64', extension: '.AppImage' }
]

const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?<prerelease>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const filePattern = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const shaPattern = /^[a-f0-9]{64}$/

export function parseReleaseTag(tag, version) {
  if (typeof tag !== 'string' || !tag.startsWith('v')) throw new Error('Release tag must start with v')
  const taggedVersion = tag.slice(1)
  const match = versionPattern.exec(taggedVersion)
  if (!match || match[0] !== taggedVersion || match.groups.prerelease?.split('.').some(part => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))) {
    throw new Error(`Invalid release version: ${tag}`)
  }
  if (taggedVersion !== version) throw new Error(`Tag ${tag} does not match package version ${version}`)
  return { tag, version, prerelease: Boolean(match.groups.prerelease) }
}

export function releaseContext({ eventName, refType, refName, version, lockVersion, lockRootVersion, commit }) {
  if (version !== lockVersion || version !== lockRootVersion) throw new Error('package.json and package-lock.json versions must match')
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Invalid checkout commit')
  const isRelease = eventName === 'push' && refType === 'tag'
  const parsed = parseReleaseTag(isRelease ? refName : `v${version}`, version)
  return { ...parsed, commit, isRelease }
}

export async function hashFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export async function checkAsset(directory, asset) {
  if (!asset || !filePattern.test(asset.name) || !shaPattern.test(asset.sha256) || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0) {
    throw new Error('Invalid asset metadata')
  }
  const file = join(directory, asset.name)
  const info = await lstat(file)
  if (!info.isFile() || info.size !== asset.bytes) throw new Error(`Asset size or type mismatch: ${asset.name}`)
  if (await hashFile(file) !== asset.sha256) throw new Error(`Asset checksum mismatch: ${asset.name}`)
  return file
}

export async function prepareRelease({ input, output, tag, version, commit, run, publish, productName = 'HTML Preview' }) {
  const parsed = parseReleaseTag(tag, version)
  if (!/^[a-f0-9]{40}$/.test(commit) || !/^\d+$/.test(String(run))) throw new Error('Invalid build provenance')
  const artifacts = []
  const names = new Set()
  for (const target of releaseTargets) {
    const directory = join(input, `html-preview-${target.id}`)
    const details = JSON.parse(await readFile(join(directory, 'BUILD-INFO.json'), 'utf8'))
    if (details.version !== version || details.commit !== commit || details.run !== String(run)) {
      throw new Error(`Build provenance mismatch: ${target.id}`)
    }
    if (details.platform !== target.platform || details.arch !== target.arch) throw new Error(`Build target mismatch: ${target.id}`)
    if (typeof details.file !== 'string' || !details.file.startsWith(`HTML-Preview-${version}-`) || !details.file.endsWith(target.extension) || names.has(details.file)) {
      throw new Error(`Unexpected package name: ${target.id}`)
    }
    const asset = { name: details.file, bytes: details.bytes, sha256: details.sha256 }
    await checkAsset(directory, asset)
    const checksum = (await readFile(join(directory, 'SHA256SUMS.txt'), 'utf8')).trim()
    if (checksum !== `${asset.sha256}  ${asset.name}`) throw new Error(`Checksum manifest mismatch: ${target.id}`)
    names.add(asset.name)
    artifacts.push({ ...asset, source: join(directory, asset.name), target: target.id, build: details })
  }

  // Do not write a partial release bundle when any of the four inputs is invalid.
  await mkdir(output, { recursive: true })
  for (const asset of artifacts) await copyFile(asset.source, join(output, asset.name))
  const buildInfo = { name: productName, ...parsed, commit, run: String(run), builds: artifacts.map(asset => asset.build) }
  await writeFile(join(output, 'BUILD-INFO.json'), JSON.stringify(buildInfo, null, 2) + '\n')
  const assets = artifacts.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
  assets.push({ name: 'BUILD-INFO.json', bytes: (await lstat(join(output, 'BUILD-INFO.json'))).size, sha256: await hashFile(join(output, 'BUILD-INFO.json')) })
  assets.sort((a, b) => a.name.localeCompare(b.name, 'en'))
  await writeFile(join(output, 'SHA256SUMS.txt'), assets.map(asset => `${asset.sha256}  ${asset.name}\n`).join(''))
  assets.push({ name: 'SHA256SUMS.txt', bytes: (await lstat(join(output, 'SHA256SUMS.txt'))).size, sha256: await hashFile(join(output, 'SHA256SUMS.txt')) })
  const plan = { ...parsed, commit, run: String(run), publish: publish === true, title: `${productName} ${tag}`, assets }
  await writeFile(join(output, 'release-plan.json'), JSON.stringify(plan, null, 2) + '\n')
  return plan
}

async function main() {
  const root = resolve(import.meta.dirname, '..')
  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  if (process.argv[2] === 'validate') {
    const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
    const result = releaseContext({
      eventName: process.env.GITHUB_EVENT_NAME, refType: process.env.GITHUB_REF_TYPE, refName: process.env.GITHUB_REF_NAME,
      version: metadata.version, lockVersion: lock.version, lockRootVersion: lock.packages?.['']?.version,
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    })
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `is_release=${result.isRelease}\ntag=${result.tag}\nversion=${result.version}\nprerelease=${result.prerelease}\ncommit=${result.commit}\n`)
    }
    console.log(JSON.stringify(result, null, 2))
    return
  }
  if (process.argv[2] === 'prepare') {
    const plan = await prepareRelease({
      input: join(root, 'artifacts/release-input'), output: join(root, 'artifacts/release-bundle'),
      tag: process.env.RELEASE_TAG, version: metadata.version, commit: process.env.RELEASE_COMMIT,
      run: process.env.GITHUB_RUN_ID, publish: process.env.IS_RELEASE === 'true', productName: metadata.productName
    })
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `### Release bundle verified\n\nTag: \`${plan.tag}\` · Commit: \`${plan.commit}\`\n\n` +
        `Four native packages verified against their build metadata and SHA-256.\n\n` +
        (plan.publish ? 'Tag run: the publish job may now create the Release.\n' : 'Validation only: this branch/PR/manual run cannot publish a Release.\n'))
    }
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  throw new Error('Usage: node scripts/release.mjs <validate|prepare>')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error); process.exitCode = 1 })
}
