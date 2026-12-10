import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, truncateSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, it} from 'node:test'

import {xmlValues} from '../../src/core/classic.ts'
import {ProjectError} from '../../src/core/errors.ts'
import {resolveBranch} from '../../src/core/git.ts'
import {draftSuite, loadSuite, runPlan} from '../../src/core/goldens.ts'
import {loadProject} from '../../src/core/project.ts'
import {writeReport} from '../../src/core/report.ts'
import {
  checkDate,
  checkName,
  cleanRows,
  cleanText,
  insideRoot,
  MAX_FILE_BYTES,
  patternFrom,
  readTextFile,
  shellQuote,
} from '../../src/core/safety.ts'
import {runScan, writeScanResult} from '../../src/core/scan.ts'
import {readSession} from '../../src/core/session.ts'
import {checkTurn, runVerify} from '../../src/core/stamp.ts'
import {tempProject} from '../helpers/fixtures.ts'
import {SESSION_FIXTURES} from '../helpers/sessions.ts'

const refused = (fn: () => unknown, pattern: RegExp) => assert.throws(fn, (error: Error) => error instanceof ProjectError && pattern.test(error.message))

function tempDir(): {cleanup: () => void; root: string} {
  const root = mkdtempSync(join(tmpdir(), 'passport-safety-'))
  return {cleanup: () => rmSync(root, {force: true, recursive: true}), root}
}

describe('insideRoot (path traversal, CWE-22 / CWE-73)', () => {
  it('accepts paths inside the project, relative or absolute', () => {
    const d = tempDir()
    try {
      assert.equal(insideRoot(d.root, 'passport/graph.json', '--out'), join(d.root, 'passport', 'graph.json'))
      assert.equal(insideRoot(d.root, join(d.root, 'a', 'b.json'), '--out'), join(d.root, 'a', 'b.json'))
      assert.equal(insideRoot(d.root, 'a/../b.json', '--out'), join(d.root, 'b.json'))
    } finally {
      d.cleanup()
    }
  })

  it('refuses "..", absolute paths elsewhere, empty paths and control characters', () => {
    const d = tempDir()
    try {
      refused(() => insideRoot(d.root, '../outside.json', '--out'), /--out must point inside the project folder/)
      refused(() => insideRoot(d.root, 'passport/../../outside.json', '--out'), /inside the project folder/)
      refused(() => insideRoot(d.root, tmpdir(), '--out'), /inside the project folder/)
      refused(() => insideRoot(d.root, '', '--out'), /--out is empty/)
      refused(() => insideRoot(d.root, 'a\nb', '--out'), /control character/)
    } finally {
      d.cleanup()
    }
  })

  it('refuses a path that leaves the project through a symlink', (t) => {
    const d = tempDir()
    const outside = tempDir()
    try {
      try {
        symlinkSync(outside.root, join(d.root, 'link'), 'junction')
      } catch {
        t.skip('this system does not allow creating symlinks')
        return
      }
      refused(() => insideRoot(d.root, 'link/stolen.json', '--out'), /inside the project folder/)
    } finally {
      d.cleanup()
      outside.cleanup()
    }
  })
})

