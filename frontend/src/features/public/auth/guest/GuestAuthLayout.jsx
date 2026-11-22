import BrandLogo from '../shared/BrandLogo';

const PATTERN = `url("data:image/svg+xml,%3Csvg width='60' height='60' viewBox='0 0 60 60' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%2314b8a6' fill-opacity='1'%3E%3Cpath d='M36 34v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zm0-30V0h-2v4h-4v2h4v4h2V6h4V4h-4zM6 34v-4H4v4H0v2h4v4h2v-4h4v-2H6zM6 4V0H4v4H0v2h4v4h2V6h4V4H6z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`;

/**
 * The guest sign-in look, shared by the sign-in page and the password pages:
 * mint ground, the brand and three short points on the left, the form card on
 * the right (the brand moves above the card on phones).
 */
const GuestAuthLayout = ({ heading, intro, features = [], children }) => (
  <div className="relative min-h-screen bg-linear-to-br from-teal-50 via-emerald-50 to-cyan-50 dark:from-gray-950 dark:via-slate-900 dark:to-gray-950 flex items-center justify-center p-4">
    <div className="absolute inset-0 opacity-5" aria-hidden="true">
      <div className="absolute inset-0" style={{ backgroundImage: PATTERN }} />
    </div>

    <div className="relative z-10 w-full max-w-6xl grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
      <div className="hidden md:block space-y-8">
        <div>
          <BrandLogo size="lg" caption="Guest Portal" className="mb-6" />
          <h2 className="text-3xl font-bold text-gray-900 dark:text-gray-100 mb-4">{heading}</h2>
          <p className="text-lg text-gray-600 dark:text-gray-400 leading-relaxed">{intro}</p>
        </div>

        <div className="space-y-4">
          {features.map((feature) => (
            <div key={feature.title} className="flex items-start gap-4 p-4 bg-white/60 dark:bg-slate-900/60 backdrop-blur-sm rounded-xl border border-teal-100 dark:border-slate-700">
              <div className="w-12 h-12 bg-linear-to-br from-teal-100 to-emerald-100 dark:from-slate-800 dark:to-slate-700 rounded-lg flex items-center justify-center shrink-0">
                <feature.icon className="w-6 h-6 text-teal-600" aria-hidden="true" />
              </div>
              <div>
                <h3 className="font-semibold text-gray-900 dark:text-gray-100 mb-1">{feature.title}</h3>
                <p className="text-sm text-gray-600 dark:text-gray-400">{feature.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-3xl shadow-2xl p-8 md:p-10 border border-gray-100 dark:border-gray-800">
        <BrandLogo size="md" className="md:hidden justify-center mb-8" />
        {children}
      </div>
    </div>
  </div>
);

export default GuestAuthLayout;
