import * as clack from '@clack/prompts'
import pc from 'picocolors'

/**
 * Thrown instead of prompting when stdin is not a terminal: clack would otherwise wait for a keypress that never
 * comes, so an agent, provisioning script or CI job hangs.
 */
export class NonInteractiveError extends Error {
  constructor(question: string) {
    super(
      `Cannot ask "${question}": stdin is not a terminal. Run this command in an interactive terminal. To set forge ` +
        'up from a script, run "forge init --yes" (with --harness and --source) or write .crucible/forge.config.yaml, ' +
        'then run "forge sync"; "forge uninstall --yes" removes it without asking.',
    )
    this.name = 'NonInteractiveError'
  }
}

function requireTerminal(question: string): void {
  if (!process.stdin.isTTY) throw new NonInteractiveError(question)
}

export async function select(options: {
  message: string
  options: Array<{value: string; label?: string; hint?: string}>
  initialValue?: string
}): Promise<string> {
  requireTerminal(options.message)
  const result = await clack.select({
    message: options.message,
    options: options.options as Array<{value: string; label?: string; hint?: string}>,
    initialValue: options.initialValue,
  })

  if (clack.isCancel(result)) {
    clack.cancel('Operation cancelled.')
    process.exit(0)
  }

  return result
}

export async function multiselect(options: {
  message: string
  options: Array<{value: string; label?: string; hint?: string}>
  initialValues?: string[]
  required?: boolean
}): Promise<string[]> {
  requireTerminal(options.message)
  const result = await clack.multiselect({
    message: options.message,
    options: options.options as Array<{value: string; label?: string; hint?: string}>,
    initialValues: options.initialValues,
    required: options.required ?? false,
  })

  if (clack.isCancel(result)) {
    clack.cancel('Operation cancelled.')
    process.exit(0)
  }

  return result as string[]
}

export async function text(options: {
  message: string
  placeholder?: string
  defaultValue?: string
  initialValue?: string
  validate?: (value: string | undefined) => string | undefined
}): Promise<string> {
  requireTerminal(options.message)
  const result = await clack.text({
    message: options.message,
    placeholder: options.initialValue ? undefined : options.placeholder,
    defaultValue: options.defaultValue,
    initialValue: options.initialValue,
    validate: options.validate,
  })

  if (clack.isCancel(result)) {
    clack.cancel('Operation cancelled.')
    process.exit(0)
  }

  return result as string
}

export async function confirm(options: {message: string; initialValue?: boolean}): Promise<boolean> {
  requireTerminal(options.message)
  const result = await clack.confirm({
    message: options.message,
    initialValue: options.initialValue ?? true,
  })

  if (clack.isCancel(result)) {
    clack.cancel('Operation cancelled.')
    process.exit(0)
  }

  return result as boolean
}

/** Like `confirm`, but a cancelled prompt answers no instead of exiting, so the caller decides the exit code. */
export async function confirmOrCancel(options: {message: string; initialValue?: boolean}): Promise<boolean> {
  requireTerminal(options.message)
  const result = await clack.confirm({message: options.message, initialValue: options.initialValue ?? false})
  return !clack.isCancel(result) && result === true
}

export function intro(message: string): void {
  clack.intro(pc.bold(message))
}

export function outro(message: string): void {
  clack.outro(message)
}

/**
 * clack's spinner hides the cursor and repaints its line even when stdout is not a terminal, so redirected output and
 * CI logs would carry raw escape codes. There, only the final line is printed, as plain log output.
 */
export function spinner(): clack.SpinnerResult {
  return process.stdout.isTTY ? clack.spinner() : staticSpinner()
}

function staticSpinner(): clack.SpinnerResult {
  let message = ''
  let active = false
  const finish = (state: 'submit' | 'cancel' | 'error', text?: string) => {
    if (!active) return
    active = false
    clack.log.message(text || message, {symbol: clack.symbol(state)})
  }
  return {
    start: (text = '') => {
      active = true
      message = text
    },
    message: (text) => {
      if (text) message = text
    },
    stop: (text) => finish('submit', text),
    cancel: (text) => finish('cancel', text),
    error: (text) => finish('error', text),
    clear: () => {
      active = false
    },
    isCancelled: false,
  }
}

export const log = clack.log
