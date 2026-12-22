// Node ESM loader hook redirecting `sdk` and `sdk/db` to our node:sqlite mock.
import { register } from 'node:module';

const hookSource = `
const MOCK_URL = ${JSON.stringify(new URL('./sdk.js', import.meta.url).href)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'sdk' || specifier === 'sdk/db' || specifier === 'sdk/api' || specifier === 'sdk/kv' || specifier === 'sdk/cache' || specifier === 'sdk/tasks') {
    return { url: MOCK_URL, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`;

register(`data:text/javascript;base64,${Buffer.from(hookSource).toString('base64')}`);
