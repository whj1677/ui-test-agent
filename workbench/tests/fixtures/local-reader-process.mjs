import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {readLocalPythonDocument} from '../../server/requirements/local-python-reader.mjs';

// Exercise the production lifecycle with a helper whose close event the test controls.
export function localReaderProcess(options = {}) {
  const ready = Promise.withResolvers();
  const host = {ready:ready.promise, kills:0, cleanups:0};
  function spawnImpl(_exe, [mode]) {
    const child = new EventEmitter();
    for (const stream of ['stdin','stdout','stderr']) child[stream] = new PassThrough();
    child.kill = () => { host.kills++; return true; };
    child.stdin.once('data', bytes => {
      if (mode === 'read') ready.resolve({child, ...JSON.parse(bytes)});
      else {
        host.cleanups++;
        setImmediate(() => { child.stdout.write('{"status":"OK"}'); child.emit('close', 0); });
      }
    });
    return child;
  }
  host.read = input => readLocalPythonDocument({...input, stopTimeoutMs:30, ...options, spawnImpl});
  return host;
}
