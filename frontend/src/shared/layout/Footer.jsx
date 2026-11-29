import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  MapPin, Phone, Mail, Facebook, Twitter, Instagram, Youtube,
  ArrowRight, Heart, Users, Lock, Shield, Clock
} from 'lucide-react';
import { useContent } from '../../core/hooks/useContent';
import { usePublicStats } from '../../core/hooks/usePublicStats';
import { usePagesSummary } from '../../core/hooks/usePagesSummary';
import { usePaymentMethods } from '../../core/hooks/usePaymentMethods';
import { getFooterContent } from '../../core/api/services/content.service';


const Footer = () => {
  const navigate = useNavigate();
  const { stats } = usePublicStats();
  // FAQ, Privacy and Terms are linked only once a superadmin has published them.
  const { summary: pages } = usePagesSummary();
  // Only the online payment methods the server has switched on.
  const paymentMethods = usePaymentMethods() || [];

  const { data: footerDataArray } = useContent('footer', getFooterContent);
  const footer = footerDataArray?.[0] || null;

  const safeInternalPath = (href) => (typeof href === 'string' && /^\/(?!\/)/.test(href.trim()) ? href.trim() : '/');
  const safeExternalUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim() : '#');

  // "Contact us" lives in the Support column, so a saved Contact link in the other
  // columns (older footers point it at /contact) would show it twice: drop it.
  const isContactLink = (l) => /^\/contact(us)?\/?$/i.test(safeInternalPath(l.href)) || /^contact( us)?$/i.test((l.label || '').trim());
  const savedQuick = (footer?.quickLinks || []).filter((l) => !isContactLink(l));
  const savedExplore = (footer?.exploreLinks || []).filter((l) => !isContactLink(l));

  const quickLinks = savedQuick.length > 0
    ? savedQuick.map(l => ({ label: l.label, path: safeInternalPath(l.href) }))
    : [
        { label: 'Home', path: '/' },
        { label: 'About Us', path: '/about' },
        { label: 'Destinations', path: '/destinations' },
        { label: 'Offers & Deals', path: '/offers' },
        { label: 'Membership', path: '/memberships' },
      ];

  // Set in Content → Footer; otherwise the cities that actually have hotels.
  const exploreLinks = savedExplore.length > 0
    ? savedExplore.map(l => ({ label: l.label, path: safeInternalPath(l.href) }))
    : [
        { label: 'Browse Hotels', path: '/hotels' },
        ...(stats?.cities || []).slice(0, 4).map((c) => ({
          label: c.name,
          path: `/hotels?destination=${encodeURIComponent(c.name)}`,
        })),
      ];

  const supportLinks = [
    ...(pages?.faq > 0 ? [{ label: 'Help & FAQ', path: '/faq' }] : []),
    { label: 'Contact us', path: '/contactus' },
    { label: 'Saved Hotels', path: '/saved-hotels' },
  ];

  // Contact details exist only once a superadmin enters them (Content → Footer).
  const contactInfo = footer?.contactInfo || {};
  const telHref = contactInfo.phone ? `tel:${contactInfo.phone.replace(/[^\d+]/g, '')}` : null;

  const socialPlatforms = {
    Facebook,
    Instagram,
    Twitter,
    Youtube
  };

  const socialLinks = footer?.socialLinks?.length > 0
    ? footer.socialLinks.map(s => ({
        Icon: socialPlatforms[s.platform] || Facebook,
        link: safeExternalUrl(s.url),
        label: s.platform
      })).filter((s) => s.link !== '#')
    : [];

  return (
    <footer className="relative mt-auto bg-gray-900">
      {/* Main footer — Enhanced dark theme */}
      <div className="bg-gray-900">
        <div className="container mx-auto max-w-full px-4 sm:px-6 lg:px-8 xl:px-[6vw] py-16">
          <div className="grid grid-cols-2 gap-x-6 gap-y-10 lg:grid-cols-12 lg:gap-x-8 lg:gap-y-10">

            {/* Brand column — Enhanced (full width on mobile 2-col grid) */}
            <div className="col-span-2 min-w-0 lg:col-span-3">
              <div className="flex items-center gap-3 mb-5">
                <img
                  src="/logo.png"
                  alt="StayHaven Logo"
                  className="w-12 h-12 object-contain"
                />
                <span className="text-white text-2xl font-bold" style={{ fontFamily: 'Nunito' }}>
                  Stay<span className="text-teal-400">Haven</span>
                </span>
              </div>
              <p className="text-gray-400 text-base leading-relaxed mb-6 max-w-none sm:max-w-sm">
                Book hotels across Nepal directly, from heritage guesthouses in Kathmandu to lakeside resorts in Pokhara.
              </p>

              {(contactInfo.address || contactInfo.phone || contactInfo.email) && (
              <div className="space-y-3 mb-6">
                {contactInfo.address && (
                <div className="flex min-h-[44px] items-center gap-3 text-sm text-gray-400 hover:text-teal-400 transition-colors group break-words">
                  <div className="w-8 h-8 shrink-0 rounded-lg bg-gray-800 group-hover:bg-teal-500/20 flex items-center justify-center transition-all">
                    <MapPin className="w-4 h-4 text-teal-500 group-hover:text-teal-400" />
                  </div>
                  {contactInfo.address}
                </div>
                )}
                {contactInfo.phone && (
                <a href={telHref} className="flex min-h-[44px] items-center gap-3 text-sm text-gray-400 hover:text-teal-400 transition-colors group break-words">
                  <div className="w-8 h-8 shrink-0 rounded-lg bg-gray-800 group-hover:bg-teal-500/20 flex items-center justify-center transition-all">
                    <Phone className="w-4 h-4 text-teal-500 group-hover:text-teal-400" />
                  </div>
                  {contactInfo.phone}
                </a>
                )}
                {contactInfo.email && (
                <a href={`mailto:${contactInfo.email}`} className="flex min-h-[44px] items-center gap-3 text-sm text-gray-400 hover:text-teal-400 transition-colors group break-words">
                  <div className="w-8 h-8 shrink-0 rounded-lg bg-gray-800 group-hover:bg-teal-500/20 flex items-center justify-center transition-all">
                    <Mail className="w-4 h-4 text-teal-500 group-hover:text-teal-400" />
                  </div>
                  {contactInfo.email}
                </a>
                )}
              </div>
              )}

              {socialLinks.length > 0 && <div className="flex items-center gap-3">
                {socialLinks.map(({ Icon, link, label }) => (
                  <a
                    key={label}
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={label}
                    className="w-11 h-11 rounded-xl bg-gray-800 hover:bg-gradient-to-br hover:from-teal-500 hover:to-emerald-500 flex items-center justify-center transition-all duration-300 group shadow-lg hover:shadow-teal-500/50"
                  >
                    <Icon className="w-4 h-4 text-gray-400 group-hover:text-white transition-colors" />
                  </a>
                ))}
              </div>}
            </div>

            {/* Quick Links */}
            <div className="col-span-1 min-w-0 lg:col-span-3 lg:mt-8">
              <h4 className="text-white font-bold text-sm uppercase tracking-wider mb-4 flex items-center gap-2">
                <div className="w-1 h-5 bg-gradient-to-b from-teal-400 to-emerald-400 rounded-full"></div>
                Quick Links
              </h4>
              <ul>
                {quickLinks.map((link) => (
                  <li key={link.label}>
                    <button
                      type="button"
                      onClick={() => navigate(link.path)}
                      className="w-full min-h-[44px] text-left text-sm text-gray-400 hover:text-teal-400 hover:translate-x-0.5 transition-all flex items-center gap-2 group"
                    >
                      <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                      {link.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {/* Explore */}
            <div className="col-span-1 min-w-0 lg:col-span-3 lg:mt-8">
              <h4 className="text-white font-bold text-sm uppercase tracking-wider mb-4 flex items-center gap-2">
                <div className="w-1 h-5 bg-gradient-to-b from-teal-400 to-emerald-400 rounded-full"></div>
                Explore
              </h4>
              <ul>
                {exploreLinks.map((link) => (
                  <li key={link.label}>
                    <button
                      type="button"
                      onClick={() => navigate(link.path)}
                      className="w-full min-h-[44px] text-left text-sm text-gray-400 hover:text-teal-400 hover:translate-x-0.5 transition-all flex items-center gap-2 group"
                    >
                      <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                      {link.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {/* Support + Trust */}
            <div className="col-span-2 min-w-0 lg:col-span-3 lg:mt-8">
              <h4 className="text-white font-bold text-sm uppercase tracking-wider mb-4 flex items-center gap-2">
                <div className="w-1 h-5 bg-gradient-to-b from-teal-400 to-emerald-400 rounded-full"></div>
                Support
              </h4>
              <ul className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-1 lg:gap-y-2.5">
                {supportLinks.map((link) => (
                  <li key={link.label} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => navigate(link.path)}
                      className="w-full min-h-[44px] text-left text-sm text-gray-400 hover:text-teal-400 hover:translate-x-0.5 transition-all flex items-center gap-2 group"
                    >
                      <ArrowRight className="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity" />
                      {link.label}
                    </button>
                  </li>
                ))}
              </ul>
              
              {/* Trust badges */}
              <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
                <div className="flex items-center gap-2 text-xs text-gray-500 bg-gray-800/50 px-3 py-2.5 rounded-lg">
                  <Shield className="w-4 h-4 shrink-0 text-teal-500" />
                  <span className="leading-snug">SSL Secure Payment</span>
                </div>
                <div className="flex items-center gap-2 text-xs text-gray-500 bg-gray-800/50 px-3 py-2.5 rounded-lg">
                  <Clock className="w-4 h-4 shrink-0 text-emerald-500" />
                  <span className="leading-snug">{contactInfo.hours || (paymentMethods.length ? 'Online payments confirm straight away' : 'Bookings are confirmed by the hotel')}</span>
                </div>
              </div>
            </div>

            {/* Bottom section with payment methods and staff login */}
            <div className="col-span-2 lg:col-span-12">
              <div className="border-t border-gray-800 mt-4 pt-8">
                {/* Payment methods */}
                <div className="flex flex-col md:flex-row items-center justify-between gap-6 mb-6">
                  {paymentMethods.length > 0 ? <div className="flex items-center gap-4 flex-wrap justify-center">
                    <span className="text-xs text-gray-500 font-semibold">We accept:</span>
                    {[
                      { name: 'eSewa', color: 'from-green-500 to-green-600', textColor: 'text-white' },
                      { name: 'Khalti', color: 'from-purple-500 to-purple-600', textColor: 'text-white' },
                      { name: 'Card', label: 'Visa / Mastercard', color: 'from-blue-500 to-blue-600', textColor: 'text-white' },
                    ].filter((m) => paymentMethods.includes(m.name)).map((m) => (
                      <span 
                        key={m.name} 
                        className={`px-4 py-1.5 text-xs font-bold uppercase tracking-wider bg-gradient-to-r ${m.color} ${m.textColor} rounded-lg shadow-md`}
                      >
                        {m.label || m.name}
                      </span>
                    ))}
                  </div> : <span aria-hidden />}
                  
                  {/* Staff Login Button */}
                  <button
                    onClick={() => navigate('/staff/login')}
                    className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-gray-800 to-gray-700 hover:from-teal-600 hover:to-emerald-600 text-gray-300 hover:text-white font-semibold text-sm rounded-xl transition-all duration-300 shadow-lg hover:shadow-teal-500/50 border border-gray-700 hover:border-teal-500 group"
                  >
                    <Users className="w-4 h-4 group-hover:scale-110 transition-transform" />
                    Staff Login
                    <Lock className="w-3 h-3 opacity-50 group-hover:opacity-100 transition-opacity" />
                  </button>
                </div>

                {/* Copyright */}
                <div className="text-center">
                  <div className="mx-auto inline-flex w-full max-w-3xl flex-col items-center justify-center rounded-2xl px-4 py-3 shadow-lg backdrop-blur-sm sm:px-6 sm:py-4">
                    <p className="text-sm font-semibold tracking-wide text-gray-200 sm:text-base md:text-lg">
                      {footer?.copyrightText || `© ${new Date().getFullYear()} StayHaven. All rights reserved.`}
                    </p>
                    {(pages?.privacy || pages?.terms) && (
                      <p className="mt-2 flex flex-wrap items-center justify-center gap-x-1 text-sm text-gray-400">
                        {pages?.privacy && (
                          <Link to="/privacy" className="inline-flex min-h-[44px] items-center px-2 hover:text-teal-400">Privacy Policy</Link>
                        )}
                        {pages?.privacy && pages?.terms && <span aria-hidden>·</span>}
                        {pages?.terms && (
                          <Link to="/terms" className="inline-flex min-h-[44px] items-center px-2 hover:text-teal-400">Terms of Service</Link>
                        )}
                      </p>
                    )}
                    <p className="mt-1.5 flex items-center justify-center gap-1.5 text-sm font-medium text-teal-300 sm:text-base">
                      <MapPin className="h-4 w-4 text-teal-400" />
                      <span className="inline-flex items-center gap-1.5">
                        Made with
                        <Heart className="h-4 w-4 animate-pulse fill-rose-500 text-rose-500" />
                        in Nepal
                      </span>
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
};

export default Footer;