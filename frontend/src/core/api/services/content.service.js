import apiClient from '../client';

const BASE_PATH = '/api/v1/content';

export const CONTENT_TYPES = {
  heroBanners: 'hero-banners',
  featuredHotels: 'featured-hotels',
  destinations: 'destinations',
  offers: 'offers',
  memberships: 'memberships',
  about: 'about',
  footer: 'footer',
  siteSettings: 'site-settings',
};

const getContent = (type) => apiClient.get(`${BASE_PATH}/${type}`);

/** placement: home | hotels | destinations | offers | memberships | about | contact | auth */
export const getHeroBanners = (placement = 'home') =>
  apiClient.get(`${BASE_PATH}/${CONTENT_TYPES.heroBanners}`, { params: { placement } });
export const getFeaturedHotels = () => getContent(CONTENT_TYPES.featuredHotels);
export const getDestinations = () => getContent(CONTENT_TYPES.destinations);
export const getOffers = () => getContent(CONTENT_TYPES.offers);
export const getMemberships = () => getContent(CONTENT_TYPES.memberships);
export const getAboutContent = () => getContent(CONTENT_TYPES.about);
export const getFooterContent = () => getContent(CONTENT_TYPES.footer);
export const getSiteSettings = () => getContent(CONTENT_TYPES.siteSettings);

/** Live public figures: hotels, cities, categories, guests, reviews. */
export const getPublicStats = () => apiClient.get(`${BASE_PATH}/stats`);

export const subscribeToNewsletter = (email, source = 'footer') =>
  apiClient.post('/api/v1/newsletter/subscribe', { email, source });

export const unsubscribeFromNewsletter = (token) =>
  apiClient.post('/api/v1/newsletter/unsubscribe', { token });

export const getNewsletterSubscribers = (params = {}) =>
  apiClient.get('/api/v1/newsletter/subscribers', { params });

export const deleteNewsletterSubscriber = (id) =>
  apiClient.delete(`/api/v1/newsletter/subscribers/${id}`);

export const getTestimonials = (limit = 10) =>
  apiClient.get('/api/v1/testimonials', { params: { limit } });

export const getAdminContent = (type, params = {}) => (
  apiClient.get(`${BASE_PATH}/${type}/admin`, { params })
);

export const createContent = (type, data) => apiClient.post(`${BASE_PATH}/${type}`, data);

export const updateContent = (type, id, data) => apiClient.put(`${BASE_PATH}/${type}/${id}`, data);

export const deleteContent = (type, id) => apiClient.delete(`${BASE_PATH}/${type}/${id}`);

export const publishContent = (type, id) => apiClient.patch(`${BASE_PATH}/${type}/${id}/publish`);

export const unpublishContent = (type, id) => apiClient.patch(`${BASE_PATH}/${type}/${id}/unpublish`);

export const reorderContent = (type, items) => apiClient.patch(`${BASE_PATH}/${type}/reorder`, { items });

/** Returns approved+active hotels for the FeaturedHotels picker (superadmin only). */
export const getApprovedHotels = () =>
  apiClient.get(`${BASE_PATH}/featured-hotels/approved-hotels`);
