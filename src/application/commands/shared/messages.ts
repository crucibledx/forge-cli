export const SHARED_MESSAGES = {
  errors: {
    noConfig: 'No project config found',
    noConfigHint: 'Run `forge init` to create one.',
  },
  ignoredConfigKeys: (keys: string[]) =>
    `forge.config.yaml has keys forge does not read; they have no effect: ${keys.join(', ')}`,
} as const
