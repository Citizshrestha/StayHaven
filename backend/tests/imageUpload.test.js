import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import sharp from 'sharp';
import { imageUpload, uploadToCloudinary } from '../middleware/upload.js';
import cloudinary from '../config/cloudinary.js';
import { mockUploadStream } from './helpers/cloudinaryStream.js';
import { cloudinaryPublicId } from '../controllers/hotelListingController.js';

const makeImage = (format, width = 2) =>
  sharp({ create: { width, height: 2, channels: 3, background: 'white' } }).toFormat(format).toBuffer();

test('multipart limits, actual decoding and admission control', async t => {
  const app = express();
  const held = [];
  app.use((req, res, next) => { req.user = { _id: req.params.id || 'test-user' }; next(); });
  app.post('/image', imageUpload('image', 2048), (req, res) => {
    if (req.query.hold) held.push(res);
    else res.sendStatus(201);
  });
  app.post('/photos', imageUpload('photos', 2048, 2), (req, res) => {
    res.json(req.files.map(file => Boolean(file.buffer)));
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const png = await makeImage('png');
  const post = (buffer, { type = 'png', count = 1, fields = 0, path = '/image' } = {}) => {
    const body = new FormData();
    for (let i = 0; i < fields; i++) body.append('field' + i, 'value');
    for (let i = 0; i < count; i++) body.append(path === '/photos' ? 'photos' : 'image',
      new Blob([buffer], { type: 'image/' + type }), 'guest.' + type);
    return fetch(base + path, { method: 'POST', body });
  };
  for (const type of ['png', 'jpeg', 'webp']) {
    assert.equal((await post(await makeImage(type), { type })).status, 201);
  }
  assert.equal((await post(Buffer.alloc(3000))).status, 413);
  assert.equal((await post(Buffer.alloc(600000))).status, 413);
  assert.equal((await post(png, { count: 2 })).status, 400);
  assert.equal((await post(png, { count: 3, path: '/photos' })).status, 400);
  assert.equal((await post(png, { fields: 25 })).status, 400);
  assert.equal((await post(png, { type: 'webp' })).status, 400);
  assert.equal((await post(png.subarray(0, 40))).status, 400);
  assert.equal((await post(await makeImage('png', 10001))).status, 400);
  assert.deepEqual(await (await post(png, { count: 2, path: '/photos' })).json(), [true, true]);
  const pending = Array.from({ length: 4 }, () => post(png, { path: '/image?hold=1' }));
  for (let i = 0; i < 100 && held.length < 4; i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(held.length, 4);
  assert.equal((await post(png)).status, 503);
  for (const res of held) res.sendStatus(201);
  await Promise.all(pending);
  assert.equal((await post(png)).status, 201);
});

test('profile uploads use opaque paths and unique IDs, with safe provider errors', async t => {
  const png = await makeImage('png');
  const calls = [];
  t.mock.method(cloudinary.uploader, 'upload_stream', mockUploadStream(async (bytes, options) => {
    assert.deepEqual(bytes, png);
    calls.push(options);
    return { secure_url: 'https://example.test/image.png' };
  }));
  for (let i = 0; i < 2; i++) await uploadToCloudinary(png, { fullname: 'Guest Name', role: 'superadmin' });
  assert.equal(calls[0].folder, 'StayHaven/profiles');
  assert.equal(calls[0].overwrite, false);
  assert.match(calls[0].public_id, /^[a-f0-9-]{36}$/);
  assert.notEqual(calls[0].public_id, calls[1].public_id);
  cloudinary.uploader.upload_stream.mock.mockImplementation(mockUploadStream(async () => { throw new Error('private detail'); }));
  await assert.rejects(uploadToCloudinary(png), { message: 'Image storage unavailable' });
});

test('only direct photos from the managed hotel and configured cloud can be destroyed', () => {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME || 'test';
  process.env.CLOUDINARY_CLOUD_NAME = cloud;
  const id = 'StayHaven/hotels/123/photos/existing-photo';
  const url = 'https://res.cloudinary.com/' + cloud + '/image/upload/v1/' + id + '.jpg';
  assert.equal(cloudinaryPublicId(url, '123'), id);
  assert.equal(cloudinaryPublicId(url, '456'), null);
  assert.equal(cloudinaryPublicId(url.replace('res.cloudinary.com', 'example.test'), '123'), null);
  assert.equal(cloudinaryPublicId(url.replace('/' + cloud + '/', '/other-cloud/'), '123'), null);
  assert.equal(cloudinaryPublicId('https://example.test/old-picture.jpg', '123'), null);
});
