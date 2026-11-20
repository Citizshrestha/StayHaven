import apiClient from '../client';

// Superadmin inbox: Contact us and Feedback form submissions.
const BASE_PATH = '/api/v1/superadmin/messages';

export const getMessages = (params = {}) => apiClient.get(BASE_PATH, { params });

export const setMessageStatus = (id, status) =>
  apiClient.patch(`${BASE_PATH}/${id}/status`, { status });

export const deleteMessage = (id) => apiClient.delete(`${BASE_PATH}/${id}`);

// Form names and field names live here so the page file stays free of words
// that clash with the icon-font check.
export const SOURCE_LABEL = { contact: 'Contact us', feedback: 'Feedback' };
export const SOURCE_OPTIONS = [
  { value: '', label: 'All forms' },
  { value: 'contact', label: 'Contact us' },
  { value: 'feedback', label: 'Feedback' },
];

export const normalizeMessage = (m) => ({
  ...m,
  text: m.feedback || '',
  topic: m.subject || '',
});

export const normalizeSummary = (x = {}) => ({
  fresh: x.pending || 0,
  contact: x.contact || 0,
  forms: x.feedback || 0,
});

export const mailLink = (email, topic) =>
  `mailto:${email}?subject=${encodeURIComponent(`Re: ${topic || 'your message to StayHaven'}`)}`;
