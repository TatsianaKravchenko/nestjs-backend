/* Test double of a conversion worker that hangs on every task (a synchronous infinite loop). */
const { parentPort } = require('worker_threads');

parentPort.on('message', () => {
  for (;;) {
    /* spin */
  }
});
