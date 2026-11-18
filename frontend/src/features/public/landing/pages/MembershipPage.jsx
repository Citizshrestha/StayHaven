import React, { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { useNavigate } from "react-router-dom";
import { Check, Crown, Sparkles, AlertCircle, Inbox, Percent } from "lucide-react";
import { useContent } from "../../../../core/hooks/useContent";
import { getMemberships } from "../../../../core/api/services/content.service";
import { usePageMeta } from '../../hotels/lib/pageMeta';
import { usePageBanner } from "../../../../core/hooks/usePageBanner";
import "./MembershipPage.css";

gsap.registerPlugin(ScrollTrigger);

const SkeletonCard = () => (
  <div className="membership-skeleton-card">
    <div className="membership-skeleton-bar" />
    <div className="membership-skeleton-body">
      <div className="membership-skeleton-circle" />
      <div className="membership-skeleton-line w-1/2" />
      <div className="membership-skeleton-line w-1/3" />
    </div>
    <div className="membership-skeleton-features">
      {[1, 2, 3].map((n) => (
        <div key={n} className="membership-skeleton-line w-full" />
      ))}
    </div>
  </div>
);

const MembershipPage = () => {
  usePageMeta({ title: "Memberships", description: "StayHaven membership plans and benefits." });
  const navigate = useNavigate();

  const heroRef = useRef(null);
  const headerRef = useRef(null);
  const gridRef = useRef(null);

  const {
    data: rawMemberships,
    loading,
    error,
  } = useContent("memberships", getMemberships);
  const { banner } = usePageBanner("memberships");

  const memberships = [...(rawMemberships || [])]
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
    .map((m) => ({
      id: m._id,
      name: m.tierName || "Membership",
      price: m.price != null ? `Rs ${Number(m.price).toLocaleString()}` : "Contact Us",
      rawPrice: m.price ?? 0,
      duration: m.billingCycle === "monthly" ? "per month" : "per year",
      color: m.color || "#0ea5a0",
      description: m.description || "",
      features: Array.isArray(m.features) ? m.features : [],
      highlightFeature: m.highlightFeature || "",
      isPopular: m.isPopular || false,
      discountPercent: Number(m.discountPercent) || 0,
      purchasable: Number(m.price) >= 1,
    }));

  // Joining happens in the guest dashboard, where the payment is made. Guests
  // who are not signed in are sent to sign in first and brought back here.
  const handleSelectMembership = (membership) => {
    navigate(`/guest-dashboard/membership?plan=${encodeURIComponent(membership.id)}`);
  };

  useEffect(() => {
    if (loading || !heroRef.current || !headerRef.current || !gridRef.current)
      return;

    const ctx = gsap.context(() => {
      if (headerRef.current) {
        gsap.fromTo(
          headerRef.current,
          { y: 20, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.6,
            ease: "power2.out",
            scrollTrigger: {
              trigger: heroRef.current,
              start: "top 80%",
              toggleActions: "play none none reverse",
            },
          }
        );
      }

      const cards = gridRef.current?.querySelectorAll(".membership-card");
      if (cards && cards.length > 0) {
        gsap.fromTo(
          cards,
          { y: 30, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.5,
            stagger: 0.1,
            ease: "power1.out",
            scrollTrigger: {
              trigger: gridRef.current,
              start: "top 80%",
              toggleActions: "play none none reverse",
            },
          }
        );
      }
    }, heroRef);

    return () => ctx.revert();
  }, [loading, memberships.length]);

  return (
    <div className="min-h-screen bg-white overflow-x-hidden flex flex-col">
      {/* Hero */}
      <section
        ref={heroRef}
        className="relative min-h-[50vh] w-full overflow-hidden z-10"
      >
        <div className="absolute inset-0 bg-gradient-to-r from-teal-500 to-teal-700" />
        {banner?.backgroundImage && (
          <>
            <img src={banner.backgroundImage} alt="" className="absolute inset-0 h-full w-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-b from-slate-900/50 to-slate-900/70" />
          </>
        )}
        <div className="relative z-10 container mx-auto px-4 sm:px-6 lg:px-8 xl:px-[6vw] min-h-[50vh] flex flex-col justify-center pt-[72px] pb-20">
          <div ref={headerRef} className="text-center max-w-3xl mx-auto">
            <h1 className="text-white font-extrabold text-[clamp(36px,4.5vw,64px)] leading-[1.1] mb-6">
              {banner?.title || "Membership Plans"}
            </h1>
            <p className="text-white/90 text-lg md:text-xl leading-relaxed">
              {banner?.subtitle || "Member rates and perks at partner hotels."}
            </p>
          </div>
        </div>
      </section>

      <section
        ref={gridRef}
        className="py-16 md:py-24 bg-white relative z-20 -mt-16"
      >
        <div className="container mx-auto px-4 sm:px-6 lg:px-8 xl:px-[6vw]">
          {/* Loading */}
          {loading && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 max-w-6xl mx-auto">
              {[1, 2, 3].map((n) => (
                <SkeletonCard key={n} />
              ))}
            </div>
          )}

          {/* Error */}
          {!loading && error && (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <AlertCircle className="w-14 h-14 text-red-400 mb-4" />
              <h3 className="text-xl font-bold text-gray-800 mb-2">
                Failed to load membership plans
              </h3>
              <p className="text-gray-500 max-w-sm">
                Please refresh the page to try again.
              </p>
            </div>
          )}

          {/* Empty */}
          {!loading && !error && memberships.length === 0 && (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <Inbox className="w-14 h-14 text-gray-300 mb-4" />
              <h3 className="text-xl font-bold text-gray-700 mb-2">
                No membership plans available
              </h3>
              <p className="text-gray-400 max-w-sm">
                Membership plans are coming soon. Check back later.
              </p>
            </div>
          )}

          {/* Cards */}
          {!loading && !error && memberships.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 max-w-6xl mx-auto">
              {memberships.map((membership) => (
                <div
                  key={membership.id}
                  className={`membership-card bg-white rounded-[28px] overflow-hidden shadow-xl hover:shadow-2xl transition-all duration-500 hover:-translate-y-1 relative flex flex-col ${
                    membership.isPopular ? "border-4 border-orange-400 scale-105" : ""
                  }`}
                >
                  {membership.isPopular && (
                    <div className="absolute top-4 right-4 bg-orange-500 text-white px-4 py-1.5 rounded-full text-xs font-semibold z-10 flex items-center gap-1 shadow-lg">
                      <Sparkles className="w-3 h-3" />
                      Most Popular
                    </div>
                  )}

                  {/* Color Bar */}
                  <div
                    className="h-2 w-full"
                    style={{ backgroundColor: membership.color }}
                  />

                  {/* Header */}
                  <div className="p-8 text-center border-b border-gray-100">
                    <div className="mb-4">
                      <Crown
                        className="w-8 h-8 mx-auto"
                        style={{ color: membership.color }}
                      />
                    </div>
                    <h2 className="text-2xl font-bold text-gray-900 mb-4">
                      {membership.name}
                    </h2>
                    {membership.description && (
                      <p className="text-sm text-gray-500 mb-3 leading-relaxed">
                        {membership.description}
                      </p>
                    )}
                    <div className="flex flex-col items-center gap-1">
                      <span className="text-3xl font-bold text-teal-600">
                        {membership.price}
                      </span>
                      <span className="text-sm text-gray-600">
                        {membership.duration}
                      </span>
                    </div>
                    {membership.discountPercent > 0 && (
                      <div className="mt-3 inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 text-xs font-semibold px-3 py-1.5 rounded-full border border-emerald-200">
                        <Percent className="w-3 h-3" />
                        {membership.discountPercent}% off room prices
                      </div>
                    )}
                    {membership.highlightFeature && (
                      <div className="mt-3 inline-flex items-center gap-1 bg-teal-50 text-teal-700 text-xs font-semibold px-3 py-1.5 rounded-full border border-teal-200">
                        <Sparkles className="w-3 h-3" />
                        {membership.highlightFeature}
                      </div>
                    )}
                  </div>

                  {/* Features */}
                  <div className="p-8 flex-grow">
                    <h3 className="text-lg font-semibold text-gray-900 mb-6">
                      Benefits Include:
                    </h3>
                    {membership.features.length > 0 ? (
                      <ul className="space-y-3">
                        {membership.features.map((feature, index) => (
                          <li key={index} className="flex items-start gap-3">
                            <div className="w-5 h-5 rounded-full bg-teal-100 flex items-center justify-center flex-shrink-0 mt-0.5">
                              <Check className="w-3 h-3 text-teal-600" />
                            </div>
                            <span className="text-sm text-gray-700 leading-relaxed">
                              {feature}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-gray-400 italic">
                        Contact us for full details.
                      </p>
                    )}
                  </div>

                  {/* Button */}
                  <div className="p-8 pt-0">
                    <button
                      className={`w-full py-4 px-6 rounded-2xl font-semibold transition-all duration-300 shadow-lg hover:shadow-xl ${
                        membership.isPopular
                          ? "bg-gradient-to-r from-orange-500 to-orange-600 hover:from-orange-600 hover:to-orange-700 text-white"
                          : "bg-gradient-to-r from-teal-500 to-teal-700 hover:from-teal-600 hover:to-teal-800 text-white"
                      }`}
                      onClick={() => handleSelectMembership(membership)}
                      disabled={!membership.purchasable}
                    >
                      {membership.purchasable ? "Choose Plan" : "Not available online"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

export default MembershipPage;
