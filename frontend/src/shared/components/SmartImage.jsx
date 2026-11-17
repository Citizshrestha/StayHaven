import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';

/**
 * An <img> that shows a neutral tile with an icon when there is no image or it
 * fails to load, instead of a stock photo that would misrepresent the item.
 * Accepts the same className/style as the <img> so layouts don't shift.
 */
const SmartImage = ({
  src,
  alt = '',
  className = '',
  style,
  icon: Icon = ImageOff,
  iconClassName = 'h-1/3 max-h-12 w-1/3 max-w-12',
  label,
  ...imgProps
}) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        role="img"
        aria-label={alt || label || 'No image'}
        className={`${className} flex items-center justify-center bg-gradient-to-br from-slate-100 to-teal-50 text-teal-700/40`}
        style={style}
      >
        <Icon className={iconClassName} aria-hidden strokeWidth={1.5} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      style={style}
      loading="lazy"
      onError={() => setFailed(true)}
      {...imgProps}
    />
  );
};

export default SmartImage;
