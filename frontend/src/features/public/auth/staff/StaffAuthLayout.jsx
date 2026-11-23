import BrandLogo from '../shared/BrandLogo';
import { useBannerImageCss } from '../../../../core/hooks/usePageBanner';
import './illustration/orders.css';

/**
 * The staff sign-in look, shared by the staff login and its password pages:
 * on wide screens a dark teal panel (logo, an animated scene, a title and three
 * points) beside a light form column; on phones the form sits on a card over
 * the sign-in banner.
 */
const StaffAuthLayout = ({ title, text, features = [], scene, children }) => {
  // Banner from Content → Hero banners ("Sign-in pages"), else the brand gradient.
  const authBg = useBannerImageCss('auth');
  return (
    <div className="w-full flex flex-col lg:flex-row fixed inset-0 overflow-y-auto lg:overflow-hidden" style={{ height: '100dvh' }}>
      <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden so-ground">
        <div className="relative z-10 flex flex-col h-full w-full" style={{ padding: '40px' }}>
          <BrandLogo tone="dark" size="sm" caption="Staff Portal" />

          {/* The scene fills the middle and runs off the panel's right edge, so it
              is pinned to that edge and sized by the height left over for it */}
          <div className="flex-1 min-h-0 flex items-center justify-end" style={{ marginRight: '-40px', padding: '24px 0' }} aria-hidden="true">
            <div style={{ width: 'min(100%, calc((100dvh - 470px) * 760 / 440))' }}>{scene}</div>
          </div>

          <div>
            <div style={{ marginBottom: '24px' }}>
              <h1 className="text-white font-bold" style={{ fontFamily: 'Nunito', fontSize: '32px' }}>{title}</h1>
              <p className="text-white/70" style={{ fontSize: '16px' }}>{text}</p>
            </div>
            <div className="flex flex-col gap-4">
              {features.map((f) => (
                <div key={f.title} className="flex items-start gap-4">
                  <div className="rounded-lg bg-white/10 backdrop-blur-sm flex items-center justify-center shrink-0" style={{ width: '40px', height: '40px' }}>
                    <f.icon className="text-teal-300" style={{ width: '20px', height: '20px' }} aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-white font-semibold" style={{ fontSize: '14px', marginBottom: '2px' }}>{f.title}</h2>
                    <p className="text-white/50" style={{ fontSize: '13px' }}>{f.text}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 lg:w-1/2 lg:h-full lg:overflow-y-auto bg-[#F8F9FB] flex flex-col relative" style={{ padding: '16px', minHeight: '100%' }}>
        <div className="lg:hidden absolute inset-0 -z-10" style={{ background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.9) 0%, rgba(20, 184, 166, 0.5) 100%)' }} />
        <div className="lg:hidden absolute inset-0 -z-20" style={{ backgroundImage: authBg, backgroundSize: 'cover', backgroundPosition: 'center' }} />

        <div className="w-full bg-white lg:bg-transparent rounded-2xl lg:rounded-none shadow-xl lg:shadow-none p-5 sm:p-8 my-auto mx-auto" style={{ maxWidth: '400px' }}>
          <BrandLogo size="sm" className="lg:hidden justify-center mb-6" />
          {children}
        </div>
      </div>
    </div>
  );
};

export default StaffAuthLayout;
