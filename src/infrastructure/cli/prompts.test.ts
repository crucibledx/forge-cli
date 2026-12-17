import * as clack from '@clack/prompts'
import {afterEach, beforeEach, describe, expect, it, spyOn} from 'bun:test'

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('prompts wrappers', () => {
  const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
  const setTTY = (value: boolean) => Object.defineProperty(process.stdin, 'isTTY', {value, configurable: true})
  beforeEach(() => setTTY(true))
  afterEach(() => {
    if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
    else delete (process.stdin as {isTTY?: boolean}).isTTY
  })

  describe('without a terminal on stdin', () => {
    it('every prompt throws NonInteractiveError naming the question instead of waiting for input', async () => {
      setTTY(false)
      const spies = (['confirm', 'text', 'select', 'multiselect'] as const).map((name) => spyOn(clack, name))
      const {confirm, multiselect, NonInteractiveError, select, text} = await import('./prompts')
      const asks = [
        () => confirm({message: 'Continue?'}),
        () => text({message: 'Enter name:'}),
        () => select({message: 'Pick one:', options: [{value: 'a'}]}),
        () => multiselect({message: 'Pick many:', options: [{value: 'a'}]}),
      ]
      for (const [index, ask] of asks.entries()) {
        const question = ['Continue?', 'Enter name:', 'Pick one:', 'Pick many:'][index]
        const error = await ask().catch((caught: unknown) => caught)
        expect(error).toBeInstanceOf(NonInteractiveError)
        expect((error as Error).message).toContain(`Cannot ask "${question}": stdin is not a terminal`)
      }
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled()
        spy.mockRestore()
      }
    })
  })
  describe('confirm', () => {
    it('returns true when clack resolves true', async () => {
      spyOn(clack, 'confirm').mockResolvedValue(true as never)
      spyOn(clack, 'isCancel').mockReturnValue(false)

      const {confirm} = await import('./prompts')
      const result = await confirm({message: 'Continue?'})
      expect(result).toBe(true)
    })

    it('returns false when clack resolves false', async () => {
      spyOn(clack, 'confirm').mockResolvedValue(false as never)
      spyOn(clack, 'isCancel').mockReturnValue(false)

      const {confirm} = await import('./prompts')
      const result = await confirm({message: 'Continue?'})
      expect(result).toBe(false)
    })

    it('calls process.exit(0) on cancel', async () => {
      spyOn(clack, 'confirm').mockResolvedValue(Symbol('clack:cancel') as never)
      spyOn(clack, 'isCancel').mockReturnValue(true)
      spyOn(clack, 'cancel').mockImplementation(() => {})
      const exitSpy = spyOn(process, 'exit').mockImplementation((() => {}) as never)

      const {confirm} = await import('./prompts')
      await confirm({message: 'Continue?'})

      expect(exitSpy).toHaveBeenCalledWith(0)
      exitSpy.mockRestore()
    })
  })

  describe('text', () => {
    it('returns the entered string', async () => {
      spyOn(clack, 'text').mockResolvedValue('hello' as never)
      spyOn(clack, 'isCancel').mockReturnValue(false)

      const {text} = await import('./prompts')
      const result = await text({message: 'Enter name:'})
      expect(result).toBe('hello')
    })

    it('calls process.exit(0) on cancel', async () => {
      spyOn(clack, 'text').mockResolvedValue(Symbol('clack:cancel') as never)
      spyOn(clack, 'isCancel').mockReturnValue(true)
      spyOn(clack, 'cancel').mockImplementation(() => {})
      const exitSpy = spyOn(process, 'exit').mockImplementation((() => {}) as never)

      const {text} = await import('./prompts')
      await text({message: 'Enter name:'})

      expect(exitSpy).toHaveBeenCalledWith(0)
      exitSpy.mockRestore()
    })
  })

  describe('select', () => {
    it('returns the selected value', async () => {
      spyOn(clack, 'select').mockResolvedValue('option-a' as never)
      spyOn(clack, 'isCancel').mockReturnValue(false)

      const {select} = await import('./prompts')
      const result = await select({
        message: 'Pick one:',
        options: [{value: 'option-a', label: 'Option A'}],
      })
      expect(result).toBe('option-a')
    })

    it('calls process.exit(0) on cancel', async () => {
      spyOn(clack, 'select').mockResolvedValue(Symbol('clack:cancel') as never)
      spyOn(clack, 'isCancel').mockReturnValue(true)
      spyOn(clack, 'cancel').mockImplementation(() => {})
      const exitSpy = spyOn(process, 'exit').mockImplementation((() => {}) as never)

      const {select} = await import('./prompts')
      await select({message: 'Pick one:', options: [{value: 'a'}]})

      expect(exitSpy).toHaveBeenCalledWith(0)
      exitSpy.mockRestore()
    })
  })

  describe('multiselect', () => {
    it('returns the selected values array', async () => {
      spyOn(clack, 'multiselect').mockResolvedValue(['a', 'b'] as never)
      spyOn(clack, 'isCancel').mockReturnValue(false)

      const {multiselect} = await import('./prompts')
      const result = await multiselect({
        message: 'Pick many:',
        options: [{value: 'a'}, {value: 'b'}],
      })
      expect(result).toEqual(['a', 'b'])
    })

    it('calls process.exit(0) on cancel', async () => {
      spyOn(clack, 'multiselect').mockResolvedValue(Symbol('clack:cancel') as never)
      spyOn(clack, 'isCancel').mockReturnValue(true)
      spyOn(clack, 'cancel').mockImplementation(() => {})
      const exitSpy = spyOn(process, 'exit').mockImplementation((() => {}) as never)

      const {multiselect} = await import('./prompts')
      await multiselect({message: 'Pick many:', options: [{value: 'a'}]})

      expect(exitSpy).toHaveBeenCalledWith(0)
      exitSpy.mockRestore()
    })
  })

  describe('intro', () => {
    it('calls clack.intro with bold-wrapped message', async () => {
      const introSpy = spyOn(clack, 'intro').mockImplementation(() => {})

      const {intro} = await import('./prompts')
      intro('Hello World')

      expect(introSpy).toHaveBeenCalledTimes(1)
      const arg = introSpy.mock.calls[0][0] as string
      expect(arg).toContain('Hello World')
      introSpy.mockRestore()
    })
  })

  describe('outro', () => {
    it('calls clack.outro with the message', async () => {
      const outroSpy = spyOn(clack, 'outro').mockImplementation(() => {})

      const {outro} = await import('./prompts')
      outro('Bye!')

      expect(outroSpy).toHaveBeenCalledWith('Bye!')
      outroSpy.mockRestore()
    })
  })

  describe('spinner', () => {
    const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    const setStdoutTTY = (value: boolean) => Object.defineProperty(process.stdout, 'isTTY', {value, configurable: true})
    afterEach(() => {
      if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
      else delete (process.stdout as {isTTY?: boolean}).isTTY
    })

    it('returns the clack spinner when stdout is a terminal', async () => {
      setStdoutTTY(true)
      const spinnerSpy = spyOn(clack, 'spinner')

      const {spinner} = await import('./prompts')
      spinner()

      expect(spinnerSpy).toHaveBeenCalledTimes(1)
      spinnerSpy.mockRestore()
    })

    it('prints only the final line, with no cursor control, when stdout is not a terminal (#168)', async () => {
      setStdoutTTY(false)
      const spinnerSpy = spyOn(clack, 'spinner')
      const written: string[] = []
      const writeSpy = spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
        written.push(String(chunk))
        return true
      })

      const {spinner} = await import('./prompts')
      const s = spinner()
      s.start('Scanning')
      s.message('Still scanning')
      s.stop('Scan complete')
      s.stop('Stopped twice')
      const failing = spinner()
      failing.start('Checking')
      failing.error()
      const cleared = spinner()
      cleared.start('Hidden')
      cleared.clear()
      writeSpy.mockRestore()

      const output = written.join('')
      expect(spinnerSpy).not.toHaveBeenCalled()
      expect(output).not.toContain('\x1b[')
      expect(output).toContain(`${clack.symbol('submit')}  Scan complete\n`)
      expect(output).toContain(`${clack.symbol('error')}  Checking\n`)
      for (const absent of ['Scanning', 'Still scanning', 'Stopped twice', 'Hidden'])
        expect(output).not.toContain(absent)
      spinnerSpy.mockRestore()
    })
  })
})
