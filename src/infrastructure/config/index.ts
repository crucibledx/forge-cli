import {getProjectConfigPath, loadProjectConfig, projectConfigExists} from './loader'
import type {ConfigService} from './types'
import {writeProjectConfig} from './writer'

export * from './alias'
export * from './last-sync'
export * from './loader'
export * from './plugin-entry'
export * from './state'
export * from './types'
export * from './writer'

export const configService: ConfigService = {
  loadProjectConfig,
  getProjectConfigPath,
  projectConfigExists,
  writeProjectConfig,
}
