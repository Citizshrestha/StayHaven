import React from "react";
import { useNavigate } from "react-router-dom";
import { Check, Crown, Award, AlertCircle, Inbox, Percent } from "lucide-react";
import { useContent } from "../../../../core/hooks/useContent";
import { getMemberships } from "../../../../core/api/services/content.service";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import "./MembershipPage.css";

const getTierStyle = (name = "", fallbackColor = "#0d9488") => {
  const normalized = String(name).toLowerCase();

  if (normalized.includes("silver")) {
    return {
      key: "silver",
      bar: "linear-gradient(90deg, #94a3b8 0%, #cbd5e1 52%, #94a3b8 100%)",
      iconBg: "#f1f5f9",
      iconBorder: "#cbd5e1",
      iconColor: "#475569",
      headerTint: "#fafbfd",
      cardBorder: "#dce3ea",
      badgeBg: "#f1f5f9",
      badgeBorder: "#cbd5e1",
      badgeText: "#334155",
    };
  }

  if (normalized.includes("gold")) {
    return {
      key: "gold",
      bar: "linear-gradient(90deg, #b68d28 0%, #dfc065 52%, #b68d28 100%)",
      iconBg: "#fbf7ea",
      iconBorder: "#e4d198",
      iconColor: "#8f6a14",
      headerTint: "#fdfcf8",
      cardBorder: "#e5dec9",
      badgeBg: "#fbf7ea",
      badgeBorder: "#e4d198",
      badgeText: "#7a590c",
    };
  }

  if (normalized.includes("platinum")) {
    return {
      key: "platinum",
      bar: `linear-gradient(90deg, ${fallbackColor} 0%, #64748b 100%)`,
      iconBg: "#f5f4fa",
      iconBorder: "#dad6ea",
      iconColor: fallbackColor,
      headerTint: "#fbfafd",
      cardBorder: "#dfddea",
      badgeBg: "#f5f4fa",
      badgeBorder: "#dad6ea",
      badgeText: "#433878",
    };
  }

  return {
    key: "custom",
    bar: fallbackColor,
    iconBg: "#f0fdfa",
    iconBorder: "#99f6e4",
    iconColor: fallbackColor,
    headerTint: "#f8fafc",
    cardBorder: "#e2e8f0",
    badgeBg: "#f0fdfa",
    badgeBorder: "#99f6e4",
    badgeText: "#0f766e",
  };
};

const SkeletonCard = () => (
  <div className="membership-skeleton-card" aria-hidden="true">
    <div className="membership-skeleton-bar" />
    <div className="membership-skeleton-body">
      <div className="membership-skeleton-circle" />
      <div className="membership-skeleton-line w-1/2" />
      <div className="membership-skeleton-line w-1/3" />
    </div>
    <div className="membership-skeleton-features">
      {[1, 2, 3, 4].map((n) => (
        <div key={n} className="membership-skeleton-line w-full" />
      ))}
    </div>
  </div>
);

