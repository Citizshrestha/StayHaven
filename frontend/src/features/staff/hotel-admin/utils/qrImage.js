// Prepares a payment QR picture for upload: scales it down (QR codes stay
// sharp at 1000 px) and re-encodes it, so phone screenshots fit the limit.
export const QR_UPLOAD_MAX_BYTES = 600 * 1024;
const MAX_SIDE = 1000;
const TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];

const loadImage = (file) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => resolve({ img, url });
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This file could not be opened as an image.')); };
  img.src = url;
});

const toBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

export async function prepareQrImage(file) {
  if (!file) throw new Error('Choose an image.');
  if (!TYPES.includes(file.type)) throw new Error('Use a PNG, JPEG or WEBP image.');
  if (file.size > 15 * 1024 * 1024) throw new Error('That image is over 15 MB. Use a screenshot of the QR instead.');
  const { img, url } = await loadImage(file);
  try {
    if (img.naturalWidth < 120 || img.naturalHeight < 120) throw new Error('That image is too small for a phone to scan. Use one at least 300 px wide.');
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; // transparent PNGs scan badly on dark screens
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    let found = null;
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        const codes = await new window.BarcodeDetector({ formats: ['qr_code'] }).detect(canvas);
        found = codes.length > 0;
      } catch { found = null; }
    }

    let blob = await toBlob(canvas, 'image/png');
    if (!blob || blob.size > QR_UPLOAD_MAX_BYTES) blob = await toBlob(canvas, 'image/jpeg', 0.92);
    if (!blob || blob.size > QR_UPLOAD_MAX_BYTES) blob = await toBlob(canvas, 'image/jpeg', 0.8);
    if (!blob || blob.size > QR_UPLOAD_MAX_BYTES) throw new Error('That image is still too large after shrinking. Crop it to just the QR code.');
    const ext = blob.type === 'image/png' ? 'png' : 'jpg';
    return {
      file: new File([blob], `payment-qr.${ext}`, { type: blob.type }),
      preview: URL.createObjectURL(blob),
      // true / false when the browser can look for a QR code, null when it can't
      qrFound: found,
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}
