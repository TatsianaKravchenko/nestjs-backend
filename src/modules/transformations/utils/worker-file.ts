import { dirname, extname, join } from 'path';

/**
 * Path of a worker script next to `callerFile` (pass `__filename`): `<name>.js`
 * in a build, `<name>.ts` under ts-jest.
 */
export const workerFile = (callerFile: string, name: string): string =>
  join(dirname(callerFile), `${name}${extname(callerFile)}`);
