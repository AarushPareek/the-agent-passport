import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {after, describe, it} from 'node:test'

import {agentia, oneLine} from '../helpers/agentia-cli.ts'
import {tempProject} from '../helpers/fixtures.ts'

// The same input checks, end to end through the real Agentia CLI: a bad value stops the command with exit code 2,
// a clear message, and nothing written.
describe('input checks inside the real Agentia CLI', () => {
  const project = tempProject('agent-script-recipes')
  after(() => project.cleanup())

  it('scan --out refuses a path outside the project and writes nothing', async () => {
    const out = await agentia(['passport', 'scan', '--project-dir', project.root, '--out', '../escaped.json'])
    assert.equal(out.code, 2, out.stdout + out.stderr)
    assert.match(oneLine(out.stderr), /--out must point inside the project folder/)
    assert.ok(!existsSync(join(dirname(project.root), 'escaped.json')))
  })

  it('travel refuses a branch name that Git could read as an option', async () => {
    const out = await agentia(['passport', 'travel', '--project-dir', project.root, '--to-branch=--output=x'])
    assert.equal(out.code, 2, out.stdout + out.stderr)
    assert.match(oneLine(out.stderr), /--to-branch "--output=x" is not a valid branch name/)
  })

  it('goldens plan refuses an org alias that is not a plain name', async () => {
    const out = await agentia(['passport', 'goldens', 'plan', '--project-dir', project.root, '--agent', 'CustomerServiceAgent', '--target-org', 'dev;whoami'])
    assert.equal(out.code, 2, out.stdout + out.stderr)
    assert.match(oneLine(out.stderr), /--target-org "dev;whoami" is not a valid org name/)
  })
})
