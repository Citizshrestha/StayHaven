import React, { useState, useEffect, useRef } from "react";
import {
  Star,
  Hotel,
  Filter,
  MapPin,
  Calendar,
  Thermometer,
  Bed,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useContent } from "../../../../core/hooks/useContent";
import { getDestinations as getDestinationsApi } from "../../../../core/api/services/content.service";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import { usePageBanner } from "../../../../core/hooks/usePageBanner";
import SmartImage from "../../../../shared/components/SmartImage";
import { scrollTabIntoCenter } from "../../../../shared/utils/scrollTabIntoCenter";
import "./Destination.css";

const Destination = () => {
  usePageMeta({
    title: "Destinations",
    description:
      "Explore popular destinations across Nepal and find the right hotel for your trip.",
  });
  const navigate = useNavigate();
  const [showModal, setShowModal] = useState(false);
  const [selectedDestination, setSelectedDestination] = useState(null);
  const [selectedFilter, setSelectedFilter] = useState("all");
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const filterTrackRef = useRef(null);

  const { data: dynamicDestinations, loading } = useContent(
    "destinations",
    getDestinationsApi
  );
  const { banner } = usePageBanner("destinations");

  // Hotel counts come from the server, counted live from approved hotels in that city.
  const mergedDestinations = (dynamicDestinations || []).map((d) => ({
    id: d._id,
    name: d.name,
    description: d.description || "",
    images: (d.images || []).filter(Boolean),
    popular: d.isPopular || false,
    category: d.type || "cultural",
    activities: d.activities || [],
    bestTime: d.bestTime || "",
    weather: d.weather || "",
    hotelsCount: d.hotelsCount || 0,
    location: d.province || "",
  }));

  const handleCardClick = (destination) => {
    setSelectedDestination(destination);
    setCurrentImageIndex(0);
    setShowModal(true);
  };

  const closeModal = () => {
    setSelectedDestination(null);
    setCurrentImageIndex(0);
    setShowModal(false);
  };

  useEffect(() => {
    if (!showModal) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") closeModal();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showModal]);

  useEffect(() => {
    const active = filterTrackRef.current?.querySelector(".is-active");
    if (active) scrollTabIntoCenter(filterTrackRef.current, active);
  }, [selectedFilter]);

  const nextImage = () => {
    if (selectedDestination) {
      setCurrentImageIndex((prevIndex) =>
        prevIndex === selectedDestination.images.length - 1 ? 0 : prevIndex + 1
      );
    }
  };

  const prevImage = () => {
    if (selectedDestination) {
      setCurrentImageIndex((prevIndex) =>
        prevIndex === 0 ? selectedDestination.images.length - 1 : prevIndex - 1
      );
    }
  };

  const handleViewHotels = () => {
    if (!selectedDestination) return;
    const params = new URLSearchParams({
      destinationId: selectedDestination.id,
      destination: selectedDestination.name,
      province: selectedDestination.location,
      type: selectedDestination.category,
    });
    navigate(`/hotels?${params.toString()}`);
    closeModal();
    window.scrollTo(0, 0);
  };

  const filteredDestinations = mergedDestinations
    .map((dest) => ({
      ...dest,
      image: dest.images[0],
    }))
    .filter((dest) => {
      if (selectedFilter === "all") return true;
      if (selectedFilter === "popular") return dest.popular;
      return dest.category === selectedFilter;
    });

  const filterButtons = [
    { id: "all", label: "All Destinations" },
    { id: "popular", label: "Popular" },
    { id: "cultural", label: "Cultural" },
    { id: "adventure", label: "Adventure" },
    { id: "nature", label: "Nature" },
    { id: "spiritual", label: "Spiritual" },
  ];

  const count = filteredDestinations.length;
  const gridMode =
    count === 1 ? "is-single" : count === 2 ? "is-pair" : "is-bento";

  const getCardSlotClass = (idx) => {
    if (count === 1) return "is-solo";
    if (count === 2) return idx === 0 ? "is-pair-lead" : "is-pair-side";
    if (idx === 0) return "is-bento-hero";
    if (idx === 1 || idx === 2) return "is-bento-stack";
    return "is-bento-tile";
  };

  return (
    <main className="dest-page">
      {/* Compact Editorial Top Band — keeps Nepal destination photography above the fold */}
      <header
        className={`dest-top-band${banner?.backgroundImage ? " has-banner" : ""}`}
      >
        {banner?.backgroundImage && (
          <div className="dest-hero-media" aria-hidden="true">
            <img
              src={banner.backgroundImage}
              alt=""
              className="dest-hero-img"
            />
            <div className="dest-hero-scrim" />
          </div>
        )}

        <div className="dest-shell dest-top-inner">
          <div className="dest-head-row">
            <div className="dest-hero-copy">
              <h1>{banner?.title || "Discover Nepal"}</h1>
              <p>
                {banner?.subtitle ||
                  "Cultural heritage, adventure, nature and spiritual sites across Nepal's most loved destinations."}
              </p>
            </div>

            {!loading && (
              <p className="dest-count-pill">
                Showing {count} destination{count !== 1 ? "s" : ""}
              </p>
            )}
          </div>

          <div className="dest-filter-bar">
            <div className="dest-toolbar-label">
              <Filter size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>Filter destinations</span>
            </div>

            <div
              ref={filterTrackRef}
              className="dest-filter-track"
              role="tablist"
              aria-label="Filter destinations"
            >
              {filterButtons.map((filter) => {
                const active = selectedFilter === filter.id;
                return (
                  <button
                    key={filter.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`dest-filter-pill${active ? " is-active" : ""}`}
                    onClick={(e) => {
                      setSelectedFilter(filter.id);
                      scrollTabIntoCenter(filterTrackRef.current, e.currentTarget);
                    }}
                  >
                    {filter.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      {/* Editorial Bento Gallery */}
      <section className="dest-catalog-section">
        <div className="dest-shell">
          {loading ? (
            <div className="dest-bento-grid is-bento">
              <div className="dest-skeleton is-bento-hero" aria-hidden="true" />
              <div className="dest-skeleton is-bento-stack" aria-hidden="true" />
              <div className="dest-skeleton is-bento-stack" aria-hidden="true" />
            </div>
          ) : count === 0 ? (
            <div className="dest-empty">
              <div className="dest-empty-icon" aria-hidden="true">
                <MapPin size={28} strokeWidth={1.75} />
              </div>
              <h3>No destinations found</h3>
              <p>
                {selectedFilter === "all"
                  ? "Destination guides are on their way. In the meantime, you can browse every hotel on StayHaven."
                  : `No ${selectedFilter} destinations are available yet. Try selecting a different category.`}
              </p>
              {selectedFilter === "all" ? (
                <button
                  type="button"
                  onClick={() => navigate("/hotels")}
                  className="dest-primary-btn"
                >
                  Browse hotels
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setSelectedFilter("all")}
                  className="dest-primary-btn"
                >
                  View All Destinations
                </button>
              )}
            </div>
          ) : (
            <div className={`dest-bento-grid ${gridMode}`}>
              {filteredDestinations.map((dest, idx) => (
                <article
                  key={dest.id}
                  role="button"
                  tabIndex={0}
                  className={`destination-card dest-card ${getCardSlotClass(idx)}`}
                  onClick={() => handleCardClick(dest)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      handleCardClick(dest);
                    }
                  }}
                >
                  <div className="dest-card-media">
                    <SmartImage
                      src={dest.image}
                      alt={dest.name}
                      icon={MapPin}
                      className="dest-card-img"
                    />
                    <div className="dest-card-scrim" aria-hidden="true" />

                    {/* Top metadata row — cue never collides with city title below */}
                    <span className="dest-card-cue">Click to view details</span>

                    {dest.popular && (
                      <div className="dest-popular-tag">
                        <Star
                          size={12}
                          strokeWidth={2.2}
                          fill="currentColor"
                          aria-hidden="true"
                        />
                        <span>Popular</span>
                      </div>
                    )}

                    <div className="dest-card-footer">
                      <div className="dest-card-titles">
                        <h3>{dest.name}</h3>
                        {dest.location && (
                          <p className="dest-card-location">
                            <MapPin size={13} strokeWidth={2} aria-hidden="true" />
                            <span>{dest.location}</span>
                          </p>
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

      {/* Detail Modal */}
      {showModal && selectedDestination && (
        <div
          className="dest-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dest-modal-title"
          onClick={closeModal}
        >
          <div
            className="dest-modal-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="dest-modal-close"
              onClick={closeModal}
              aria-label="Close"
            >
              <X size={18} strokeWidth={2} />
            </button>

            <div className="dest-modal-layout">
              {/* Left: Gallery */}
              <div className="dest-modal-gallery">
                <SmartImage
                  src={selectedDestination.images[currentImageIndex]}
                  alt={`${selectedDestination.name} - Image ${currentImageIndex + 1}`}
                  icon={MapPin}
                  className="dest-modal-photo"
                />

                {selectedDestination.images.length > 1 && (
                  <>
                    <button
                      type="button"
                      className="dest-gallery-nav is-prev"
                      onClick={(e) => {
                        e.stopPropagation();
                        prevImage();
                      }}
                      aria-label="Previous image"
                    >
                      <ChevronLeft size={18} />
                    </button>

                    <button
                      type="button"
                      className="dest-gallery-nav is-next"
                      onClick={(e) => {
                        e.stopPropagation();
                        nextImage();
                      }}
                      aria-label="Next image"
                    >
                      <ChevronRight size={18} />
                    </button>

                    <div className="dest-gallery-counter">
                      {currentImageIndex + 1} /{" "}
                      {selectedDestination.images.length}
                    </div>

                    <div className="dest-gallery-dots">
                      {selectedDestination.images.map((_, index) => (
                        <button
                          key={index}
                          type="button"
                          aria-label={`Image ${index + 1}`}
                          className={`dest-gallery-dot${
                            index === currentImageIndex ? " is-active" : ""
                          }`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setCurrentImageIndex(index);
                          }}
                        />
                      ))}
                    </div>
                  </>
                )}

                {selectedDestination.popular && (
                  <div className="dest-modal-popular">
                    <Star
                      size={12}
                      strokeWidth={2.2}
                      fill="currentColor"
                      aria-hidden="true"
                    />
                    <span>Popular Destination</span>
                  </div>
                )}
              </div>

              {/* Right: Details */}
              <div className="dest-modal-body">
                <div className="dest-modal-head">
                  <span
                    className={`dest-cat-tag is-${selectedDestination.category}`}
                  >
                    {selectedDestination.category}
                  </span>
                  <h2 id="dest-modal-title">{selectedDestination.name}</h2>
                  {selectedDestination.description && (
                    <p className="dest-modal-desc">
                      {selectedDestination.description}
                    </p>
                  )}
                </div>

                <dl className="dest-facts-grid">
                  <div className="dest-fact">
                    <dt>
                      <MapPin size={14} strokeWidth={2} aria-hidden="true" />
                      <span>Location</span>
                    </dt>
                    <dd>{selectedDestination.location}</dd>
                  </div>
                  <div className="dest-fact">
                    <dt>
                      <Calendar size={14} strokeWidth={2} aria-hidden="true" />
                      <span>Best Time</span>
                    </dt>
                    <dd>{selectedDestination.bestTime}</dd>
                  </div>
                  <div className="dest-fact">
                    <dt>
                      <Thermometer
                        size={14}
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      <span>Weather</span>
                    </dt>
                    <dd>{selectedDestination.weather}</dd>
                  </div>
                  <div className="dest-fact">
                    <dt>
                      <Bed size={14} strokeWidth={2} aria-hidden="true" />
                      <span>Hotels</span>
                    </dt>
                    <dd>
                      {selectedDestination.hotelsCount > 0
                        ? `${selectedDestination.hotelsCount} on StayHaven`
                        : "None listed yet"}
                    </dd>
                  </div>
                </dl>

                {selectedDestination.activities.length > 0 && (
                  <div className="dest-activities">
                    <h3>Popular Activities</h3>
                    <ul>
                      {selectedDestination.activities.map((activity, index) => (
                        <li key={index}>{activity}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="dest-modal-actions">
                  <button
                    type="button"
                    onClick={handleViewHotels}
                    className="dest-primary-btn is-grow"
                  >
                    <Hotel size={17} strokeWidth={2} aria-hidden="true" />
                    <span>View & Book Hotels</span>
                  </button>
                  <button
                    type="button"
                    className="dest-secondary-btn"
                    onClick={closeModal}
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};

export default Destination;
