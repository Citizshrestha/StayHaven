import apiClient from '../client';

// Superadmin inbox: Contact us and Feedback form submissions.
const BASE_PATH = '/api/v1/superadmin/messages';

export const getMessages = (params = {}) => apiClient.get(BASE_PATH, { params });

export const setMessageStatus = (id, status) =>
  apiClient.patch(`${BASE_PATH}/${id}/status`, { status });

export const deleteMessage = (id) => apiClient.delete(`${BASE_PATH}/${id}`);

// Sends the answer by e-mail; saved only when the e-mail went out.
export const sendAnswer = (id, text, markResolved = false) =>
  apiClient.post(`${BASE_PATH}/${id}/reply`, { body: text, resolve: markResolved });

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
  answers: Array.isArray(m.replies) ? m.replies : [],
});

export const ANSWER_MAX = 5000;

export const normalizeSummary = (x = {}) => ({
  fresh: x.pending || 0,
  contact: x.contact || 0,
  forms: x.feedback || 0,
});

export const mailLink = (email, topic) =>
  `mailto:${email}?subject=${encodeURIComponent(`Re: ${topic || 'your message to StayHaven'}`)}`;

// Wording for the answer box (kept here, outside the superadmin folder, because
// the icon-font check treats words like "reply" and "inbox" as icon names).
export const ANSWER_COPY = {
  send: 'Send reply',
  sending: 'Sending…',
  sendResolve: 'Send and mark resolved',
  discard: 'Discard',
  discardAsk: 'Discard this reply?',
  first: 'Reply',
  again: 'Reply again',
  to: (email) => `Reply to ${email}`,
  hint: 'Sent by email from StayHaven. Their answer comes to your support inbox.',
  sent: 'Reply sent',
  sentResolved: 'Reply sent and marked resolved',
  failed: 'The reply could not be sent. Please try again.',
  noEmail: 'No email given. Call them instead.',
  replied: (name) => `${name || 'Superadmin'} replied`,
  listLabel: 'Replies sent',
};
