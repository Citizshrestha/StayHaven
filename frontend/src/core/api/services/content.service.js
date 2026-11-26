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

/** Uploads a CMS photo (About, Destinations, Hero Banners, Offers) and returns { url }. */
export const uploadContentImage = (file, section = 'general') => {
  const form = new FormData();
  form.append('image', file);
  form.append('section', section);
  return apiClient.post(`${BASE_PATH}/upload-image`, form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 60000,
  });
};

/** Returns approved+active hotels for the FeaturedHotels picker (superadmin only). */
export const getApprovedHotels = () =>
  apiClient.get(`${BASE_PATH}/featured-hotels/approved-hotels`);

/* ── FAQ, Privacy Policy and Terms of Service ── */

/** { faq: number of published questions, privacy: {version, publishedAt}|null, terms: … } */
export const getPagesSummary = () => apiClient.get(`${BASE_PATH}/pages`);
export const getPublicFaq = () => apiClient.get(`${BASE_PATH}/faq`);
/** kind: privacy | terms. data is null until the page is first published. */
export const getPublicLegal = (kind, version) =>
  apiClient.get(`${BASE_PATH}/legal/${kind}`, { params: version ? { version } : {} });

export const getAdminFaq = () => apiClient.get(`${BASE_PATH}/faq/admin`);
export const createFaq = (data) => apiClient.post(`${BASE_PATH}/faq/admin`, data);
export const updateFaq = (id, data) => apiClient.put(`${BASE_PATH}/faq/admin/${id}`, data);
export const deleteFaq = (id) => apiClient.delete(`${BASE_PATH}/faq/admin/${id}`);
export const reorderFaq = (category, ids) => apiClient.patch(`${BASE_PATH}/faq/admin/reorder`, { category, ids });
export const addStarterFaq = () => apiClient.post(`${BASE_PATH}/faq/admin/starter`);

export const getAdminLegal = (kind) => apiClient.get(`${BASE_PATH}/legal/admin/${kind}`);
export const getLegalTemplate = (kind) => apiClient.get(`${BASE_PATH}/legal/admin/${kind}/template`);
export const getAdminLegalVersion = (kind, version) => apiClient.get(`${BASE_PATH}/legal/admin/${kind}/versions/${version}`);
export const saveLegalDraft = (kind, data) => apiClient.put(`${BASE_PATH}/legal/admin/${kind}/draft`, data);
export const publishLegal = (kind, data) => apiClient.post(`${BASE_PATH}/legal/admin/${kind}/publish`, data);
export const discardLegalDraft = (kind, data) => apiClient.post(`${BASE_PATH}/legal/admin/${kind}/discard`, data);

/* ── Stay reminder emails: the "stop these emails" link (signed token) ── */
export const getStayEmailPreferences = (token) => apiClient.get('/api/v1/stay-emails/preferences', { params: { token } });
export const setStayEmailPreferences = (token, stayReminders) => apiClient.post('/api/v1/stay-emails/preferences', { token, stayReminders });
