import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkAsset, parseReleaseTag } from './release.mjs'

export async function publishRelease({ github, owner, repo, directory, log = console.log }) {
  const plan = JSON.parse(await readFile(join(directory, 'release-plan.json'), 'utf8'))
  const parsed = parseReleaseTag(plan.tag, plan.version)
  if (plan.publish !== true) throw new Error('This plan is for validation only')
  if (!/^[a-f0-9]{40}$/.test(plan.commit) || !/^\d+$/.test(plan.run)) throw new Error('Invalid release provenance')
  if (!Array.isArray(plan.assets) || plan.assets.length !== 6 || new Set(plan.assets.map(asset => asset.name)).size !== 6 ||
      !plan.assets.some(asset => asset.name === 'SHA256SUMS.txt') || !plan.assets.some(asset => asset.name === 'BUILD-INFO.json')) {
    throw new Error('Expected four packages, build information, and checksums')
  }
  for (const asset of plan.assets) await checkAsset(directory, asset)

  const target = { owner, repo, headers: { 'X-GitHub-Api-Version': '2026-03-10' } }
  const marker = `<!-- html-preview-release:${plan.tag}:${plan.commit} -->`
  const owns = release => (release.body || '').includes(marker)
  const assertTag = async () => {
    let object = (await github.rest.git.getRef({ ...target, ref: `tags/${plan.tag}` })).data.object
    for (let depth = 0; object.type === 'tag' && depth < 5; depth++) {
      object = (await github.rest.git.getTag({ ...target, tag_sha: object.sha })).data.object
    }
    if (object.type !== 'commit' || object.sha !== plan.commit) throw new Error('Release tag no longer points to the tested commit')
  }
  await assertTag()
  let release
  try { release = (await github.rest.repos.getReleaseByTag({ ...target, tag: plan.tag })).data }
  catch (error) {
    if (error.status !== 404) throw error
    // The tag lookup is for published releases. Authenticated listing also
    // includes drafts, which we need to resume after an interrupted upload.
    const releases = await github.paginate(github.rest.repos.listReleases, { ...target, per_page: 100 })
    const matches = releases.filter(candidate => candidate.tag_name === plan.tag)
    if (matches.length > 1) throw new Error('Multiple draft releases use this tag; none will be changed')
    release = matches[0]
  }

  const listAssets = async () => (await github.rest.repos.listReleaseAssets({ ...target, release_id: release.id, per_page: 100 })).data
  const assertDraft = async () => {
    const current = (await github.rest.repos.getRelease({ ...target, release_id: release.id })).data
    if (!current.draft || !owns(current)) throw new Error('Release changed while uploading; stopping without further edits')
  }
  if (release) {
    if (!owns(release)) throw new Error('An unrelated Release already uses this tag; it will not be changed')
    if (!release.draft) {
      const existing = await listAssets()
      if (release.prerelease !== parsed.prerelease || !plan.assets.every(asset => existing.some(remote => remote.name === asset.name && remote.state === 'uploaded' && remote.size > 0))) {
        throw new Error('Published Release is incomplete or inconsistent; it will not be changed')
      }
      // Rebuilding the same commit may produce different installer timestamps.
      // A previously published release is immutable from this workflow's view.
      log(`Release ${plan.tag} is already published for ${plan.commit}; keeping its assets`)
      return { url: release.html_url, alreadyPublished: true }
    }
  }

  const generated = (await github.rest.repos.generateReleaseNotes({ ...target, tag_name: plan.tag, target_commitish: plan.commit })).data
  const body = [
    '一段代码，一个真实的网址。',
    '在左侧修改 HTML，让想法在这里呈现。',
    '## 下载',
    '附件包含 Windows x64 portable EXE、macOS arm64 / x64 DMG、Linux x64 AppImage，以及 SHA256SUMS.txt 和 BUILD-INFO.json。',
    '## 签名状态',
    'Windows 未签名；macOS 使用 ad-hoc 签名，尚未接入 Developer ID 签名或 Apple 公证。',
    '## 验证',
    `四个平台均通过源码和打包程序集成测试。提交：\`${plan.commit}\`。`,
    `[构建与测试记录](https://github.com/${owner}/${repo}/actions/runs/${plan.run})`,
    generated.body || '', marker
  ].join('\n\n')
  if (!release) {
    release = (await github.rest.repos.createRelease({ ...target, tag_name: plan.tag, target_commitish: plan.commit,
      name: plan.title, body, draft: true, prerelease: parsed.prerelease, make_latest: 'false' })).data
  } else {
    await assertDraft()
    release = (await github.rest.repos.updateRelease({ ...target, release_id: release.id,
      name: plan.title, body, prerelease: parsed.prerelease })).data
  }

  const existing = await listAssets()
  const expectedNames = new Set(plan.assets.map(asset => asset.name))
  if (existing.some(asset => !expectedNames.has(asset.name)) || new Set(existing.map(asset => asset.name)).size !== existing.length) {
    throw new Error('Draft contains unexpected assets; it will not be published')
  }
  for (const asset of plan.assets) {
    const previous = existing.find(remote => remote.name === asset.name)
    if (previous?.state === 'uploaded' && previous.size === asset.bytes && previous.digest === `sha256:${asset.sha256}`) continue
    await assertDraft()
    if (previous) await github.rest.repos.deleteReleaseAsset({ ...target, asset_id: previous.id })
    const data = await readFile(join(directory, asset.name))
    if (createHash('sha256').update(data).digest('hex') !== asset.sha256) throw new Error(`Asset changed before upload: ${asset.name}`)
    log(`Uploading ${asset.name}`)
    const uploaded = (await github.rest.repos.uploadReleaseAsset({ ...target, release_id: release.id, name: asset.name, data,
      headers: { ...target.headers, 'content-type': 'application/octet-stream', 'content-length': String(data.length) } })).data
    if (uploaded.name !== asset.name || uploaded.state !== 'uploaded' || uploaded.size !== asset.bytes || (uploaded.digest && uploaded.digest !== `sha256:${asset.sha256}`)) {
      throw new Error(`Uploaded asset verification failed: ${asset.name}`)
    }
  }

  await assertTag()
  await assertDraft()
  const uploaded = await listAssets()
  if (uploaded.length !== plan.assets.length || !plan.assets.every(asset => uploaded.some(remote => remote.name === asset.name &&
      remote.state === 'uploaded' && remote.size === asset.bytes && (!remote.digest || remote.digest === `sha256:${asset.sha256}`)))) {
    throw new Error('Release asset set is incomplete; leaving the Release as a draft')
  }
  const published = (await github.rest.repos.updateRelease({ ...target, release_id: release.id,
    draft: false, prerelease: parsed.prerelease, make_latest: parsed.prerelease ? 'false' : 'legacy' })).data
  log(`Published ${published.html_url}`)
  return { url: published.html_url, alreadyPublished: false }
}
