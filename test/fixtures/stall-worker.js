/* Test double of a conversion worker: 'stall' never returns, 'crash' dies. */
const { parentPort } = require('worker_threads');

parentPort.on('message', ({ id, payload }) => {
  if (payload === 'stall') {
    // A synchronous infinite loop, like a pathological document in a parser.
    for (;;) {
      /* spin */
    }
  }
  if (payload === 'crash') process.exit(1);
  if (payload === 'fail') {
    parentPort.postMessage({ id, ok: false, code: 'invalid_input' });
    return;
  }
  parentPort.postMessage({ id, ok: true, result: payload });
});
