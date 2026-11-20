import React from "react";
import { useContent } from "../../../../core/hooks/useContent";
import { getAboutContent, getFooterContent } from "../../../../core/api/services/content.service";
import { usePageMeta } from '../../hotels/lib/pageMeta';
import { usePageBanner, bannerBackground } from "../../../../core/hooks/usePageBanner";
import { usePublicStats, formatCount } from "../../../../core/hooks/usePublicStats";
import InitialsAvatar from "../../../../shared/components/InitialsAvatar";
import "./AboutPage.css";

// The people behind StayHaven, from Content → About → Team members.
const TeamSection = ({ members }) => {
  const team = (members || []).filter((m) => m?.name);
  if (!team.length) return null;
  return (
    <section className="bg-white py-16 md:py-24">
      <div className="container mx-auto px-4 sm:px-6 lg:px-8 xl:px-[6vw]">
        <h2 className="mb-3 text-center text-[clamp(28px,3.2vw,40px)] font-bold text-gray-900">The team</h2>
        <p className="mx-auto mb-12 max-w-2xl text-center text-gray-600">The people building StayHaven and working with our partner hotels.</p>
        <ul className="mx-auto grid max-w-5xl grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {team.map((m) => (
            <li key={`${m.name}-${m.role}`} className="flex flex-col items-center rounded-3xl border border-gray-100 bg-gray-50/60 p-6 text-center">
              <InitialsAvatar name={m.name} src={m.image} size={96} className="mb-4 ring-4 ring-white shadow" />
              <h3 className="text-lg font-bold text-gray-900">{m.name}</h3>
              {m.role && <p className="mb-3 text-sm font-semibold text-teal-700">{m.role}</p>}
              {m.bio && <p className="text-sm leading-relaxed text-gray-600">{m.bio}</p>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};

const AboutPage = () => {
  usePageMeta({ title: "About us", description: "Learn about StayHaven, the hotel booking and hotel operations platform built for Nepal." });
  const { data: aboutDataArray } = useContent('about', getAboutContent);
  // Support hours as the superadmin set them (Content → Footer); no promise we can't keep.
  const { data: footerData } = useContent('footer', getFooterContent);
  const supportHours = footerData?.[0]?.contactInfo?.hours;
  const supportText = `Contact us about a booking${supportHours ? ` (${supportHours})` : ''}. During your stay you can message the front desk from your guest dashboard.`;
  const about = aboutDataArray?.[0] || null;
  const { banner } = usePageBanner('about');
  const { stats } = usePublicStats();

  // Live figures only; zero or unknown figures are left out.
  const statsList = [
    stats?.hotels > 0 && { label: stats.hotels === 1 ? "Partner hotel" : "Partner hotels", value: formatCount(stats.hotels) },
    stats?.cityCount > 0 && { label: stats.cityCount === 1 ? "City" : "Cities", value: formatCount(stats.cityCount) },
    stats?.guests > 0 && { label: stats.guests === 1 ? "Guest hosted" : "Guests hosted", value: formatCount(stats.guests) },
    stats?.reviews?.count > 0 && stats.reviews.average != null && { label: "Average guest rating", value: `${stats.reviews.average.toFixed(1)}/5` },
  ].filter(Boolean);

  const missionText = about?.mission || "To showcase Nepal's finest hospitality by connecting travelers with exceptional hotels and resorts, while providing seamless booking experiences and personalized service that honors Nepali warmth and tradition.";

  const milestones = (about?.milestones || []).filter((m) => m?.title);

  const values = [
    {
      icon: "💎",
      title: "Quality First",
      description: "We check every hotel before it is listed, and guest reviews show how each stay really went."
    },
    {
      icon: "🤝",
      title: "Trust & Transparency",
      description: "Honest pricing, genuine reviews, and reliable service form the foundation of our relationships with guests."
    },
    {
      icon: "🏔️",
      title: "Celebrating Nepal",
      description: "We showcase the best of Nepali hospitality while honoring local culture, traditions, and sustainable tourism."
    },
    {
      icon: "✨",
      title: "Guest Delight",
      description: "Every booking is an opportunity to exceed expectations and create memorable experiences in Nepal."
    }
  ];

  return (
    <>
      <div className="about-page">
        {/* Hero Section */}
        <section className="about-hero-section" style={bannerBackground(banner, 'linear-gradient(rgba(0, 120, 110, 0.65), rgba(15, 23, 42, 0.75))')}>
          <div className="hero-overlay"></div>
          <div className="hero-content">
            <h1>{banner?.title || 'About StayHaven'}</h1>
            <p>{banner?.subtitle || 'Hotel booking and hotel operations, built for Nepal.'}</p>
            <div className="hero-features">
              <div className="hero-feature">
                <span className="feature-icon">🏔️</span>
                <span>Authentic Experiences</span>
              </div>
              <div className="hero-feature">
                <span className="feature-icon">⭐</span>
                <span>Premium Service</span>
              </div>
              <div className="hero-feature">
                <span className="feature-icon">🌏</span>
                <span>Local Expertise</span>
              </div>
            </div>
          </div>
        </section>

        {/* Mission Section */}
        <section className="mission-section">
          <div className="container">
            <div className="mission-content">
              <div className="mission-text">
                <h2>Our Mission</h2>
                <p className="mission-statement">
                  {missionText}
                </p>
                {statsList.length > 0 && <div className="mission-stats">
                  {statsList.map((stat, sIdx) => (
                    <div key={sIdx} className="mission-stat">
                      <h3>{stat.value}</h3>
                      <p>{stat.label}</p>
                    </div>
                  ))}
                </div>}
              </div>
              <div className="mission-image">
                <div className="image-placeholder">🏨</div>
              </div>
            </div>
          </div>
        </section>

        {/* Story Section */}
        {(about?.companyStory || milestones.length > 0) && <section className="story-section">
          <div className="container">
            <h2>Our Journey</h2>
            <p className="section-subtitle">How StayHaven grew, one partner hotel at a time</p>

            {about?.companyStory && (
              <p className="story-paragraph text-center max-w-3xl mx-auto mb-12 text-gray-600 leading-relaxed text-lg">
                {about.companyStory}
              </p>
            )}

            {milestones.length > 0 && <div className="timeline">
              {milestones.map((milestone, index) => (
                <div key={index} className={`timeline-item ${index % 2 === 0 ? 'left' : 'right'}`}>
                  <div className="timeline-content">
                    <div className="timeline-year">{milestone.year}</div>
                    <h3>{milestone.title}</h3>
                    <p>{milestone.description}</p>
                  </div>
                </div>
              ))}
            </div>}
          </div>
        </section>}

        {/* Values Section */}
        <section className="values-section">
          <div className="container">
            <h2>Our Values</h2>
            <p className="section-subtitle">The principles that drive us to deliver exceptional experiences</p>

            <div className="values-grid">
              {values.map((value, index) => (
                <div key={index} className="value-card">
                  <div className="value-icon">{value.icon}</div>
                  <h3>{value.title}</h3>
                  <p>{value.description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Team Section */}
        <TeamSection members={about?.teamMembers} />

        {/* Commitment Section */}
        <section className="commitment-section">
          <div className="container">
            <div className="commitment-content">
              <div className="commitment-text">
                <h2>Our Commitment to You</h2>
                <p>
                  At StayHaven, we're dedicated to making your Nepal travel experience seamless and memorable.
                  From discovering the perfect hotel to enjoying exceptional service during your stay,
                  we're with you every step of the journey.
                </p>
                <div className="commitment-points">
                  <div className="commitment-point">
                    <div className="point-icon">⭐</div>
                    <div className="point-text">
                      <h4>Checked before listing</h4>
                      <p>Our team checks every hotel's details before it appears on StayHaven, and guests can only review a stay they actually had.</p>
                    </div>
                  </div>
                  <div className="commitment-point">
                    <div className="point-icon">🛡️</div>
                    <div className="point-text">
                      <h4>Help when you need it</h4>
                      <p>{supportText}</p>
                    </div>
                  </div>
                  <div className="commitment-point">
                    <div className="point-icon">💰</div>
                    <div className="point-text">
                      <h4>Clear prices</h4>
                      <p>You see the room price, VAT and the total before you pay. StayHaven members get a discount on room prices.</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* CTA Section */}
        <section className="about-cta-section">
          <div className="container">
            <div className="cta-content">
              <h2>Start Your Nepal Adventure</h2>
              <p>Discover exceptional hotels and create unforgettable memories in the heart of the Himalayas.</p>
              <div className="cta-buttons">
                <button
                  className="primary-cta"
                  onClick={() => window.location.href = '/hotels'}
                >
                  Explore Hotels
                </button>
                <button
                  className="secondary-cta"
                  onClick={() => window.location.href = '/contactus'}
                >
                  Contact Us
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
};

export default AboutPage;
