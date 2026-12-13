import { readFileSync, writeFileSync } from 'node:fs';
import { validateProductionBuild } from './productionBuild.mjs';

const sources = validateProductionBuild(process.env, {
  allowLocalApi: process.env.ALLOW_LOCAL_API_IN_PROD_BUILD === 'true',
});
const template = readFileSync(new URL('../frontend/nginx.conf', import.meta.url), 'utf8');
if (!template.includes('__CONNECT_SOURCES__')) throw new Error('Missing Nginx connection policy placeholder');
writeFileSync('default.conf.template', template.replaceAll('__CONNECT_SOURCES__', sources.join(' ')));
