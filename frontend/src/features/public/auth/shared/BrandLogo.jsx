/**
 * The StayHaven logo and wordmark, used on every sign-in and password page.
 * tone="dark" is for the staff panel's dark ground; "light" for white or mint.
 */
const SIZES = {
  sm: { tile: 'w-10 h-10 rounded-xl p-1', text: 'text-xl' },
  md: { tile: 'w-12 h-12 rounded-xl p-1.5', text: 'text-2xl' },
  lg: { tile: 'w-16 h-16 rounded-2xl p-2', text: 'text-4xl' },
};

const BrandLogo = ({ tone = 'light', size = 'md', caption, className = '' }) => {
  const s = SIZES[size] || SIZES.md;
  const dark = tone === 'dark';
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <div className={`${s.tile} bg-white flex items-center justify-center shrink-0 ${dark ? 'shadow-lg shadow-black/20' : 'shadow-lg border border-gray-100'}`}>
        <img src="/logo.png" alt="" aria-hidden="true" width="64" height="64" className="w-full h-full object-contain" />
      </div>
      <div className="leading-tight">
        <span className={`${s.text} font-bold tracking-tight ${dark ? 'text-white' : 'text-gray-900 dark:text-gray-100'}`}>
          Stay<span className={dark ? 'text-teal-300' : 'text-teal-600'}>Haven</span>
        </span>
        {caption && (
          <p className={`text-sm ${dark ? 'text-white/60' : 'text-gray-600 dark:text-gray-400'}`}>{caption}</p>
        )}
      </div>
    </div>
  );
};

export default BrandLogo;