const MembershipPage = () => {
  usePageMeta({
    title: "Memberships",
    description: "StayHaven membership plans and benefits.",
  });
  const navigate = useNavigate();

  const {
    data: rawMemberships,
    loading,
    error,
  } = useContent("memberships", getMemberships);

  const memberships = [...(rawMemberships || [])]
    .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0))
    .map((m) => ({
      id: m._id,
      name: m.tierName || "Membership",
      price: m.price != null ? `Rs ${Number(m.price).toLocaleString()}` : "Contact Us",
      rawPrice: m.price ?? 0,
      duration: m.billingCycle === "monthly" ? "per month" : "per year",
      color: m.color || "#0d9488",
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

  return (
    <main className="mp-page">
      <h1 className="sr-only">Memberships</h1>

      {/* Plans Comparison */}
      <section className="mp-plans-section">
        <div className="mp-shell">
          {loading && (
            <div className="mp-grid">
              {[1, 2, 3].map((n) => (
                <SkeletonCard key={n} />
              ))}
            </div>
          )}

          {!loading && error && (
            <div className="mp-state-box">
              <AlertCircle className="mp-state-icon is-error" size={40} strokeWidth={1.75} />
              <h3>Failed to load membership plans</h3>
              <p>Please refresh the page to try again.</p>
            </div>
          )}

          {!loading && !error && memberships.length === 0 && (
            <div className="mp-state-box">
              <Inbox className="mp-state-icon" size={40} strokeWidth={1.75} />
              <h3>No membership plans available</h3>
              <p>Membership plans are coming soon. Check back later.</p>
            </div>
          )}

          {!loading && !error && memberships.length > 0 && (
            <div className="mp-grid">
              {memberships.map((membership) => {
                const tier = getTierStyle(membership.name, membership.color);
                return (
                  <article
                    key={membership.id}
                    className={`membership-card mp-card${membership.isPopular ? " is-popular" : ""}`}
                    style={{
                      "--tier-border": tier.cardBorder,
                      "--tier-tint": tier.headerTint,
                    }}
                  >
                    {/* Restrained metallic/tier top rule */}
                    <div
                      className="mp-card-bar"
                      style={{ background: tier.bar }}
                      aria-hidden="true"
                    />

                    {/* Tier Header */}
                    <div className="mp-card-header">
                      <div className="mp-card-top-row">
                        <div
                          className="mp-tier-emblem"
                          style={{
                            backgroundColor: tier.iconBg,
                            borderColor: tier.iconBorder,
                            color: tier.iconColor,
                          }}
                          aria-hidden="true"
                        >
                          <Crown size={18} strokeWidth={1.85} />
                        </div>

                        {membership.isPopular && (
                          <span
                            className="mp-popular-tag"
                            style={{
                              backgroundColor: tier.badgeBg,
                              borderColor: tier.badgeBorder,
                              color: tier.badgeText,
                            }}
                          >
                            Most Popular
                          </span>
                        )}
                      </div>

                      <h2 className="mp-tier-name">{membership.name}</h2>

                      {membership.description && (
                        <p className="mp-tier-desc">{membership.description}</p>
                      )}

                      <div className="mp-price-lockup">
                        <span className="mp-price-amount">{membership.price}</span>
                        <span className="mp-price-cycle">{membership.duration}</span>
                      </div>

                      {(membership.discountPercent > 0 || membership.highlightFeature) && (
                        <div className="mp-perks-strip">
                          {membership.discountPercent > 0 && (
                            <span className="mp-perk-chip is-discount">
                              <Percent size={12} strokeWidth={2.2} aria-hidden="true" />
                              <span>{membership.discountPercent}% off room prices</span>
                            </span>
                          )}
                          {membership.highlightFeature && (
                            <span className="mp-perk-chip">
                              <Award size={13} strokeWidth={2} aria-hidden="true" />
                              <span>{membership.highlightFeature}</span>
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Features */}
                    <div className="mp-card-benefits">
                      <h3>Benefits Include:</h3>
                      {membership.features.length > 0 ? (
                        <ul className="mp-feature-list">
                          {membership.features.map((feature, index) => (
                            <li key={index} className="mp-feature-item">
                              <Check
                                className="mp-check-icon"
                                size={15}
                                strokeWidth={2.3}
                                aria-hidden="true"
                              />
                              <span>{feature}</span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mp-feature-empty">Contact us for full details.</p>
                      )}
                    </div>

                    {/* CTA */}
                    <div className="mp-card-footer">
                      <button
                        type="button"
                        className={`mp-choose-btn${membership.isPopular ? " is-primary" : ""}`}
                        onClick={() => handleSelectMembership(membership)}
                        disabled={!membership.purchasable}
                      >
                        {membership.purchasable ? "Choose Plan" : "Not available online"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>
    </main>
  );
};

export default MembershipPage;
