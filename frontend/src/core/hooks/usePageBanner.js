import { useCallback } from 'react';
import { useContent } from './useContent';
import { getHeroBanners } from '../api/services/content.service';

/**
 * The header banner a superadmin published for a public page
 * (Content → Hero banners → "Shown on"). Pages fall back to a plain brand
 * background when there isn't one, never to a stock photo.
 */
export const usePageBanner = (placement) => {
  const fetchBanner = useCallback(() => getHeroBanners(placement), [placement]);
  const { data, loading } = useContent(`hero-banners:${placement}`, fetchBanner);
  return { banner: data?.[0] || null, loading };
};

/** Inline style for a header with a banner photo under a dark gradient. */
export const bannerBackground = (banner, gradient = 'linear-gradient(rgba(15, 23, 42, 0.55), rgba(15, 23, 42, 0.65))') => (
  banner?.backgroundImage
    ? { backgroundImage: `${gradient}, url("${String(banner.backgroundImage).replace(/"/g, '%22')}")`, backgroundSize: 'cover', backgroundPosition: 'center' }
    : undefined
);

export default usePageBanner;

const BRAND_GRADIENT = 'linear-gradient(135deg, #115e59 0%, #0f172a 100%)';

/**
 * CSS background-image value for a page's banner photo, or the brand gradient
 * when no banner is published. Used by the sign-in and password pages.
 */
export const useBannerImageCss = (placement) => {
  const { banner } = usePageBanner(placement);
  return banner?.backgroundImage ? `url("${String(banner.backgroundImage).replace(/"/g, '%22')}")` : BRAND_GRADIENT;
};
