import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs'
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path'

import {ProjectError} from './errors.ts'

/**
 * Input and output safety. Every path, name and piece of outside text the plugin uses goes through one of these
 * helpers, so the rules live in one place:
 * - files are only read and written inside the project (no "..", no absolute paths elsewhere, no symlinks out);
 * - names are checked against what Salesforce, Copado and Git actually allow before they reach a file name or a command;
 * - text from files, Copado or the agent is cleaned before it is printed to a terminal;
 * - files and patterns have size limits.
 */

/** Largest file the plugin reads. Real metadata, traces and passport files are far smaller. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024

/** Is `target` the same as `base` or inside it? Both must be absolute. */
export function isInside(base: string, target: string): boolean {
  const rel = relative(base, target)
  return rel === '' || (!isAbsolute(rel) && rel.split(sep)[0] !== '..')
}

/** The real path of the deepest part of `path` that exists, so a symlink anywhere on the way is followed. */
function realExisting(path: string): string {
  let probe = path
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) return probe
    probe = parent
  }
  return realpathSync(probe)
}

/**
 * Resolve `path` against `root` and make sure the result stays inside `root`, also after following symlinks.
 * `what` names the input in the error message, for example "--out".
 */
export function insideRoot(root: string, path: string, what: string): string {
  if (typeof path !== 'string' || path.length === 0) throw new ProjectError(`${what} is empty.`)
  if (/[\0\r\n]/.test(path)) throw new ProjectError(`${what} contains a control character.`)
  const base = resolve(root)
  const target = resolve(base, path)
  if (!isInside(base, target) || !isInside(realExisting(base), realExisting(target))) {
    throw new ProjectError(`${what} must point inside the project folder (${base}), not to ${cleanText(path)}.`)
  }
  return target
}

/** Read a UTF-8 text file, refusing anything larger than MAX_FILE_BYTES. */
export function readTextFile(path: string): string {
  const size = statSync(path).size
  if (size > MAX_FILE_BYTES) throw new ProjectError(`${path} is ${Math.round(size / 1024 / 1024)} MB; Agent Passport reads files up to ${MAX_FILE_BYTES / 1024 / 1024} MB.`)
  return readFileSync(path, 'utf8')
}

const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g
const ANSI = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[@-Z\\-_])/g

/**
 * Remove terminal escape sequences, control characters and bidirectional overrides from outside text before it is
 * printed, so a criterion, an agent reply or a file name cannot fake log lines or change the terminal. Newlines and
 * tabs are kept.
 */
export function cleanText(text: string, options: {keepColors?: boolean} = {}): string {
  const keep = options.keepColors ? (seq: string) => (/^\u001B\[[0-9;]*m$/.test(seq) ? seq : '') : () => ''
  const parts = String(text).split(/(\u001B\[[0-9;]*m)/)
  // Colour codes (ESC [ ... m) can only be kept when asked; every other escape sequence is always removed.
  return parts.map((part, i) => (i % 2 === 1 ? keep(part) : part.replace(ANSI, '').replace(/\r\n?/g, '\n').replace(CONTROL, ''))).join('')
}

/** Clean every string value in table rows, so text from files, Copado or the agent cannot change the terminal. */
export function cleanRows<T extends object>(rows: T[]): T[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'string' ? cleanText(v) : v])) as T)
}

type NameKind = 'agent' | 'branch' | 'environment' | 'org' | 'pipeline' | 'story'

