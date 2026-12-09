import {AgentiaCommand} from '@copado/agentia-plugin-sdk'
import {Errors, type Interfaces} from '@oclif/core'

import {ProjectError} from './errors.ts'
import {checkDate, checkName, cleanText} from './safety.ts'

/**
 * Base class for every passport command. Messages can contain text from project files, Copado or the agent, so they
 * are cleaned before they reach the terminal: control characters and escape sequences are removed. Colour codes are
 * kept, because the tables Agentia draws use them; table cells are cleaned separately (cleanRows) before drawing.
 */
export abstract class PassportCommand extends AgentiaCommand {
  override log(message = '', ...args: unknown[]): void {
    super.log(cleanText(message, {keepColors: true}), ...args.map((a) => (typeof a === 'string' ? cleanText(a) : a)))
  }

  /** A ProjectError anywhere in a command (a bad path, name or file) ends it with exit code 2 and its message. */
  protected override async catch(error: Error): Promise<unknown> {
    if (error instanceof ProjectError) return super.catch(new Errors.CLIError(cleanText(error.message), {exit: 2}))
    return super.catch(error)
  }

  override warn(input: Error | string): Error | string {
    return super.warn(typeof input === 'string' ? cleanText(input) : input)
  }

  override error(input: Error | string, options: Interfaces.PrettyPrintableError & {code?: string; exit: false}): void
  override error(input: Error | string, options?: Interfaces.PrettyPrintableError & {code?: string; exit?: number}): never
  override error(input: Error | string, options?: Interfaces.PrettyPrintableError & {code?: string; exit?: false | number}): void {
    const clean = typeof input === 'string' ? cleanText(input) : Object.assign(input, {message: cleanText(input.message)})
    return super.error(clean, options as Interfaces.PrettyPrintableError & {code?: string; exit?: number})
  }

  /**
   * Check every name-like flag before it is used in a file name, a Git command or a printed command. A bad value stops
   * the command with exit code 2 and says what is allowed.
   */
  protected checkInputs(values: Record<string, unknown>): void {
    const kinds = {
      agent: 'agent',
      env: 'environment',
      pipeline: 'pipeline',
      story: 'story',
      'target-org': 'org',
      to: 'environment',
      'to-branch': 'branch',
      'travel-to': 'environment',
      'travel-to-branch': 'branch',
    } as const
    try {
      for (const [flag, kind] of Object.entries(kinds)) {
        const value = values[flag]
        if (typeof value === 'string') checkName(value, kind, flag === 'story' ? 'Story' : `--${flag}`)
      }
      if (typeof values.since === 'string') checkDate(values.since, '--since')
    } catch (error) {
      if (error instanceof ProjectError) this.error(error.message, {exit: 2})
      throw error
    }
  }
}
