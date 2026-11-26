import React from "react";
import { useNavigate } from "react-router-dom";
import {
  Award,
  BadgeCheck,
  Compass,
  Gem,
  Handshake,
  Heart,
  MapPin,
  Mountain,
  Receipt,
  ShieldCheck,
} from "lucide-react";
import { useContent } from "../../../../core/hooks/useContent";
import {
  getAboutContent,
  getFooterContent,
  getDestinations as getDestinationsApi,
  getFeaturedHotels,
} from "../../../../core/api/services/content.service";
import { usePageMeta } from "../../hotels/lib/pageMeta";
import { usePageBanner } from "../../../../core/hooks/usePageBanner";
import { usePublicStats, formatCount } from "../../../../core/hooks/usePublicStats";
import InitialsAvatar from "../../../../shared/components/InitialsAvatar";
import SmartImage from "../../../../shared/components/SmartImage";
import "./AboutPage.css";

// The people behind StayHaven, from Content → About → Team members.
const TeamSection = ({ members }) => {
  const team = (members || []).filter((m) => m?.name);
  if (!team.length) return null;

  return (
    <section className="about-section about-team-section">
      <div className="about-shell">
        <div className="about-section-head">
          <h2>The team</h2>
          <p className="about-section-lead">
            The people building StayHaven and working with our partner hotels.
          </p>
        </div>

        <ul className="about-team-grid">
          {team.map((m) => (
            <li key={`${m.name}-${m.role}`} className="about-team-card">
              <InitialsAvatar
                name={m.name}
                src={m.image}
                size={60}
                className="about-team-avatar"
              />
              <div className="about-team-body">
                <h3>{m.name}</h3>
                {m.role && <p className="about-team-role">{m.role}</p>}
                {m.bio && <p className="about-team-bio">{m.bio}</p>}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};

const StatsLedger = ({ items, className = "" }) => {
  if (!items.length) return null;
  return (
    <dl className={`about-stats-grid ${className}`.trim()}>
      {items.map((stat, idx) => (
        <div
          key={stat.label}
          className={`about-stat-cell${idx === 0 ? " is-lead" : ""}`}
        >
          <dt>{stat.label}</dt>
          <dd>{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
};

const AboutPage = () => {
  const navigate = useNavigate();
  usePageMeta({
    title: "About us",
    description:
      "Learn about StayHaven, the hotel booking and hotel operations platform built for Nepal.",
  });

  const { data: aboutDataArray } = useContent("about", getAboutContent);
  // Support hours as the superadmin set them (Content → Footer); no promise we can't keep.
  const { data: footerData } = useContent("footer", getFooterContent);
  const { data: destinationsData } = useContent("destinations", getDestinationsApi);
  const { data: featuredData } = useContent("featured-hotels", getFeaturedHotels);
  const supportHours = footerData?.[0]?.contactInfo?.hours;
  const supportText = `Contact us about a booking${supportHours ? ` (${supportHours})` : ""}. During your stay you can message the front desk from your guest dashboard.`;
  const about = aboutDataArray?.[0] || null;
  const { banner } = usePageBanner("about");
  const { stats } = usePublicStats();

  // Live figures only; zero or unknown figures are left out.
  const statsList = [
    stats?.hotels > 0 && {
      label: stats.hotels === 1 ? "Partner hotel" : "Partner hotels",
      value: formatCount(stats.hotels),
    },
    stats?.cityCount > 0 && {
      label: stats.cityCount === 1 ? "City" : "Cities",
      value: formatCount(stats.cityCount),
    },
    stats?.guests > 0 && {
      label: stats.guests === 1 ? "Guest hosted" : "Guests hosted",
      value: formatCount(stats.guests),
    },
    stats?.reviews?.count > 0 &&
      stats.reviews.average != null && {
        label: "Average guest rating",
        value: `${stats.reviews.average.toFixed(1)}/5`,
      },
  ].filter(Boolean);

  // Prefer dedicated About Us images saved in MongoDB (SuperAdmin → Content → About Us),
  // falling back to an About hero banner or published Nepal destination/hotel photography.
  const stagePhotos = React.useMemo(() => {
    const urls = [];
    const pushUnique = (u) => {
      if (typeof u === "string" && u.trim() && !urls.includes(u.trim())) {
        urls.push(u.trim());
      }
    };
    if (about?.heroImage) pushUnique(about.heroImage);
    if (about?.secondaryImage) pushUnique(about.secondaryImage);
    if (urls.length > 0) return urls.slice(0, 2);

    if (banner?.backgroundImage) pushUnique(banner.backgroundImage);
    (destinationsData || []).forEach((d) => {
      (d?.images || []).forEach(pushUnique);
    });
    (featuredData || []).forEach((item) => {
      const h = item?.hotelId || {};
      (h?.images || []).forEach(pushUnique);
    });
    return urls.slice(0, 2);
  }, [about?.heroImage, about?.secondaryImage, banner?.backgroundImage, destinationsData, featuredData]);

  const hasHeroPhotos = stagePhotos.length > 0;
  // Follow Stageshow "Say it once": if no photos exist, stats anchor the hero right column;
  // when photos anchor the hero, stats anchor the Mission section right below.
  const showStatsInHero = !hasHeroPhotos && statsList.length > 0;
  const showStatsInMission = hasHeroPhotos && statsList.length > 0;

  const missionText =
    about?.mission ||
    "To showcase Nepal's finest hospitality by connecting travelers with exceptional hotels and resorts, while providing seamless booking experiences and personalized service that honors Nepali warmth and tradition.";

  const milestones = (about?.milestones || []).filter((m) => m?.title);

  const heroFeatures = [
    { icon: Compass, label: "Authentic Experiences" },
    { icon: Award, label: "Premium Service" },
    { icon: MapPin, label: "Local Expertise" },
  ];

  const values = [
    {
      icon: Gem,
      title: "Quality First",
      description:
        "We check every hotel before it is listed, and guest reviews show how each stay really went.",
    },
    {
      icon: Handshake,
      title: "Trust & Transparency",
      description:
        "Honest pricing, genuine reviews, and reliable service form the foundation of our relationships with guests.",
    },
    {
      icon: Mountain,
      title: "Celebrating Nepal",
      description:
        "We showcase the best of Nepali hospitality while honoring local culture, traditions, and sustainable tourism.",
    },
    {
      icon: Heart,
      title: "Guest Delight",
      description:
        "Every booking is an opportunity to exceed expectations and create memorable experiences in Nepal.",
    },
  ];

  const commitments = [
    {
      icon: BadgeCheck,
      title: "Checked before listing",
      description:
        "Our team checks every hotel's details before it appears on StayHaven, and guests can only review a stay they actually had.",
    },
    {
      icon: ShieldCheck,
      title: "Help when you need it",
      description: supportText,
    },
    {
      icon: Receipt,
      title: "Clear prices",
      description:
        "You see the room price, VAT and the total before you pay. StayHaven members get a discount on room prices.",
    },
  ];

  return (
    <main className="about-page">
      {/* Above-the-Fold Editorial Split — pure white ground, balanced visual stage on the right */}
      <section className="about-hero-section">
        <div className="about-shell">
          <div
            className={`about-hero-grid${
              hasHeroPhotos || showStatsInHero ? " has-visual" : ""
            }`}
          >
            <div className="about-hero-copy">
              <h1>{banner?.title || "About StayHaven"}</h1>
              <p className="about-hero-sub">
                {banner?.subtitle || "Hotel booking and hotel operations, built for Nepal."}
              </p>

              <ul className="about-hero-pillars" aria-label="Core pillars">
                {heroFeatures.map(({ icon: Icon, label }) => (
                  <li key={label} className="about-hero-pillar">
                    <span className="about-pillar-icon-wrap" aria-hidden="true">
                      <Icon size={15} strokeWidth={2} />
                    </span>
                    <span>{label}</span>
                  </li>
                ))}
              </ul>
            </div>

            {hasHeroPhotos && (
              <div
                className={`about-hero-stage${
                  stagePhotos.length > 1 ? " is-paired" : " is-single"
                }`}
                aria-hidden="true"
              >
                <div className="about-stage-primary">
                  <SmartImage
                    src={stagePhotos[0]}
                    alt=""
                    icon={Mountain}
                    className="about-stage-img"
                  />
                </div>
                {stagePhotos[1] && (
                  <div className="about-stage-satellite">
                    <SmartImage
                      src={stagePhotos[1]}
                      alt=""
                      icon={Compass}
                      className="about-stage-img"
                    />
                  </div>
                )}
              </div>
            )}

            {showStatsInHero && (
              <div className="about-hero-stats-slot">
                <StatsLedger items={statsList} />
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Mission & Live Figures */}
      <section className="about-section about-mission-section">
        <div className="about-shell">
          <div
            className={`about-mission-layout${showStatsInMission ? " has-stats" : ""}`}
          >
            <div className="about-mission-copy">
              <h2>Our Mission</h2>
              <p className="about-mission-statement">{missionText}</p>
            </div>

            {showStatsInMission && <StatsLedger items={statsList} />}
          </div>
        </div>
      </section>

      {/* Story & Milestones */}
      {(about?.companyStory || milestones.length > 0) && (
        <section className="about-section about-story-section">
          <div className="about-shell">
            <div className="about-story-layout">
              <div className="about-story-intro">
                <h2>Our Journey</h2>
                <p className="about-section-lead">
                  How StayHaven grew, one partner hotel at a time
                </p>
                {about?.companyStory && (
                  <p className="about-story-paragraph">{about.companyStory}</p>
                )}
              </div>

              {milestones.length > 0 && (
                <ol className="about-milestones">
                  {milestones.map((milestone, index) => (
                    <li
                      key={`${milestone.year || index}-${milestone.title}`}
                      className="about-milestone-row"
                    >
                      <span className="about-milestone-year">{milestone.year}</span>
                      <div className="about-milestone-copy">
                        <h3>{milestone.title}</h3>
                        {milestone.description && <p>{milestone.description}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Values — Asymmetric Checkerboard Bento Grid */}
      <section className="about-section about-values-section">
        <div className="about-shell">
          <div className="about-section-head">
            <h2>Our Values</h2>
            <p className="about-section-lead">
              The principles that drive us to deliver exceptional experiences
            </p>
          </div>

          <div className="about-values-bento">
            {values.map(({ icon: Icon, title, description }, index) => (
              <article
                key={title}
                className={`about-value-tile${
                  index === 0 || index === 3 ? " is-wide" : " is-compact"
                }`}
              >
                <div className="about-value-icon-box" aria-hidden="true">
                  <Icon size={18} strokeWidth={1.9} />
                </div>
                <div className="about-value-copy">
                  <h3>{title}</h3>
                  <p>{description}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* Team Section */}
      <TeamSection members={about?.teamMembers} />

      {/* Commitment Section */}
      <section className="about-section about-commitment-section">
        <div className="about-shell">
          <div className="about-commitment-layout">
            <div className="about-commitment-intro">
              <h2>Our Commitment to You</h2>
              <p>
                At StayHaven, we're dedicated to making your Nepal travel experience seamless and
                memorable. From discovering the perfect hotel to enjoying exceptional service during
                your stay, we're with you every step of the journey.
              </p>
            </div>

            <div className="about-commitment-list">
              {commitments.map(({ icon: Icon, title, description }) => (
                <div key={title} className="about-commitment-card">
                  <div className="about-commitment-icon" aria-hidden="true">
                    <Icon size={18} strokeWidth={1.9} />
                  </div>
                  <div className="about-commitment-copy">
                    <h4>{title}</h4>
                    <p>{description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* CTA — Matches StayHaven HomePage FinalCTA card language */}
      <section className="about-cta-band">
        <div className="about-cta-dots" aria-hidden="true" />
        <div className="about-shell">
          <div className="about-cta-panel">
            <div className="about-cta-copy">
              <h2>Start Your Nepal Adventure</h2>
              <p>
                Discover exceptional hotels and create unforgettable memories in the heart of the
                Himalayas.
              </p>
            </div>
            <div className="about-cta-actions">
              <button
                type="button"
                className="about-btn-primary"
                onClick={() => navigate("/hotels")}
              >
                Explore Hotels
              </button>
              <button
                type="button"
                className="about-btn-secondary"
                onClick={() => navigate("/contactus")}
              >
                Contact Us
              </button>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
};

export default AboutPage;
