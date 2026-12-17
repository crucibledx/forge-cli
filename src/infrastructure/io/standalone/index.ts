import {homedir} from 'node:os'

import {isGlobalMode} from '@domain/scope'
import {projectConfigExists, readProjectConfig} from '@infrastructure/config'

import type {IOService} from '../types'

export {isGlobalMode, setGlobalMode} from '@domain/scope'

export const standaloneIO: IOService = {
  buildContext: async (projectRoot) => {
    const loaded = await readProjectConfig(projectRoot)
    const hasProjectConfig = projectConfigExists(projectRoot)

    return {
      projectRoot,
      projectConfig: loaded?.config ?? null,
      hasProjectConfig,
      ignoredConfigKeys: loaded?.ignoredKeys ?? [],
    }
  },
  resolveProjectRoot: () => (isGlobalMode() ? homedir() : process.cwd()),
}
