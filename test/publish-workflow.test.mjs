// 发布门禁防线：tag 是唯一发布入口，且 npm publish 之前必须跑浏览器冒烟。
// 这里直接读 workflow 文本，防止以后为了“临时手动发一次”把 workflow_dispatch
// 或跳过 browser 的捷径加回来。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const workflow = readFileSync(new URL('../.github/workflows/publish.yml', import.meta.url), 'utf8')

test('publish workflow only starts from a version tag', () => {
  assert.doesNotMatch(workflow, /workflow_dispatch\s*:/, 'manual dispatch must stay closed')
  assert.match(workflow, /on:\s*\n\s*push:\s*\n\s*tags:\s*\n\s*-\s*'v\*'/, 'tag push is the only trigger')
  assert.match(workflow, /publish:\s*\n\s*needs:\s*browser/, 'publish must wait for browser smoke')
  assert.match(workflow, /publish:\s*\n(?:\s+if:.*\n)?\s+needs:\s*browser/, 'publish needs browser')
  assert.match(workflow, /startsWith\(github\.ref,\s*'refs\/tags\/v'\)/, 'tag guard stays on the publish path')
})

test('publish workflow runs browser smoke before the npm step', () => {
  const browser = workflow.indexOf('  browser:')
  const publish = workflow.indexOf('  publish:')
  const smoke = workflow.indexOf('npm run smoke:browser')
  const npm = workflow.indexOf('npm publish --access public --provenance')
  assert.ok(browser >= 0, 'browser job exists')
  assert.ok(publish > browser, 'publish job follows browser job')
  assert.ok(smoke > browser && smoke < publish, 'browser smoke is in the browser job')
  assert.ok(npm > publish, 'npm publish is in the publish job')
})