describe('commands keep every file inside the project', () => {
  it('scan --out, report --out and verify --travel refuse paths outside the project', () => {
    const p = tempProject('agent-script-recipes')
    try {
      const result = runScan(p.root, {agent: 'CustomerServiceAgent'})
      refused(() => writeScanResult(result, p.root, '../graph.json'), /--out/)
      refused(() => writeReport(p.root, '<html></html>', '../../report.html'), /--out/)
      refused(() => runVerify(p.root, {agent: 'CustomerServiceAgent', environment: 'Passport-Dev', travelFile: '../travel.json'}), /--travel/)
    } finally {
      p.cleanup()
    }
  })

  it('refuses a package directory in sfdx-project.json that points outside the project', () => {
    const p = tempProject('agent-script-recipes')
    try {
      p.write('sfdx-project.json', JSON.stringify({packageDirectories: [{default: true, path: '../elsewhere'}]}))
      refused(() => loadProject(p.root), /packageDirectories path "\.\.\/elsewhere"/)
    } finally {
      p.cleanup()
    }
  })

  it('refuses a golden conversations file outside the project', () => {
    const p = tempProject('agent-script-recipes')
    try {
      refused(() => loadSuite(p.root, 'CustomerServiceAgent', '../goldens.json'), /Golden conversations file/)
    } finally {
      p.cleanup()
    }
  })

  it('never reads a trace file that turn-index.json places outside the session folder', () => {
    const d = tempDir()
    try {
      const session = join(d.root, 'session')
      mkdirSync(join(session, 'traces'), {recursive: true})
      writeFileSync(join(d.root, 'secret.json'), JSON.stringify({plan: [{function: {name: 'leaked'}, type: 'FunctionStep'}]}))
      writeFileSync(join(session, 'metadata.json'), JSON.stringify({agentId: 'A', sessionId: 's1'}))
      writeFileSync(join(session, 'transcript.jsonl'), [JSON.stringify({role: 'user', text: 'hi'}), JSON.stringify({role: 'agent', text: 'hello'})].join('\n'))
      writeFileSync(join(session, 'turn-index.json'), JSON.stringify({turns: [{role: 'user'}, {role: 'agent', traceFile: '../secret.json'}]}))
      const s = readSession(session)
      assert.equal(s.turns[0].traceStatus, 'missing')
      assert.deepEqual(s.turns[0].actions, [])
    } finally {
      d.cleanup()
    }
  })

  it('still reads the real preview sessions', () => {
    assert.equal(readSession(join(SESSION_FIXTURES, 'bundle-live')).turns[0].traceStatus, 'ok')
  })
})

describe('checkName and checkDate (input validation, CWE-20)', () => {
  it('accepts real names', () => {
    for (const [value, kind] of [
      ['CustomerServiceAgent', 'agent'],
      ['CustomerService_Agent', 'agent'],
      ['Passport-Dev', 'environment'],
      ['UAT 1', 'environment'],
      ['main', 'branch'],
      ['feature/US-0000025', 'branch'],
      ['my-dev-org', 'org'],
      ['user@example.com', 'org'],
      ['US-0000025', 'story'],
      ['a0WkO0000000BTJUA2', 'pipeline'],
    ] as const) {
      assert.equal(checkName(value, kind, 'value'), value)
    }
  })

  it('refuses names that could become options, paths or extra commands', () => {
    refused(() => checkName('-c', 'branch', '--to-branch'), /--to-branch "-c" is not a valid branch name/)
    refused(() => checkName('--upload-pack=evil', 'branch', '--to-branch'), /not a valid branch name/)
    refused(() => checkName('main/../../x', 'branch', '--to-branch'), /not a valid branch name/)
    refused(() => checkName('release.lock', 'branch', '--to-branch'), /not a valid branch name/)
    refused(() => checkName('../../etc/passwd', 'agent', '--agent'), /not a valid agent name/)
    refused(() => checkName('Agent X', 'agent', '--agent'), /not a valid agent name/)
    refused(() => checkName('dev; rm -rf ~', 'org', '--target-org'), /not a valid org name/)
    refused(() => checkName('Passport-Dev\nSTAMPED', 'environment', '--env'), /not a valid environment name/)
    refused(() => checkName('', 'story', 'Story'), /not a valid story name/)
  })

  it('checks --since is a real date', () => {
    assert.equal(checkDate('2026-10-25T16:00:00Z', '--since'), '2026-10-25T16:00:00Z')
    assert.equal(checkDate(undefined, '--since'), undefined)
    refused(() => checkDate('yesterday', '--since'), /--since "yesterday" is not a date/)
    refused(() => checkDate('2026-13-45', '--since'), /not a date/)
  })

  it('git refuses a branch name that starts with a dash before running anything', () => {
    refused(() => resolveBranch(tmpdir(), '--output=/tmp/x'), /not a valid branch name/)
  })
})

