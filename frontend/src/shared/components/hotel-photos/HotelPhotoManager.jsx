import React, { useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { ArrowLeft, ArrowRight, ImagePlus, Info, Star, Trash2, Upload } from 'lucide-react';
import {
  PHOTOS_MAX,
  PHOTOS_PER_UPLOAD,
  arrangeHotelPhotos,
  checkPhotoFiles,
  errorText,
  uploadHotelPhotos,
} from '../../../core/api/services/hotelListing.service';
import './HotelPhotoManager.css';

/**
 * The photos on a hotel's public page. Every action saves straight away.
 * Used in the hotel dashboard (Hotel Listing) and the superadmin's Edit Hotel.
 *
 * props:
 *   hotelId, images, usingStockPhoto
 *   onChange(listing)  the hotel's listing as the server now has it
 *   onReload()         fetch again (the photos changed somewhere else)
 *   disabled           read-only
 */
export default function HotelPhotoManager({ hotelId, images = [], usingStockPhoto = false, onChange, onReload, disabled = false }) {
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null); // { count, percent } while uploading
  const [confirming, setConfirming] = useState(null); // index of the photo being removed
  const [dragOver, setDragOver] = useState(false);

  const realCount = usingStockPhoto ? 0 : images.length;
  const room = PHOTOS_MAX - realCount;
  const locked = disabled || busy;

  const upload = async (fileList) => {
    if (locked) return;
    const { files, note } = checkPhotoFiles(fileList, room);
    if (note) toast.warn(note);
    if (!files.length) return;
    setBusy(true);
    setProgress({ count: files.length, percent: 0 });
    try {
      const res = await uploadHotelPhotos(hotelId, files, (percent) => setProgress({ count: files.length, percent }));
      if (res.failed) toast.warn(res.message); else toast.success(res.message);
      onChange?.(res.data);
    } catch (err) {
      toast.error(errorText(err, 'Could not upload the photos'));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const arrange = async (order, fallback) => {
    setBusy(true);
    try {
      const res = await arrangeHotelPhotos(hotelId, order, images.length);
      toast.success(res.message);
      onChange?.(res.data);
    } catch (err) {
      toast.error(errorText(err, fallback));
      if (err?.response?.data?.code === 'PHOTOS_CHANGED') onReload?.();
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  const indexes = images.map((_, i) => i);
  const makeCover = (i) => arrange([i, ...indexes.filter((x) => x !== i)], 'Could not change the cover photo');
  const move = (i, step) => {
    const order = [...indexes];
    [order[i], order[i + step]] = [order[i + step], order[i]];
    arrange(order, 'Could not move the photo');
  };
  const remove = (i) => arrange(indexes.filter((x) => x !== i), 'Could not remove the photo');

  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer?.files?.length) upload(e.dataTransfer.files);
  };

  return (
    <div
      className={`hp ${dragOver ? 'hp--drag' : ''}`}
      onDragOver={(e) => { if (!locked) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); }}
      onDrop={onDrop}
    >
      <div className="hp__bar">
        <p className="hp__count">
          {usingStockPhoto ? 'No photos of your own yet' : `${images.length} of ${PHOTOS_MAX} photos`}
        </p>
        <input
          ref={fileRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp"
          className="hp__file"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => { const picked = e.target.files; upload(picked); e.target.value = ''; }}
        />
        <button type="button" className="hp__add" onClick={() => fileRef.current?.click()} disabled={locked || room <= 0}>
          <ImagePlus size={16} aria-hidden="true" />
          Add photos
        </button>
      </div>

      {usingStockPhoto && (
        <p className="hp__notice">
          <Info size={16} aria-hidden="true" />
          <span>This is a placeholder StayHaven added so the page isn't empty. Upload photos of the hotel and it is replaced.</span>
        </p>
      )}

      <ul className="hp__grid" aria-busy={busy || undefined}>
        {images.map((src, i) => {
          const isCover = i === 0;
          const onlyOne = images.length === 1;
          return (
            <li key={`${i}-${src.slice(-40)}`} className={`hp__tile ${isCover ? 'hp__tile--cover' : ''}`}>
              <img src={src} alt={isCover ? 'Cover photo' : `Photo ${i + 1}`} loading="lazy" />
              {isCover && <span className="hp__badge"><Star size={12} aria-hidden="true" />Cover</span>}
              {confirming === i ? (
                <div className="hp__confirm" role="group" aria-label={`Remove photo ${i + 1}?`}>
                  <span>Remove this photo?</span>
                  <div>
                    <button type="button" className="hp__btn hp__btn--danger" onClick={() => remove(i)} disabled={busy}>Remove</button>
                    <button type="button" className="hp__btn" onClick={() => setConfirming(null)} disabled={busy}>Keep</button>
                  </div>
                </div>
              ) : !disabled && !usingStockPhoto && (
                <div className="hp__actions">
                  {!isCover && (
                    <button type="button" className="hp__icon" onClick={() => makeCover(i)} disabled={busy} aria-label={`Make photo ${i + 1} the cover`} title="Make cover">
                      <Star size={15} aria-hidden="true" />
                    </button>
                  )}
                  <button type="button" className="hp__icon" onClick={() => move(i, -1)} disabled={busy || i === 0} aria-label={`Move photo ${i + 1} earlier`} title="Move earlier">
                    <ArrowLeft size={15} aria-hidden="true" />
                  </button>
                  <button type="button" className="hp__icon" onClick={() => move(i, 1)} disabled={busy || i === images.length - 1} aria-label={`Move photo ${i + 1} later`} title="Move later">
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="hp__icon hp__icon--danger"
                    onClick={() => setConfirming(i)}
                    disabled={busy || onlyOne}
                    aria-label={`Remove photo ${i + 1}`}
                    title={onlyOne ? 'A hotel needs at least one photo' : 'Remove'}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              )}
            </li>
          );
        })}

        {progress && Array.from({ length: progress.count }, (_, i) => (
          <li key={`up-${i}`} className="hp__tile hp__tile--loading" aria-label="Uploading">
            <span>{progress.percent < 100 ? `${progress.percent}%` : 'Saving…'}</span>
          </li>
        ))}

        {!disabled && room > 0 && !progress && (
          <li className="hp__tile hp__tile--drop">
            <button type="button" onClick={() => fileRef.current?.click()} disabled={locked}>
              <Upload size={20} aria-hidden="true" />
              <strong>Drop photos here</strong>
              <small>or click to choose. JPEG, PNG or WEBP, up to 5 MB each, {PHOTOS_PER_UPLOAD} at a time.</small>
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}
