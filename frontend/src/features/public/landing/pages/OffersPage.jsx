import React, { useState, useEffect, useRef } from "react";
import { Tag, Calendar, Clock, AlertCircle, Inbox } from "lucide-react";
import { useContent } from "../../../../core/hooks/useContent";
import { getOffers } from "../../../../core/api/services/content.service";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import SmartImage from "../../../../shared/components/SmartImage";
import { scrollTabIntoCenter } from "../../../../shared/utils/scrollTabIntoCenter";
import "./OffersPage.css";

const isExpired = (validUntil) =>
  validUntil && new Date(validUntil) < new Date();

const isActive = (validFrom, validUntil) => {
  const now = new Date();
  if (validFrom && new Date(validFrom) > now) return false;
  if (validUntil && new Date(validUntil) < now) return false;
  return true;
};

const formatDiscount = (offer) => {
  if (offer.discountPercent) return `${offer.discountPercent}% OFF`;
  if (offer.discountFlat) return `Rs ${offer.discountFlat.toLocaleString()} OFF`;
  return "SPECIAL OFFER";
};

const useCountdown = (targetDate) => {
  const [timeLeft, setTimeLeft] = useState("");

  useEffect(() => {
    if (!targetDate) return;
    const target = new Date(targetDate);

    const tick = () => {
      const diff = target - new Date();
      if (diff <= 0) {
        setTimeLeft("Expired");
        return;
      }
      const d = Math.floor(diff / 86400000);
      const h = Math.floor((diff % 86400000) / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      if (d > 0) setTimeLeft(`${d}d ${h}h ${m}m`);
      else setTimeLeft(`${h}h ${m}m ${s}s`);
    };

    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [targetDate]);

  return timeLeft;
};

const OfferCountdown = ({ validUntil }) => {
  const timeLeft = useCountdown(validUntil);
  if (!validUntil || isExpired(validUntil)) return null;
  return (
    <div className="offer-countdown">
      <Clock size={12} strokeWidth={2.2} aria-hidden="true" />
      <span>Ends in {timeLeft}</span>
    </div>
  );
};

const SkeletonCard = () => (
  <div className="offer-skeleton-card" aria-hidden="true">
    <div className="offer-skeleton-img" />
    <div className="offer-skeleton-body">
      <div className="offer-skeleton-line w-3/4" />
      <div className="offer-skeleton-line w-full" />
      <div className="offer-skeleton-line w-1/2" />
    </div>
  </div>
);

const OffersPage = () => {
  usePageMeta({
    title: "Offers",
    description: "Current StayHaven hotel offers and deals.",
  });
  const [selectedCategory, setSelectedCategory] = useState("all");
  const tabsRef = useRef(null);

  const { data: rawOffers, loading, error } = useContent("offers", getOffers);

  const offers = (rawOffers || []).map((o) => ({
    id: o._id,
    title: o.title || "Untitled Offer",
    description: o.description || "",
    image: o.image || "",
    discount: formatDiscount(o),
    code: o.code || null,
    applicableTo: o.applicableTo || "all",
    validFrom: o.validFrom || null,
    validUntil: o.validUntil || null,
    expired: isExpired(o.validUntil),
    active: isActive(o.validFrom, o.validUntil),
  }));

  const categories = [
    { id: "all", name: "All Offers" },
    { id: "rooms", name: "Rooms" },
    { id: "food", name: "Food & Dining" },
  ];

  const filteredOffers =
    selectedCategory === "all"
      ? offers
      : offers.filter(
          (o) => o.applicableTo === selectedCategory || o.applicableTo === "all"
        );

  useEffect(() => {
    const active = tabsRef.current?.querySelector(".is-active");
    if (active) scrollTabIntoCenter(tabsRef.current, active);
  }, [selectedCategory]);

  return (
    <main className="offers-view">
      <h1 className="sr-only">Offers</h1>

      {/* Clean Light Filter Rail */}
      <div className="offers-bar-band">
        <div className="offers-shell">
          <div className="offers-toolbar">
            <div className="offers-toolbar-left">
              <div className="offers-toolbar-label">
                <Tag size={15} strokeWidth={2} aria-hidden="true" />
                <span>Filter by category</span>
              </div>

              <div
                ref={tabsRef}
                className="offers-tabs"
                role="tablist"
                aria-label="Filter by category"
              >
                {categories.map((category) => {
                  const active = selectedCategory === category.id;
                  return (
                    <button
                      key={category.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`offers-tab${active ? " is-active" : ""}`}
                      onClick={(e) => {
                        setSelectedCategory(category.id);
                        scrollTabIntoCenter(tabsRef.current, e.currentTarget);
                      }}
                    >
                      {category.name}
                    </button>
                  );
                })}
              </div>
            </div>

            <p className="offers-count-text">
              Showing {filteredOffers.length} offer
              {filteredOffers.length !== 1 ? "s" : ""}
            </p>
          </div>
        </div>
      </div>

      {/* Offers Catalog */}
      <section className="offers-catalog">
        <div className="offers-shell">
          {loading && (
            <div className="offers-grid">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <SkeletonCard key={n} />
              ))}
            </div>
          )}

          {!loading && error && (
            <div className="offers-state-box">
              <AlertCircle className="offers-state-icon is-error" size={40} strokeWidth={1.75} />
              <h3>Failed to load offers</h3>
              <p>
                We couldn&apos;t fetch offers right now. Please try refreshing the page.
              </p>
            </div>
          )}

          {!loading && !error && filteredOffers.length === 0 && (
            <div className="offers-state-box">
              <Inbox className="offers-state-icon" size={40} strokeWidth={1.75} />
              <h3>No offers available</h3>
              <p>Check back soon for exclusive deals and special packages.</p>
            </div>
          )}

          {!loading && !error && filteredOffers.length > 0 && (
            <div className="offers-grid">
              {filteredOffers.map((offer) => (
                <article
                  key={offer.id}
                  className={`offer-card offers-item${offer.expired ? " is-expired" : ""}`}
                >
                  <div className="offers-item-media">
                    <SmartImage
                      src={offer.image}
                      alt={offer.title}
                      icon={Tag}
                      className="offers-item-img"
                    />

                    <div className="offers-discount-badge">{offer.discount}</div>

                    {offer.expired && (
                      <div className="offers-expired-badge">Expired</div>
                    )}
                  </div>

                  <div className="offers-item-body">
                    <div className="offers-item-head">
                      <h2>{offer.title}</h2>
                      {offer.description && (
                        <p className="offers-item-desc">{offer.description}</p>
                      )}
                    </div>

                    {offer.code && (
                      <div className="offers-voucher-code">
                        <div className="offers-voucher-label">
                          <Tag size={14} strokeWidth={2} aria-hidden="true" />
                          <span>Code:</span>
                        </div>
                        <code className="offers-voucher-value">{offer.code}</code>
                      </div>
                    )}

                    <div className="offers-item-meta">
                      {(offer.validFrom || offer.validUntil) && (
                        <div className="offers-validity">
                          <Calendar size={13} strokeWidth={2} aria-hidden="true" />
                          <span>
                            {offer.validFrom &&
                              `From ${new Date(offer.validFrom).toLocaleDateString()}`}
                            {offer.validFrom && offer.validUntil && " — "}
                            {offer.validUntil &&
                              `Until ${new Date(offer.validUntil).toLocaleDateString()}`}
                          </span>
                        </div>
                      )}

                      <div className="offers-meta-tags">
                        <OfferCountdown validUntil={offer.validUntil} />

                        {offer.applicableTo && offer.applicableTo !== "all" && (
                          <span className="offers-scope-tag">
                            {offer.applicableTo === "rooms"
                              ? "Hotel Rooms"
                              : "Food & Dining"}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </main>
  );
};

export default OffersPage;
