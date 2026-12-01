import base from '@jakeboone02/lib-tools/oxfmt';
import type { OxfmtConfig } from 'oxfmt';

const config: OxfmtConfig = { ...base, ignorePatterns: ['ci/src/examples.ts'] };

export default config;
