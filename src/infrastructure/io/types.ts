import type {ProjectConfig} from '@domain/config/types'

export interface IOContext {
  projectRoot: string
  projectConfig: ProjectConfig | null
  hasProjectConfig: boolean
  /** Config keys forge does not read, as dotted paths; commands warn about them. */
  ignoredConfigKeys?: string[]
}

export interface IOService {
  buildContext: (projectRoot: string) => Promise<IOContext>
  resolveProjectRoot: () => string
}
