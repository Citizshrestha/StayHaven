import { useContent } from './useContent';
import { getPagesSummary } from '../api/services/content.service';

/**
 * Which help pages are live: { faq: number of questions, privacy, terms }
 * (privacy / terms are { version, publishedAt } or null). The footer and the
 * sign-up form link only to pages that exist. Refreshes when a superadmin
 * publishes, through the content socket.
 */
export const usePagesSummary = () => {
  const { data, loading } = useContent('pages', getPagesSummary);
  const summary = data?.[0] || null;
  return { summary, loading };
};

export default usePagesSummary;
