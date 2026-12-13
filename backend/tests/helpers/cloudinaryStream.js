import { Writable } from 'node:stream';

// Keep fixture responses and option assertions identical to the original upload tests.
export function mockUploadStream(upload) {
  return (options, callback) => new Writable({
    write(buffer, _encoding, done) {
      Promise.resolve().then(() => upload(buffer, options)).then(
        result => callback(null, result), callback
      ).finally(done);
    },
  });
}
