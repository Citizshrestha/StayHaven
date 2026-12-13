import multer from 'multer';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import cloudinary from '../config/cloudinary.js';
import { uploadLimiter } from './rateLimiter.js';

const MB = 1024 * 1024;
const maxPixels = 32_000_000;
let active = 0;
let reservedBytes = 0;

export const isAllowedImageBuffer = (buffer) => {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
    const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const png = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const webp = buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    return jpeg || png || webp;
};

async function validateImage(file) {
  if (!isAllowedImageBuffer(file.buffer)) throw new Error('Invalid image');
  const image = sharp(file.buffer, { limitInputPixels: maxPixels, failOn: 'warning' });
  const { format, width, height, pages } = await image.metadata();
  const mime = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  if (mime !== 'image/' + format || width > 10000 || height > 10000 || pages > 1) {
    throw new Error('Unsupported image');
  }
  // Decode the image, including the payload beyond the signature and headers.
  await image.timeout({ seconds: 8 }).resize(1, 1, { fit: 'fill' }).raw().toBuffer();
}

// Reserve space for the whole batch before Multer starts buffering it.
export function imageUpload(field, fileSize = 5 * MB, files = 1) {
  const parser = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize, files, fields: 24, fieldSize: 16384, fieldNameSize: 64, parts: files + 25 },
    fileFilter: (_req, file, done) => {
      if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype)) done(null, true);
      else done(new Error('Invalid image type'));
    },
  });
  const parse = files === 1 ? parser.single(field) : parser.array(field, files);
  const budget = fileSize * files + 512 * 1024;
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) return next();
    return uploadLimiter(req, res, error => {
      if (error) return next(error);
      if (Number(req.headers['content-length']) > budget) {
        return res.status(413).json({ success: false, message: 'Upload too large.' });
      }
      if (active >= 4 || reservedBytes + budget > 64 * MB) {
        return res.status(503).json({ success: false, message: 'Uploads are busy. Please retry shortly.' });
      }
      active++;
      reservedBytes += budget;
      let bytes = 0;
      const abort = (status, message) => {
        if (res.headersSent || res.destroyed) return;
        res.setHeader('Connection', 'close');
        res.status(status).json({ success: false, message });
        res.once('finish', () => req.destroy());
      };
      const timer = setTimeout(() => abort(408, 'Image upload timed out.'), 25000);
      const measure = chunk => {
        bytes += chunk.length;
        if (bytes > budget) abort(413, 'Upload too large.');
      };
      req.on('data', measure);
      res.once('close', () => {
        clearTimeout(timer);
        req.off('data', measure);
        active--;
        reservedBytes -= budget;
      });
      parse(req, res, async err => {
        clearTimeout(timer);
        req.off('data', measure);
        if (res.headersSent || res.destroyed) return;
        if (err) {
          const large = err.code === 'LIMIT_FILE_SIZE';
          return res.status(large ? 413 : 400).json({ success: false,
            message: large ? 'Image exceeds the file size limit.' : 'Invalid image upload.' });
        }
        try {
          for (const file of req.files || (req.file ? [req.file] : [])) {
            if (res.destroyed || res.headersSent) return;
            try {
              await validateImage(file);
            } catch (error) {
              if (files === 1) throw error;
              // Gallery uploads already report partial success and skip invalid photos.
              file.buffer = null;
            }
          }
        } catch {
          if (!res.destroyed && !res.headersSent) {
            res.status(400).json({ success: false, message: 'Choose a valid JPEG, PNG or WebP image up to 32 megapixels.' });
          }
          return;
        }
        if (!res.destroyed && !res.headersSent) next();
      });
    });
  };
}

export function uploadImageStream(buffer, options) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('Image storage unavailable'));
    try {
      const stream = cloudinary.uploader.upload_stream(
        { timeout: 20000, overwrite: false, ...options },
        (err, result) => err || !result ? fail() : resolve(result)
      );
      stream.once('error', fail);
      stream.end(buffer);
    } catch { fail(); }
  });
}

export function uploadToCloudinary(fileBuffer, options = {}) {
  if (!isAllowedImageBuffer(fileBuffer)) {
    throw Object.assign(new Error('The file is not a valid JPEG, PNG or WEBP image'), { status: 400 });
  }
  return uploadImageStream(fileBuffer, {
    folder: options.folder || 'StayHaven/profiles',
    public_id: options.publicId || randomUUID(),
    ...(options.publicId && { overwrite: true, invalidate: true }),
    transformation: options.transformation || [
      { width: 300, height: 300, crop: 'fill', gravity: 'face' },
      { quality: 'auto', fetch_format: 'auto' },
    ],
  });
}