describe('cleanText (log injection, CWE-117)', () => {
  it('removes escape sequences, carriage returns and bidirectional overrides, and keeps newlines and tabs', () => {
    assert.equal(cleanText('ok\u001B[2J\u001B[1;1Hcleared'), 'okcleared')
    assert.equal(cleanText('a\u001B]0;title\u0007b'), 'ab')
    assert.equal(cleanText('fake\rREAL'), 'fake\nREAL')
    assert.equal(cleanText('safe‮exe.txt'), 'safeexe.txt')
    assert.equal(cleanText('bell\u0007\u0000'), 'bell')
    assert.equal(cleanText('line 1\nline 2\tend'), 'line 1\nline 2\tend')
  })

  it('keeps colour codes only when asked, and never other sequences', () => {
    assert.equal(cleanText('\u001B[33mtitle\u001B[39m', {keepColors: true}), '\u001B[33mtitle\u001B[39m')
    assert.equal(cleanText('\u001B[33mtitle\u001B[39m'), 'title')
    assert.equal(cleanText('\u001B[2Jx', {keepColors: true}), 'x')
  })

  it('cleans every text cell of a table', () => {
    assert.deepEqual(cleanRows([{n: 3, why: 'bad\u001B[2J'}]), [{n: 3, why: 'bad'}])
  })
})

describe('printed preview commands (OS command injection, CWE-78)', () => {
  const csa = runScan(join(SESSION_FIXTURES, '..', '..', 'fx', 'agent-script-recipes'), {agent: 'CustomerServiceAgent'}).agents[0]

  it('single-quotes utterances, so $( ), backticks and variables are never run', () => {
    const quoted = shellQuote('refund $(rm -rf ~) `whoami` $HOME; echo "x" \'y\'\nnext')
    assert.equal(quoted, "'refund $(rm -rf ~) `whoami` $HOME; echo ʼxʼ ʼyʼ next'")
    assert.equal((quoted.match(/'/g) ?? []).length, 2, 'only the two outer quotes')
    // PowerShell also treats typographic quotes as quotes, so they are replaced too.
    assert.equal(shellQuote('it’s “fine”'), "'itʼs ʼfineʼ'")
  })

  it('refuses an org or bundle name that is not a plain name', () => {
    const suite = draftSuite(csa, ['A refund request routes to the resolution subagent.'])
    refused(() => runPlan(suite, 'dev && curl evil.example'), /--target-org/)
    refused(() => runPlan({...suite, bundle: 'X; rm -rf ~'}, 'dev'), /bundle/)
  })
})

describe('size and pattern limits (resource exhaustion, CWE-770 / CWE-1333)', () => {
  it('refuses files larger than the limit', () => {
    const d = tempDir()
    try {
      const big = join(d.root, 'big.json')
      writeFileSync(big, '')
      truncateSync(big, MAX_FILE_BYTES + 1)
      refused(() => readTextFile(big), /Agent Passport reads files up to 20 MB/)
    } finally {
      d.cleanup()
    }
  })

  it('refuses overlong patterns and patterns that repeat a repeating group', () => {
    assert.ok(patternFrom('case (number|#)\\s*\\d+').test('Your case number 42'))
    refused(() => patternFrom('a'.repeat(301)), /longer than 300 characters/)
    refused(() => patternFrom('(a+)+$'), /repeats a group that already repeats/)
    refused(() => patternFrom('(\\w*)*x'), /repeats a group that already repeats/)
  })

  it('a stamp check fails with the reason instead of running an unsafe pattern', () => {
    const turn = {actions: [], reply: 'a'.repeat(40) + '!', traceStatus: 'ok' as const, transitions: [], utterance: 'hi'}
    const checks = checkTurn(turn, {expect: {inputsResolved: false, replyMatches: '(a+)+$'}, utterance: 'hi'}, 0)
    assert.deepEqual(checks.map((c) => [c.name, c.passed]), [['reply', false]])
    assert.match(checks[0].detail, /repeats a group that already repeats/)
  })
})

describe('xmlValues (regular expression injection, CWE-185)', () => {
  it('reads a real element', () => {
    assert.deepEqual(xmlValues('<a><botUser>agent@x.com</botUser></a>', 'botUser'), ['agent@x.com'])
  })

  it('refuses a tag that is not a plain XML element name, so it can never change the pattern', () => {
    for (const tag of ['a|b', '(a+)+', 'x.*', 'a>', '']) assert.throws(() => xmlValues('<a>1</a>', tag), /not a valid XML element name/)
  })
})