const NAME_RULES: Record<NameKind, {example: string; pattern: RegExp}> = {
  // Salesforce developer names, bundle folders and bot names: letters, digits, underscores (dots and dashes tolerated).
  agent: {example: 'CustomerServiceAgent', pattern: /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/},
  // Git branch names; further rules are checked below.
  branch: {example: 'main or release/QA', pattern: /^[A-Za-z0-9_][A-Za-z0-9_./+-]{0,199}$/},
  // Copado environment names can contain spaces, for example "UAT 1".
  environment: {example: 'Passport-Dev', pattern: /^[A-Za-z0-9_][A-Za-z0-9 _.()-]{0,79}$/},
  // Salesforce CLI aliases and usernames.
  org: {example: 'my-dev-org or user@example.com', pattern: /^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,99}$/},
  // Copado pipeline Ids or names.
  pipeline: {example: 'a0WkO0000000BTJUA2 or "Agent Pipeline"', pattern: /^[A-Za-z0-9_][A-Za-z0-9 _.()-]{0,119}$/},
  // Copado user story names or record Ids.
  story: {example: 'US-0000025', pattern: /^[A-Za-z0-9_][A-Za-z0-9_-]{0,39}$/},
}

/** Check a name before it is used in a file name, a Git command or a printed command. Returns it unchanged. */
export function checkName(value: string, kind: NameKind, what: string): string {
  const rule = NAME_RULES[kind]
  const ok =
    typeof value === 'string' &&
    rule.pattern.test(value) &&
    (kind !== 'branch' || (!value.includes('..') && !value.includes('//') && !value.endsWith('/') && !value.endsWith('.') && !value.endsWith('.lock')))
  if (!ok) throw new ProjectError(`${what} "${cleanText(String(value)).slice(0, 80)}" is not a valid ${kind} name (for example ${rule.example}).`)
  return value
}

/** Like checkName, for an optional flag. */
export const checkOptionalName = (value: string | undefined, kind: NameKind, what: string): string | undefined =>
  value === undefined ? undefined : checkName(value, kind, what)

/** An ISO 8601 date-time, as accepted by --since. */
export function checkDate(value: string | undefined, what: string): string | undefined {
  if (value === undefined) return undefined
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ProjectError(`${what} "${cleanText(value).slice(0, 40)}" is not a date (use ISO 8601, for example 2026-10-25T16:00:00Z).`)
  }
  return value
}

/** Characters PowerShell treats as quotes (it accepts typographic quotes too), plus the plain ones. */
const QUOTES = /['"\u2018\u2019\u201A\u201B\u201C\u201D\u201E]/g

/**
 * Quote text as one argument in a command the user will copy and run. Single quotes are literal in both POSIX shells
 * and PowerShell, so nothing inside can run: no $( ), backticks or variables. Any quote character inside becomes the
 * apostrophe-like letter \u02BC, which no shell treats as a quote, and line breaks become spaces. Stamp compares
 * utterances with quotes folded together, so the saved session still matches the golden conversation.
 */
export function shellQuote(text: string): string {
  return `'${cleanText(text).replace(/[\n\t]+/g, ' ').replace(QUOTES, '\u02BC')}'`
}

/** Fold every kind of quote, including the one shellQuote writes, to a plain apostrophe. */
export const foldQuotes = (text: string): string => text.replace(/['"\u2018\u2019\u201A\u201B\u201C\u201D\u201E\u02BC]/g, "'")

/** Longest regular expression a golden conversation may use, and the longest reply it is tested against. */
export const MAX_PATTERN_LENGTH = 300
export const MAX_REPLY_LENGTH = 20_000

/** Build a case-insensitive regular expression from a golden conversation, refusing overlong or nested-repeat patterns. */
export function patternFrom(source: string): RegExp {
  if (source.length > MAX_PATTERN_LENGTH) throw new ProjectError(`The pattern "${cleanText(source).slice(0, 40)}..." is longer than ${MAX_PATTERN_LENGTH} characters.`)
  // A repeated group that itself repeats, like (a+)+ or (\w*)*, can take exponential time on some inputs.
  if (/\((?:[^()\\]|\\.)*[+*}]\)[+*{]/.test(source)) throw new ProjectError(`The pattern "${cleanText(source).slice(0, 40)}" repeats a group that already repeats; simplify it.`)
  return new RegExp(source, 'i')
}

/** Escape text so it matches literally inside a regular expression. */
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
